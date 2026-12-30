const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { WebSocket } = require('ws');
const { fixture, temporary } = require('../scripts/fixtures');
const { findProgram } = require('../server/tmux');

const available = process.platform === 'linux' && process.getuid() !== 0 &&
  ['nginx', 'envsubst', 'openssl', 'bash', 'awk'].every(name => findProgram(name));

test('the Wi-Fi proxy authenticates HTTP and WebSockets and keeps hooks local',
  { skip: !available, timeout: 10000 }, async t => {
    const { server } = await fixture(t);
    const { port } = server.address();
    const cwd = temporary(t);
    const source = path.join(__dirname, '../systemd/wlan');
    fs.copyFileSync(path.join(source, 'nginx.conf.in'), path.join(cwd, 'nginx.conf.in'));
    // Supply a second loopback address. Never bind a test server to actual Wi-Fi.
    fs.writeFileSync(path.join(cwd, 'ip'), '#!/bin/sh\necho "3: wlan0 inet 127.0.0.2/24"\n', { mode: 0o700 });
    const openssl = (...args) => execFileSync('openssl', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    openssl('req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1',
      '-subj', '/CN=grid.local', '-addext', 'subjectAltName=DNS:grid.local', '-keyout', 'key.pem', '-out', 'cert.pem');
    fs.writeFileSync(path.join(cwd, 'htpasswd'), 'test:' + openssl('passwd', '-6', 'example'));
    const proxy = spawn('bash', [path.join(source, 'serve.sh')], {
      cwd, detached: true, env: {
        ...process.env, PATH: cwd + ':' + process.env.PATH, WLAN_INTERFACE: 'wlan0',
        WLAN_HOST: 'grid.local', WLAN_NETWORKS: '127.0.0.0/24', CLAUDEGRID_PORT: String(port)
      }
    });
    const closed = once(proxy, 'close');
    t.after(async () => {
      try { process.kill(-proxy.pid, 'SIGTERM'); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
      await closed;
    });
    const host = 'grid.local:' + port;
    const origin = 'https://' + host;
    const authorization = 'Basic ' + Buffer.from('test:example').toString('base64');
    const tls = { ca: fs.readFileSync(path.join(cwd, 'cert.pem')), servername: 'grid.local' };
    async function get(endpoint, headers, localAddress, transport = https) {
      const request = transport.get({ ...tls, hostname: '127.0.0.2', port, path: endpoint, localAddress,
        headers: { host, ...headers }, agent: false });
      const [response] = await once(request, 'response');
      response.resume();
      return response;
    }
    const status = async (...args) => (await get(...args)).statusCode;
    for (let i = 0; ; i++) {
      try {
        const denied = await get('/');
        assert.equal(denied.statusCode, 401);
        assert.equal(denied.headers['set-cookie'], undefined);
        break;
      }
      catch (error) {
        if (error.code !== 'ECONNREFUSED' || i === 50) throw error;
        await delay(30);
      }
    }
    const redirect = await get('/', {}, undefined, http);
    assert.equal(redirect.statusCode, 308);
    assert.equal(redirect.headers.location, origin + '/');
    assert.equal(redirect.headers['set-cookie'], undefined);
    const dashboard = await get('/', { authorization });
    assert.equal(dashboard.statusCode, 200);
    const [session] = dashboard.headers['set-cookie'];
    assert.match(session, /^claudegrid_ws=[a-f0-9]{64}; Path=\/ws; Secure; HttpOnly; SameSite=Strict$/);
    const cookie = session.split(';')[0];
    assert.equal(await status('/api/health', { authorization, origin }), 200);
    assert.equal(await status('/api/sessions'), 401);
    assert.equal(await status('/api/sessions', { cookie }), 401);
    assert.equal(await status('/api/events', { authorization }), 403);
    assert.equal(await status('/', { authorization, host: 'localhost:' + port }), 403);
    assert.equal(await status('/', { authorization, origin: 'https://grid.local:123' }), 403);
    assert.equal(await status('/', { authorization, 'sec-fetch-site': 'cross-site' }), 403);
    const link = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document', 'sec-fetch-user': '?1' };
    assert.equal(await status('/', link), 401);
    assert.equal(await status('/', { ...link, authorization }), 200);
    assert.equal(await status('/api/sessions', { ...link, authorization }), 403);
    assert.equal(await status('/', { authorization }, '127.0.1.1'), 403);
    const connect = headers => new WebSocket('wss://127.0.0.2:' + port + '/ws', {
      ...tls, headers: { host, origin, ...headers }
    });
    assert.match((await once(connect(), 'error'))[0].message, /401/);
    assert.match((await once(connect({ cookie: 'claudegrid_ws=invalid' }), 'error'))[0].message, /401/);
    assert.match((await once(connect({ cookie, origin: '' }), 'error'))[0].message, /401/);
    assert.match((await once(connect({ cookie, origin: 'https://other.local' }), 'error'))[0].message, /403/);
    assert.match((await once(connect({ authorization, origin: 'https://other.local' }), 'error'))[0].message, /403/);
    for (const credentials of [{ authorization }, { cookie }]) {
      const socket = connect(credentials);
      t.after(() => socket.terminate());
      assert.equal(JSON.parse((await once(socket, 'message'))[0]).messageType, 'init');
    }
  });
