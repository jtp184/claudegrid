const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { launchArgs } = require('./providers');
const { localUrl } = require('../hooks/claudegrid-hook.cjs');

function validateTmuxName(name) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(name)) {
    throw new Error('Invalid tmux session name');
  }
  return name;
}

function validateDirectoryPath(directory = process.cwd()) {
  if (typeof directory !== 'string' || !directory || directory.includes('\0')) throw new Error('Invalid directory');
  const absolute = path.resolve(directory.replace(/^~(?=$|[\\/])/, () => os.homedir()));
  if (!fs.statSync(absolute, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Directory does not exist or is not a folder: ${absolute}`);
  }
  fs.accessSync(absolute, fs.constants.X_OK);
  return fs.realpathSync(absolute);
}

function findProgram(name, env = process.env) {
  const override = env[`CLAUDEGRID_${name.toUpperCase()}_BIN`];
  const dirs = [...(env.PATH || '').split(path.delimiter), path.join(os.homedir(), '.local', 'bin'),
    '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'];
  const suffixes = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
  const candidates = override ? [path.resolve(override)] : dirs.filter(Boolean)
    .flatMap(dir => suffixes.map(suffix => path.resolve(dir, name + suffix)));
  for (const file of candidates) {
    try {
      if (!fs.statSync(file).isFile()) continue;
      fs.accessSync(file, fs.constants.X_OK);
      return file;
    } catch { /* try the next PATH entry */ }
  }
  return null;
}

function target(session) {
  const { tmuxSession, tmuxPane } = typeof session === 'string' ? { tmuxSession: session } : session;
  if (tmuxPane && !/^@\d+\.%\d+$/.test(tmuxPane)) throw new Error('Invalid tmux pane');
  return `=${validateTmuxName(tmuxSession)}:${tmuxPane || ''}`;
}

const missing = /no server running|no sessions|can't find session|error connecting to .*\((?:No such file or directory|Connection refused)\)/i;

function createTmux(env = process.env) {
  const binary = findProgram('tmux', env);

  function run(args, input) {
    if (!binary || process.platform === 'win32') {
      throw new Error('Managed sessions require tmux. Install it on Linux, macOS or WSL.');
    }
    return new Promise((resolve, reject) => {
      // A fresh tmux server inherits its launcher's systemd cgroup. Keep it
      // outside the dashboard service so a restart preserves agent sessions.
      const scoped = env.CLAUDEGRID_SYSTEMD_SCOPE === '1' && args[0] === 'new-session';
      const command = scoped ? ['--user', '--scope', '--quiet', '--', binary, ...args] : args;
      const child = execFile(scoped ? 'systemd-run' : binary, command, { env, timeout: 8000, maxBuffer: 4 * 1024 * 1024 },
        (error, out, err) => {
          if (error) reject(new Error(err.trim() || `tmux ${args[0]} failed (${error.code || error.signal})`));
          else resolve(out.trimEnd());
        });
      // A failed tmux invocation may close the pipe before accepting input.
      child.stdin?.on('error', error => { if (error.code !== 'EPIPE') reject(error); });
      child.stdin?.end(input);
    });
  }

  async function listSessions() {
    try {
      const output = await run(['list-panes', '-a', '-F', '#{session_name}:#{window_id}.#{pane_id} #{pane_dead}']);
      const active = new Set();
      for (const line of output.split('\n')) {
        if (!line.endsWith(' 0')) continue;
        const pane = line.slice(0, -2);
        active.add(pane);
        active.add(pane.split(':')[0]); // sessions created before pane IDs were recorded
      }
      return active;
    } catch (error) {
      if (missing.test(error.message)) return new Set();
      throw error;
    }
  }

  async function createSession(name, directory, options = {}) {
    const { provider = 'codex', id = name, url = localUrl() } = options;
    const args = launchArgs(provider, options);
    const program = findProgram(provider, env);
    if (!program) throw new Error(`Cannot find ${provider}. Install it or set CLAUDEGRID_${provider.toUpperCase()}_BIN.`);
    const variables = ['PATH', 'HOME', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR']
      .filter(key => env[key]).map(key => `${key}=${env[key]}`);
    // Multiple argv entries make tmux exec the program directly. No shell is
    // left behind to accept future prompts as commands after the agent exits.
    return run([
      'new-session', '-d', '-P', '-F', '#{window_id}.#{pane_id}',
      '-s', validateTmuxName(name), '-c', validateDirectoryPath(directory), '-x', '120', '-y', '36',
      '--', '/usr/bin/env', ...variables, `CLAUDEGRID_SESSION_ID=${id}`, `CLAUDEGRID_URL=${url}`,
      program, ...args
    ]);
  }

  async function sendToTmuxSafe(session, text) {
    const destination = target(session);
    const buffer = 'claudegrid-' + randomUUID();
    await run(['load-buffer', '-b', buffer, '-'], text);
    try {
      await run(['paste-buffer', '-p', '-d', '-r', '-b', buffer, '-t', destination]);
    } catch (error) {
      await run(['delete-buffer', '-b', buffer]).catch(() => {});
      throw error;
    }
    // Separate Enter from the paste burst so the TUI submits multiline prompts.
    await delay(100);
    await sendKeys(session, 'Enter');
  }

  function sendKeys(session, ...keys) {
    return run(['send-keys', '-t', target(session), ...keys]);
  }

  async function killSession(name) {
    try {
      await run(['kill-session', '-t', '=' + validateTmuxName(name)]);
      return true;
    } catch (error) {
      if (missing.test(error.message)) return false;
      throw error;
    }
  }

  async function capturePane(session, lines = 50) {
    if (!Number.isInteger(lines) || lines < 0 || lines > 2000) throw new Error('Invalid line count');
    const args = ['capture-pane', '-p', '-t', target(session)];
    if (lines) args.push('-S', `-${lines}`);
    const output = await run(args);
    return lines ? output.split('\n').slice(-lines).join('\n') : output;
  }

  return { createSession, sendToTmuxSafe, sendKeys, sendCancel: session => sendKeys(session, 'C-c'),
    capturePane, killSession, listSessions };
}

module.exports = { createTmux, findProgram, validateTmuxName, validateDirectoryPath, target };
