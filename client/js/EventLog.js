import { element, icon, providerName } from './utils.js';

const events = {
  SessionStart: ['Session started', 'power', 'idle'],
  SessionEnd: ['Session ended', 'power', 'offline'],
  UserPromptSubmit: ['Prompt sent', 'send', 'working'],
  PreToolUse: ['Tool started', 'tool', 'working'],
  PostToolUse: ['Tool finished', 'check', 'success'],
  PostToolUseFailure: ['Tool failed', 'alert', 'danger'],
  PermissionRequest: ['Permission requested', 'lock', 'waiting'],
  Stop: ['Turn complete', 'check', 'idle'],
  Interrupt: ['Interrupted', 'stop', 'waiting'],
  SubagentStart: ['Agent started', 'branch', 'working'],
  SubagentStop: ['Agent finished', 'branch', 'idle'],
  Notification: ['Notification', 'bell', 'waiting']
};

const time = new Intl.DateTimeFormat(undefined, { hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' });

export class EventLog {
  constructor(container) {
    this.container = container;
  }

  addEntry(event, session) {
    const key = event.tool_use_blocked ? 'PostToolUseFailure' : event.hook_event_name;
    const [label, symbol, color] = events[key] || events.Notification;
    const item = element('li', 'log-entry state-' + color);
    const info = element('div', 'log-info');
    const agent = session?.name || event.cwd?.split(/[\\/]/).pop() || event.session_id.slice(0, 8);
    const tool = event.tool_name || event.agent_type;
    const detail = element('span', 'log-details', [providerName(event.provider), agent, tool].filter(Boolean).join(' · '));
    detail.title = event.tool_use_id || detail.textContent;
    info.append(element('strong', 'log-event', label), detail);
    item.append(icon(symbol), info, element('time', 'log-time', time.format(new Date())));
    this.container.prepend(item);
    if (this.container.childElementCount > 100) this.container.lastChild.remove();
  }

  clear() { this.container.replaceChildren(); }
}
