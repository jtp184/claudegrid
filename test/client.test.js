const test = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate } = require('node:timers/promises');

test('terminal selection invalidates requests, coalesces bursts and stops when hidden', async () => {
  const { OutputPoller } = await import('../client/js/SessionAPI.js');
  const requests = [];
  const output = [];
  const poller = new OutputPoller({
    getOutput(id, lines, signal) {
      return new Promise(resolve => requests.push({ id, signal, resolve }));
    }
  }, text => output.push(text));
  poller.select('one');
  for (let i = 0; i < 100; i++) poller.refresh(0);
  assert.equal(requests.length, 1);
  poller.select('two');
  assert.ok(requests[0].signal.aborted);
  requests[1].resolve({ output: 'new' });
  requests[0].resolve({ output: 'old' });
  await setImmediate();
  assert.equal(output.at(-1), 'new');
  assert.equal(output.includes('old'), false);
  poller.select(null);
  assert.equal(output.at(-1), '');
});

test('a stream of hook refreshes keeps the earliest deadline and pausing retains terminal output', async () => {
  const { OutputPoller } = await import('../client/js/SessionAPI.js');
  const output = [];
  const poller = new OutputPoller({ getOutput: async () => ({ output: 'ready' }) }, text => output.push(text));
  poller.select('session');
  await setImmediate();
  poller.refresh(100);
  const timer = poller.timer;
  for (let i = 0; i < 20; i++) poller.refresh(200);
  assert.equal(poller.timer, timer);
  poller.select('session', true);
  poller.refresh(0);
  assert.equal(poller.due, null);
  assert.equal(output.at(-1), 'ready');
  poller.select(null);
  assert.equal(output.at(-1), '');
});

test('rapid tool events restore from snapshots and stop clears orbiters', async () => {
  const { BitVisualizer } = await import('../client/js/BitVisualizer.js');
  const bit = new BitVisualizer('test');
  const session = { state: 'working', tools: [{ id: 'a' }, { id: 'b' }], agents: [{ id: 'child' }] };
  bit.sync(session);
  assert.equal(bit.state, 'thinking');
  assert.equal(bit.satellites.size, 3);
  bit.handleEvent({ hook_event_name: 'PostToolUse' });
  bit.sync({ ...session, tools: [{ id: 'b' }] });
  assert.equal(bit.state, 'yes');
  bit.handleEvent({ hook_event_name: 'PostToolUseFailure' });
  bit.sync({ ...session, tools: [] });
  assert.equal(bit.state, 'no');
  bit.handleEvent({ hook_event_name: 'Stop' });
  assert.equal(bit.state, 'neutral');
  assert.equal(bit.morph, 1);
  assert.equal(bit.responseTimer, null);
  assert.equal(bit.satellites.size, 0);
  bit.sync({ state: 'idle' });
  bit.sync({ state: 'working' });
  assert.equal(bit.state, 'thinking');
  bit.dispose();
});

test('turn completion preempts the tool flash, including when only the idle snapshot arrives', async t => {
  const { BitVisualizer } = await import('../client/js/BitVisualizer.js');
  for (const event of [null, { hook_event_name: 'Interrupt' },
    { hook_event_name: 'Notification', notification_type: 'idle_prompt' }]) {
    const bit = new BitVisualizer('test');
    t.after(() => bit.dispose());
    bit.sync({ state: 'working', tools: [{ id: 'tool' }] });
    bit.handleEvent({ hook_event_name: 'PostToolUse' });
    assert.equal(bit.state, 'yes');
    assert.ok(bit.responseTimer);
    if (event) bit.handleEvent(event);
    else bit.sync({ state: 'idle' });
    assert.equal(bit.state, 'neutral');
    assert.equal(bit.morph, 1);
    assert.equal(bit.responseTimer, null);
    assert.equal(bit.satellites.size, 0);
    bit.sync({ state: 'working' });
    assert.equal(bit.state, 'thinking');
  }
});

test('a compaction snapshot holds the star through tool responses and reforms only on completion', async t => {
  const { BitVisualizer } = await import('../client/js/BitVisualizer.js');
  const bit = new BitVisualizer('session');
  t.after(() => bit.dispose());
  const compacting = { state: 'compacting', agents: [{ id: 'child' }] };
  bit.sync({ state: 'working' });
  bit.handleEvent({ hook_event_name: 'PostToolUse' });
  assert.ok(bit.responseTimer);
  bit.sync(compacting);
  assert.equal(bit.state, 'no');
  assert.equal(bit.responseTimer, null);
  bit.handleEvent({ hook_event_name: 'PostToolUse' });
  assert.equal(bit.state, 'no');
  assert.equal(bit.satellites.size, 1);
  bit.handleEvent({ hook_event_name: 'PostCompact' });
  const start = bit.reformStart;
  assert.notEqual(start, null);
  bit.sync({ state: 'working' });
  bit.sync({ state: 'working' });
  assert.equal(bit.reformStart, start);
  assert.equal(bit.state, 'thinking');
  assert.equal(bit.morph, 1);
  assert.ok(!bit.shatterParticles);
  bit.handleEvent({ hook_event_name: 'SessionEnd' });
  assert.equal(bit.reformStart, null);
  assert.ok(bit.shatterParticles);
});
