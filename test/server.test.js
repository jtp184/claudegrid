const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { WebSocket } = require('ws');
const { SessionStore } = require('../server/SessionStore');
const { parsePermission } = require('../server/permissionDetector');
const { fixture, temporary, fakeTmux } = require('../scripts/fixtures');

function connect(url) {
  const socket = new WebSocket(url.replace('http:', 'ws:') + '/ws', { origin: url });
  const messages = [];
  socket.on('message', data => messages.push(JSON.parse(data)));
  async function next(type) {
    for (let i = 0; i < 200; i++) {
      const index = messages.findIndex(message => (message.messageType || message.type) === type);
      if (index >= 0) return messages.splice(index, 1)[0];
      await delay(10);
    }
    assert.fail(`No ${type} message from server`);
  }
  return { socket, next, send: message => socket.send(JSON.stringify(message)) };
}

test('Codex is primary, both providers link by identity and offline sessions resume the correct thread', async t => {
  const { api, tmux, url, emit, dataDir } = await fixture(t);
  const { session: codex } = await api('/sessions', { name: 'Code' });
  const { session: claude } = await api('/sessions', { provider: 'claude' });
  assert.equal(codex.provider, 'codex');
  assert.equal(tmux.calls[0][3].url, url);
  assert.equal(tmux.calls[1][3].skipPermissions, false);
  await emit('same', 'SessionStart', {}, codex.id);
  await emit('same', 'SessionStart', { provider: 'claude' }, claude.id);
  await emit('same', 'UserPromptSubmit');
  await emit('same', 'SubagentStart', { agent_id: 'a', agent_type: 'Explore' });
  await emit('same', 'PreToolUse', { agent_id: 'a', tool_name: 'Bash', tool_use_id: '1' });
  await emit('same', 'PreToolUse', { tool_name: 'Read', tool_use_id: '2' });
  const { sessions } = await api('/sessions');
  assert.equal(sessions.length, 2);
  assert.equal(sessions[0].agents.length, 1);
  assert.equal(sessions[0].tools.length, 2);
  assert.equal(sessions[1].state, 'idle');
  assert.equal(sessions[1].claudeSessionId, 'same');
  await emit('same', 'SubagentStop', { agent_id: 'a' });
  const base = '/sessions/' + codex.id;
  const { session } = await api(base);
  assert.equal(session.tools.length, 1);
  assert.equal(session.state, 'working');
  assert.equal(session.agents.length, 0);
  await emit('same', 'Interrupt');
  assert.equal((await api(base)).session.state, 'idle');
  await api(base, { name: 'New name' }, { method: 'PATCH' });
  await emit('same', 'SessionEnd');
  assert.equal((await api('/sessions')).sessions.length, 2);
  assert.equal((await api('/health')).sessions, 1);
  await api(base + '/prompt', { prompt: 'no' }, { status: 409 });
  await api(base + '/restart', {});
  assert.equal(tmux.calls.at(-1)[3].resumeId, 'same');
  assert.equal((await api(base)).session.name, 'New name');
  await api(base + '/restart', {}, { status: 409 });
  const loaded = new SessionStore(dataDir);
  assert.equal(loaded.get(codex.id).providerSessionId, 'same');
  assert.equal(loaded.get(claude.id).state, 'offline');
  assert.ok(loaded.updateHealthStatus(tmux.active));
  assert.equal(loaded.get(claude.id).state, 'idle');
  await api(base, undefined, { method: 'DELETE' });
  assert.equal((await api('/sessions')).sessions.length, 1);
  await api(base, undefined, { status: 404 });
});

