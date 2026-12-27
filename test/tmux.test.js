const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { launchArgs } = require('../server/providers');
const { health } = require('../server/daemon');
const { createTmux, target, findProgram, validateDirectoryPath } = require('../server/tmux');
const { temporary, environment, fixture, cli } = require('../scripts/fixtures');

test('provider arguments resume the exact thread and never default to skipping permissions', () => {
  assert.deepEqual(launchArgs('codex', { resumeId: 'abc' }), ['--no-daemon', '--no-alt-screen', 'resume', 'abc']);
  assert.deepEqual(launchArgs('codex', { continueSession: true }).slice(-2), ['resume', '--last']);
  assert.deepEqual(launchArgs('claude'), []);
  assert.deepEqual(launchArgs('claude', { resumeId: 'def' }), ['--resume', 'def']);
  assert.deepEqual(launchArgs('claude', { skipPermissions: true }), ['--dangerously-skip-permissions']);
  assert.throws(() => launchArgs('codex', { skipPermissions: true }));
  assert.throws(() => launchArgs('codex', { resumeId: '--option' }));
  assert.throws(() => launchArgs('constructor'));
});

test('validate program paths, directories and exact tmux targets', t => {
  const root = temporary(t);
  const work = path.join(root, 'v1..2');
  fs.mkdirSync(work);
  assert.equal(validateDirectoryPath(work), fs.realpathSync(work));
  assert.throws(() => validateDirectoryPath(__filename), /folder/);
  assert.equal(findProgram('codex', { CLAUDEGRID_CODEX_BIN: process.execPath }), process.execPath);
  assert.equal(target({ tmuxSession: 'my-session', tmuxPane: '@4.%10' }), '=my-session:@4.%10');
  assert.throws(() => target('other:0'));
  assert.throws(() => target({ tmuxSession: 'session', tmuxPane: '%0' }));
});

test('missing agents fail before creating a shell', async t => {
  const env = environment(temporary(t));
  env.CLAUDEGRID_CODEX_BIN = path.join(env.HOME, 'absent');
  await assert.rejects(createTmux(env).createSession('grid', env.HOME), /Cannot find codex/);
});

const binary = findProgram('tmux');
const needsTmux = { skip: !binary || process.platform === 'win32', timeout: 15000 };

function isolated(t) {
  const root = temporary(t);
  const env = environment(root);
  delete env.TMUX;
  delete env.TMUX_PANE;
  env.CLAUDEGRID_SYSTEMD_SCOPE = '0';
  env.XDG_CONFIG_HOME = path.join(root, '.config');
  // Unix-domain sockets have a short path limit, especially on macOS.
  env.TMUX_TMPDIR = fs.mkdtempSync('/tmp/cg-');
  env.CLAUDEGRID_TMUX_BIN = binary;
  const raw = (...args) => execFileSync(binary, args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => {
    try { raw('kill-server'); } catch { /* already gone */ }
    fs.rmSync(env.TMUX_TMPDIR, { recursive: true, force: true });
  });
  return { root, env, raw };
}

async function until(check) {
  for (let i = 0; i < 120; i++) {
    if (await check()) return;
    await delay(25);
  }
  assert.fail('Timed out waiting for the test TUI');
}

