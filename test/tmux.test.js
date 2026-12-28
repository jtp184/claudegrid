const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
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

// Linux lets this test TUI set the same process name seen by both ps and tmux.
const externalTmux = { ...needsTmux, skip: !binary || process.platform !== 'linux' };

test('installed bridge connects only the foreground agent and leaves its original shell untouched', externalTmux, async t => {
  const { root, env, raw } = isolated(t);
  const tmux = createTmux(env);
  const { api, server, dataDir } = await fixture(t, { tmux, healthInterval: 75 });
  assert.equal(cli(env, 'setup', '--port', String(server.address().port)).status, 0);
  fs.writeFileSync(path.join(root, 'agent.cjs'), `
    const fs = require('node:fs');
    const { execSync } = require('node:child_process');
    process.title = 'codex';
    const { hooks } = JSON.parse(fs.readFileSync(process.env.CODEX_HOME + '/hooks.json'));
    process.stdin.setRawMode(true);
    process.stdout.write('\\x1b[?2004hAGENT READY\\n');
    // The hook's inherited pane hint is deliberately wrong.
    process.env.TMUX_PANE = '%1';
    const input = JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'external', cwd: process.cwd() });
    execSync(hooks.SessionStart[0].hooks[0].command, { input });
    process.stdin.on('data', chunk => {
      fs.appendFileSync('received', chunk);
      if (chunk.length === 1 && chunk[0] === 27) process.exit();
    });
  `);
  raw('-f', '/dev/null', 'new-session', '-d', '-s', "my user's workspace", '-c', root, 'bash', '--noprofile', '--norc');
  raw('split-window', '-t', '%0', '-c', root, 'bash', '--noprofile', '--norc');
  raw('send-keys', '-t', '%0', 'node agent.cjs', 'Enter');
  const session = async () => (await api('/sessions')).sessions[0];
  await until(async () => (await session())?.tmuxChoices?.length);
  const row = await session();
  assert.equal(row.observed, true);
  assert.equal(row.tmuxChoices.length, 1);
  const [choice] = row.tmuxChoices;
  assert.equal(choice.tmuxSession, "my user's workspace");
  assert.equal(choice.tmuxPane, '@0.%0');
  assert.equal(row.tmuxPane, undefined);
  assert.equal(row.pid, undefined);
  const endpoint = '/sessions/' + encodeURIComponent(row.id);
  await api(endpoint + '/output', undefined, { status: 409 });
  await api(endpoint + '/connect', { paneId: '%1' }, { status: 409 });
  const connect = () => api(endpoint + '/connect', { paneId: choice.id });
  await connect();
  assert.match((await api(endpoint + '/output')).output, /AGENT READY/);
  assert.equal(fs.existsSync(path.join(dataDir, 'sessions.json')), false);
  for (const action of ['link', 'restart']) await api(endpoint + '/' + action, {}, { status: 409 });
  await api(endpoint, { name: 'no' }, { method: 'PATCH', status: 409 });
  await api(endpoint, undefined, { method: 'DELETE', status: 409 });
  raw('set-window-option', '-t', '%0', 'synchronize-panes', 'on');
  await api(endpoint + '/prompt', { prompt: 'blocked' }, { status: 409 });
  raw('set-window-option', '-t', '%0', 'synchronize-panes', 'off');
  const text = "one ' $HOME ; echo hello\ntwo";
  await api(endpoint + '/prompt', { prompt: text });
  const received = () => fs.readFileSync(path.join(root, 'received'), 'utf8');
  await until(() => received().endsWith('\r'));
  assert.equal(received(), '\x1b[200~' + text + '\x1b[201~\r');
  await api(endpoint + '/disconnect', {});
  await api(endpoint + '/cancel', {}, { status: 409 });
  assert.equal(raw('display-message', '-pt', '%0', '#{pane_current_command}').trim(), 'codex');
  await connect();
  await api(endpoint + '/cancel', {});
  await until(async () => !await session());
  assert.ok(received().endsWith('\x1b'));
  assert.equal(raw('display-message', '-pt', '%0', '#{pane_current_command}').trim(), 'bash');
  assert.doesNotMatch(raw('capture-pane', '-pt', '%1'), /blocked|echo hello/);
  assert.doesNotMatch(raw('list-buffers'), /claudegrid/);
});

