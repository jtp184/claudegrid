import { SessionGrid } from './SessionGrid.js';
import { EventLog } from './EventLog.js';
import { AudioManager } from './AudioManager.js';
import { OutputPoller, SessionAPI } from './SessionAPI.js';
import { Connection } from './Connection.js';
import { SessionList } from './SessionList.js';
import { byId as $, element, icon, providerName, hasTerminal } from './utils.js';

const narrow = matchMedia('(max-width: 760px), (max-height: 530px)');
const panels = [...document.querySelectorAll('nav [aria-controls]')];

class ClaudeGridApp {
  sessions = [];
  reviewed = new Set();
  drafts = new Map();
  api = new SessionAPI();
  audio = new AudioManager();
  eventLog = new EventLog($('log-entries'));
  list = new SessionList((...args) => this.action(...args));
  sessionGrid = new SessionGrid($('canvas'), { onBitClick: id => this.selectSession(id) });
  terminal = new OutputPoller(this.api, (output, error) => {
    const panel = $('conversation-output');
    const bottom = panel.scrollHeight - panel.clientHeight - panel.scrollTop < 24;
    const text = error || output;
    if (panel.textContent !== text) panel.textContent = text;
    if (bottom) panel.scrollTop = panel.scrollHeight;
  });

  constructor() {
    this.bindPanels();
    this.bindForms();
    this.bindSound();
    this.connection = new Connection(message => this.handleMessage(message), status => this.status(status));
    $('retry').onclick = () => this.connection.connect();
    $('status-badge').onclick = () => {
      if (this.connected) $('session-panel-toggle').click();
      else this.connection.connect();
    };
    $('clear-log').onclick = () => this.eventLog.clear();
    $('reset').onclick = () => this.sessionGrid.reset();
    $('zoom-in').onclick = () => this.sessionGrid.zoom(.8);
    $('zoom-out').onclick = () => this.sessionGrid.zoom(1.25);
    document.addEventListener('visibilitychange', () => this.updateTerminal());
    window.addEventListener('pagehide', () => {
      this.connection.reset();
      this.stopOutputPolling();
    });
    window.addEventListener('pageshow', event => { if (event.persisted) this.connection.connect(); });
  }

  get selected() { return this.sessions.find(row => row.id === this.selectedSessionId); }

  panel(id, open) {
    const panel = $(id);
    if (open && narrow.matches && id !== 'conversation-panel') {
      this.panel(id === 'event-log' ? 'session-panel' : 'event-log', false);
    }
    panel.classList.toggle('collapsed', !open);
    const toggle = panels.find(item => item.getAttribute('aria-controls') === id);
    toggle.setAttribute('aria-expanded', String(open));
    if (id === 'conversation-panel') this.updateTerminal();
  }

