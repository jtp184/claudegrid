const { randomUUID } = require('node:crypto');
const { check } = require('./SessionStore');
const { connection } = require('./tmux');
const { sameProcess } = require('./agents');

const watch = Symbol('agent processes');

function choices(panes) {
  if (panes.length) return panes.map(({ id, tmuxSession, tmuxPane }) => ({ id, tmuxSession, tmuxPane }));
}

function detached() {
  return { [connection]: undefined, tmuxSession: undefined, tmuxSessionId: undefined, tmuxPane: undefined, permission: null };
}

function samePane(a, b) {
  return a.server === b.server && a.panePid === b.panePid && a.tty === b.tty && a.provider === b.provider &&
    a.tmuxSessionId === b.tmuxSessionId && a.tmuxPane === b.tmuxPane;
}

function reserved(row, pane) {
  // A new tmux server reuses window and pane numbers. Offline records
  // belonging to an unrelated session must not hide the new server's panes.
  if (row.observed) return row[connection]?.server === pane.server && row.tmuxPane === pane.tmuxPane;
  if (!row.tmuxPane) return row.tmuxSession === pane.tmuxSession;
  return row.tmuxPane === pane.tmuxPane && (row.state !== 'offline' || row.tmuxSession === pane.tmuxSession);
}

class Observations {
  constructor(sessions, agents = require('./agents')) {
    this.sessions = sessions;
    this.store = sessions.store;
    this.tmux = sessions.tmux;
    this.agents = agents;
    this.sequence = 0;
  }

  async locate(agents, child) {
    const panes = [];
    if (agents.some(agent => agent.tty) && this.tmux.listAgentPanes) {
      const available = await this.tmux.listAgentPanes().catch(() => []);
      const managed = this.store.getAllManaged();
      for (const pane of available) {
        const agent = agents.find(agent => agent.foreground && pane.tty === agent.tty && pane.provider === agent.name);
        if (!agent) continue;
        if (managed.some(row => reserved(row, pane))) agents = agents.filter(item => item !== agent);
        else if (!child) panes.push({ ...pane, id: randomUUID(), agent });
      }
    }
    return { agents, panes, child };
  }

  // A switched thread (for example /new) can stay loaded in Codex. Once
  // the same foreground client has a new root, retire its previous Bit.
  retirePrevious(agent) {
    const roots = this.store.getAll().filter(row => {
      const owner = row[watch];
      return owner?.agents?.length === 1 && !owner.child && sameProcess(agent, owner.agents[0]);
    });
    // Process lookups can finish out of order. Keep the newest hook.
    roots.sort((a, b) => b[watch].sequence - a[watch].sequence);
    for (const previous of roots.slice(1)) {
      this.store.end(previous.id);
      this.sessions.ended(previous);
    }
    return roots.length > 1;
  }

  async track(row, parentPid, event) {
    if (!row?.observed || !/^[1-9]\d{0,9}$/.test(parentPid)) return;
    const starting = event.hook_event_name === 'SessionStart';
    if (row[watch] && !starting) return;

    // Keep a token through intervening hook events, but never through an
    // end/restart. Wait for ps before replying so the hook's shell still exists.
    const token = { sequence: ++this.sequence };
    this.store.update(row.id, { [watch]: token });
    const agents = await this.agents.hookAgents(+parentPid, row.provider, row.directory).catch(() => []);
    const child = row.parentId || (event.parent_session_id && event.parent_session_id !== event.session_id);
    const owner = await this.locate(agents, child);
    owner.sequence = token.sequence;
    const current = this.store.get(row.id);
    if (current?.[watch] !== token) return;
    const attached = current[connection];
    const keep = attached && owner.panes.find(pane => samePane(attached, pane) && sameProcess(attached.agent, pane.agent));
    if (keep) {
      owner.agents = [keep.agent];
      owner.panes = [keep];
    }
    const [agent] = owner.agents;
    this.store.update(row.id, {
      [watch]: agent ? owner : undefined,
      tmuxChoices: choices(owner.panes),
      ...(attached && !keep ? detached() : {})
    });
    const replaced = starting && !child && owner.agents.length === 1 && agent.tty && agent.foreground &&
      this.retirePrevious(agent);
    if (replaced || owner.panes.length || row.tmuxChoices) this.sessions.changed();
  }

  async connect(row, paneId) {
    const pane = row[watch]?.panes?.find(item => item.id === paneId);
    check(row.observed && !row[connection] && pane, 'Choose an available tmux pane', 409);
    const { agent, tmuxSession, tmuxSessionId, tmuxPane } = pane;
    const [table, available] = await Promise.all([this.agents.processes([agent.pid]), this.tmux.listAgentPanes()]);
    const live = table.get(agent.pid);
    // A prompt or tool hook changes the row while these queries are in flight.
    // Only a change to the proposed connection should invalidate the choice.
    check(this.store.get(row.id)?.[watch] === row[watch] && sameProcess(agent, live) && live.foreground &&
      available.some(item => samePane(pane, item)), 'The tmux pane changed. Check the terminal.', 409);
    check(!this.store.getAll().some(other => reserved(other, pane)), 'That pane is already connected', 409);
    const binding = { ...pane, current: () => this.store.get(row.id)?.[connection] === binding };
    // Choosing a pane also resolves which client to watch after disconnect.
    this.store.update(row.id, { [watch]: { ...row[watch], agents: [agent], panes: [pane] }, tmuxChoices: choices([pane]),
      [connection]: binding, tmuxSession, tmuxSessionId, tmuxPane });
  }

  disconnect(row) {
    check(row[connection], 'No connected tmux pane', 409);
    this.store.update(row.id, detached());
  }

  async check() {
    const rows = this.store.getAll().filter(row => row[watch]?.agents);
    if (!rows.length) return;
    const table = await this.agents.processes(rows.flatMap(row => row[watch].agents.map(agent => agent.pid)));
    let changed = false;
    for (const row of rows) {
      if (this.store.get(row.id) !== row) continue;
      const owner = row[watch];
      const agents = owner.agents.filter(agent => sameProcess(agent, table.get(agent.pid)));
      if (!agents.length) {
        this.store.end(row.id);
        this.sessions.ended(row);
        changed = true;
      } else {
        const panes = owner.panes.filter(pane => agents.includes(pane.agent));
        const available = panes.filter(pane => table.get(pane.agent.pid).foreground);
        if (agents.length === owner.agents.length && available.length === (row.tmuxChoices?.length || 0) &&
            available.every((pane, i) => pane.id === row.tmuxChoices[i].id)) continue;
        const revoke = row[connection] && !available.length;
        this.store.update(row.id, { [watch]: { ...owner, agents, panes }, tmuxChoices: choices(available),
          ...(revoke ? detached() : {}) });
        if (revoke) this.sessions.permissions.answered.delete(row.id);
        changed = true;
      }
    }
    if (changed) this.sessions.changed();
  }
}

module.exports = { Observations };
