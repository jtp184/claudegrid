const test = require('node:test');
const assert = require('node:assert/strict');
const { browser, fixture } = require('./fixtures');

async function dashboard(t, options) {
  const server = await fixture(t, options);
  const page = await (await browser(t)).newPage({ viewport: { width: 1360, height: 820 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', req => { if (!req.url().startsWith(server.url)) errors.push(req.url()); });
  t.after(() => assert.deepEqual(errors, []));
  await page.goto(server.url);
  await page.waitForSelector('.status-badge.connected');
  return { page, ...server };
}

test('desktop controls and provider selection round-trip through the server with no CDN requests', async t => {
  const { page, api, tmux, emit } = await dashboard(t);
  await page.click('#empty-state .primary');
  assert.ok(await page.isChecked('input[value="codex"]'));
  assert.ok(await page.isHidden('#skip-permissions'));
  await page.fill('#session-directory', '/does-not-exist/claudegrid-tests');
  await page.click('#create-session-confirm');
  await page.waitForSelector('#create-session-modal .error:not(:empty)');
  await page.fill('#session-directory', '');
  await page.fill('#session-name', 'Grid review');
  await page.click('#create-session-confirm');
  await page.waitForSelector('#prompt-input:enabled');
  const { sessions: [row] } = await api('/sessions');
  assert.equal(row.name, 'Grid review');
  assert.equal(row.provider, 'codex');
  await page.click('#attach');
  assert.equal(await page.textContent('#attach-command'), `tmux attach-session -t '=${row.tmuxSession}'`);
  await page.keyboard.press('Escape');
  const normal = await page.locator('#conversation-output').boundingBox();
  await page.click('#expand');
  assert.ok((await page.locator('#conversation-output').boundingBox()).height > normal.height);
  await page.click('#expand');
  await page.fill('#prompt-input', 'two lines\nsecond line');
  await page.press('#prompt-input', 'Enter');
  await page.waitForFunction(() => !document.querySelector('#prompt-input').value);
  assert.deepEqual(tmux.calls.at(-1), ['prompt', row.id, 'two lines\nsecond line']);
  await page.click('#cancel-btn');
  await page.waitForSelector('#cancel-btn:enabled');
  assert.deepEqual(tmux.calls.at(-1), ['cancel', row.id]);

  await page.click('#new-session-btn');
  await page.click('input[value=claude]');
  assert.ok(await page.isVisible('#skip-permissions'));
  assert.equal(await page.isChecked('#skip-permissions'), false);
  await page.fill('#session-name', 'Server');
  await page.click('#create-session-confirm');
  await page.waitForSelector('#create-session-modal', { state: 'hidden' });
  assert.equal(tmux.calls.at(-1)[3].provider, 'claude');
  await page.fill('#prompt-input', 'keep this draft');
  await page.locator('.session-info').first().click();
  assert.equal(await page.inputValue('#prompt-input'), '');
  await page.locator('.session-info').last().click();
  assert.equal(await page.inputValue('#prompt-input'), 'keep this draft');

  await page.locator('.rename-btn').first().click();
  await page.fill('#rename-input', 'Renamed');
  await page.click('#manage-confirm');
  await page.waitForSelector('.bit-label:has-text("Renamed")');
  await emit('thread', 'SessionStart', {}, row.id);
  await emit('thread', 'PreToolUse', { tool_name: '<img src=x onerror=alert()>', tool_use_id: 'hello' });
  await page.click('#log-toggle');
  await page.waitForSelector('.log-details:has-text("<img")');
  assert.equal(await page.locator('#log-entries img').count(), 0);
  await page.click('#clear-log');
  assert.equal(await page.locator('.log-entry').count(), 0);
  await emit('thread', 'SessionEnd');
  await page.click('.restart-btn');
  await page.waitForSelector('.restart-btn', { state: 'hidden' });
  assert.equal(tmux.calls.at(-1)[3].resumeId, 'thread');
  await page.locator('.delete-btn').first().click();
  await page.click('#manage-confirm');
  await page.waitForFunction(() => document.querySelector('#session-count').textContent === '1');
  assert.equal((await api('/sessions')).sessions.length, 1);
  await page.click('#sound-btn');
  await page.waitForSelector('#sound-btn[title*="responses only"]');
});

test('mobile drawers, terminal and dialogs remain usable at narrow widths', async t => {
  const { page, api } = await dashboard(t);
  await page.setViewportSize({ width: 360, height: 700 });
  await page.click('#setup-guide');
  assert.match(await page.textContent('#setup-command'), /--port/);
  assert.match(await page.textContent('#source-command'), / -- --port/);
  await page.keyboard.press('Escape');
  await page.click('#empty-state .primary');
  await page.click('#create-session-confirm');
  await page.waitForSelector('#prompt-input:enabled');
  for (let i = 0; i < 4; i++) await api('/sessions', { name: 'extra-' + i });
  await page.click('#session-panel-toggle');
  await page.locator('.session-info').last().click();
  assert.equal(await page.isVisible('#session-panel'), false);
  assert.ok(await page.isVisible('#conversation-panel'));
  await page.click('#session-panel-toggle');
  await page.locator('.rename-btn').last().click();
  assert.ok(await page.isVisible('#rename-input'));
  await page.keyboard.press('Escape');
  await page.click('#log-toggle');
  assert.equal(await page.isVisible('#session-panel'), false);
  assert.ok(await page.isVisible('#event-log'));
  await page.click('#log-toggle');
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 360);
});

test('compact layouts keep actions and crowded grids reachable and pause reduced-motion renders', async t => {
  const { page, emit } = await dashboard(t);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 320, height: 568 });
  await page.click('#conversation-toggle');
  await page.click('#setup-guide');
  await page.keyboard.press('Escape');
  for (let i = 0; i < 12; i++) await emit('test-' + i, 'SessionStart');
  await page.waitForSelector('.dense .bit-label', { state: 'attached' });
  await page.waitForFunction(() => window.app.sessionGrid.frame === null);
  const positions = await page.evaluate(() => {
    const grid = window.app.sessionGrid;
    return [...grid.sessions.values()].map(bit => grid.project(bit.position));
  });
  assert.equal(positions.length, 12);
  assert.ok(new Set(positions.map(point => point.y)).size > 1);
  assert.ok(positions.every(p => p.x > 0 && p.x < 320 && p.y > 0 && p.y < 170));
  await page.setViewportSize({ width: 667, height: 375 });
  await page.click('#session-panel-toggle');
  await page.locator('.session-info').last().click();
  assert.ok(await page.isVisible('.session-item.selected'));
});

