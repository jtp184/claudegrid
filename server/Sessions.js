const { SessionStore, check } = require('./SessionStore');
const { Observations } = require('./Observations');
const { PermissionDetector } = require('./permissionDetector');
const { createTmux, validateDirectoryPath, connection } = require('./tmux');
const { providers, validId } = require('./providers');
const { metadata } = require('../hooks/claudegrid-hook.cjs');

function sessionName(input, optional = false) {
  if (optional && (input === undefined || input === '')) return '';
  check(typeof input === 'string' && input.trim() && input.length <= 100, 'Use a session name of 1 to 100 characters');
  return input.trim();
}

class Sessions {
  constructor({ dataDir, tmux, agents, url, broadcast }) {
    this.store = new SessionStore(dataDir);
    this.tmux = tmux || createTmux();
    this.url = url;
    this.broadcast = broadcast;
    this.busy = new Set();
    this.nextRecoveryScan = 0;
    this.observations = new Observations(this, agents);
    this.permissions = new PermissionDetector(this.store, this.tmux, (sessionId, permission) => {
      this.changed();
      if (permission) broadcast({ type: 'permission_prompt', sessionId, permissionId: permission.id, options: permission.prompt });
    });
  }

  list() { return this.store.getAll(); }

  get(id) {
    check(typeof id === 'string' && id, 'Missing sessionId');
    const row = this.store.get(id);
    check(row, 'Session not found', 404);
    return row;
  }

  changed() { this.broadcast({ type: 'sessions', sessions: this.list() }); }

  ended(row) {
    this.permissions.answered.delete(row.id);
    this.broadcast({ messageType: 'event', provider: row.provider, session_id: row.providerSessionId || row.id,
      gridSessionId: row.id, hook_event_name: 'SessionEnd' });
  }

  async create({ provider = 'codex', name, directory, skipPermissions = false, continueSession = false }) {
    check(typeof provider === 'string' && Object.hasOwn(providers, provider), 'Provider must be codex or claude');
    check(typeof skipPermissions === 'boolean' && typeof continueSession === 'boolean', 'Expected boolean session options');
    check(!skipPermissions || provider === 'claude', 'Skip permissions is only available for Claude Code');
    let cwd;
    try { cwd = validateDirectoryPath(directory === '' ? undefined : directory); }
    catch (error) { check(false, error.message); }
    // Register before launch. A fast SessionStart can precede new-session's reply.
    const row = this.store.create({ name: sessionName(name, true), provider, directory: cwd });
    try {
      return await this.action(row.id, 'launch', { skipPermissions, continueSession });
    } catch (error) {
      this.store.delete(row.id);
      this.changed();
      throw error;
    }
  }

