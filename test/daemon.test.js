const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { systemdUnit, launchAgent, health } = require('../server/daemon');
const { temporary, environment, fixture, cli } = require('../scripts/fixtures');

test('user and system service files quote paths and separate service identities', () => {
  const options = { home: '/home/a', node: '/usr/bin/node', script: '/App & 100%/$Grid/index.js', number: 1234 };
  const personal = systemdUnit(options);
  assert.match(personal, /"\/App & 100%%\/\$\$Grid\/index.js"/);
  assert.match(personal, /CLAUDEGRID_SYSTEMD_SCOPE=1/);
  assert.match(personal, /"--service" "user"/);
  assert.doesNotMatch(personal, /\nUser=|\nGroup=|\{\{/);
  const system = systemdUnit({ ...options, user: 'demo', group: 'users' });
  assert.match(system, /User=demo\nGroup=users\nWorkingDirectory=\/home\/a/);
  assert.match(system, /WantedBy=multi-user.target/);
  assert.match(system, /"--service" "system"/);
  assert.throws(() => systemdUnit({ ...options, node: 'line\nbreak' }), /Invalid/);
});

test('launchd uses XML-safe argument arrays and user logs', () => {
  const plist = launchAgent({ home: '/User/<demo>', script: '/a b&c/cli.js', log: '/a b/out.log', number: 1234 });
  assert.match(plist, /<string>\/a b&amp;c\/cli.js<\/string>/);
  assert.match(plist, /<string>\/User\/&lt;demo&gt;<\/string>/);
  assert.match(plist, /<key>StandardErrorPath<\/key><string>\/a b\/out.log/);
  assert.match(plist, /<string>--port<\/string><string>1234/);
});

test('doctor and dry-run can be used before installation', t => {
  const root = temporary(t);
  const env = { ...environment(root), XDG_CONFIG_HOME: path.join(root, '.config') };
  const result = cli(env, 'daemon', 'install', '--dry-run', '--port', '4444');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /4444|Register-ScheduledTask/);
  assert.ok(!fs.existsSync(env.XDG_CONFIG_HOME));
  const report = cli(env, 'doctor', '--port', '1');
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stdout, /Codex hooks not installed/);
  assert.match(report.stdout, /Claude Code hooks not installed/);
  assert.equal(cli(env, 'daemon', 'uninstall', '--dry-run').status, 1);
  assert.equal(cli(env, 'daemon', 'unknown').status, 1);
});

test('installed systemd commands can be managed without sudo', {
  skip: process.platform !== 'linux' || process.getuid() === 0
}, t => {
  const root = temporary(t);
  const env = { ...environment(root), XDG_CONFIG_HOME: path.join(root, '.config'), PATH: root + ':' + process.env.PATH };
  const file = path.join(env.XDG_CONFIG_HOME, 'systemd/user/claudegrid.service');
  const calls = path.join(root, 'calls');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(path.join(root, 'systemctl'), '#!/bin/sh\necho "$@" >> "$HOME/calls"\n', { mode: 0o700 });
  fs.writeFileSync(file, 'existing user service');
  assert.equal(cli(env, 'daemon', 'uninstall').status, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), 'existing user service');
  fs.writeFileSync(file, systemdUnit({ home: root, number: 3333 }));
  env.CLAUDEGRID_PORT = 'invalid';
  assert.equal(cli(env, 'daemon', 'uninstall').status, 0);
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.readFileSync(calls, 'utf8'), '--user disable --now claudegrid.service\n--user daemon-reload\n');
  assert.equal(cli(env, 'daemon', 'uninstall').status, 0);
  delete env.CLAUDEGRID_PORT;
  assert.equal(spawnSync(process.execPath, [require.resolve('../bin/claudegrid'), 'daemon', 'install',
    '--system', '--user', 'root', '--dry-run'], { env }).status, 1);
});

test('diagnostics recognize a foreground server and reject competing installs on its port', async t => {
  const { server } = await fixture(t);
  const info = await health(server.address().port);
  assert.equal(info.defaultProvider, 'codex');
  assert.equal(info.service, 'foreground');
  assert.equal(info.pid, process.pid);
  const root = temporary(t);
  const env = { ...environment(root), XDG_CONFIG_HOME: path.join(root, '.config'), PATH: root };
  const args = ['--port', String(server.address().port)];
  const proxy = 'http://127.0.0.1:1';
  const report = await promisify(execFile)(process.execPath, [require.resolve('../bin/claudegrid'), 'doctor', ...args], {
    env: { ...env, NODE_USE_ENV_PROXY: '1', HTTP_PROXY: proxy, http_proxy: proxy, NO_PROXY: '', no_proxy: '' }, timeout: 5000
  });
  assert.match(report.stdout, /online · foreground/);
  for (const command of [['start'], ['daemon', 'install']]) {
    await assert.rejects(promisify(execFile)(process.execPath, [require.resolve('../bin/claudegrid'), ...command, ...args],
      { env, timeout: 5000 }), /already in use/);
  }
  assert.equal(fs.existsSync(env.XDG_CONFIG_HOME), false);
  assert.equal(fs.existsSync(path.join(root, 'Library')), false);
});
