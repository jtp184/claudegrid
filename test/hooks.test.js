const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { temporary, environment, cli } = require('../scripts/fixtures');
const { readJson, writeJson } = require('../server/files');
const { commandFor } = require('../hooks/install');
const { metadata } = require('../hooks/claudegrid-hook.cjs');

function fixture(t) {
  const env = environment(temporary(t));
  return {
    env, codex: path.join(env.CODEX_HOME, 'hooks.json'),
    claude: path.join(env.CLAUDE_CONFIG_DIR, 'settings.json')
  };
}

test('setup is idempotent, independent of the server and preserves other hooks in mixed groups', t => {
  const { env, codex, claude } = fixture(t);
  const other = { type: 'command', command: 'echo claudegrid-hook.sh' };
  const unrelated = { type: 'command', command: '/usr/bin/printf /old/location/claudegrid-hook.sh' };
  const old = { type: 'command', command: '/old location/hooks/claudegrid-hook.sh' };
  const user = { model: 'my-model', hooks: { Stop: [{ matcher: 'x', hooks: [other, old, unrelated] }, old], Extra: [other] } };
  writeJson(claude, user);
  assert.equal(cli(env, '--install-hooks').status, 0);
  const first = fs.readFileSync(codex, 'utf8');
  assert.match(first, /SubagentStart/);
  assert.doesNotMatch(first, /Notification/);
  assert.match(cli(env, 'setup').stdout, /\/hooks/);
  assert.equal(fs.readFileSync(codex, 'utf8'), first);
  const settings = readJson(claude);
  for (const { hooks } of [readJson(codex), settings]) {
    assert.deepEqual(hooks.PreCompact, hooks.SessionStart);
    assert.deepEqual(hooks.PostCompact, hooks.SessionStart);
  }
  assert.equal(settings.hooks.Stop.length, 2);
  assert.deepEqual(settings.hooks.Stop[0], { matcher: 'x', hooks: [other, unrelated] });
  assert.ok(settings.hooks.PostToolUseFailure);
  assert.match(cli(env, 'hooks', 'status').stdout, /Claude Code hooks installed/);
  assert.equal(cli(env, 'hooks', 'uninstall', '--provider', 'codex').status, 0);
  assert.deepEqual(readJson(codex), {});
  assert.deepEqual(readJson(claude), settings);
  const legacy = spawnSync(process.execPath, [require.resolve('../hooks/install'), '-u'], { env, timeout: 3000 });
  assert.equal(legacy.status, 0);
  assert.deepEqual(readJson(claude), { model: user.model, hooks: { Stop: [settings.hooks.Stop[0]], Extra: [other] } });
});

test('compaction metadata excludes instructions and summaries and recognizes a compacted context', () => {
  const input = { session_id: 'thread', custom_instructions: 'private', compact_summary: 'secret', trigger: 'auto' };
  const base = { provider: 'codex', session_id: 'thread' };
  const hook = (hook_event_name, extra) => metadata({ ...input, hook_event_name, ...extra }, base.provider);
  assert.deepEqual(hook('PreCompact'), { ...base, hook_event_name: 'PreCompact', trigger: 'auto' });
  assert.deepEqual(hook('PreCompact', { trigger: 'private' }), { ...base, hook_event_name: 'PreCompact' });
  assert.deepEqual(hook('PostCompact'), { ...base, hook_event_name: 'PostCompact' });
  assert.deepEqual(hook('SessionStart', { source: 'compact' }), hook('PostCompact'));
  assert.deepEqual(hook('SessionStart', { source: 'resume' }), { ...base, hook_event_name: 'SessionStart' });
});

test('diagnostics report outdated hook commands and mismatched ports', t => {
  const { env, codex } = fixture(t);
  env.CLAUDEGRID_URL = 'http://127.0.0.1:9999';
  assert.equal(cli(env, 'setup', '--port', '4444').status, 0);
  const status = () => cli(env, 'hooks', 'status', '--provider', 'codex').stdout;
  assert.match(status(), /installed .*127\.0\.0\.1:4444/);
  assert.match(cli(env, 'doctor', '--port', '1').stdout, /different server/);
  const settings = readJson(codex);
  settings.hooks.Stop[0].hooks[0].command = settings.hooks.Stop[0].hooks[0].command.replace('4444', '5555');
  writeJson(codex, settings);
  assert.match(status(), /needs reinstall/);
  assert.equal(cli(env, 'setup').status, 0);
  assert.match(status(), /installed .*127\.0\.0\.1:9999/);
});

