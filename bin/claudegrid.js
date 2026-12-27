#!/usr/bin/env node
const { parseArgs } = require('node:util');
const { port, localUrl } = require('../hooks/claudegrid-hook.cjs');

const help = `ClaudeGrid · Codex and Claude Code session monitor

Usage
  claudegrid [start] [--port PORT]
  claudegrid setup [--provider codex|claude|both] [--port PORT]
  claudegrid hooks install|status|uninstall [--provider codex|claude|both]
  claudegrid --help | --version

Setup installs both sets of hooks by default. Review them in Codex with /hooks.
The server listens on 127.0.0.1 and uses CLAUDEGRID_PORT or 3333.`;

async function main(args) {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
      port: { type: 'string', short: 'p' }, provider: { type: 'string' },
      'install-hooks': { type: 'boolean' }, 'uninstall-hooks': { type: 'boolean' }
    }
  });
  if (values.help) return console.log(help);
  if (values.version) return console.log(require('../package.json').version);
  if (values['install-hooks']) positionals.unshift('hooks', 'install');
  if (values['uninstall-hooks']) positionals.unshift('hooks', 'uninstall');
  const [command = 'start', action, extra] = positionals;
  if (extra || (action && command !== 'hooks')) throw new Error(help);

  if (command === 'setup' || command === 'hooks') {
    const { configureHooks } = require('../hooks/install');
    if (values.port) process.env.CLAUDEGRID_PORT = String(port(values.port));
    return console.log(configureHooks(command === 'setup' ? 'install' : action, values.provider));
  }
  if (command !== 'start' || values.provider) throw new Error(help);

  const number = port(values.port);
  const url = localUrl(number);
  const server = require('../server').createServer();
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