test('shattered sessions can immediately return, and reconnect reconciles stale state without reloading', async t => {
  const { page, server, url, emit } = await dashboard(t);
  await emit('old', 'SessionStart');
  await emit('old', 'SessionEnd');
  await emit('old', 'UserPromptSubmit');
  await page.waitForSelector('.state-working.bit-label');
  await page.waitForTimeout(1400);
  assert.equal(await page.evaluate(() => window.app.sessionGrid.sessions.size), 1);
  await new Promise(resolve => server.close(resolve));
  await page.waitForSelector('#retry');
  await page.click('#retry');
  const replacement = await fixture(t, { port: Number(new URL(url).port) });
  await replacement.emit('fresh', 'PermissionRequest');
  await page.waitForSelector('.status-badge.connected');
  await page.waitForSelector('.state-waiting.bit-label');
  assert.equal(await page.locator('.state-working.bit-label').count(), 0);
  assert.equal(await page.locator('.bit-label').count(), 1);
});

test('nested agent sessions orbit the active root and survive a parent closing', async t => {
  const { page, emit } = await dashboard(t);
  await emit('root', 'SessionStart');
  await emit('child', 'SessionStart', { parent_session_id: 'root' });
  await emit('helper', 'SessionStart', { parent_session_id: 'child' });
  await page.waitForFunction(() => window.app.sessionGrid.getBit('root')?.satellites.size === 2);
  assert.equal(await page.locator('.bit-label').count(), 1);
  await emit('root', 'SessionEnd');
  await page.waitForFunction(() => window.app.sessionGrid.getBit('child')?.satellites.size === 1);
  assert.equal(await page.locator('.bit-label').count(), 1);
});