  bindPanels() {
    for (const button of panels) {
      const id = button.getAttribute('aria-controls');
      button.onclick = () => this.panel(id, $(id).classList.contains('collapsed'));
    }
    for (const button of document.querySelectorAll('[data-close]')) {
      button.onclick = () => {
        const dialog = button.closest('dialog');
        if (dialog) dialog.close();
        else this.panel(button.closest('.panel').id, false);
      };
    }
    const collapse = () => {
      this.panel('session-panel', false);
      this.panel('event-log', false);
    };
    narrow.onchange = () => { if (narrow.matches) collapse(); };
    $('stage').addEventListener('pointerdown', () => { if (narrow.matches) collapse(); });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) collapse();
    });
  }

  bindSound() {
    const button = $('sound-btn');
    const slider = $('volume');
    const refresh = () => {
      button.replaceChildren(icon(this.audio.mode));
      button.style.setProperty('--volume', this.audio.mode === 'off' ? '0%' : slider.value + '%');
      const label = { off: 'off', response: 'responses only', on: 'all events' }[this.audio.mode];
      $('sound-mode').textContent = 'Sound ' + label + ' · ' + slider.value + '%';
      button.title = `Sound ${label} · Click to change · Volume ${slider.value}%`;
      button.setAttribute('aria-label', button.title);
    };
    button.onclick = async () => {
      try {
        await this.audio.toggle();
        refresh();
        this.audio.play('Stop');
      } catch { this.notice('Audio is unavailable in this browser.'); }
    };
    button.onwheel = event => {
      event.preventDefault();
      slider.value = Number(slider.value) - Math.sign(event.deltaY) * 5;
      slider.oninput();
    };
    slider.oninput = () => { this.audio.volume = Number(slider.value) / 100; refresh(); };
    refresh();
  }

  bindForms() {
    const create = $('create-session-form');
    const skip = $('skip-permissions');
    for (const button of document.querySelectorAll('.new-session')) {
      button.onclick = () => {
        create.reset();
        skip.parentElement.hidden = true;
        this.openDialog('create-session-modal');
      };
    }
    create.onchange = () => {
      skip.parentElement.hidden = create.elements.provider.value !== 'claude';
      if (skip.parentElement.hidden) skip.checked = false;
    };
    create.onsubmit = event => {
      event.preventDefault();
      this.run($('create-session-confirm'), async () => {
        const { session } = await this.api.createSession({
          name: $('session-name').value.trim(), directory: $('session-directory').value.trim(),
          provider: create.elements.provider.value, skipPermissions: skip.checked,
          continueSession: $('continue-session').checked
        });
        $('create-session-modal').close();
        // REST may finish before the matching WebSocket snapshot.
        if (!this.sessions.some(row => row.id === session.id)) this.updateManagedSessions([...this.sessions, session]);
        this.selectSession(session.id);
      });
    };
    $('session-selector').onchange = event => this.selectSession(event.target.value);
    $('connect-form').onsubmit = event => {
      event.preventDefault();
      const dialog = $('connect-modal');
      const id = dialog.dataset.session;
      this.run($('connect-confirm'), async () => {
        const { session } = await this.api.connectPane(id, $('connect-pane').value);
        if (dialog.dataset.session !== id) return;
        dialog.close();
        this.updateManagedSessions(this.sessions.map(item => item.id === id && !item.tmuxPane ? session : item));
        this.selectSession(id);
      });
    };
    $('attach').onclick = () => {
      const row = this.selected;
      const target = row.observed ? `${row.tmuxSessionId}:${row.tmuxPane}` : '=' + row.tmuxSession;
      $('attach-command').textContent = `tmux attach-session -t '${target}'`;
      $('attach-guide').showModal();
    };
    $('expand').onclick = () => {
      const expanded = $('conversation-panel').classList.toggle('expanded');
      $('expand').setAttribute('aria-pressed', String(expanded));
      $('expand').title = expanded ? 'Restore terminal size' : 'Expand terminal';
    };
    $('cancel-btn').onclick = () => this.run($('cancel-btn'), () => this.api.cancelSession(this.selectedSessionId));
    $('prompt-input').oninput = () => this.drafts.set(this.selectedSessionId, $('prompt-input').value);
    $('prompt-input').onkeydown = event => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        $('prompt-bar').requestSubmit();
      }
    };
    $('prompt-bar').onsubmit = event => {
      event.preventDefault();
      const id = this.selectedSessionId;
      const text = $('prompt-input').value;
      if (!text.trim() || $('prompt-send').disabled) return;
      this.run($('prompt-send'), async () => {
        await this.api.sendPrompt(id, text);
        if (this.drafts.get(id) === text) this.drafts.delete(id);
        if (this.selectedSessionId === id) {
          if ($('prompt-input').value === text) $('prompt-input').value = '';
          this.terminal.refresh();
        }
      });
    };
    if (location.port && location.port !== '3333') {
      $('setup-command').textContent += ' --port ' + location.port;
      $('source-command').textContent += ' -- --port ' + location.port;
    }
    $('help').onclick = $('setup-guide').onclick = () => $('guide').showModal();
    for (const button of document.querySelectorAll('.command button')) {
      const command = button.previousElementSibling;
      button.onclick = async () => {
        try {
          await navigator.clipboard.writeText(command.textContent);
          button.replaceChildren(icon('check'));
          setTimeout(() => button.replaceChildren(icon('copy')), 1600);
        } catch { window.getSelection().selectAllChildren(command); }
      };
    }
    for (const dialog of document.querySelectorAll('dialog')) {
      dialog.onclose = () => this.reviewPending();
    }
  }

  openDialog(id) {
    const dialog = $(id);
    dialog.querySelector('.error').textContent = '';
    dialog.showModal();
  }

  notice(message) {
    clearTimeout(this.noticeTimer);
    $('notice').textContent = message;
    $('notice').hidden = false;
    this.noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 5500);
  }

  async run(button, task) {
    if (button.disabled) return;
    const dialog = button.closest('dialog');
    const error = dialog?.querySelector('.error');
    if (error) error.textContent = '';
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    try {
      if (!this.connected) throw new Error('Waiting for the server to reconnect.');
      await task();
    } catch (err) {
      if (error && dialog.open) error.textContent = err.message;
      else this.notice(err.message);
    } finally {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      this.updateTerminal();
    }
  }

  updateBadge(status) {
    const count = this.sessions.filter(row => row.state !== 'offline').length;
    $('session-count').textContent = count;
    const badge = $('status-badge');
    badge.classList.toggle('connected', this.connected);
    badge.title = this.connected
      ? `Connected · ${count} ${count === 1 ? 'session' : 'sessions'} · Toggle sessions`
      : status + ' · Retry connection';
    badge.setAttribute('aria-label', badge.title);
  }

  status(status) {
    this.connected = status === 'Connected';
    this.updateBadge(status);
    if (status !== 'Connecting') $('retry').hidden = this.connected;
    for (const button of document.querySelectorAll('.new-session')) button.disabled = !this.connected;
    this.updateTerminal();
  }

  handleMessage(data) {
    switch (data.messageType || data.type) {
      case 'init':
      case 'sessions':
        this.updateManagedSessions(data.sessions);
        break;
      case 'event':
        this.sessionGrid.handleEvent(data);
        this.eventLog.addEntry(data, this.sessions.find(row => row.id === data.gridSessionId));
        this.audio.play(data.tool_use_blocked ? 'PostToolUseFailure' : data.hook_event_name);
        if (this.selectedSessionId === data.gridSessionId) this.terminal.refresh();
        break;
      case 'error': this.notice(data.error); break;
    }
  }

  updateManagedSessions(rows) {
    this.sessions = rows;
    const ids = new Set(rows.map(row => row.id));
    if (!ids.has(this.selectedSessionId)) this.selectedSessionId = null;
    const dialog = $('connect-modal');
    if (dialog.open) {
      const row = rows.find(item => item.id === dialog.dataset.session);
      if (!row?.tmuxChoices?.length || row.tmuxPane) dialog.close();
      else this.updateChoices(row);
    }
    for (const id of this.drafts.keys()) {
      if (!ids.has(id)) this.drafts.delete(id);
    }
    const active = rows.filter(row => row.state !== 'offline').length;
    if (this.connected) this.updateBadge();
    $('empty-state').hidden = active > 0;
    $('new-session-btn').hidden = !active;
    $('session-panel').querySelector('.new-session').hidden = !!active;
    $('grid-tools').hidden = !active;
    if (rows.length && !this.hadSessions && !narrow.matches) this.panel('session-panel', true);
    this.hadSessions = rows.length > 0;
    this.render();
    this.reviewPending();
  }

  render() {
    this.list.render(this.sessions, this.selectedSessionId);
    this.sessionGrid.sync(this.sessions, this.selectedSessionId);
    this.updateTerminal();
  }

  selectSession(id) {
    this.selectedSessionId = id || null;
    this.render();
    if (!this.selected) return;
    if (!hasTerminal(this.selected)) {
      if (this.selected.tmuxChoices?.length) return this.openConnect(this.selected);
      this.panel('session-panel', true);
      return;
    }
    if (narrow.matches) this.panel('session-panel', false);
    this.panel('conversation-panel', true);
    if (this.selected.permission) this.showPermissionModal(id, this.selected.permission.prompt, this.selected.permission.id);
    else $('prompt-input').focus();
  }

  updateTerminal() {
    const row = this.selected;
    const readable = hasTerminal(row);
    const active = readable && row.state !== 'offline';
    const input = $('prompt-input');
    const available = active && row.tmuxPane && this.connected;
    const waiting = row?.state === 'waiting';
    const id = active ? row.id : '';
    if (input.dataset.session !== id) {
      input.dataset.session = id;
      input.value = this.drafts.get(id) || '';
    }
    input.disabled = !available || waiting;
    if (!this.connected) input.placeholder = 'Reconnecting…';
    else if (row?.exitStatus) input.placeholder = 'Agent exited. Restart from Sessions.';
    else if (!active) input.placeholder = 'Select a session';
    else if (!row.tmuxPane) input.placeholder = 'Attach in tmux to control this older session';
    else input.placeholder = waiting ? 'Waiting for permission' : `Message ${row.name}…`;
    $('attach').hidden = !active;
    $('prompt-send').disabled = input.disabled || $('prompt-send').hasAttribute('aria-busy');
    $('cancel-btn').disabled = !available || $('cancel-btn').hasAttribute('aria-busy');
    $('conversation-output').dataset.placeholder = !this.connected ? 'Waiting for connection…' :
      active ? 'Waiting for output…' : 'Select a managed session or connect a tmux pane from Sessions.';
    const visible = !$('conversation-panel').classList.contains('collapsed') && !document.hidden;
    this.terminal.select(readable ? row.id : null, !visible || !this.connected);
  }

  stopOutputPolling() { this.terminal.select(null); }

  updateChoices(row) {
    const select = $('connect-pane');
    const panes = row.tmuxChoices;
    const key = JSON.stringify(panes);
    if (select.dataset.choices === key) return;
    select.dataset.choices = key;
    const previous = select.value;
    select.replaceChildren(...panes.map(pane =>
      new Option(pane.tmuxSession + ' · ' + pane.tmuxPane.replace('.', ' · '), pane.id)));
    // A disappearing candidate must never silently select a different pane.
    if (panes.length > 1 || $('connect-modal').open) {
      select.prepend(new Option('Choose a pane', '', true, true));
      if ($('connect-modal').open && panes.some(pane => pane.id === previous)) select.value = previous;
    }
  }

  openConnect(row) {
    $('connect-modal').dataset.session = row.id;
    $('connect-session').textContent = `Choose the pane running ${providerName(row.provider)} for “${row.name}”.`;
    $('pane-help').open = false;
    delete $('connect-pane').dataset.choices;
    this.updateChoices(row);
    this.openDialog('connect-modal');
  }

  action(action, id, button) {
    const row = this.sessions.find(item => item.id === id);
    if (!row) return;
    if (action === 'select') return this.selectSession(id);
    if (action === 'connect') return this.openConnect(row);
    if (action === 'disconnect') return this.run(button, () => this.api.disconnectPane(id));
    if (action === 'review') return this.showPermissionModal(id, row.permission.prompt, row.permission.id);
    if (action === 'restart') return this.run(button, async () => {
      const { session } = await this.api.restartSession(id);
      this.updateManagedSessions(this.sessions.map(item => item.id === id && item.state === 'offline' ? session : item));
      this.selectSession(id);
    });
    const remove = action === 'delete';
    const input = $('rename-input');
    input.parentElement.hidden = input.disabled = remove;
    input.value = row.name;
    $('manage-title').textContent = remove ? 'Delete session?' : 'Rename session';
    $('manage-description').textContent = remove ? `This will close “${row.name}” and remove it from ClaudeGrid.` : '';
    const confirm = $('manage-confirm');
    confirm.textContent = remove ? 'Delete session' : 'Save name';
    confirm.classList.toggle('danger', remove);
    $('manage-session-form').onsubmit = event => {
      event.preventDefault();
      this.run(confirm, async () => {
        if (remove) await this.api.deleteSession(id);
        else await this.api.renameSession(id, input.value.trim());
        $('manage-session-modal').close();
      });
    };
    this.openDialog('manage-session-modal');
  }

  reviewPending() {
    const waiting = this.sessions.filter(row => row.permission);
    const active = new Set(waiting.map(row => row.permission.id));
    this.reviewed = new Set([...this.reviewed].filter(id => active.has(id)));
    const dialog = $('permission-modal');
    if (dialog.open && !active.has(dialog.dataset.request)) dialog.close();
    if (document.querySelector('dialog[open]')) return;
    const next = waiting.find(row => !this.reviewed.has(row.permission.id));
    if (next) this.showPermissionModal(next.id, next.permission.prompt, next.permission.id);
  }

  showPermissionModal(id, prompt, requestId) {
    const row = this.sessions.find(item => item.id === id);
    if (!row) return;
    this.reviewed.add(requestId);
    $('permission-modal').dataset.request = requestId;
    $('permission-session').textContent = `${providerName(row.provider)} · ${row.name}`;
    $('permission-text').textContent = prompt.text;
    $('permission-options').replaceChildren(...prompt.options.map(option => {
      const button = element('button', 'secondary', `${option.number}. ${option.label}`);
      button.onclick = () => this.run(button, async () => {
        await this.api.sendPermission(id, String(option.number), requestId);
        if ($('permission-modal').dataset.request === requestId) $('permission-modal').close();
      });
      return button;
    }));
    this.openDialog('permission-modal');
  }
}

window.app = new ClaudeGridApp();
