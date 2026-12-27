const { SessionStore, check } = require('./SessionStore');
const { PermissionDetector } = require('./permissionDetector');
const { createTmux, validateDirectoryPath } = require('./tmux');
const { providers, validId } = require('./providers');
const { metadata } = require('../hooks/claudegrid-hook.cjs');

function sessionName(input, optional = false) {
  if (optional && (input === undefined || input === '')) return '';
  check(typeof input === 'string' && input.trim() && input.length <= 100, 'Use a session name of 1 to 100 characters');
  return input.trim();
}

class Sessions {
  constructor({ dataDir, tmux, url, broadcast }) {
    this.store = new SessionStore(dataDir);
    this.tmux = tmux || createTmux();
    this.url = url;
    this.broadcast = broadcast;
    this.busy = new Set();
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
    check(!row.observed, 'Observed sessions are read-only', 409);
    check(!this.busy.has(id), 'Another operation is in progress', 409);
    this.busy.add(id);
    try {
      if (['prompt', 'cancel', 'permission'].includes(action)) {
        check(row.state !== 'offline', 'Session is offline', 409);
        // Earlier versions launched Claude through a shell. Once Claude exits,
        // that shell can interpret a pasted prompt as a command.
        check(row.tmuxPane, 'Attach in tmux to control this older session', 409);
      }
      switch (action) {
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
        case 'delete':
          if (row.state !== 'offline' || row.exitStatus) await this.tmux.killSession(row.tmuxSession, row.tmuxPane);
          this.store.delete(id);
          this.permissions.answered.delete(id);
          this.broadcast({ messageType: 'event', provider: row.provider, session_id: row.providerSessionId || id,
            gridSessionId: id, hook_event_name: 'SessionEnd' });
          break;
        case 'prompt':
          check(row.state !== 'waiting', 'Answer the permission request first', 409);
          check(typeof body.prompt === 'string' && body.prompt.trim() && !/[\x00\x1b]/.test(body.prompt), 'Invalid prompt');
          await this.tmux.sendToTmuxSafe(row, body.prompt);
          if (this.get(id) === row) this.store.update(id, { state: 'working' });
          break;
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
    check(!row.observed && (row.state !== 'offline' || row.exitStatus), 'No terminal output for this session', 409);
    check(typeof raw === 'string' && /^\d+$/.test(raw) && +raw > 0 && +raw <= 2000, 'Lines must be between 1 and 2000');
    return { output: await this.tmux.capturePane(row, Number(raw)) };
  }

  receive(input, managedId) {
    const provider = input.provider ?? 'claude';
    check(typeof provider === 'string' && Object.hasOwn(providers, provider), 'Unknown provider');
    check(validId(input.session_id) && providers[provider].events.includes(input.hook_event_name), 'Invalid hook event');
    const event = metadata(input, provider);
    const gridSessionId = this.store.receive(event, managedId);
    if (!gridSessionId) return;
    // A second request may display exactly the same menu as the last one.
    if (event.hook_event_name === 'PermissionRequest' || event.hook_event_name === 'SessionStart') {
      this.permissions.answered.delete(gridSessionId);
    }
    this.broadcast({ messageType: 'event', ...event, gridSessionId });
    this.changed();
  }

  async healthCheck() {
    const snapshot = this.store.getAllManaged().filter(row => !this.busy.has(row.id));
    if (!snapshot.length) return;
    const active = await this.tmux.listSessions();
    if (this.store.updateHealthStatus(active, snapshot.filter(row => !this.busy.has(row.id)))) this.changed();
  }

  async detectPermissions() {
    const live = this.store.getAllManaged().filter(row => row.tmuxPane && row.state !== 'offline' && !this.busy.has(row.id));
    // A disappearing pane is expected between health checks.
    await Promise.allSettled(live.map(row => this.permissions.poll(row)));
  }
}

module.exports = { Sessions };
