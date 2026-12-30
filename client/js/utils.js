export const byId = id => document.getElementById(id);
export const providerName = provider => provider === 'codex' ? 'Codex' : 'Claude Code';
export const hasTerminal = row => !!row && (!row.observed || !!row.tmuxPane) &&
  (row.state !== 'offline' || !!row.exitStatus);
export const stateName = {
  idle: 'Idle', working: 'Working', compacting: 'Compacting', waiting: 'Needs input', offline: 'Offline'
};

export function hashCode(str) {
  let hash = 0;
  for (const char of str) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) | 0;
  return Math.abs(hash);
}

export function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  use.setAttribute('href', '#i-' + name);
  svg.setAttribute('aria-hidden', 'true');
  svg.append(use);
  return svg;
}