test('invalid settings fail before either config is written', t => {
  const { env, codex, claude } = fixture(t);
  for (const value of [null, [], { hooks: null }, { hooks: { Stop: {} } }]) {
    writeJson(claude, value);
    assert.equal(cli(env, 'setup').status, 1);
    assert.deepEqual(readJson(claude), value);
    assert.equal(fs.existsSync(codex), false);
  }
  fs.writeFileSync(claude, '{oops');
  assert.match(cli(env, 'setup').stderr, /Invalid JSON/);
  assert.equal(fs.readFileSync(claude, 'utf8'), '{oops');
  assert.equal(cli(env, 'setup', '--provider', 'codex').status, 0);
  assert.ok(readJson(codex).hooks.SessionStart);
});

test('a missing config stays absent on status or removal', t => {
  const { env, codex, claude } = fixture(t);
  assert.match(cli(env, 'hooks', 'status').stdout, /not installed/);
  assert.equal(cli(env, '--uninstall-hooks').status, 0);
  assert.equal(fs.existsSync(claude) || fs.existsSync(codex), false);
});

test('Windows command uses forward slashes and quotes paths with spaces', () => {
  assert.equal(commandFor('C:\\My Space\\bridge.cjs', 'codex', 'http://127.0.0.1:3333', 'win32'),
    'node.exe "C:/My Space/bridge.cjs" "codex" "http://127.0.0.1:3333"');
});

test('both installed commands deliver only metadata on a custom port, including in paths with quotes', async t => {
  const { env, codex, claude } = fixture(t);
  const received = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received.push({ path: req.url, id: req.headers['x-claudegrid-session'], body: JSON.parse(body) });
    res.end('ignored');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  env.CLAUDEGRID_SESSION_ID = 'managed';
  env.NODE_USE_ENV_PROXY = '1';
  env.HTTP_PROXY = env.http_proxy = 'http://127.0.0.1:1';
  env.NO_PROXY = env.no_proxy = '';
  assert.equal(cli(env, 'setup', '--port', String(server.address().port)).status, 0);
  for (const [file, provider] of [[codex, 'codex'], [claude, 'claude']]) {
    const { command } = readJson(file).hooks.PostToolUse[0].hooks[0];
    const child = spawn(command, { shell: true, env });
    let stdout = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stdin.end(JSON.stringify({
      hook_event_name: 'PostToolUse', session_id: 'same', tool_name: 'Bash',
      tool_input: { command: 'secret', path: 'relative' },
      tool_response: { exit_code: 1, output: 'x'.repeat(200000) }, prompt: 'private'
    }));
    const [code] = await once(child, 'close');
    assert.equal(code, 0);
    assert.equal(stdout, '');
    assert.deepEqual(received.pop(), { path: '/api/events', id: 'managed', body: {
      provider, hook_event_name: 'PostToolUse', session_id: 'same', tool_name: 'Bash',
      tool_input: { file_path: 'relative' }, tool_use_blocked: true
    } });
  }
});

test('an unavailable endpoint or invalid input never disrupts the agent', t => {
  const { env } = fixture(t);
  env.CLAUDEGRID_URL = 'http://127.0.0.1:1';
  for (const input of ['bad json', '{"session_id":"s","hook_event_name":"Stop"}']) {
    const result = spawnSync(process.execPath, [require.resolve('../hooks/claudegrid-hook.cjs')],
      { input, env, timeout: 3000, encoding: 'utf8' });
    assert.equal(result.status, 0);
    assert.equal(result.stdout + result.stderr, '');
  }
});

test('the CLI rejects ambiguous commands, providers and invalid ports before starting', t => {
  const { env } = fixture(t);
  for (const args of [['bad'], ['--port', '0'], ['--port', '65536'], ['--port', '3a'], ['setup', '--provider', 'unknown']]) {
    assert.equal(cli(env, ...args).status, 1);
  }
  assert.match(cli(env, '--help').stdout, /Codex/);
});
