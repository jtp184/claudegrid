const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { check } = require('./SessionStore');

const question = /(?:do you want to (?:proceed|allow|make|run)|allow this action|approve this|would you like to (?:run|make|grant|send input|allow)|\[y\/n\]|\(y\/n\))/i;
const option = /^\s*[›❯>➜]?\s*([1-9])[.)]\s+(.+?)\s*$/;

function parsePermission(output) {
  const lines = output.trimEnd().split('\n').slice(-36);
  let start = lines.length - 1;
  while (start >= 0 && !question.test(lines[start])) start--;
  if (start < 0) return null;

  const options = [];
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const match = lines[i].match(option);
    if (match) {
      if (!options.length) end = i;
      options.push({ number: match[1], label: match[2] });
    } else if (options.length && /^[›❯>$●]/.test(lines[i].trim())) {
      return null; // a later prompt or answer, not a live menu
    }
  }
  if (!options.length && /[[(]y\/n[\])]/i.test(lines[start]) && start === lines.length - 1) {
    options.push({ number: 'y', label: 'Yes' }, { number: 'n', label: 'No' });
  }
  if (options.length < 2) return null;
  const context = /would you like/i.test(lines[start]) ? start : Math.max(0, start - 5);
  return { text: lines.slice(context, end).join('\n').trim(), options };
}

class PermissionDetector {
  constructor(store, tmux, notify) {
    this.store = store;
    this.tmux = tmux;
    this.notify = notify;
    this.answered = new Map();
  }

  async inspect(session) {
    const output = await this.tmux.capturePane(session, 0);
    return parsePermission(output);
  }

  async poll(session) {
    const prompt = await this.inspect(session);
    if (this.store.get(session.id) !== session) return;
    if (prompt && isDeepStrictEqual(this.answered.get(session.id), prompt)) return;
    this.answered.delete(session.id);
    if (!prompt) {
      if (session.permission) {
        this.store.update(session.id, { state: 'working' });
        this.notify();
      }
      return;
    }
    if (isDeepStrictEqual(session.permission?.prompt, prompt)) return;
    const permission = { id: randomUUID(), prompt };
    this.store.update(session.id, { state: 'waiting', permission });
    this.notify(session.id, permission);
  }

  async answer(session, { response, permissionId }) {
    const { permission, id } = session;
    check(permission && (!permissionId || permissionId === permission.id), 'This permission request is no longer active', 409);
    const choice = permission.prompt.options.find(item => item.number === response);
    check(choice, 'Choose an available permission option');
    const current = await this.inspect(session);
    check(this.store.get(id) === session && isDeepStrictEqual(current, permission.prompt),
      'The permission request changed. Check the terminal.', 409);
    // Codex advertises the bound shortcut in the option label.
    const key = session.provider === 'codex' ? choice.label.match(/\(([a-z]|esc)\)$/i)?.[1] : null;
    await this.tmux.sendKeys(session, key?.toLowerCase() === 'esc' ? 'Escape' : key || response);
    if (this.store.get(id) === session) this.answered.set(id, current);
  }
}

module.exports = { PermissionDetector, parsePermission };