test('real tmux keeps concurrent agents and paste buffers separate, even with custom pane indices', needsTmux, async t => {
  const { root, env, raw } = isolated(t);
  const work = path.join(root, 'C# project #S #{session_name};');
  fs.mkdirSync(work);
  raw('-f', '/dev/null', 'new-session', '-d', '-s', 'unrelated', 'sleep', '30');
  raw('set-option', '-g', 'base-index', '7');
  raw('set-window-option', '-g', 'pane-base-index', '5');
  raw('set-buffer', 'existing clipboard');
  const program = path.join(work, 'my agent $test;');
  fs.writeFileSync(program, `#!/usr/bin/env node
    const fs = require('node:fs');
    const id = process.env.CLAUDEGRID_SESSION_ID;
    process.stdin.setRawMode(true);
    process.stdout.write('\\x1b[?2004h  READY\\n');
    process.stdin.on('data', chunk => {
      fs.appendFileSync(id, chunk);
      if (chunk.includes(3)) process.exit();
    });
    fs.writeFileSync(id+'.json', JSON.stringify({args:process.argv.slice(2), url:process.env.CLAUDEGRID_URL}));
  `, { mode: 0o700 });
  env.CLAUDEGRID_CODEX_BIN = env.CLAUDEGRID_CLAUDE_BIN = program;
  const tmux = createTmux(env);
  const url = 'http://127.0.0.1:4321';
  const sessions = await Promise.all(['codex', 'claude'].map(async (provider, i) => {
    const tmuxSession = 'grid' + i;
    const tmuxPane = await tmux.createSession(tmuxSession, work, { id: provider, provider, url });
    return { tmuxSession, tmuxPane };
  }));
  const file = id => path.join(work, id);
  await until(() => ['codex', 'claude'].every(id => fs.existsSync(file(id + '.json'))));
  assert.deepEqual(JSON.parse(fs.readFileSync(file('codex.json'))), { args: launchArgs('codex'), url });
  assert.deepEqual(JSON.parse(fs.readFileSync(file('claude.json'))), { args: [], url });
  assert.match(await tmux.capturePane(sessions[0]), /^  READY/);
  assert.equal(await tmux.killSession('grid'), false);
  assert.ok((await tmux.listSessions()).has('grid0:' + sessions[0].tmuxPane));
  const prompts = ["test ' $HOME ; echo hello\nsecond line", 'different prompt ✓'];
  await Promise.all(sessions.map((session, i) => tmux.sendToTmuxSafe(session, prompts[i])));
  await until(() => ['codex', 'claude'].every(id => fs.existsSync(file(id)) && fs.readFileSync(file(id), 'utf8').endsWith('\r')));
  for (const [i, id] of ['codex', 'claude'].entries()) {
    assert.equal(fs.readFileSync(file(id), 'utf8'), '\x1b[200~' + prompts[i] + '\x1b[201~\r');
  }
  assert.equal(raw('show-buffer'), 'existing clipboard');
  await assert.rejects(tmux.sendToTmuxSafe('grid', 'nowhere'), /find session/);
  assert.doesNotMatch(raw('list-buffers'), /claudegrid/);
  await tmux.sendCancel(sessions[0]);
  await until(async () => !(await tmux.listSessions()).has('grid0'));
  raw('split-window', '-d', '-t', target(sessions[1]), 'sleep', '30');
  assert.equal(await tmux.killSession('grid1', sessions[1].tmuxPane), true);
  assert.equal(await tmux.killSession('grid1', sessions[1].tmuxPane), false);
  assert.ok((await tmux.listSessions()).has('grid1'), 'the additional pane should remain alive');
  assert.equal(await tmux.killSession('grid1'), true);
  assert.deepEqual(await tmux.listSessions().then(set => [...set.keys()].filter(id => !id.includes(':'))), ['unrelated']);

  const [, major, minor] = raw('-V').match(/(\d+)\.(\d+)/);
  if (+major > 3 || (+major === 3 && +minor >= 2)) {
    const failing = path.join(work, 'unavailable');
    fs.writeFileSync(failing, '#!/bin/sh\necho "Network unavailable"\nexit 9\n', { mode: 0o700 });
    env.CLAUDEGRID_CODEX_BIN = failing;
    const tmuxPane = await tmux.createSession('retry', work);
    const row = { tmuxSession: 'retry', tmuxPane };
    await until(async () => (await tmux.listSessions()).get('retry:' + tmuxPane) === '9');
    assert.match(await tmux.capturePane(row), /Network unavailable/);
    env.CLAUDEGRID_CODEX_BIN = program;
    assert.equal(await tmux.createSession('retry', work, { failedPane: tmuxPane }), tmuxPane);
    await until(async () => (await tmux.capturePane(row)).includes('READY'));
    await assert.rejects(tmux.createSession('retry', work, { failedPane: tmuxPane }), /active/);
    await tmux.killSession('retry');
  }
});

test('installing tmux after startup enables the existing adapter', needsTmux, async t => {
  const { root, env } = isolated(t);
  env.CLAUDEGRID_TMUX_BIN = path.join(root, 'tmux');
  const adapter = createTmux(env);
  await assert.rejects(adapter.listSessions(), /require tmux/);
  fs.symlinkSync(binary, env.CLAUDEGRID_TMUX_BIN);
  assert.equal((await adapter.listSessions()).size, 0);
});

test('both installed bridges link live tmux panes in the same directory through a server restart', needsTmux, async t => {
  const { root, env } = isolated(t);
  const tmux = createTmux(env);
  const providers = ['codex', 'claude'];
  // Only the two agent programs are replaced. Use their installed
  // settings, hook commands, real PTYs, server, filesystem and local HTTP.
  for (const provider of providers) {
    const binary = path.join(root, provider);
    env['CLAUDEGRID_' + provider.toUpperCase() + '_BIN'] = binary;
    fs.writeFileSync(binary, `#!/usr/bin/env node
      const fs = require('node:fs');
      const { execSync } = require('node:child_process');
      const { CODEX_HOME, CLAUDE_CONFIG_DIR } = process.env;
      const provider = '${provider}';
      const file = provider === 'codex' ? CODEX_HOME + '/hooks.json' : CLAUDE_CONFIG_DIR + '/settings.json';
      const { hooks } = JSON.parse(fs.readFileSync(file, 'utf8'));
      function emit(hook_event_name) {
        const input = JSON.stringify({ hook_event_name, session_id: 'same', cwd: process.cwd() });
        execSync(hooks[hook_event_name][0].hooks[0].command, { input });
      }
      emit('SessionStart');
      process.stdin.on('data', data => {
        emit('UserPromptSubmit');
        console.log('Received by', provider, data.toString().trim());
      });
    `, { mode: 0o700 });
  }
  const settings = { dataDir: env.CLAUDEGRID_DATA_DIR, tmux, healthInterval: 100 };
  const first = await fixture(t, settings);
  const port = first.server.address().port;
  assert.equal(cli(env, 'setup', '--port', String(port)).status, 0);
  const rows = await Promise.all(providers.map(async provider =>
    (await first.api('/sessions', { provider, directory: root })).session));
  await until(async () => (await first.api('/sessions')).sessions.every(row => row.providerSessionId === 'same'));
  await new Promise(resolve => first.server.close(resolve));
  const { api } = await fixture(t, { ...settings, port });
  await until(async () => (await health(port))?.sessions === 2);
  assert.equal((await api('/sessions')).sessions.length, 2);
  for (const row of rows) {
    const endpoint = '/sessions/' + row.id;
    await api(endpoint + '/prompt', { prompt: 'test ' + row.id });
    await until(async () => (await api(endpoint + '/output')).output.includes('Received by ' + row.provider + ' test ' + row.id));
    assert.equal((await api(endpoint)).session.providerSessionId, 'same');
    await api(endpoint, undefined, { method: 'DELETE' });
  }
  assert.equal((await tmux.listSessions()).size, 0);
  assert.equal(cli(env, 'hooks', 'uninstall').status, 0);
});
