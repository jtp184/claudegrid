import { SessionGrid } from './SessionGrid.js';
import { byId } from './utils.js';

const grid = new SessionGrid(byId('canvas'), { onBitClick() {} });
const buttons = [...document.querySelectorAll('[data-state]')];
const descriptions = {
  success: 'A gold pulse marks a successful tool call.',
  idle: 'The agent is ready for your next prompt.',
  failure: 'A tool failed or was blocked. Check Activity for details.',
  working: 'Smaller shapes represent active tools and subagents.',
  waiting: 'Check the permission request in the dashboard or in your terminal.'
};

function preview(button) {
  for (const item of buttons) item.setAttribute('aria-pressed', String(item === button));
  const { state } = button.dataset;
  const row = { id: 'preview', name: 'Preview', provider: 'codex', state };
  if (state === 'working') {
    row.agents = [{ id: 'abc' }];
    row.tools = [{ id: 'run' }, { id: 'read' }];
  }
  grid.sync([row]);
  if (state === 'success' || state === 'failure') grid.getBit(row.id).setState(state === 'success' ? 'yes' : 'no');
  document.querySelector('h2').textContent = button.lastChild.textContent;
  document.querySelector('p').textContent = descriptions[state];
}

for (const button of buttons) button.onclick = () => preview(button);
document.addEventListener('keydown', event => {
  if (!event.ctrlKey && !event.metaKey && !event.altKey) buttons[Number(event.key) - 1]?.click();
});
preview(buttons[1]);
