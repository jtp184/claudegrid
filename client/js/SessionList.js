import { byId, element, icon, providerName, stateName, hasTerminal } from './utils.js';

function actionButton(action, label, symbol) {
  const button = element('button', action + '-btn');
  button.dataset.action = action;
  button.setAttribute('aria-label', label);
  button.title = label;
  button.append(icon(symbol));
  if (['restart', 'review', 'connect', 'disconnect'].includes(action)) button.append(label);
  return button;
}

function createRow(row) {
  const item = element('div', 'session-item');
  item.dataset.id = row.id;
  const button = element('button', 'session-info');
  button.dataset.action = 'select';
  const name = element('strong', 'session-name', row.name);
  const path = element('span', 'session-dir');
  path.append(element('bdi', '', row.directory || row.providerSessionId));
  const pane = row.observed && row.tmuxPane && `${row.tmuxSession} · ${row.tmuxPane}`;
  button.title = [row.name, row.directory, pane, row.providerSessionId || row.id].filter(Boolean).join('\n');
  button.append(name, element('span', 'state', row.exitStatus ? 'Exit ' + row.exitStatus : stateName[row.state]), path);
  if (pane) button.append(element('span', 'pane-name', pane));
  const meta = element('div', 'session-meta');
  meta.append(element('span', 'provider', providerName(row.provider)));
  if (row.permission) meta.append(actionButton('review', 'Review', 'lock'));
  if (row.observed) {
    if (row.tmuxPane) meta.append(actionButton('disconnect', 'Disconnect', 'close'));
    else if (row.tmuxChoices?.length) meta.append(actionButton('connect', 'Connect tmux', 'terminal'));
  } else {
    if (row.state === 'offline') meta.append(actionButton('restart', 'Restart', 'rotate'));
    meta.append(actionButton('rename', 'Rename session', 'edit'), actionButton('delete', 'Delete session', 'delete'));
  }
  item.append(button, meta);
  return item;
}

export class SessionList {
  constructor(onAction) {
    this.list = byId('session-list');
    this.selector = byId('session-selector');
    this.list.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (button) onAction(button.dataset.action, button.closest('.session-item').dataset.id, button);
    });
  }

  render(rows, selected) {
    const key = JSON.stringify(rows.map(row => [row.id, row.name, row.state, row.exitStatus, row.providerSessionId,
      row.permission?.id, row.tmuxChoices, row.tmuxSession, row.tmuxPane]));
    if (key !== this.key) {
      this.key = key;
      const fragment = document.createDocumentFragment();
      const options = [new Option('Select a session', '')];
      const section = row => !row.observed ? 'Managed' : row.tmuxPane ? 'Connected via tmux' : 'Observed';
      for (const title of ['Managed', 'Connected via tmux', 'Observed']) {
        const group = rows.filter(row => section(row) === title);
        if (!group.length) continue;
        const heading = title + ' · ' + group.length;
        fragment.append(element('h3', 'session-section-header' + (group[0].observed ? ' observed' : ''), heading));
        for (const row of group) {
          const item = createRow(row);
          item.classList.add('state-' + row.state);
          if (row.observed) item.classList.add('observed');
          fragment.append(item);
          if (hasTerminal(row)) options.push(new Option(row.name + ' · ' + providerName(row.provider), row.id));
        }
      }
      this.list.replaceChildren(fragment);
      this.selector.replaceChildren(...options);
    }
    for (const item of this.list.querySelectorAll('.session-item')) {
      item.classList.toggle('selected', item.dataset.id === selected);
    }
    this.selector.value = rows.some(row => row.id === selected && hasTerminal(row)) ? selected : '';
  }
}
