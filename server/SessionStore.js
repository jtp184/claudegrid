const { randomBytes } = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { readJson, writeJson } = require('./files');
const { providers, validId } = require('./providers');
const { target } = require('./tmux');

function check(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}

function directoryKey(dir) {
  try { return fs.realpathSync(dir); }
  catch { return path.resolve(dir); }
}

const now = () => new Date().toISOString();
const emptyActivity = () => ({ tools: [], agents: [], permission: null });
const afterCompact = Symbol('state after compaction');
const durableKeys = ['id', 'name', 'directory', 'provider', 'providerSessionId', 'tmuxSession', 'tmuxPane', 'createdAt'];
const identity = row => Object.fromEntries(durableKeys.map(key => [key, row[key]]));

function activity(session, event) {
  const { hook_event_name: hook, agent_id, tool_use_id, tool_name, notification_type } = event;
  const toolId = tool_use_id || tool_name;
  const details = { lastActivity: now() };
  if (event.tool_input?.file_path) details.lastFile = event.tool_input.file_path;
  switch (hook) {
    case 'PreCompact': {
      // /compact can look like work when sent via tmux, but has no turn-ending Stop.
      // A first hook after a restart may also catch an already running turn.
      const idle = event.trigger === 'manual' || (session.state === 'idle' && session.lastActivity);
      return { ...details, state: 'compacting', [afterCompact]: idle ? 'idle' : 'working' };
    }
    case 'PostCompact':
      return { ...details, state: session[afterCompact] };
    case 'SessionStart':
    case 'Stop':
    case 'Interrupt':
    case 'SessionEnd':
      return { ...details, ...emptyActivity(), state: hook === 'SessionEnd' ? 'offline' : 'idle' };
    case 'UserPromptSubmit':
      return { ...details, ...emptyActivity(), state: 'working' };
    case 'PermissionRequest':
      return { ...details, state: 'waiting', permission: null };
    case 'Notification':
      if (notification_type === 'permission_prompt') return { ...details, state: 'waiting' };
      if (notification_type === 'idle_prompt') return { ...details, state: 'idle', ...emptyActivity() };
      break;
    case 'SubagentStart':
    case 'SubagentStop': {
      const agents = session.agents.filter(agent => agent.id !== agent_id);
      if (agent_id && hook === 'SubagentStart') agents.push({ id: agent_id, name: event.agent_type || 'Agent' });
      return { ...details, agents, tools: session.tools.filter(tool => !agent_id || tool.agentId !== agent_id) };
    }
    case 'PreToolUse':
    case 'PostToolUse':
    case 'PostToolUseFailure': {
      const tools = session.tools.filter(tool => tool.id !== toolId);
      if (hook === 'PreToolUse' && toolId) tools.push({ id: toolId, name: tool_name, agentId: agent_id });
      return { ...details, tools, state: session.state === 'compacting' ? 'compacting' : 'working' };
    }
  }
  return details;
}

class SessionStore {
  constructor(dataDir = process.env.CLAUDEGRID_DATA_DIR ||
    path.join(process.env.CLAUDEGRID_HOME || path.join(os.homedir(), '.claudegrid'), 'data')) {
    this.file = path.join(dataDir, 'sessions.json');
    this.sessions = new Map();
    this.ended = new Set();
    const rows = readJson(this.file, []);
    check(Array.isArray(rows), `Expected a session list in ${this.file}`);
    for (const row of rows) {
      // Old installations exclusively managed Claude Code.
      const provider = row?.provider ?? 'claude';
      const providerSessionId = row?.providerSessionId ?? row?.claudeSessionId ?? null;
      check(validId(row?.id) && !this.get(row.id) && typeof provider === 'string' && Object.hasOwn(providers, provider) &&
        typeof row.name === 'string' && typeof row.directory === 'string' && typeof row.tmuxSession === 'string' &&
        (!providerSessionId || validId(providerSessionId)), `Invalid session in ${this.file}`);
      target(row);
      this.put({ ...identity(row), provider, providerSessionId, observed: false, state: 'offline', ...emptyActivity() });
    }
  }

  get(id) { return this.sessions.get(id); }
  getAll() { return [...this.sessions.values()]; }
  getAllManaged() { return this.getAll().filter(session => !session.observed); }

  // Only durable identity changes touch disk. Publish the new snapshot after
  // the atomic write succeeds. Immutable rows also identify stale async work.
  put(row, persist = false) {
    if (row.provider === 'claude') row.claudeSessionId = row.providerSessionId;
    if (row.state !== 'waiting') row.permission = null;
    if (row.state !== 'compacting') delete row[afterCompact];
    if (persist) this.save(row.id, row);
    this.sessions.set(row.id, row);
    if (row.state !== 'offline') this.ended.delete(row.id);
    return row;
  }

  save(id, replacement) {
    const rows = new Map(this.getAllManaged().map(row => [row.id, row]));
    if (replacement) rows.set(id, replacement);
    else rows.delete(id);
    writeJson(this.file, [...rows.values()].map(identity));
  }

  create({ name, directory, provider }) {
    const id = randomBytes(6).toString('hex');
    return this.put({
      id, name: name || `${providers[provider].name} ${id.slice(0, 4)}`, provider, directory,
      tmuxSession: `claudegrid-${id}`, providerSessionId: null, state: 'idle',
      createdAt: now(), lastActivity: now(), ...emptyActivity()
    }, true);
  }