  async action(id, action, body = {}) {
    const row = this.get(id);
    const input = ['prompt', 'cancel', 'permission'].includes(action);
    if (row.observed && !['connect', 'disconnect'].includes(action)) {
      check(row[connection], 'Observed sessions are read-only until connected to tmux', 409);
      check(input, 'Only managed sessions support this action', 409);
    }
    check(!this.busy.has(id), 'Another operation is in progress', 409);
    this.busy.add(id);
    try {
      if (input) {
        check(row.state !== 'offline', 'Session is offline', 409);
        // Earlier versions launched Claude through a shell. Once Claude exits,
        // that shell can interpret a pasted prompt as a command.
        check(row.tmuxPane, 'Attach in tmux to control this older session', 409);
      }
      switch (action) {
        case 'connect':
          await this.observations.connect(row, body.paneId);
          break;
        case 'disconnect':
          this.observations.disconnect(row);
          this.permissions.answered.delete(id);
          break;
        case 'launch':
        case 'restart': {
          const restart = action === 'restart';
          check(!restart || row.state === 'offline', 'Session is already online', 409);
          const tmuxPane = await this.tmux.createSession(row.tmuxSession, row.directory, {
            id, provider: row.provider, url: this.url(), resumeId: restart ? row.providerSessionId : null,
            failedPane: row.exitStatus ? row.tmuxPane : null,
            skipPermissions: !restart && body.skipPermissions, continueSession: !restart && body.continueSession
          });
          const state = this.get(id) === row ? 'idle' : this.get(id).state;
          try { this.store.update(id, { tmuxPane, state, exitStatus: null }, true); }
          catch (error) {
            await this.tmux.killSession(row.tmuxSession, tmuxPane);
            throw error;
          }
          break;
        }
        case 'rename':
          this.store.update(id, { name: sessionName(body.name) }, true);
          break;
        case 'link':
          this.store.link(id, body.providerSessionId ?? body.claudeSessionId);
          break;
        case 'delete': {
          if (row.state !== 'offline' || row.exitStatus) await this.tmux.killSession(row.tmuxSession, row.tmuxPane);
          const live = this.get(id).state !== 'offline';
          this.store.delete(id);
          if (live) this.ended(row);
          break;
        }
        case 'prompt': {
          check(row.state !== 'waiting', 'Answer the permission request first', 409);
          check(typeof body.prompt === 'string' && body.prompt.trim(), 'Invalid prompt');
          const prompt = row.observed ? body.prompt.replaceAll('\r\n', '\n') : body.prompt;
          // Keep interrupt, EOF and other terminal control keys out of pastes.
          const invalid = row.observed ? /[\x00-\x08\x0b-\x1f\x7f]/ : /[\x00\x1b]/;
          check(!invalid.test(prompt), 'Invalid prompt');
          await this.tmux.sendToTmuxSafe(row, prompt);
          if (this.get(id) === row && row.state !== 'compacting') this.store.update(id, { state: 'working' });
          break;
        }
        case 'cancel':
          await this.tmux.sendCancel(row);
          if (this.get(id) === row) this.store.update(id, { state: 'idle', tools: [], agents: [] });
          break;
        case 'permission':
          await this.permissions.answer(row, body);
          if (this.get(id) === row) this.store.update(id, { state: 'working' });
          break;
        default: check(false, 'Unknown action');
      }
      this.changed();
      return { session: this.store.get(id) };
    } finally {
      this.busy.delete(id);
    }
  }

  async output(id, raw = '100') {
    const row = this.get(id);
    check((!row.observed || row[connection]) && (row.state !== 'offline' || row.exitStatus), 'No terminal output for this session', 409);
    check(typeof raw === 'string' && /^\d+$/.test(raw) && +raw > 0 && +raw <= 2000, 'Lines must be between 1 and 2000');
    return { output: await this.tmux.capturePane(row, Number(raw)) };
  }

  async receive(input, managedId, parentPid) {
    const provider = input.provider ?? 'claude';
    check(typeof provider === 'string' && Object.hasOwn(providers, provider), 'Unknown provider');
    check(validId(input.session_id) && providers[provider].events.includes(input.hook_event_name), 'Invalid hook event');
    const event = metadata(input, provider);
    const gridSessionId = this.store.receive(event, managedId);
    if (!gridSessionId) return;
    // A second request may display exactly the same menu as the last one.
    if (['PermissionRequest', 'SessionStart', 'SessionEnd'].includes(event.hook_event_name)) {
      this.permissions.answered.delete(gridSessionId);
    }
    this.broadcast({ messageType: 'event', ...event, gridSessionId });
    this.changed();
    if (managedId === 'observed') await this.observations.track(this.store.get(gridSessionId), parentPid, event);
  }

  async healthCheck() {
    const snapshot = this.store.getAllManaged().filter(row => !this.busy.has(row.id));
    if (!snapshot.length) return;
    // Keep the slower recovery scan when only offline records are left.
    const offline = snapshot.every(row => row.state === 'offline');
    if (offline && Date.now() < this.nextRecoveryScan) return;
    this.nextRecoveryScan = offline ? Date.now() + 5000 : 0;
    const active = await this.tmux.listSessions();
    const current = snapshot.filter(row => !this.busy.has(row.id) && this.store.get(row.id) === row);
    if (this.store.updateHealthStatus(active, current)) {
      for (const row of current) {
        if (row.state !== 'offline' && this.store.get(row.id).state === 'offline') this.ended(row);
      }
      this.changed();
    }
  }

  async detectPermissions() {
    const live = this.store.getAll().filter(row => row.tmuxPane && row.state !== 'offline' && !this.busy.has(row.id));
    // A disappearing pane is expected between health checks.
    await Promise.allSettled(live.map(row => this.permissions.poll(row)));
  }
}

module.exports = { Sessions };