test('older settings load as Claude Code and corrupt files are left intact', t => {
  const dir = temporary(t);
  const file = path.join(dir, 'sessions.json');
  fs.writeFileSync(file, JSON.stringify([{ id: 'abcdef12', name: 'original', directory: dir,
    tmuxSession: 'claudegrid-12ab', claudeSessionId: 'external', lastFile: 'private', state: 'working' }]));
  const store = new SessionStore(dir);
  assert.equal(store.find('claude', 'external').state, 'offline');
  assert.equal(store.find('claude', 'external').lastFile, undefined);
  fs.writeFileSync(file, '{');
  assert.throws(() => new SessionStore(dir), /Invalid JSON/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{');
});

test('resuming a thread outside tmux never takes over its managed session', async t => {
  const { api, emit } = await fixture(t);
  const { session: { id } } = await api('/sessions', {});
  await emit('same', 'SessionStart', {}, id);
  await emit('same', 'UserPromptSubmit', {}, 'observed');
  const state = async () => (await api('/sessions')).sessions.map(row => [row.id, row.state]);
  assert.deepEqual(await state(), [[id, 'idle'], ['codex:same', 'working']]);
  await emit('same', 'SessionEnd', {}, 'observed');
  assert.deepEqual(await state(), [[id, 'idle']]);
  await emit('same', 'SessionEnd', {}, id);
  await emit('same', 'SessionStart');
  assert.deepEqual(await state(), [[id, 'offline'], ['codex:same', 'idle']]);
  await api('/sessions/' + id + '/prompt', { prompt: 'unrelated' }, { status: 409 });
  await emit('same', 'SessionEnd');
  assert.deepEqual(await state(), [[id, 'offline']]);
});

test('a child process inheriting the managed marker cannot relink or close its parent pane', async t => {
  const { api, emit } = await fixture(t);
  const { session: { id } } = await api('/sessions', {});
  await emit('parent', 'SessionStart', {}, id);
  await emit('parent', 'UserPromptSubmit', { parent_session_id: 'parent' }, id);
  await emit('child', 'SessionStart', { parent_session_id: 'parent', cwd: 'C:\\work\\helper' }, id);
  await emit('child', 'PreToolUse', { tool_name: 'Read' }, id);
  const [parent, child] = (await api('/sessions')).sessions;
  assert.equal(parent.parentId, undefined);
  assert.equal(parent.providerSessionId, 'parent');
  assert.equal(child.name, 'helper');
  assert.equal(child.parentId, id);
  assert.ok(child.observed);
  assert.equal(child.tools.length, 1);
  await emit('child', 'SessionEnd', {}, id);
  assert.deepEqual((await api('/sessions')).sessions, [parent]);
});

test('older shell-backed terminals remain readable but cannot accept pasted prompts', async t => {
  const dataDir = temporary(t);
  const tmux = fakeTmux();
  const id = 'original';
  fs.writeFileSync(path.join(dataDir, 'sessions.json'), JSON.stringify([
    { id, name: 'Legacy', tmuxSession: 'claudegrid-old', directory: dataDir }
  ]));
  tmux.active.set('claudegrid-old', null);
  tmux.output.set(id, 'bash$');
  const { api } = await fixture(t, { tmux, dataDir, healthInterval: 25 });
  const pathName = '/sessions/' + id;
  assert.equal((await api(pathName + '/output')).output, 'bash$');
  await api(pathName + '/prompt', { prompt: 'Hello' }, { status: 409 });
  await api(pathName + '/cancel', {}, { status: 409 });
  assert.deepEqual(tmux.calls, []);
});

test('ambiguous folders stay observed and manual linking cannot steal an existing link', async t => {
  const { api, emit, tmux } = await fixture(t);
  const one = (await api('/sessions', {})).session;
  const two = (await api('/sessions', {})).session;
  await emit('thread', 'SessionStart', { cwd: one.directory });
  const { sessions } = await api('/sessions');
  assert.equal(sessions.length, 3);
  const path = '/sessions/' + sessions[2].id;
  await api(path + '/output', undefined, { status: 409 });
  await api(path, undefined, { method: 'DELETE', status: 409 });
  assert.equal(tmux.calls.length, 2);
  await api('/sessions/' + one.id + '/link', { providerSessionId: 'thread' });
  await api('/sessions/' + two.id + '/link', { providerSessionId: 'thread' }, { status: 409 });
  assert.equal((await api('/sessions')).sessions.length, 2);
  await emit('thread', 'Stop', { cwd: one.directory });
  assert.equal((await api('/sessions/' + two.id)).session.providerSessionId, null);
  await emit('unmanaged', 'SessionStart', { cwd: one.directory }, 'observed');
  assert.equal((await api('/sessions/' + two.id)).session.providerSessionId, null);
  await emit('external', 'SessionStart', { cwd: one.directory });
  assert.equal((await api('/sessions/' + two.id)).session.providerSessionId, 'external');
});

test('hooks without a provider remain compatible, ephemeral and free of prompt or command content', async t => {
  const { api, url, dataDir } = await fixture(t);
  const { next, socket } = connect(url);
  assert.deepEqual((await next('init')).sessions, []);
  await api('/events', { session_id: 'old', hook_event_name: 'PostToolUse', tool_response: { exit_code: 7 },
    tool_input: { command: 'secret', file_path: 'readme.txt' }, prompt: 'private' });
  const event = await next('event');
  assert.equal(event.provider, 'claude');
  assert.equal(event.tool_use_blocked, true);
  assert.deepEqual(event.tool_input, { file_path: 'readme.txt' });
  assert.equal(event.prompt, undefined);
  assert.ok((await next('sessions')).sessions[0].observed);
  assert.deepEqual(new SessionStore(dataDir).getAll(), []);
  await api('/events', { session_id: 'old', hook_event_name: 'SessionEnd' });
  assert.deepEqual((await next('sessions')).sessions, []);
  socket.close();
});

test('REST and WebSocket use the same validation, dispatch and error recovery', async t => {
  const { api, url, tmux, emit } = await fixture(t);
  const { session } = await api('/sessions', {});
  const { next, socket, send } = connect(url);
  await next('init');
  socket.send('{');
  assert.match((await next('error')).error, /JSON/);
  send({ type: 'ping' });
  await next('pong');
  send({ type: 'send_prompt', sessionId: session.id, prompt: 'Please help' });
  await next('prompt_sent');
  assert.deepEqual(tmux.calls.at(-1), ['prompt', session.id, 'Please help']);
  send({ type: 'cancel', sessionId: session.id });
  await next('cancelled');
  assert.deepEqual(tmux.calls.at(-1), ['cancel', session.id]);
  await emit('other', 'SessionStart');
  const observed = (await api('/sessions')).sessions.find(row => row.observed);
  send({ type: 'cancel', sessionId: observed.id });
  assert.match((await next('error')).error, /read-only/);
  await api('/sessions/' + observed.id + '/cancel', {}, { status: 409 });
  for (const body of [{ provider: 'toString' }, { skipPermissions: 'false' }, { skipPermissions: true }, { directory: 43 }]) {
    await api('/sessions', body, { status: 400 });
  }
  await api('/events', '{', { status: 400 });
  await api('/sessions', 'raw bytes', { headers: { 'content-type': 'text/plain' }, status: 415 });
  await api('/sessions', { name: 'x'.repeat(1024 * 1024) }, { status: 413 });
  await api('/events', { session_id: 3, hook_event_name: 'Stop' }, { status: 400 });
  await api('/sessions/' + session.id + '/output?lines=-4', undefined, { status: 400 });
  await api('/sessions/' + session.id + '/prompt', { prompt: '    ' }, { status: 400 });
  socket.close();
});

const approval = 'Would you like to run the following command?\n\n  $ npm test\n\n› 1. Yes, proceed (y)\n  2. No (esc)';

test('permission capture recognises both terminal formats and ignores stale text', () => {
  assert.equal(parsePermission(approval).options.length, 2);
  assert.equal(parsePermission('Do you want to proceed?\n❯ 1. Yes\n2. No').options[0].label, 'Yes');
  assert.equal(parsePermission('Allow this action? [y/n]').options[1].number, 'n');
  assert.equal(parsePermission('Do you want to proceed?'), null);
  assert.equal(parsePermission(approval + '\n› next prompt'), null);
});

test('permission requests survive reconnect, reject stale choices and send the displayed Codex key once', async t => {
  const { api, emit, tmux, url } = await fixture(t, { permissionInterval: 20 });
  const { session } = await api('/sessions', {});
  const { id } = session;
  const path = '/sessions/' + id + '/permission';
  const client = connect(url);
  await client.next('init');
  await emit('abc', 'SessionStart', {}, id);
  await emit('abc', 'PermissionRequest');
  tmux.output.set(id, approval);
  const { permissionId } = await client.next('permission_prompt');
  const reconnected = connect(url);
  const [waiting] = (await reconnected.next('init')).sessions;
  assert.equal(waiting.state, 'waiting');
  assert.equal(waiting.permission.id, permissionId);
  await api(path, { response: 'Enter' }, { status: 400 });
  await api(path, { response: '1', permissionId: 'older' }, { status: 409 });
  tmux.output.set(id, approval.replace('npm test', 'npm start'));
  await api(path, { response: '1', permissionId }, { status: 409 });
  const next = await client.next('permission_prompt');
  assert.notEqual(next.permissionId, permissionId);
  reconnected.send({ type: 'permission_response', sessionId: id, response: '2', permissionId: next.permissionId });
  await reconnected.next('permission_sent');
  assert.deepEqual(tmux.calls.at(-1), ['keys', id, 'Escape']);
  await api(path, { response: '1' }, { status: 409 });
  assert.equal((await api('/sessions/' + id)).session.state, 'working');
});

test('Claude answers use numbered keys and a new identical permission request is actionable', async t => {
  const { api, emit, tmux, url } = await fixture(t, { permissionInterval: 20 });
  const provider = 'claude';
  const { session: { id } } = await api('/sessions', { provider });
  const client = connect(url);
  await client.next('init');
  const request = () => emit('thread', 'PermissionRequest', { provider }, id);
  await request();
  tmux.output.set(id, 'Do you want to make this edit?\n❯ 1. Yes\n  2. No');
  const answer = async (permissionId, response) => {
    await api('/sessions/' + id + '/permission', { response, permissionId });
    assert.deepEqual(tmux.calls.at(-1), ['keys', id, response]);
  };
  const first = await client.next('permission_prompt');
  await answer(first.permissionId, '1');
  await request();
  const next = await client.next('permission_prompt');
  assert.notEqual(next.permissionId, first.permissionId);
  await answer(next.permissionId, '2');
});

test('a late terminal acknowledgment cannot overwrite a hook or overlap another action', async t => {
  const { api, emit, tmux } = await fixture(t);
  const { session } = await api('/sessions', {});
  const path = '/sessions/' + session.id;
  let finish;
  const started = new Promise(resolve => {
    tmux.sendToTmuxSafe = () => new Promise(done => { finish = done; resolve(); });
  });
  const request = api(path + '/prompt', { prompt: 'test' });
  await started;
  await api(path + '/prompt', { prompt: 'test again' }, { status: 409 });
  await emit('thread', 'Stop', {}, session.id);
  finish();
  await request;
  assert.equal((await api(path)).session.state, 'idle');
});

test('failed launches roll back disk and memory, and stale health snapshots cannot hide new activity', async t => {
  const { api, tmux, dataDir } = await fixture(t);
  const live = (await api('/sessions', {})).session;
  tmux.createSession = async () => { throw new Error('launch failed'); };
  await api('/sessions', { name: 'fails' }, { status: 500 });
  assert.equal((await api('/sessions')).sessions.length, 1);
  const store = new SessionStore(dataDir);
  const snapshot = store.getAllManaged();
  assert.equal(snapshot.length, 1);
  store.update(live.id, { state: 'working' });
  assert.equal(store.updateHealthStatus(new Map(), snapshot), false);
  assert.equal(store.get(live.id).state, 'working');
  assert.ok(store.updateHealthStatus(new Map()));
  assert.equal(store.get(live.id).state, 'offline');
});

test('cross-origin browser requests are rejected, and server shutdown closes active WebSockets', async t => {
  const { server, url, api } = await fixture(t, { heartbeatInterval: 50 });
  const origin = 'https://example.org';
  await api('/health', undefined, { headers: { origin }, status: 403 });
  const rejected = new WebSocket(url.replace('http:', 'ws:') + '/ws', { origin });
  assert.match((await once(rejected, 'error'))[0].message, /401|403/);
  const { socket, next } = connect(url);
  await next('init');
  await once(socket, 'ping');
  const closed = once(socket, 'close');
  await new Promise(resolve => server.close(resolve));
  await closed;
});
