#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { readJson, readText, writeJson, writeFile } = require('../server/files');
const { providers, providerFor } = require('../server/providers');
const { eventUrl } = require('./claudegrid-hook.cjs');

const bridge = readText(path.join(__dirname, 'claudegrid-hook.cjs'));

function commandFor(file, provider, url, platform = process.platform) {
  if (platform === 'win32') {
    // Both PowerShell and cmd accept this form. Git Bash accepts forward slashes.
    const args = [file.replaceAll('\\', '/'), provider, url];
    if (args.some(arg => /["`$%!\r\n]/.test(arg))) {
      throw new Error('Unsupported shell characters in the Windows hook path or URL');
    }
    return 'node.exe ' + args.map(arg => `"${arg}"`).join(' ');
  }
  return [process.execPath, file, provider, url]
    .map(arg => "'" + arg.replaceAll("'", "'\\''") + "'").join(' ');
}

const commandPattern = /^(?:'[^\n]+'|node\.exe) ['"][^\n]+\/claudegrid-hook-(?:codex|claude)\.cjs['"] ['"](?:codex|claude)['"] ['"](https?:\/\/[^\s'"]+)['"]$/;

function isOurs(handler) {
  const command = handler?.command;
  if (typeof command !== 'string' || (handler.type && handler.type !== 'command')) return false;
  // Match the old standalone shell command and our exact Node command shape.
  if (commandPattern.test(command)) return true;
  return /^(?:["']?(?:\/|~\/|[A-Za-z]:[\\/])[^\r\n;&|<>]*[\\/])?claudegrid-hook\.sh["']?$/.test(command) &&
    !/\s(?:\/|~\/|[A-Za-z]:[\\/])/.test(command);
}

function cleanGroup(group) {
  if (isOurs(group)) return [];
  if (!Array.isArray(group?.hooks)) return [group];
  const hooks = group.hooks.filter(handler => !isOurs(handler));
  if (hooks.length === group.hooks.length) return [group];
  return hooks.length ? [{ ...group, hooks }] : [];
}

function plan(provider, action, url) {
  const { name, events, settings } = providerFor(provider);
  const file = settings();
  const script = path.join(path.dirname(file), 'hooks', `claudegrid-hook-${provider}.cjs`);
  const current = readText(script);
  const original = readJson(file, {});
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  if (!object(original) || (original.hooks !== undefined && !object(original.hooks))) {
    throw new Error(`Expected a settings object with a hooks object in ${file}`);
  }
  const hooks = { ...original.hooks };
  const entry = endpoint => ({ hooks: [{ type: 'command', command: commandFor(script, provider, endpoint), timeout: 3 }] });
  let installed = 0;
  let endpoint;
  let stale = current !== bridge;
  for (const event of events) {
    const groups = hooks[event] === undefined ? [] : hooks[event];
    if (!Array.isArray(groups)) throw new Error(`Expected hooks.${event} to be an array in ${file}`);
    const next = groups.flatMap(cleanGroup);
    const found = !isDeepStrictEqual(groups, next);
    if (found) installed++;
    if (found && action === 'status') {
      const group = groups.find(group => Array.isArray(group?.hooks) && group.hooks.some(isOurs));
      endpoint ||= group?.hooks.find(isOurs).command.match(commandPattern)?.[1];
      if (!endpoint || groups.length !== next.length + 1 || !isDeepStrictEqual(group, entry(endpoint))) stale = true;
    }
    if (action === 'install') next.push(entry(url));
    if (next.length) hooks[event] = next;
    else if (found) delete hooks[event];
  }
  const updated = { ...original, hooks };
  if (!Object.keys(hooks).length && installed) delete updated.hooks;
  const changed = action === 'install' || installed > 0;
  if (action === 'install' && current !== null && !current.startsWith('// ClaudeGrid event bridge.')) {
    throw new Error(`Refusing to overwrite an unrelated file at ${script}`);
  }
  return () => {
    if (action === 'status') {
      const state = !installed ? 'not installed' : installed === events.length && !stale ? 'installed' : 'needs reinstall';
      const destination = endpoint ? ' · ' + endpoint : '';
      const mismatch = endpoint && url && url !== endpoint ? ' (different server)' : '';
      return `${name} hooks ${state} (${installed}/${events.length}) · ${file}${destination}${mismatch}`;
    }
    if (action === 'install' && current !== bridge) writeFile(script, bridge);
    if (changed && !isDeepStrictEqual(updated, original)) writeJson(file, updated);
    if (action === 'uninstall' && current === bridge) fs.unlinkSync(script);
    return `${name} hooks ${action === 'install' ? 'installed' : 'removed'} · ${file}`;
  };
}

function configureHooks(action, provider = 'both', fallback) {
  if (!['install', 'uninstall', 'status'].includes(action)) {
    throw new Error('Use hooks install, uninstall or status');
  }
  const list = provider === 'both' ? Object.keys(providers) : [provider];
  const url = fallback || (action === 'install' ? eventUrl().href.replace(/\/api\/events$/, '') : null);
  // Validate every selected config before writing any of them.
  const plans = list.map(id => plan(id, action, url));
  const messages = plans.map(apply => apply());
  if (action === 'install') {
    messages.push(`Events go to ${url}. Restart your agent to pick up the hooks.`);
    if (list.includes('codex')) messages.push('In Codex, open /hooks to review and trust the ClaudeGrid commands.');
  }
  return messages.join('\n');
}

module.exports = { configureHooks, commandFor };

if (require.main === module) {
  const args = process.argv.slice(2);
  const uninstall = args.includes('--uninstall') || args.includes('-u');
  require('../bin/claudegrid').run(['hooks', uninstall ? 'uninstall' : 'install',
    ...args.filter(arg => arg !== '--uninstall' && arg !== '-u')]);
}
