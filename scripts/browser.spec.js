const test = require('node:test');
const assert = require('node:assert/strict');
const { browser, fixture, externalAgents } = require('./fixtures');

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
  // A landscape phone can be wider than the desktop rail breakpoint.
  await page.setViewportSize({ width: 812, height: 375 });
  await page.click('#session-panel-toggle');
  await page.locator('.session-info').first().click();
  await page.click('#prompt-send', { trial: true });
  await page.click('#conversation-panel [data-close]');
  assert.equal(await page.isVisible('#conversation-panel'), false);
});

test('phone labels leave room for neighboring Bits and the full status', async t => {
  const { page, emit } = await dashboard(t);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 360, height: 740 });
  await page.click('#conversation-toggle');
  for (const id of ['long-project-name-with-many-words', 'second', 'third']) {
    await emit(id, 'PermissionRequest', { provider: 'claude', cwd: '/work/' + id });
  }
  await page.waitForSelector('.bit-label:has-text("third") small');
  await page.waitForFunction(() => window.app.sessionGrid.frame === null);
  const boxes = await page.locator('.bit-label').evaluateAll(labels => labels.map(label => {
    const { left, right, top, bottom } = label.getBoundingClientRect();
    const state = label.querySelector('small');
    return { left, right, top, bottom, overflow: state.scrollWidth - state.clientWidth };
  }));
  assert.equal(boxes.length, 3);
  for (const [i, a] of boxes.entries()) {
    assert.equal(a.overflow, 0);
    for (const b of boxes.slice(i + 1)) {
      assert.ok(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
    }
  }
  await page.click('#status-badge');
  await page.waitForSelector('#session-panel .state-waiting');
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

test('desktop rails frame a single row and the floor follows the camera', async t => {
  const { page, emit } = await dashboard(t);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 800, height: 600 });
  for (const id of ['left', 'center', 'right']) await emit(id, 'SessionStart', { cwd: '/work/' + id });
  await page.waitForSelector('#session-panel');
  await page.click('#session-panel-toggle');
  await page.click('#log-toggle');
  await page.waitForFunction(() => window.app.sessionGrid.frame === null);
  const canvas = await page.locator('#canvas').boundingBox();
  const tools = await page.locator('#grid-tools').boundingBox();
  assert.equal((await page.textContent('#grid-tools')).trim(), '');
  assert.ok(tools.x > canvas.x + canvas.width / 2);
  const activity = await page.locator('#event-log').boundingBox();
  const terminal = await page.locator('#conversation-toggle').boundingBox();
  assert.ok(canvas.x > 0 && canvas.x + canvas.width <= activity.x);
  assert.equal(canvas.y + canvas.height, terminal.y);
  const points = await page.evaluate(() => {
    const grid = window.app.sessionGrid;
    return [...grid.sessions.values()].map(bit => grid.project(bit.position));
  });
  assert.equal(points.length, 3);
  assert.equal(new Set(points.map(point => point.y)).size, 1);
  const middle = { x: points[1].x, y: points[1].y };
  await page.locator('#canvas').hover({ position: middle });
  await page.waitForSelector('.bit-label.hover:has-text("center")');
  const floor = () => page.locator('#floor').evaluate(node => node.toDataURL());
  const original = await floor();
  await page.click('#zoom-in');
  await page.waitForFunction(() => window.app.sessionGrid.frame === null);
  assert.ok(await floor() !== original);
  await page.click('#reset');
  await page.waitForFunction(() => window.app.sessionGrid.frame === null);
  assert.ok(await floor() === original);
  // A quick Fit during a drag's inertia must stop the orbit as well.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.waitForFunction(() => window.app.sessionGrid.controls.enableDamping);
  await page.mouse.move(canvas.x + middle.x, canvas.y + middle.y);
  await page.mouse.down();
  await page.mouse.move(canvas.x + middle.x + 90, canvas.y + middle.y + 35, { steps: 4 });
  await page.mouse.up();
  await page.waitForFunction(() => Math.abs(window.app.sessionGrid.camera.position.x) > .1);
  await page.click('#reset');
  await page.waitForFunction(() => !window.app.sessionGrid.floorDirty);
  assert.ok(await floor() === original);
  await page.locator('#canvas').click({ position: middle });
  await page.waitForSelector('#session-panel .selected:has-text("center")');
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

test('Stop draws a translucent idle Bit on the first frame, even during a tool flash', async t => {
  const { url, emit } = await fixture(t);
  const page = await (await browser(t)).newPage();
  const now = Date.now();
  await page.clock.install({ time: now - 60000 });
  await page.clock.pauseAt(now);
  await emit('thread', 'UserPromptSubmit');
  await page.goto(url);
  await page.waitForSelector('.bit-label.state-working', { state: 'attached' });
  await page.clock.runFor(80);
  const opacity = async () => page.evaluate(() => {
    const grid = window.app.sessionGrid;
    const { x, y, scale } = grid.project(grid.getBit('thread').position);
    const { data } = grid.ctx.getImageData(x - scale / 3, y - scale / 3, scale * 2 / 3, scale * 2 / 3);
    let sum = 0;
    for (let i = 3; i < data.length; i += 4) sum += data[i];
    return sum * 4 / data.length;
  });
  const working = await opacity();
  await emit('thread', 'PostToolUse', { tool_name: 'Read' });
  await page.waitForFunction(() => window.app.sessionGrid.getBit('thread').state === 'yes');
  await page.clock.runFor(240);
  await emit('thread', 'Stop');
  await page.waitForSelector('.bit-label.state-idle', { state: 'attached' });
  await page.clock.runFor(32);
  const idle = await opacity();
  assert.ok(idle > 60 && idle < working * .75, `idle alpha ${idle}, working alpha ${working}`);
  await emit('thread', 'UserPromptSubmit');
  await page.waitForSelector('.bit-label.state-working', { state: 'attached' });
  await page.clock.runFor(32);
  assert.ok(await opacity() > idle * 1.3);
});

test('compaction bursts into separate facets and reforms the same live Bit once', async t => {
  const { url, emit } = await fixture(t);
  const page = await (await browser(t)).newPage();
  const now = Date.now();
  await page.clock.install({ time: now - 60000 });
  await page.clock.pauseAt(now);
  await emit('thread', 'UserPromptSubmit');
  await page.goto(url);
  const state = name => page.waitForSelector('.bit-label.state-' + name, { state: 'attached' });
  await state('working');
  await page.clock.runFor(80);
  const bit = await page.evaluateHandle(() => window.app.sessionGrid.getBit('thread'));
  // Count colored pixels and measure how much of the center is filled.
  const sample = () => bit.evaluate(bit => {
    const grid = window.app.sessionGrid;
    const { x, y, scale } = grid.project(bit.position);
    const radius = Math.floor(2 * scale);
    const { data, width } = grid.ctx.getImageData(x - radius, y - radius, 2 * radius, 2 * radius);
    let red = 0, cyan = 0, core = 0;
    for (let p = 0; p < data.length / 4; p += 3) {
      const i = p * 4;
      if (data[i + 3] < 80) continue;
      if (data[i] > data[i + 2] * 1.5) red++;
      if (data[i + 2] > data[i] * 1.5) cyan++;
      if (Math.abs(p % width - radius) < scale / 2 && Math.abs(Math.floor(p / width) - radius) < scale / 2) core++;
    }
    return { red, cyan, core, same: grid.getBit('thread') === bit };
  });
  const working = await sample();
  assert.ok(working.cyan > 1000);
  await emit('thread', 'PreCompact', { trigger: 'auto' });
  await state('compacting');
  assert.equal(await page.textContent('.session-info .state'), 'Compacting');
  await page.clock.runFor(1700);
  const star = await sample();
  assert.ok(star.red > working.cyan && star.red > star.cyan * 3);
  await emit('thread', 'PostCompact');
  await state('working');
  await page.clock.runFor(320);
  const burst = await sample();
  assert.ok(burst.same && burst.red > 100 && burst.core < star.core * .4, JSON.stringify(burst));
  await emit('thread', 'SessionStart', { source: 'compact' });
  await page.clock.runFor(900);
  const restored = await sample();
  assert.ok(restored.same && restored.cyan > working.cyan * .8 && restored.core > working.core * .8);
  assert.equal(await page.textContent('#session-count'), '1');
  assert.deepEqual(await page.locator('.log-event').allTextContents(), ['Context compacted', 'Compacting context']);
});

test('reduced motion renders a compacting snapshot and the restored idle Bit without a burst', async t => {
  const { page, emit } = await dashboard(t);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const send = (hook, extra) => emit('outside', hook, { provider: 'claude', ...extra });
  await send('SessionStart');
  await send('PreCompact', { trigger: 'manual' });
  await page.reload();
  await page.waitForSelector('.bit-label.state-compacting');
  await page.waitForFunction(() => window.app.sessionGrid.frame === null);
  const bit = await page.evaluateHandle(() => window.app.sessionGrid.getBit('outside'));
  assert.equal(await bit.evaluate(bit => bit.state), 'no');
  await send('SessionStart', { source: 'compact' });
  await page.waitForSelector('.bit-label.state-idle');
  await page.waitForFunction(() => window.app.sessionGrid.frame === null);
  assert.deepEqual(await bit.evaluate(bit => [bit.state, bit.reformStart, bit.morph]), ['neutral', null, 1]);
  assert.equal(await page.textContent('#session-count'), '1');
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

test('the compaction preview can be replayed or interrupted without overwriting the next selection', async t => {
  const { url } = await fixture(t);
  const page = await (await browser(t)).newPage({ viewport: { width: 320, height: 568 } });
  const now = Date.now();
  await page.clock.install({ time: now - 60000 });
  await page.clock.pauseAt(now);
  await page.goto(url + '/demo.html#compacting');
  await page.waitForSelector('h2:has-text("Compaction")');
  const state = () => page.locator('.bit-label').getAttribute('class');
  assert.match(await state(), /state-compacting/);
  await page.clock.runFor(1800);
  assert.match(await state(), /state-working/);
  await page.keyboard.press('6');
  assert.match(await state(), /state-compacting/);
  await page.keyboard.press('2');
  await page.clock.runFor(2000);
  assert.match(await state(), /state-idle/);
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 320);
});

test('the preview renders cyan idle and working Bits, a gold response and a red starburst', async t => {
  const { url } = await fixture(t);
  const page = await (await browser(t)).newPage({ reducedMotion: 'reduce' });
  await page.goto(url + '/demo.html');
  await page.waitForSelector('h2:has-text("Idle")');
  // Sample opaque facets, ignoring the halo and differences in antialiasing.
  async function sample(state) {
    await page.click(`[data-state=${state}]`);
    return page.locator('#canvas').evaluate(async canvas => {
      await new Promise(requestAnimationFrame);
      const { width, height } = canvas;
      const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
      let red = 0, green = 0, blue = 0, top = height, bottom = 0;
      for (let i = 0; i < data.length; i += 16) {
        if (data[i + 3] < 180) continue;
        red += data[i];
        green += data[i + 1];
        blue += data[i + 2];
        const y = Math.floor(i / (4 * width));
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
      return { red, green, blue, height: bottom - top };
    });
  }
  const idle = await sample('idle');
  const working = await sample('working');
  for (const bit of [idle, working]) {
    assert.ok(bit.blue > bit.red * 1.5 && bit.green > bit.red * 1.5);
  }
  const gold = await sample('success');
  assert.ok(gold.red > gold.blue * 1.5 && gold.green > gold.blue * 1.5);
  const star = await sample('failure');
  assert.ok(star.red > star.green * 1.5 && star.red > star.blue * 1.5);
  assert.ok(star.height > idle.height * 1.4);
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

test('choosing an external pane enables its terminal on mobile and disconnect leaves the Bit', async t => {
  const { agents, tmux, live } = externalAgents(2);
  const { page, emit } = await dashboard(t, { agents, tmux, healthInterval: 80 });
  await page.setViewportSize({ width: 360, height: 720 });
  await emit('shell', 'SessionStart', { cwd: '/src/shared' }, 'observed', 99);
  tmux.output.set('codex:shell', 'Ready for a request');
  await page.click('#session-panel-toggle');
  await page.click('.connect-btn');
  assert.equal(await page.inputValue('#connect-pane'), '');
  await page.selectOption('#connect-pane', { index: 2 });
  await page.click('#connect-confirm');
  await page.waitForSelector('#conversation-output:has-text("Ready for a request")');
  assert.equal(await page.inputValue('#session-selector'), 'codex:shell');
  await page.click('#attach');
  assert.equal(await page.textContent('#attach-command'), "tmux attach-session -t '$0:@7.%2'");
  await page.keyboard.press('Escape');
  await page.fill('#prompt-input', 'from mobile');
  await page.click('#prompt-send');
  await page.waitForFunction(() => !document.querySelector('#prompt-input').value);
  assert.deepEqual(tmux.calls.at(-1), ['prompt', 'codex:shell', 'from mobile']);
  await page.click('#session-panel-toggle');
  assert.equal(await page.locator('.pane-name').textContent(), "User's workspace · @7.%2");
  assert.equal(await page.locator('.delete-btn, .restart-btn, .rename-btn').count(), 0);
  await page.click('.disconnect-btn');
  await page.waitForSelector('.connect-btn');
  assert.ok(await page.isDisabled('#prompt-input'));
  assert.equal(await page.textContent('#conversation-output'), '');
  assert.equal(await page.textContent('#session-count'), '1');
  assert.equal(tmux.calls.length, 1);
  await page.click('.session-info');
  await page.waitForSelector('#connect-modal[open]');
  live.clear();
  await page.waitForSelector('#connect-modal', { state: 'hidden' });
  assert.equal(await page.textContent('#session-count'), '0');
});

test('a missing end hook shatters the correct Bit and shows one end event with no stale label', async t => {
  const { agents, tmux, live } = externalAgents();
  const { page, emit, api } = await dashboard(t, { agents, tmux, healthInterval: 80 });
  const { session } = await api('/sessions', { name: 'Managed' });
  await emit('external', 'SessionStart', { cwd: '/work/Observing' }, 'observed', 1);
  await page.waitForSelector('.connect-btn');
  await page.waitForFunction(() => window.app.sessionGrid.getBit('codex:external')?.placed);
  live.clear();
  await page.waitForFunction(() => !!window.app.sessionGrid.getBit('codex:external')?.shatterParticles);
  assert.equal(await page.locator('.bit-label:has-text("Observing")').count(), 0);
  assert.equal(await page.textContent('#session-count'), '1');
  await emit('external', 'SessionEnd', {}, 'observed', 1);
  assert.equal(await page.locator('.log-event:has-text("Session ended")').count(), 1);
  tmux.active.delete(session.tmuxSession + ':' + session.tmuxPane);
  await page.waitForFunction(id => !!window.app.sessionGrid.getBit(id)?.shatterParticles, session.id);
  await page.waitForSelector('.restart-btn');
  assert.equal(await page.textContent('#session-count'), '0');
  assert.equal(await page.locator('.log-event:has-text("Session ended")').count(), 2);
  await page.waitForFunction(() => window.app.sessionGrid.sessions.size === 0);
  await page.waitForSelector('#empty-state');
});

test('a disappearing tmux choice does not silently connect another agent', async t => {
  const { agents, tmux, live } = externalAgents(2);
  const { page, emit } = await dashboard(t, { agents, tmux, healthInterval: 60 });
  await emit('choice', 'SessionStart', { cwd: '/work/shared' }, 'observed', 99);
  await page.click('.connect-btn');
  await page.click('#pane-help summary');
  assert.match(await page.textContent('#pane-help code'), /window_id.*pane_id/);
  await page.selectOption('#connect-pane', { index: 1 });
  live.delete(1);
  await page.waitForFunction(() => document.querySelector('#connect-pane').options.length === 2);
  assert.equal(await page.inputValue('#connect-pane'), '');
  assert.equal(await page.evaluate(() => document.querySelector('#connect-form').checkValidity()), false);
  await page.selectOption('#connect-pane', { index: 1 });
  await page.click('#connect-confirm');
  await page.waitForSelector('.pane-name:has-text("@7.%2")');
});
