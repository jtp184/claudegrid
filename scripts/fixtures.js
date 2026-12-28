const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "claudegrid test's "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function environment(root) {
  return {
    ...process.env, HOME: root, USERPROFILE: root, CODEX_HOME: path.join(root, '.codex'),
    CLAUDE_CONFIG_DIR: path.join(root, '.claude'), CLAUDEGRID_HOME: path.join(root, '.claudegrid'),
    CLAUDEGRID_DATA_DIR: path.join(root, 'data'), CLAUDEGRID_URL: '', CLAUDEGRID_PORT: '',
    CLAUDEGRID_SESSION_ID: ''
  };
}

function cli(env, ...args) {
  const result = spawnSync(process.execPath, [require.resolve('../bin/claudegrid'), ...args],
    { env, encoding: 'utf8', timeout: 5000 });
  if (result.error) throw result.error;
  return result;
}

function fakeTmux() {
  const calls = [];
  const active = new Map();
  const output = new Map();
  const panes = [];
  return {
    calls, active, output, panes,
    async listAgentPanes() { return panes.slice(); },
    async listSessions() { return new Map(active); },
    async createSession(name, dir, options) {
      calls.push(['launch', name, dir, options]);
      active.set(name, null);
      const pane = `@${calls.length}.%${calls.length}`;
      active.set(name + ':' + pane, null);
      return pane;
    },
    async killSession(name) {
      calls.push(['kill', name]);
      for (const key of active.keys()) if (key.split(':')[0] === name) active.delete(key);
    },
    async capturePane(row) { return output.get(row.id) || ''; },
    async sendToTmuxSafe(row, text) { calls.push(['prompt', row.id, text]); },
    async sendCancel(row) { calls.push(['cancel', row.id]); },
    async sendKeys(row, ...keys) { calls.push(['keys', row.id, ...keys]); }
  };
}

function externalAgents(count = 1, provider = 'codex') {
  const tmux = fakeTmux();
  const live = new Map();
  for (let i = 1; i <= count; i++) {
    const tty = '/dev/pts/' + i;
    live.set(i, { pid: i, started: 'first', name: provider, foreground: true, tty });
    tmux.panes.push({ server: '92', panePid: String(50 + i), tty, provider, tmuxSessionId: '$0',
      tmuxSession: "User's workspace", tmuxPane: `@7.%${i}` });
  }
  const agents = {
    async hookAgents(parent) { return live.has(parent) ? [live.get(parent)] : [...live.values()]; },
    async processes() { return new Map(live); }
  };
  return { agents, live, tmux };
}

async function fixture(t, options = {}) {
  const { createServer } = require('../server');
  const { once } = require('node:events');
  const dataDir = options.dataDir || temporary(t);
  const tmux = options.tmux || fakeTmux();
  const server = createServer({ dataDir, tmux, healthInterval: 0, permissionInterval: 0, ...options });
  server.listen(options.port || 0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.listening && new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port;
  async function api(path, body, { status = 200, method = body ? 'POST' : 'GET', headers = {} } = {}) {
    const response = await fetch(url + '/api' + path, {
      method, headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body)
    });
    const result = await response.json();
    require('node:assert/strict').equal(response.status, status, JSON.stringify(result));
    return result;
  }
  function emit(session_id, hook_event_name, extra = {}, id, parentPid) {
    const headers = {};
    if (id) headers['x-claudegrid-session'] = id;
    if (parentPid) headers['x-claudegrid-parent-pid'] = String(parentPid);
    return api('/events', { provider: 'codex', session_id, hook_event_name, ...extra },
      { headers });
  }
  return { url, server, dataDir, tmux, api, emit };
}

async function browser(t, { chromiumArgs } = {}) {
  const name = process.env.CLAUDEGRID_BROWSER || 'chromium';
  if (!['chromium', 'firefox', 'webkit'].includes(name)) throw new Error('Expected chromium, firefox or webkit');
  const engine = require('playwright')[name];
  const options = {};
  if (name === 'chromium') {
    options.args = chromiumArgs;
    options.executablePath = process.env.CHROMIUM_PATH ||
      (!fs.existsSync(engine.executablePath()) && fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
  }
  const instance = await engine.launch(options);
  t.after(() => instance.close());
  return instance;
}

module.exports = { temporary, environment, cli, fixture, fakeTmux, externalAgents, browser };
