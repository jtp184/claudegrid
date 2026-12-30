import { element, icon, providerName } from './utils.js';

const events = {
  SessionStart: ['Session started', 'power', 'start'],
  SessionEnd: ['Session ended', 'power', 'danger'],
  UserPromptSubmit: ['Prompt sent', 'send', 'working'],
  PreToolUse: ['Tool started', 'tool', 'tool'],
  PostToolUse: ['Tool finished', 'check', 'tool'],
  PostToolUseFailure: ['Tool failed', 'alert', 'danger'],
  PreCompact: ['Compacting context', 'rotate', 'compacting'],
  PostCompact: ['Context compacted', 'check', 'working'],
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
    const agent = session?.name || event.cwd?.split(/[\\/]/).pop() || event.session_id.slice(0, 8);
    const detail = element('span', 'log-details',
      [providerName(event.provider), agent, event.tool_name || event.agent_type || event.trigger].filter(Boolean).join(' · '));
    detail.title = event.tool_use_id || detail.textContent;
    item.append(icon(symbol), element('strong', 'log-event', label),
      element('time', 'log-time', time.format(new Date())), detail);
    this.container.prepend(item);
    if (this.container.childElementCount > 100) this.container.lastChild.remove();
  }

  clear() { this.container.replaceChildren(); }
}
