const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { launchArgs } = require('./providers');
const { localUrl } = require('../hooks/claudegrid-hook.cjs');
const { processes, sameProcess } = require('./agents');

// Kept on the immutable row across hook updates, never in JSON or on disk.
const connection = Symbol('tmux connection');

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
  if (session.observed) {
    if (!session[connection] || !tmuxPane || !/^\$\d+$/.test(session.tmuxSessionId)) {
      throw new Error('Invalid external tmux target');
    }
    return `${session.tmuxSessionId}:${tmuxPane}`;
  }
  return `=${validateTmuxName(tmuxSession)}:${tmuxPane || ''}`;
}

// Even with execFile, tmux parses a trailing semicolon as a command boundary.
// It also expands format expressions in -c (but not in program arguments).
const argument = value => value.replace(/;$/, '\\;');

const missing = /no server running|no sessions|can't find (?:session|pane|window)|error connecting to .*\((?:No such file or directory|Connection refused)\)/i;

function createTmux(env = process.env) {
  let binary;

  function run(args, input) {
    binary ||= findProgram('tmux', env);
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
          if (error?.code === 'ENOENT' && !scoped) binary = null;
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
      const output = await run(['list-panes', '-a', '-F',
        '#{session_name}:#{window_id}.#{pane_id} #{pane_dead} #{pane_dead_status} #{pane_dead_signal}']);
      const panes = new Map();
      for (const line of output.split('\n')) {
        if (!line) continue;
        const [pane, dead, status, signal] = line.split(' ');
        const exit = dead === '1' ? (status || signal || 'unknown') : null;
        panes.set(pane, exit);
        if (!exit) panes.set(pane.split(':')[0], null); // pre-pane-ID sessions
      }
      return panes;
    } catch (error) {
      if (missing.test(error.message)) return new Map();
      throw error;
    }
  }

  async function listAgentPanes() {
    if (process.platform === 'win32' || !(binary ||= findProgram('tmux', env))) return [];
    try {
      const output = await run(['list-panes', '-a', '-F',
        '#{pid} #{session_id} #{window_id}.#{pane_id} #{pane_pid} #{pane_tty} #{pane_current_command} #{pane_dead} #{session_name}']);
      const panes = [];
      for (const line of output.split('\n')) {
        const match = line.match(/^(\d+) (\$\d+) (@\d+\.%\d+) (\d+) (\/dev\/\S+) (codex|claude) 0 (.+)$/);
        if (!match) continue;
        const [, server, tmuxSessionId, tmuxPane, panePid, tty, provider, tmuxSession] = match;
        panes.push({ server, tmuxSessionId, tmuxPane, panePid, tty, provider, tmuxSession });
      }
      return panes;
    } catch (error) {
      if (missing.test(error.message)) return [];
      throw error;
    }
  }

  // A user-owned pane may return to a shell or launch another agent between
  // polls, even during the delay between paste and Enter. Check the specific
  // process each time, then have tmux test the foreground command and exact
  // target inside the same command queue. Never interpolate prompt text.
  async function paneCommand(session, args) {
    const destination = target(session);
    const commandFor = pane => [args[0], '-t', pane, ...args.slice(1)];
    if (!session.observed) return run(commandFor(destination));
    const { server, panePid, agent, current } = session[connection];
    const stale = () => Object.assign(new Error('The tmux pane is no longer available for this agent'), { status: 409 });
    const live = (await processes([agent.pid])).get(agent.pid);
    if (!sameProcess(agent, live) || !live.foreground || !current()) throw stale();
    const identity = '#{pid}/#{session_id}:#{window_id}.#{pane_id}/#{pane_pid}/#{pane_current_command}' +
      '/#{pane_dead}/#{pane_in_mode}/#{?synchronize-panes,1,0}/#{?pane_input_off,1,0}';
    const expected = `${server}/${destination}/${panePid}/${agent.name}/0/0/0/0`;
    const pane = session.tmuxPane.split('.')[1];
    const command = commandFor(pane);
    if (!command.every(arg => /^[-%a-zA-Z0-9]+$/.test(arg))) throw new Error('Invalid tmux command argument');
    const result = await run(['if-shell', '-F', '-t', destination, `#{==:${identity},${expected}}`,
      command.join(' '), 'display-message -p claudegrid-unavailable']).catch(error => {
      if (missing.test(error.message)) throw stale();
      throw error;
    });
    if (result === 'claudegrid-unavailable' || !current()) throw stale();
    return result;
  }

  async function createSession(name, directory, options = {}) {
    const { provider = 'codex', id = name, url = localUrl() } = options;
    const args = launchArgs(provider, options);
    const program = findProgram(provider, env);
    if (!program) throw new Error(`Cannot find ${provider}. Install it or set CLAUDEGRID_${provider.toUpperCase()}_BIN.`);
    const variables = ['PATH', 'HOME', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR']
      .filter(key => env[key]).map(key => `${key}=${env[key]}`);
    const cwd = argument(validateDirectoryPath(directory).replaceAll('#', '##'));
    // Multiple argv entries make tmux exec the program directly. A shell must
    // never be left behind to interpret future prompts as shell commands.
    const command = ['--', '/usr/bin/env', ...variables, `CLAUDEGRID_SESSION_ID=${id}`,
      `CLAUDEGRID_URL=${url}`, program, ...args].map(argument);
    if (options.failedPane) {
      const pane = target({ tmuxSession: name, tmuxPane: options.failedPane });
      // Without -k, respawn refuses to replace a still-running agent.
      await run(['respawn-pane', '-t', pane, '-c', cwd, ...command]);
      return options.failedPane;
    }
    const launch = ['new-session', '-d', '-P', '-F', '#{window_id}.#{pane_id}',
      '-s', validateTmuxName(name), '-c', cwd, '-x', '120', '-y', '36', ...command];
    // Keep connection or sign-in errors available for inspection on tmux 3.2+.
    const version = (await run(['-V'])).match(/(\d+)\.(\d+)/);
    if (version && (+version[1] > 3 || (+version[1] === 3 && +version[2] >= 2))) {
      launch.push(';', 'set-option', '-w', '-t', target(name), 'remain-on-exit', 'failed');
    }
    return run(launch);
  }

  async function sendToTmuxSafe(session, text) {
    const buffer = 'claudegrid-' + randomUUID();
    await run(['load-buffer', '-b', buffer, '-'], text);
    try {
      await paneCommand(session, ['paste-buffer', '-p', '-d', '-r', '-b', buffer]);
    } catch (error) {
      await run(['delete-buffer', '-b', buffer]).catch(() => {});
      throw error;
    }
    // Separate Enter from the paste burst so the TUI submits multiline prompts.
    await delay(100);
    await sendKeys(session, 'Enter');
  }

  function sendKeys(session, ...keys) {
    return paneCommand(session, ['send-keys', ...keys]);
  }

  async function killSession(name, tmuxPane) {
    try {
      // Attaching users can add windows and split panes of their own.
      if (tmuxPane) await run(['kill-pane', '-t', target({ tmuxSession: name, tmuxPane })]);
      else await run(['kill-session', '-t', '=' + validateTmuxName(name)]);
      return true;
    } catch (error) {
      if (missing.test(error.message)) return false;
      throw error;
    }
  }

  async function capturePane(session, lines = 50) {
    if (!Number.isInteger(lines) || lines < 0 || lines > 2000) throw new Error('Invalid line count');
    const args = ['capture-pane', '-p'];
    if (lines) args.push('-S', `-${lines}`);
    const output = await paneCommand(session, args);
    return lines ? output.split('\n').slice(-lines).join('\n') : output;
  }

  function sendCancel(session) {
    // Codex uses Ctrl+C for the exit menu during a turn.
    return sendKeys(session, session.provider === 'codex' ? 'Escape' : 'C-c');
  }

  return { createSession, sendToTmuxSafe, sendKeys, sendCancel, capturePane, killSession, listSessions, listAgentPanes };
}

module.exports = { createTmux, findProgram, validateTmuxName, validateDirectoryPath, target, connection };
