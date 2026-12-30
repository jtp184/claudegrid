import { SessionGrid } from './SessionGrid.js';
import { byId } from './utils.js';

const grid = new SessionGrid(byId('canvas'), { onBitClick() {} });
const buttons = [...document.querySelectorAll('[data-state]')];
const descriptions = {
  success: 'A gold pulse marks a successful tool call.',
  idle: 'The agent is ready for your next prompt.',
  failure: 'A tool failed or was blocked. Check Activity for details.',
  working: 'Smaller shapes represent active tools and subagents.',
  waiting: 'Check the permission request in the dashboard or in your terminal.',
  compacting: 'When compaction ends, the red star breaks apart and reforms.'
};

let completion;
function preview(button) {
  clearTimeout(completion);
  for (const item of buttons) item.setAttribute('aria-pressed', String(item === button));
  const { state } = button.dataset;
  const row = { id: 'preview', name: 'Preview', provider: 'codex', state };
  // A new selection can arrive while the previous example is still reforming.
  grid.handleEvent({ session_id: row.id, hook_event_name: 'SessionStart' });
  if (state === 'working') {
    row.agents = [{ id: 'abc' }];
    row.tools = [{ id: 'run' }, { id: 'read' }];
  }
  grid.sync([row]);
  if (state === 'success' || state === 'failure') grid.getBit(row.id).setState(state === 'success' ? 'yes' : 'no');
  if (state === 'compacting') {
    completion = setTimeout(() => {
      grid.handleEvent({ session_id: row.id, hook_event_name: 'PostCompact' });
      grid.sync([{ ...row, state: 'working' }]);
    }, 1600);
  }
  document.querySelector('h2').textContent = button.lastChild.textContent;
  document.querySelector('p').textContent = descriptions[state];
}

for (const button of buttons) button.onclick = () => preview(button);
document.addEventListener('keydown', event => {
  if (!event.ctrlKey && !event.metaKey && !event.altKey) buttons[Number(event.key) - 1]?.click();
});
preview(buttons.find(button => button.dataset.state === location.hash.slice(1)) || buttons[1]);
