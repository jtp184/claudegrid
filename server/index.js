const http = require('node:http');
const path = require('node:path');
const express = require('express');
const { WebSocket, WebSocketServer } = require('ws');
const { Sessions } = require('./Sessions');
const { check } = require('./SessionStore');
const { localUrl } = require('../hooks/claudegrid-hook.cjs');

const clientPath = path.join(__dirname, '..', 'client');

// Both transports control a local terminal. Check Host as well as Origin so
// an unrelated page cannot open a socket to the local service.
function allowed(req) {
  const { host, origin } = req.headers;
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host) &&
    (!origin || origin === `http://${host}` || origin === `https://${host}`) &&
    req.headers['sec-fetch-site'] !== 'cross-site';
}

function failure(error) {
  const status = error.status || 500;
  let message = error.message;
  if (error.type === 'entity.parse.failed') message = 'Malformed JSON';
  if (status >= 500 && error.code) {
    console.error(error.message);
    message = 'Unable to access local session data. Check the server logs.';
  }
  return { status, message };
}

function send(ws, data) {
  if (ws.readyState !== WebSocket.OPEN) return;
  if (ws.bufferedAmount > 4 * 1024 * 1024) return ws.terminate();
  ws.send(data);
}

async function handleMessage(sessions, data) {
  const message = JSON.parse(data.toString());
  const { type, sessionId } = message || {};
  if (type === 'ping') return { type: 'pong' };
  if (type === 'get_sessions') return { type: 'sessions', sessions: sessions.list() };
  const actions = {
    send_prompt: ['prompt', 'prompt_sent'],
    cancel: ['cancel', 'cancelled'],
    permission_response: ['permission', 'permission_sent']
  };
  check(typeof type === 'string' && Object.hasOwn(actions, type), 'Unknown message type');
  const [action, reply] = actions[type];
  await sessions.action(sessionId, action, message);
  return { type: reply, sessionId };
}

function createServer(options = {}) {
  const app = express();
  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server, path: '/ws', maxPayload: 1024 * 1024,
    verifyClient: ({ req }) => allowed(req)
  });
  function broadcast(message) {
    if (!wss.clients.size) return;
    const data = JSON.stringify(message);
    for (const ws of wss.clients) send(ws, data);
  }
  const sessions = new Sessions({ ...options, broadcast, url: () => localUrl(server.address().port) });

  wss.on('connection', ws => {
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => ws.terminate());
    ws.on('message', async data => {
      try {
        send(ws, JSON.stringify(await handleMessage(sessions, data)));
      } catch (error) {
        const message = error instanceof SyntaxError ? 'Malformed JSON' : failure(error).message;
        send(ws, JSON.stringify({ type: 'error', error: message }));
      }
    });
    send(ws, JSON.stringify({ messageType: 'init', sessions: sessions.list() }));
  });

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    if (!allowed(req)) return res.status(403).json({ ok: false, error: 'Local requests only' });
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    next();
  });
  // Resolve from the installed package, including npm's hoisted layout.
  const three = path.dirname(require.resolve('three'));
  const controls = require.resolve('three/addons/controls/OrbitControls.js');
  app.get('/vendor/addons/controls/OrbitControls.js', (req, res) => res.sendFile(controls));
  for (const name of ['three.module.js', 'three.core.js']) {
    app.get('/vendor/three/' + name, (req, res) => res.sendFile(path.join(three, name)));
  }
  for (const font of ['space-grotesk', 'jetbrains-mono']) {
    const file = require.resolve(`@fontsource-variable/${font}/files/${font}-latin-wght-normal.woff2`);
    app.get(`/vendor/${font}.woff2`, (req, res) => res.sendFile(file));
  }
  app.use(express.static(clientPath));
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if ((req.headers['transfer-encoding'] || Number(req.headers['content-length']) > 0) && !req.is('application/json')) {
      return res.status(415).json({ ok: false, error: 'Expected application/json' });
    }
    next();
  }, express.json({ limit: '1mb', inflate: false }));
  app.get('/api/health', (req, res) => res.json({
    name: 'claudegrid', version: require('../package.json').version, defaultProvider: 'codex',
    pid: process.pid, service: options.service || 'foreground',
    status: 'ok', clients: wss.clients.size, sessions: sessions.list().filter(row => row.state !== 'offline').length
  }));

  function route(method, endpoint, handler) {
    app[method]('/api' + endpoint, async (req, res) => {
      const body = req.body ?? {};
      check(!Array.isArray(body), 'Expected a JSON object');
      const result = await handler(req.params.id, body, req);
      res.json({ ok: true, ...result });
    });
  }

  route('post', '/events', (_, body, req) =>
    sessions.receive(body, req.get('X-ClaudeGrid-Session'), req.get('X-ClaudeGrid-Parent-Pid')));
  route('get', '/sessions', () => ({ sessions: sessions.list() }));
  route('post', '/sessions', (_, body) => sessions.create(body));
  route('get', '/sessions/:id', id => ({ session: sessions.get(id) }));
  route('get', '/sessions/:id/output', (id, _, req) => sessions.output(id, req.query.lines));
  route('patch', '/sessions/:id', (id, body) => sessions.action(id, 'rename', body));
  route('delete', '/sessions/:id', id => sessions.action(id, 'delete'));
  for (const action of ['prompt', 'cancel', 'permission', 'restart', 'link', 'connect', 'disconnect']) {
    route('post', `/sessions/:id/${action}`, (id, body) => sessions.action(id, action, body));
  }
  app.use('/api', (req, res) => res.status(404).json({ ok: false, error: 'Unknown endpoint' }));
  app.use((error, req, res, next) => {
    const { status, message } = failure(error);
    res.status(status).json({ ok: false, error: message });
  });

  // Each server owns its timers. Never overlap slow checks or keep an
  // embedded server alive after its listening socket has closed.
  const timers = [];
  function poll(task, interval, immediate = false) {
    if (!interval) return;
    let running = false;
    let lastError;
    async function tick() {
      if (running) return;
      running = true;
      try {
        await task();
        lastError = null;
      } catch (error) {
        if (lastError !== error.message) console.warn(error.message);
        lastError = error.message;
      } finally { running = false; }
    }
    timers.push(setInterval(tick, interval).unref());
    if (immediate) tick();
  }
  server.once('listening', () => {
    const healthInterval = options.healthInterval ?? 500;
    poll(() => sessions.healthCheck(), healthInterval, true);
    poll(() => sessions.observations.check(), healthInterval);
    poll(() => sessions.detectPermissions(), options.permissionInterval ?? 1500);
    poll(() => {
      for (const ws of wss.clients) {
        if (!ws.alive) ws.terminate();
        else if (ws.readyState === WebSocket.OPEN) {
          ws.alive = false;
          ws.ping();
        }
      }
    }, options.heartbeatInterval ?? 30000);
  });

  const close = server.close.bind(server);
  server.close = callback => {
    timers.forEach(clearInterval);
    wss.close();
    for (const ws of wss.clients) ws.terminate();
    close(callback);
    server.closeIdleConnections?.();
    return server;
  };
  return server;
}

module.exports = { createServer };
