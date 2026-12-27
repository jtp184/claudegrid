const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "claudegrid test's "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function environment(root) {
  return {
    ...process.env, HOME: root, USERPROFILE: root, CODEX_HOME: path.join(root, '.codex'),
    CLAUDE_CONFIG_DIR: path.join(root, '.claude'), CLAUDEGRID_HOME: path.join(root, '.claudegrid'),
    CLAUDEGRID_DATA_DIR: path.join(root, 'data'), CLAUDEGRID_URL: '', CLAUDEGRID_PORT: '',
    CLAUDEGRID_SESSION_ID: ''
  };
}

function cli(env, ...args) {
  const result = spawnSync(process.execPath, [require.resolve('../bin/claudegrid'), ...args],
    { env, encoding: 'utf8', timeout: 5000 });
  if (result.error) throw result.error;
  return result;
}

module.exports = { temporary, environment, cli };