test('a paste cannot submit to the shell or a replacement agent when the original exits before Enter', externalTmux, async t => {
  const { root, env, raw } = isolated(t);
  const tmux = createTmux(env);
  // Deliberately leave stale control state until the next health check.
  const { api, server } = await fixture(t, { tmux, healthInterval: 0 });
  env.CLAUDEGRID_URL = 'http://127.0.0.1:' + server.address().port;
  fs.writeFileSync(path.join(root, 'agent.cjs'), `
    const fs = require('node:fs');
    process.title = 'claude';
    process.stdin.setRawMode(true);
    process.stdout.write('\\x1b[?2004h');
    const first = process.argv[2] === 'first';
    if (first) {
      require('node:child_process').execFileSync(process.execPath, [${JSON.stringify(require.resolve('../hooks/claudegrid-hook.cjs'))}, 'claude'],
        { input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'incoming', cwd: process.cwd() }) });
    } else fs.writeFileSync('ready', '');
    process.stdin.on('data', input => {
      if (first) process.exit(0);
      fs.appendFileSync('leaked', input);
    });
  `);
  raw('-f', '/dev/null', 'new-session', '-d', '-c', root, 'bash', '--noprofile', '--norc');
  raw('send-keys', 'node agent.cjs first; node agent.cjs second', 'Enter');
  const session = async () => (await api('/sessions')).sessions[0];
  await until(async () => (await session())?.tmuxChoices?.length);
  const endpoint = '/sessions/claude:incoming';
  await api(endpoint + '/connect', { paneId: (await session()).tmuxChoices[0].id });
  await api(endpoint + '/prompt', { prompt: 'exit during paste' }, { status: 409 });
  await until(() => fs.existsSync(path.join(root, 'ready')));
  await api(endpoint + '/output', undefined, { status: 409 });
  await api(endpoint + '/prompt', { prompt: 'wrong terminal' }, { status: 409 });
  await api(endpoint + '/cancel', {}, { status: 409 });
  assert.equal(fs.existsSync(path.join(root, 'leaked')), false);
  assert.doesNotMatch(raw('list-buffers'), /claudegrid/);
});

test('a shared Codex daemon outlives the client and cannot nominate its own inherited pane', externalTmux, async t => {
  const { root, env, raw } = isolated(t);
  const tmux = createTmux(env);
  const { api, url } = await fixture(t, { tmux, healthInterval: 50 });
  const work = path.join(root, 'second');
  fs.mkdirSync(work);
  const client = "process.title = 'codex'; setInterval(() => {}, 1000);";
  raw('-f', '/dev/null', 'new-session', '-d', '-c', root, process.execPath, '-e', client);
  raw('new-window', '-d', '-c', work, process.execPath, '-e', client);
  await until(async () => (await tmux.listAgentPanes()).length === 2);

  const daemon = spawn(process.execPath, ['-e', `
    process.title = 'codex';
    const input = JSON.stringify({ session_id: 'daemon', hook_event_name: 'SessionStart', cwd: process.cwd() });
    require('node:child_process').execFileSync(process.execPath, [${JSON.stringify(require.resolve('../hooks/claudegrid-hook.cjs'))}, 'codex'], { input });
    setInterval(() => {}, 1000);
  `], { detached: true, cwd: work, stdio: 'ignore', env: { ...env, TMUX_PANE: '%0', CLAUDEGRID_URL: url } });
  t.after(() => { daemon.kill(); });
  const session = async () => (await api('/sessions')).sessions[0];
  await until(async () => (await session())?.tmuxChoices?.length);
  assert.deepEqual((await session()).tmuxChoices.map(choice => choice.tmuxPane), ['@1.%1']);
  raw('kill-pane', '-t', '%1');
  await until(async () => !await session());
  assert.equal(daemon.exitCode, null);
  assert.equal(raw('display-message', '-pt', '%0', '#{pane_current_command}').trim(), 'codex');
});
