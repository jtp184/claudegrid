const os = require('node:os');
const path = require('node:path');

const common = [
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PermissionRequest',
  'SubagentStart', 'SubagentStop', 'PreCompact', 'PostCompact', 'Stop', 'Interrupt', 'SessionEnd'
];

const providers = {
  codex: {
    name: 'Codex',
    settings: () => path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'hooks.json'),
    events: common
  },
  claude: {
    name: 'Claude Code',
    settings: () => path.resolve(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'settings.json'),
    events: [...common, 'PostToolUseFailure', 'Notification']
  }
};

function providerFor(id) {
  if (typeof id !== 'string' || !Object.hasOwn(providers, id)) throw new Error('Provider must be codex or claude');
  return providers[id];
}

function validId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9][\w.-]{0,199}$/.test(value);
}

function launchArgs(provider, { resumeId, continueSession, skipPermissions } = {}) {
  providerFor(provider);
  if (resumeId && !validId(resumeId)) throw new Error('Invalid session ID for resume');
  if (provider === 'codex') {
    if (skipPermissions) throw new Error('Skip permissions is only available for Claude Code');
    // A shared Codex daemon would inherit the first session's hook environment.
    const args = ['--no-daemon', '--no-alt-screen'];
    if (resumeId || continueSession) args.push('resume', resumeId || '--last');
    return args;
  }
  const args = [];
  if (skipPermissions === true) args.push('--dangerously-skip-permissions');
  if (resumeId) args.push('--resume', resumeId);
  else if (continueSession) args.push('--continue');
  return args;
}

module.exports = { providers, providerFor, launchArgs, validId };
