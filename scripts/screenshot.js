#!/usr/bin/env node
// Capture the actual UI with isolated, synthetic data. Never read the user's
// session file, call a real agent or send events to an installed daemon.
const test = require('node:test');
const path = require('node:path');
const { browser, externalAgents, fixture, temporary } = require('./fixtures');
const { writeJson } = require('../server/files');

test('capture the grid, terminal and mobile layouts for the README', async t => {
  const dataDir = temporary(t);
  const { agents, tmux } = externalAgents();
  tmux.panes[0].tmuxPane = '@2.%2';
  const rows = ['api-gateway', 'web-client'].map((name, i) => {
    const provider = i ? 'claude' : 'codex';
    const tmuxSession = 'claudegrid-' + name;
    const tmuxPane = `@${i}.%${i}`;
    tmux.active.set(tmuxSession + ':' + tmuxPane, null);
    return { id: name, provider, name, tmuxSession, tmuxPane, directory: '/work/' + name };
  });
  writeJson(path.join(dataDir, 'sessions.json'), rows);
  tmux.output.set('api-gateway', `› Add a request limit to the public API routes

• I found the shared router. I’ll add the limiter there.

• Updated src/middleware.ts and tests/rate-limit.test.ts

• Running npm test -- rate-limit
  └ 12 tests passed`);
  tmux.output.set('web-client', `› Where is the login route defined?

• Read src/App.tsx

• The /login route renders SignIn.
  It's in src/App.tsx on line 24.`);
  const { url, emit } = await fixture(t, { tmux, agents, dataDir, healthInterval: 5000 });
  // Repaint whole tiles so the antialiasing on thin borders doesn't vary
  // depending on which controls changed in the previous frame.
  const instance = await browser(t, { chromiumArgs: ['--disable-partial-raster'] });
  const page = await instance.newPage({
    viewport: { width: 1280, height: 680 }, reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US'
  });
  // Pause before the app starts. A tool response normally lasts 850 ms,
  // so its color would otherwise depend on how fast the machine saves PNGs.
  const time = Date.UTC(2026, 0, 1, 14, 24);
  await page.clock.install({ time: time - 60000 });
  await page.clock.pauseAt(time);
  await page.goto(url);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForSelector('.status-badge.connected');
  let eventCount = 0;
  async function event(index, hook, details) {
    const row = rows[index];
    await page.clock.fastForward(3000);
    await emit('demo-' + index, hook, { provider: row.provider, cwd: row.directory, ...details },
      row.id || 'observed', row.parentPid);
    // Let the tab timestamp this event before advancing to the next one.
    await page.locator('.log-entry').nth(eventCount++).waitFor({ state: 'attached' });
  }
  async function capture(file, hover = false) {
    await page.mouse.move(0, 0);
    await page.waitForFunction(() => {
      const canvas = document.querySelector('#canvas');
      return canvas.width === canvas.clientWidth && canvas.height === canvas.clientHeight;
    });
    await page.clock.runFor(80);
    if (hover) await page.hover('#canvas');
    await page.screenshot({ path: path.resolve(__dirname, '..', file), animations: 'disabled' });
  }
  rows.push({ provider: 'codex', directory: '/work/infra-tools', parentPid: 1 });
  for (const index of rows.keys()) await event(index, 'SessionStart');
  await event(0, 'UserPromptSubmit');
  await event(1, 'UserPromptSubmit');
  await event(1, 'PreToolUse', { tool_name: 'Read', tool_input: { file_path: '/work/web-client/src/App.tsx' } });
  await event(1, 'PostToolUse', { tool_name: 'Read' });
  await event(1, 'Stop');
  await event(2, 'PermissionRequest', { tool_name: 'Bash' });
  await event(0, 'SubagentStart', { agent_id: 'abc', agent_type: 'Explore' });
  await event(0, 'PreToolUse', { tool_name: 'Read', tool_use_id: 'read-router', agent_id: 'abc' });
  await event(0, 'PreToolUse', { tool_name: 'Bash', tool_use_id: 'run' });
  await event(0, 'PostToolUse', { tool_name: 'Bash', tool_use_id: 'run' });
  await page.click('#session-panel-toggle');
  await capture('example.png');

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.click('#session-panel-toggle');
  await page.click('#log-toggle');
  await page.locator('.session-info').first().click();
  await page.clock.runFor(64);
  await page.waitForSelector('#conversation-output:has-text("12 tests passed")');
  await page.locator('#prompt-input').blur();
  await capture('docs/assets/terminal.png', true);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForSelector('#session-panel', { state: 'hidden' });
  await page.clock.runFor(64);
  await page.locator('.bit-label:has-text("web-client")').click();
  await page.clock.runFor(64);
  await page.waitForSelector('#conversation-output:has-text("SignIn")');
  await page.locator('#prompt-input').blur();
  await capture('docs/assets/mobile.png');
});
