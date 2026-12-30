const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { temporary, environment } = require('./fixtures');
const { readJson } = require('../server/files');

function npm(cwd, ...args) {
  return execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
    cwd, encoding: 'utf8', timeout: 90000, stdio: ['ignore', 'pipe', 'inherit']
  });
}

test('a packed production install serves the UI and both standalone hooks outside the checkout', async t => {
  const dir = temporary(t);
  const packed = JSON.parse(npm(path.join(__dirname, '..'), 'pack', '--json', '--pack-destination', dir));
  const { filename, files } = Object.values(packed)[0];
  assert.ok(files.every(({ path }) => !/^(?:test|scripts|docs\/assets|node_modules)\//.test(path)));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"private":true}');
  npm(dir, 'install', '--omit=dev', '--ignore-scripts', '--no-fund', '--no-audit', '--prefer-offline', './' + filename);
  const modules = path.join(dir, 'node_modules');
  assert.equal(fs.existsSync(path.join(modules, 'playwright')), false);
  const bin = path.join(modules, '.bin', 'claudegrid');
  const windows = process.platform === 'win32';
  assert.ok(fs.existsSync(windows ? bin + '.cmd' : bin));
  const command = windows ? [process.execPath, path.join(modules, 'claudegrid', 'bin', 'claudegrid.js')] : [bin];
  const env = environment(dir);
  const options = { env, cwd: dir, encoding: 'utf8' };
  const cli = (...args) => execFileSync(command[0], [...command.slice(1), ...args], { ...options, timeout: 5000 });
  assert.match(cli('hooks', 'status'), /not installed/);
  if (['linux', 'darwin', 'win32'].includes(process.platform)) {
    assert.match(cli('daemon', 'install', '--dry-run'), /claudegrid\.js/);
  }
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = String(probe.address().port);
  await new Promise(resolve => probe.close(resolve));
  const url = 'http://127.0.0.1:' + port;
  cli('setup', '--port', port);

  const server = spawn(command[0], [...command.slice(1), 'start', '--port', port], { ...options, timeout: 20000 });
  const closed = once(server, 'close');
  server.stderr.pipe(process.stderr);
  try {
    const ready = await Promise.race([once(server.stdout, 'data'), closed]);
    assert.ok(String(ready[0]).includes(url), 'packaged server should start');
    for (const file of ['/', '/demo.html', '/js/main.js', '/js/GridFloor.js', '/vendor/three/three.module.js',
      '/vendor/addons/controls/OrbitControls.js', '/vendor/space-grotesk.woff2', '/vendor/jetbrains-mono.woff2']) {
      const response = await fetch(url + file);
      assert.equal(response.status, 200, file);
      assert.ok((await response.arrayBuffer()).byteLength > 0);
    }
    assert.match(cli('doctor', '--port', port), /online/);
    for (const [provider, file] of [['codex', path.join(env.CODEX_HOME, 'hooks.json')],
      ['claude', path.join(env.CLAUDE_CONFIG_DIR, 'settings.json')]]) {
      const { hooks } = readJson(file);
      const send = async (hook_event_name, extra) => {
        const { command } = hooks[hook_event_name][0].hooks[0];
        const hook = spawn(command, { ...options, shell: true });
        hook.stdin.end(JSON.stringify({ hook_event_name, session_id: 'test', ...extra }));
        assert.equal((await once(hook, 'close'))[0], 0);
      };
      const state = async () => (await (await fetch(url + '/api/sessions/' + provider + ':test')).json()).session.state;
      await send('SessionStart');
      await send('UserPromptSubmit');
      await send('PreCompact', { trigger: 'auto' });
      assert.equal(await state(), 'compacting');
      await send('PostCompact');
      await send('SessionStart', { source: 'compact' });
      assert.equal(await state(), 'working');
    }
    const { sessions } = await (await fetch(url + '/api/sessions')).json();
    assert.deepEqual(sessions.map(session => session.id), ['codex:test', 'claude:test']);
    cli('hooks', 'uninstall');
    assert.equal((cli('hooks', 'status').match(/not installed/g) || []).length, 2);
  } finally {
    server.kill();
    await closed;
  }
});
