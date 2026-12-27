#!/usr/bin/env node
// Capture the actual UI with isolated, synthetic data. Never read the user's
// session file, call a real agent or send events to an installed daemon.
const test = require('node:test');
const path = require('node:path');
const { browser, fakeTmux, fixture, temporary } = require('./fixtures');
const { writeJson } = require('../server/files');

test('capture the dashboard for the README', async t => {
  const dataDir = temporary(t);
  const tmux = fakeTmux();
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
  const { url, emit } = await fixture(t, { tmux, dataDir, healthInterval: 5000 });
  const page = await (await browser(t)).newPage({
    viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', timezoneId: 'UTC'
  });
  await page.goto(url);
  await page.waitForSelector('.status-badge.connected');
  let time = Date.UTC(2026, 0, 1, 14, 24);
  async function event(index, hook, details) {
    const row = rows[index];
    await page.clock.setFixedTime(time += 3000);
    await emit('demo-' + index, hook, { provider: row.provider, cwd: row.directory, ...details }, row.id);
  }
  rows.push({ provider: 'codex', directory: '/work/infra-tools' });
  for (const index of rows.keys()) await event(index, 'SessionStart');
  await event(0, 'UserPromptSubmit');
  await event(1, 'UserPromptSubmit');
  await event(1, 'PreToolUse', { tool_name: 'Read' });
  await event(1, 'PostToolUse', { tool_name: 'Read' });
  await event(1, 'Stop');
  await event(2, 'PermissionRequest', { tool_name: 'Bash' });
  await event(0, 'SubagentStart', { agent_id: 'abc', agent_type: 'Explore' });
  await event(0, 'PreToolUse', { tool_name: 'Bash', tool_use_id: 'run' });

  await page.click('#log-toggle');
  await page.locator('.session-info').first().click();
  await page.waitForSelector('#conversation-output:has-text("12 tests passed")');
  await page.locator('#prompt-input').blur();
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.resolve(__dirname, '../example.png'), animations: 'disabled' });
});