  update(id, changes, persist = false) {
    const session = this.get(id);
    return session && this.put({ ...session, ...changes }, persist);
  }

  delete(id) {
    const row = this.get(id);
    if (!row) return;
    if (!row.observed) this.save(id);
    this.sessions.delete(id);
  }

  // Late tool/turn completions must not recreate a Bit after its owner exited.
  // A new SessionStart or prompt can resume the same conversation immediately.
  end(id) {
    if (this.get(id)?.observed) this.delete(id);
    this.ended.add(id);
    if (this.ended.size > 1024) this.ended.delete(this.ended.values().next().value);
  }

  find(provider, externalId) {
    return this.getAll().find(row => row.provider === provider && row.providerSessionId === externalId);
  }

  link(id, externalId) {
    const row = this.get(id);
    check(validId(externalId), 'Invalid provider session ID');
    const previous = this.find(row.provider, externalId);
    check(!previous || previous.observed || previous.id === id, 'Session ID is already linked', 409);
    const linked = this.update(id, { providerSessionId: externalId }, true);
    if (previous?.observed) this.delete(previous.id);
    return linked;
  }

  // Old hooks have no managed ID. A directory is only useful when it has
  // exactly one unlinked, live candidate for this provider.
  byDirectory({ provider, cwd, parent_session_id, agent_id }) {
    if (!cwd || parent_session_id || agent_id) return;
    const key = directoryKey(cwd);
    const matches = this.getAllManaged().filter(row => row.provider === provider && !row.providerSessionId &&
      row.state !== 'offline' && directoryKey(row.directory) === key);
    if (matches.length === 1) return matches[0];
  }

  receive(event, managedId) {
    const { provider, session_id: externalId, hook_event_name: hook, cwd, parent_session_id } = event;
    const ending = hook === 'SessionEnd';
    const needsSession = ending || hook === 'PostCompact';
    const opening = hook === 'SessionStart' || hook === 'UserPromptSubmit';
    const observedId = `${provider}:${externalId}`;
    const child = validId(parent_session_id) && parent_session_id !== externalId;
    let parentId = child ? this.find(provider, parent_session_id)?.id : undefined;
    let row = this.get(observedId);
    if (managedId && managedId !== 'observed') {
      const managed = this.get(managedId);
      // Ignore late events from a deleted session or an old thread.
      if (!managed || managed.observed || managed.provider !== provider) return;
      if (child || row?.parentId === managedId) {
        // A separate child process can inherit its parent's hook environment.
        // Its events never change the thread that owns the terminal.
        parentId ||= managedId;
      } else if (managed.providerSessionId !== externalId) {
        if (needsSession || (managed.providerSessionId && hook !== 'SessionStart')) return;
        row = this.link(managedId, externalId);
      } else row = managed;
    } else if (!managedId && !row) {
      // A thread can be resumed in a separate terminal. Its hook must never
      // revive or end the dashboard's tmux pane, even if the IDs match.
      const linked = this.find(provider, externalId);
      if (linked && linked.state !== 'offline') row = linked;
      else if (!opening && (this.ended.has(observedId) || this.ended.has(linked?.id))) return;
      if (!linked && !needsSession) {
        const candidate = this.byDirectory(event);
        if (candidate) row = this.link(candidate.id, externalId);
      }
    }
    if (!opening && this.ended.has(row?.id || observedId)) return;
    if (!row) {
      if (needsSession) return;
      row = {
        id: observedId, provider, providerSessionId: externalId, observed: true,
        name: (cwd && path.win32.basename(cwd)) || `${providers[provider].name} ${externalId.slice(0, 6)}`,
        directory: cwd || null, createdAt: now(), state: 'idle', ...emptyActivity()
      };
    }
    // PostCompact and SessionStart(source=compact) can arrive in either order.
    // Only the first completion of a live compaction should reach the grid.
    if (row.state === 'compacting') {
      // A real Stop still ends the turn if the provider abandoned compaction.
      if (hook === 'PreCompact' || (hook === 'Notification' && event.notification_type === 'idle_prompt')) return;
    } else if (hook === 'PostCompact') return;
    if (!ending || !row.observed) {
      this.put({ ...row, ...activity(row, event), parentId: parentId || row.parentId });
    }
    if (ending) this.end(row.id);
    return row.id;
  }

  updateHealthStatus(active, snapshot = this.getAllManaged()) {
    let changed = false;
    for (const row of snapshot) {
      if (this.get(row.id) !== row) continue;
      const key = row.tmuxPane ? target(row).slice(1) : row.tmuxSession;
      // SessionEnd is synchronous and can arrive while tmux still sees a
      // live pane. Only new activity or a restart should bring that Bit back.
      const online = active.get(key) === null && !this.ended.has(row.id);
      const exitStatus = active.get(key) || null;
      if (online !== (row.state !== 'offline') || exitStatus !== (row.exitStatus || null)) {
        this.update(row.id, { state: online ? 'idle' : 'offline', exitStatus, ...emptyActivity() });
        if (!online) this.end(row.id);
        changed = true;
      }
    }
    return changed;
  }
}

module.exports = { SessionStore, check };
