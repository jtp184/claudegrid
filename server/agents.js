const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const exec = promisify(execFile);
const options = { env: { ...process.env, LC_ALL: 'C' }, timeout: 500, maxBuffer: 4 * 1024 * 1024 };

// Read process identity and job control metadata only. In particular, never
// request argv (which can contain prompts) or the process environment.
async function processes(pids) {
  const rows = new Map();
  if (!['linux', 'darwin'].includes(process.platform)) return rows;
  const uid = String(process.getuid());
  const select = pids ? ['-p', [...new Set(pids)].join(',')] : ['-U', uid];
  let stdout;
  try {
    ({ stdout } = await exec('ps', [...select, '-o', 'uid=,pid=,ppid=,pgid=,tpgid=,tty=,lstart=,stat=,comm='], options));
  } catch (error) {
    if (error.code === 1 && !error.stderr && !error.stdout) return rows; // no surviving PIDs
    throw error;
  }
  for (const line of stdout.trim().split('\n')) {
    const [user, pid, parent, group, foreground, tty, ...rest] = line.trim().split(/\s+/);
    if (user !== uid || rest.length < 7 || rest[5].startsWith('Z')) continue;
    const name = path.basename(rest.slice(6).join(' '));
    rows.set(+pid, { pid: +pid, parent: +parent, name, started: rest.slice(0, 5).join(' '),
      tty: tty.startsWith('?') ? null : '/dev/' + tty, foreground: group === foreground });
  }
  return rows;
}

function sameProcess(agent, current) {
  return current?.pid === agent.pid && current.started === agent.started &&
    current.name === agent.name && current.tty === agent.tty;
}

async function directoryOf(pid) {
  if (process.platform === 'linux') return fs.promises.readlink('/proc/' + pid + '/cwd');
  const { stdout } = await exec('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], options);
  return stdout.match(/^n(.+)$/m)?.[1];
}

async function hookAgents(parent, provider, directory) {
  const table = await processes();
  let caller = table.get(parent);
  // Some hook runners keep a shell between the agent and the bridge.
  for (let i = 0; i < 4 && /^(?:ba|da|z|k|fi)?sh$/.test(caller?.name); i++) {
    caller = table.get(caller.parent);
  }
  if (caller?.name !== provider) return [];
  if (provider !== 'codex' || caller.tty || !directory) return [caller];

  // Shared Codex app servers can outlive every UI and run hooks for unrelated
  // terminals. Their parent and inherited tmux environment identify neither.
  // Track the possible clients present at the hook, never a future PID or a
  // different directory. The user selects the pane before we read or write it.
  const clients = [...table.values()].filter(row => row.name === 'codex' && row.tty && row.foreground);
  const candidates = await Promise.all(clients.map(async client =>
    await directoryOf(client.pid).catch(() => null) === directory ? client : null));
  return candidates.some(Boolean) ? candidates.filter(Boolean) : [caller];
}

module.exports = { processes, hookAgents, sameProcess };
