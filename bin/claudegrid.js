#!/usr/bin/env node
const { parseArgs } = require('node:util');
const { port, localUrl } = require('../hooks/claudegrid-hook.cjs');

const help = `ClaudeGrid · Codex and Claude Code session monitor

Usage
  claudegrid [start] [--port PORT]
  claudegrid setup [--provider codex|claude|both] [--port PORT]
  claudegrid hooks install|status|uninstall [--provider codex|claude|both] [--port PORT]
  claudegrid doctor [--port PORT]
  claudegrid daemon install [--port PORT] [--dry-run]
  claudegrid daemon start|stop|restart|status|logs|uninstall
  claudegrid --help | --version

Daemon commands use your login account. Linux also supports --system
with --user USER [--group GROUP] for a system-wide installation.

Setup installs both sets of hooks by default. Review them in Codex with /hooks.
The server listens on 127.0.0.1 and uses CLAUDEGRID_PORT or 3333.`;

async function doctor(number) {
  const { findProgram } = require('../server/tmux');
  const { configureHooks } = require('../hooks/install');
  const { health } = require('../server/daemon');
  console.log(`ClaudeGrid ${require('../package.json').version} · Node ${process.version} · ${process.platform}`);
  const programs = new Map(['codex', 'claude', 'tmux'].map(name => [name, findProgram(name)]));
  for (const [name, file] of programs) console.log(name, file || 'not found');
  if (process.platform === 'win32' || !programs.get('tmux')) {
    console.log('Observation is available without tmux. Use Linux, macOS or WSL with tmux for managed sessions.');
  }
  for (const id of ['codex', 'claude']) {
    try { console.log(configureHooks('status', id, localUrl(number))); }
    catch (error) { console.warn(error.message); }
  }
  const status = await health(number);
  console.log(localUrl(number), status ? `online · ${status.service || 'server'} · ${status.sessions} active sessions` : 'offline or incompatible server');
}

async function main(args) {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
      port: { type: 'string', short: 'p' }, provider: { type: 'string' },
      'install-hooks': { type: 'boolean' }, 'uninstall-hooks': { type: 'boolean' },
      system: { type: 'boolean' }, user: { type: 'string', short: 'u' }, group: { type: 'string', short: 'g' },
      'dry-run': { type: 'boolean' }, 'log-file': { type: 'string' }, service: { type: 'string' }
    }
  });
  if (values.help) return console.log(help);
  if (values.version) return console.log(require('../package.json').version);
  if (values['install-hooks']) positionals.unshift('hooks', 'install');
  if (values['uninstall-hooks']) positionals.unshift('hooks', 'uninstall');
  const [command = 'start', action, extra] = positionals;
  if (extra || (action && !['hooks', 'daemon'].includes(command))) throw new Error(help);
  if ((values.service || values['log-file']) && command !== 'start') throw new Error(help);
  if (values.service && !['user', 'system'].includes(values.service)) throw new Error(help);
  if (values.provider && !['setup', 'hooks'].includes(command)) throw new Error(help);
  if ('port' in values) port(values.port);
  if (command === 'daemon') return require('../server/daemon').daemon(action, values);
  if (values.system || values.user || values.group || values['dry-run']) throw new Error(help);
  if (command === 'doctor') return doctor(port(values.port));

  if (command === 'setup' || command === 'hooks') {
    const { configureHooks } = require('../hooks/install');
    const url = values.port && localUrl(values.port);
    return console.log(configureHooks(command === 'setup' ? 'install' : action, values.provider, url));
  }
  if (command !== 'start') throw new Error(help);

  const number = port(values.port);
  const url = localUrl(number);
  if (values['log-file']) {
    const fs = require('node:fs');
    const file = values['log-file'];
    fs.mkdirSync(require('node:path').dirname(file), { recursive: true, mode: 0o700 });
    const output = fs.createWriteStream(file, { flags: 'a', mode: 0o600 });
    global.console = new (require('node:console').Console)(output);
  }
  const server = require('../server').createServer({ service: values.service });
  server.on('error', error => {
    console.error(error.code === 'EADDRINUSE' ? `${url} is already in use. Choose a different --port or stop the other server.` : error.message);
    process.exitCode = 1;
  });
  server.listen(number, '127.0.0.1', () => console.log(`ClaudeGrid listening at ${url}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
}

function run(args) {
  return main(args).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (require.main === module) run(process.argv.slice(2));

module.exports = { run };
