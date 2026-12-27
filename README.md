# ClaudeGrid

ClaudeGrid is a local dashboard for **Codex** and **Claude Code**. See which sessions are working, waiting for approval or ready for another prompt. Launch a managed session to read its terminal and send prompts from the browser. Codex is the default.

![Codex and Claude Code sessions with live activity and terminal output](example.png)

## Start from source

Use Node.js 18.18 or newer, npm and a current browser. Install and sign in to the agents you use. For managed sessions, install tmux 3.2 or newer on Linux, macOS or WSL. Observation works without tmux, including on native Windows.

```sh
git clone https://github.com/jtp184/claudegrid.git
cd claudegrid
npm ci
npm run setup
npm start
```

1. Open [ClaudeGrid](http://127.0.0.1:3333). The [state preview](http://127.0.0.1:3333/demo.html) works without an agent. All scripts, fonts and graphics are served locally.
2. Restart your agents. In [Codex, open `/hooks`](https://developers.openai.com/codex/hooks/) to review and trust the ClaudeGrid commands. In [Claude Code](https://code.claude.com/docs/en/hooks), check `/hooks` and start a new conversation.
3. Start a turn in a connected terminal or choose **New session** in the dashboard. Use **Attach** for sign-in, workspace trust or any menu that needs the original terminal.

`npm run setup` installs both sets of hooks and exits. To configure just Codex, run `npm run setup -- --provider codex`. Use `claude` for Claude Code. Installing the npm package alone leaves your settings and services untouched.

**Local access only.** Anyone with access to this service can read managed terminal output and control agents as the account running ClaudeGrid. The CLI listens on `127.0.0.1` and rejects unrelated browser origins. There is no login or network authentication. Keep the port private on a trusted machine.

## Install a distributable package

From the repository, build an npm archive and install it in a user-writable npm prefix. The archive can be copied to another computer. npm installs the runtime dependencies on the destination.

```sh
npm pack
npm install --global ./claudegrid-1.0.0.tgz
claudegrid setup
claudegrid start
```

For a checkout that stays in place, `npm link` after `npm ci` also provides the CLI with a writable global npm prefix. Without a global command, use `node bin/claudegrid.js` in place of `claudegrid` in the examples below.

## Start at login

Stop a foreground server with Ctrl+C before installing the service. The installer checks the port and waits for the replacement server to respond.

```sh
claudegrid daemon install --dry-run
claudegrid daemon install
claudegrid doctor
claudegrid daemon status
```

| Platform | Login service | Managed agents |
| --- | --- | --- |
| Linux | systemd user unit | tmux in the same account |
| macOS | LaunchAgent in the logged-in GUI session | tmux in the same account |
| Windows | PowerShell and Task Scheduler | Run ClaudeGrid, both CLIs and tmux inside WSL for control |
| WSL | systemd user unit when available, otherwise `claudegrid start` | tmux inside the distribution |

Use `claudegrid daemon stop`, `start` or `restart` to manage the server. `claudegrid daemon logs` follows the service log. Re-run `daemon install` after moving the CLI or changing the Node path. Run `setup` again after updating the bridge.

For a Linux system service, install explicitly as an administrator with `sudo node bin/claudegrid.js daemon install --system --user "$USER"` from the checkout. The unit runs as the named non-root account. Add `--system` to subsequent daemon commands. Run hook setup as the agent user. To switch from the original system service to a login service, first run `sudo node bin/claudegrid.js daemon uninstall --system`. Check active sessions before stopping an older installation.

## Use the dashboard

- **Observed** sessions come from terminals you started. They are read-only, live in memory and disappear on `SessionEnd`. A new event brings them back after a server restart.
- **Managed** sessions run the selected CLI directly in a dedicated tmux pane. Choose a directory, optionally continue the last conversation there, then use **Terminal**. Enter sends a prompt and Shift+Enter adds a line. **Cancel** sends Ctrl+C. Drafts stay in the tab while you switch sessions.
- **Needs input** can open a permission dialog for a recognized menu. Review the command in context. **Review later** keeps it in Sessions. Use **Attach** if the agent needs a choice the dashboard cannot display.
- **Restart** reopens an offline session using its linked provider thread when available. **Delete** closes the managed pane and removes the dashboard record. Additional panes you opened in tmux stay alive. Older shell-backed sessions are read-only until relaunched and are deleted as a whole.
- Drag to orbit, scroll to zoom and use **Fit sessions** to reset. The grid respects reduced motion. The sound button cycles through off, responses only and all events. **Activity** holds the last 100 events in the tab.

## Configuration and troubleshooting

```sh
claudegrid setup --port 4040
claudegrid daemon install --port 4040
claudegrid doctor --port 4040
```

For a foreground server, use `claudegrid start --port 4040`. A custom port needs to match on both sides. See [hook setup and event delivery](docs/hooks.md) for config locations, event fields and a local test.

| Variable | Purpose |
| --- | --- |
| `CLAUDEGRID_PORT` | Server and hook port, default `3333` |
| `CLAUDEGRID_URL` | Hook base URL override. Only use a destination you trust |
| `CODEX_HOME`, `CLAUDE_CONFIG_DIR` | Provider settings folders, default `~/.codex` and `~/.claude` |
| `CLAUDEGRID_HOME` | App folder, default `~/.claudegrid` |
| `CLAUDEGRID_DATA_DIR` | Folder for `sessions.json`, default `data` under the app folder |
| `CLAUDEGRID_CODEX_BIN`, `CLAUDEGRID_CLAUDE_BIN`, `CLAUDEGRID_TMUX_BIN` | Explicit executable paths when the login service has a different PATH |

Run `claudegrid doctor` to check executables, installed hook commands, destinations and server health. If the dashboard connects but sessions stay idle, check hook trust and restart the affected CLI. Use a recent Codex CLI with `--no-daemon` support. If an agent exits, inspect its last output and fix the underlying connection or credentials before restarting. Run one server per data directory.

## Uninstall

```sh
claudegrid daemon uninstall
claudegrid hooks uninstall
npm uninstall --global claudegrid
```

Skip the service or global uninstall steps when running only from source. This leaves managed session records and provider conversation history in place. Delete any unwanted managed sessions in the dashboard first.

## Development

```sh
npm test
npx playwright install chromium
npm run test:browser
npm run test:pack
npm run screenshot
```

The core tests include real tmux isolation when available. The browser tests and screenshot use synthetic agents. Set `CHROMIUM_PATH` to use an existing Chromium executable. To exercise another engine, install it with Playwright and set `CLAUDEGRID_BROWSER` to `firefox` or `webkit`.

The package test installs a temporary tarball and checks both integrations. See the [HTTP and WebSocket reference](docs/CONTROL.md) for the shared session model.

[MIT license](LICENSE)