test('automatic reconnection restores a managed terminal and retains the unsent draft', async t => {
  const { page, api, url, server, dataDir, tmux } = await dashboard(t);
  const { session } = await api('/sessions', { name: 'Draft test' });
  tmux.output.set(session.id, 'First output');
  await page.click('.session-info');
  await page.waitForSelector('#conversation-output:has-text("First output")');
  await page.fill('#prompt-input', 'unsent draft');
  await new Promise(resolve => server.close(resolve));
  await page.waitForSelector('#retry');
  assert.ok(await page.isDisabled('#prompt-send'));
  assert.equal(await page.textContent('#conversation-output'), 'First output');
  tmux.output.set(session.id, 'New output');
  await fixture(t, { port: Number(new URL(url).port), dataDir, tmux, healthInterval: 100 });
  await page.waitForSelector('#conversation-output:has-text("New output")', { timeout: 10000 });
  assert.equal(await page.inputValue('#prompt-input'), 'unsent draft');
  assert.ok(await page.isEnabled('#prompt-send'));
  assert.equal(tmux.calls.filter(([action]) => action === 'prompt').length, 0);
});

test('two approvals are queued and a dismissed request can be reopened from the list', async t => {
  const { page, tmux, api } = await dashboard(t, { permissionInterval: 100 });
  const first = (await api('/sessions', { name: 'First' })).session;
  const second = (await api('/sessions', { name: 'Second' })).session;
  tmux.output.set(first.id, 'Do you want to proceed?\n1. Yes\n2. No');
  await page.waitForSelector('#permission-modal[open]');
  assert.ok(await page.isVisible('#permission-modal [data-close]:focus'));
  tmux.output.set(second.id, 'Allow this action? [y/n]');
  await page.click('#permission-modal [data-close]');
  await page.waitForSelector('#permission-session:has-text("Second")');
  await page.click('#permission-options button:has-text("No")');
  await page.waitForSelector('#permission-modal', { state: 'hidden' });
  assert.deepEqual(tmux.calls.at(-1), ['keys', second.id, 'n']);
  await page.click('.review-btn');
  await page.click('#permission-options button:has-text("Yes")');
  await page.waitForSelector('#permission-modal', { state: 'hidden' });
  assert.deepEqual(tmux.calls.at(-1), ['keys', first.id, '1']);
});

test('the state preview uses the same renderer without opening an agent connection', async t => {
  const { url } = await fixture(t);
  const page = await (await browser(t)).newPage({ reducedMotion: 'reduce' });
  const traffic = [];
  page.on('websocket', socket => traffic.push(socket.url()));
  page.on('request', req => { if (req.url().includes('/api/')) traffic.push(req.url()); });
  await page.goto(url + '/demo.html');
  await page.waitForSelector('h2:has-text("Idle")');
  await page.keyboard.press('4');
  assert.equal(await page.textContent('h2'), 'Working');
  await page.click('[data-state=failure]');
  assert.equal(await page.textContent('h2'), 'Tool failed');
  assert.deepEqual(traffic, []);
});

test('an incomplete install shows a recovery message when a module cannot be loaded', async t => {
  const { url } = await fixture(t);
  const page = await (await browser(t)).newPage();
  await page.route('**/vendor/three/three.module.js', route => route.abort());
  await page.goto(url);
  await page.waitForSelector('#boot-error');
  assert.match(await page.textContent('#boot-error'), /Restart ClaudeGrid/);
});

test('a failed launch leaves a readable terminal but no writable prompt until restart', async t => {
  const { page, tmux, api } = await dashboard(t, { healthInterval: 75 });
  const { session } = await api('/sessions', { name: 'retry' });
  tmux.output.set(session.id, 'Connection refused');
  tmux.active.set(session.tmuxSession + ':' + session.tmuxPane, '1');
  await page.click('.session-info:has-text("Exit 1")');
  await page.waitForSelector('#conversation-output:has-text("Connection refused")');
  assert.ok(await page.isDisabled('#prompt-input'));
  await page.click('.restart-btn');
  await page.waitForSelector('#prompt-input:enabled');
  assert.equal(tmux.calls.at(-1)[3].failedPane, session.tmuxPane);
});
