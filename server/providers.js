const os = require('node:os');
const path = require('node:path');

const common = [
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PermissionRequest',
  'SubagentStart', 'SubagentStop', 'Stop', 'Interrupt', 'SessionEnd'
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
  if (!Object.hasOwn(providers, id)) throw new Error('Provider must be codex or claude');
  return providers[id];
}

module.exports = { providers, providerFor };
