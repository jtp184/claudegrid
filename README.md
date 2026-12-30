# ClaudeGrid

Watch **Codex** and **Claude Code** work side by side on a local, Tron-inspired grid. Each session has a floating Bit with tools and subagents in orbit. Connect an existing tmux pane or launch a session here to read its terminal, send a prompt or review a permission request.

![Three Bits above the grid. A tool just finished on the left, the middle session is idle, and the session on the right needs input.](example.png)

## Try the grid

You need Node.js 18.18 or newer, npm and a current browser.

```sh
git clone https://github.com/jtp184/claudegrid.git
cd claudegrid
npm ci
npm start
```

Open the [dashboard](http://127.0.0.1:3333) or try the [interactive preview](http://127.0.0.1:3333/demo.html) without an agent, account or hooks. The browser loads all assets locally and can draw the grid without WebGL.

Press **1** through **6** in the preview to see how a Bit responds.

| Key | What you see | What it means |
| --- | --- | --- |
| 1 | Gold diamond | A tool succeeded. The Bit flashes gold, then returns to work. |
| 2 | Slowly turning, translucent cyan Bit | The agent is ready for a prompt. |
| 3 | Brief red-orange starburst | A tool failed or was blocked. Look in **Activity** for the event. |
| 4 | Brighter, faster cyan Bit | The agent is working. White satellites are tools and smaller cyan Bits are subagents. |
| 5 | Steady red-orange starburst | The agent is waiting for input. Check **Sessions** or the original terminal. |
| 6 | [Red starburst that breaks apart and reforms](http://127.0.0.1:3333/demo.html#compacting) | The agent is compacting context. An active turn resumes working when compaction finishes. |

## Connect your agents

Install and sign in to the CLIs you use. You can observe sessions without tmux, including on native Windows. To launch and control sessions from the browser, use **tmux 3.2 or newer** on Linux, macOS or WSL. Managed Codex sessions need a CLI that supports `--no-daemon`.

1. In a second terminal in the checkout, run `npm run setup`. This installs both providers’ hooks and exits. To configure one provider, run `npm run setup -- --provider codex` or `npm run setup -- --provider claude`.
2. Restart your agent. In Codex, open `/hooks` to review and trust the ClaudeGrid commands. In Claude Code, check `/hooks` and start a new conversation.
3. Send a prompt in that terminal. Open **Activity** to see the events arrive and **Sessions** to find your agent under **Observed**.

**Upgrading?** Restart ClaudeGrid and rerun `npm run setup` (or `claudegrid setup` for an installed CLI) to install the compaction hooks and update the bridge. Keep your previous provider and port options. Restart the agent and review changed commands in `/hooks`.

Run `npm run doctor` to check the installed commands, executables and server connection. The [hook guide](docs/hooks.md) covers settings files, the metadata each hook sends and a way to test delivery without a real prompt.

**Keep the local port private.** ClaudeGrid listens on `127.0.0.1` and has no login. Anyone with access to the service can connect eligible panes, read terminal output and send commands as the account running ClaudeGrid. Hook events can include file paths. The terminal can contain prompts, code and credentials.

To open the dashboard on another device, Linux users can add the [password-protected Wi-Fi proxy](systemd/wlan/README.md). It serves HTTPS and secure WebSockets on the selected Wi-Fi network. The local dashboard and agent hooks keep using loopback.

## Work with sessions

Open **Sessions** on the left or select the green session count. Hover over a Bit or focus it with Tab to see its name, provider and state. On desktop, the most recent file or working directory appears below it. Drag the grid to orbit, scroll to zoom and choose **Fit sessions** to reset the view.

![ClaudeGrid with the Sessions panel on the left, the event log on the right and a managed Codex terminal below the grid. The hovered Claude Code session shows its last file.](docs/assets/terminal.png)

**Observed** sessions come from terminals you started elsewhere. When an agent exits, its Bit shatters. A completed turn leaves the Bit idle. On Linux, macOS and WSL, ClaudeGrid also checks for the local agent process every half second in case the end hook is missing or delayed. After a server restart, the next hook event brings a live session back.

**Connect an existing pane.** Start Codex or Claude Code in tmux and send a prompt. Under **Observed**, choose **Connect tmux** or select the Bit. Check the session, window and pane, then choose **Connect**. The terminal becomes available to all dashboard clients. **Disconnect** returns to observation and leaves the pane running. This connection lasts only until you disconnect, the agent ends or ClaudeGrid restarts.

When several Codex clients share a daemon and directory, choose the correct pane to identify which process to watch. To check the pane’s IDs, open the tmux command prompt (by default **Ctrl+B**, then **:**) and enter `display-message '#S · #{window_id} · #{pane_id}'`. Running `codex --no-daemon` gives each terminal its own hook process tree. Unrecognized terminals stay read-only.

**Managed** sessions run in dedicated tmux panes. Choose **New session**, pick Codex (the default) or Claude Code, and enter a working directory. You can continue the last conversation in that directory. Select the Bit to open **Terminal**.

- **Send a prompt.** Enter sends, Shift+Enter adds a line and **Cancel** sends Escape to Codex or Ctrl+C to Claude Code. The tab keeps a separate draft for each session while you switch terminals or reconnect.
- **Answer a request.** ClaudeGrid shows options when it recognizes a live permission menu. Choose **Review later** to leave it pending, then **Review** in Sessions to reopen it. **Attach** gives you the tmux command for sign-in, workspace trust and other interactive menus.
- **Recover an offline managed session.** The green badge counts live sessions. Offline records stay in Sessions so you can inspect the last output after a failed launch. **Restart** resumes the linked provider conversation when available and starts a new one otherwise.
- **Delete a managed session.** This closes the managed pane and removes its record. Other panes you added stay open. Legacy shell-backed sessions are read-only until relaunched, and deleting one closes its entire tmux session.

**Activity** keeps the latest 100 events in this tab. The speaker cycles through off, responses only and all events. When a turn ends, the Bit goes translucent immediately, even during a tool flash.

**Compacting** means the agent is summarizing its context. The Bit holds the red starburst until the agent finishes, then breaks apart and reforms in place. You can keep the terminal open. With reduced motion enabled, the Bit changes shape without the burst.

<details>
<summary>See the phone layout with a Claude Code terminal</summary>

On a small screen, **Sessions**, **Terminal** and **Activity** move to the bottom. Tap a Bit or its label to select it. Tap **+** to start a session.

<img src="docs/assets/mobile.png" width="320" alt="Narrow ClaudeGrid window with three labeled Bits, a Claude Code terminal and three bottom navigation buttons.">

</details>

## Install the CLI

For a checkout you plan to keep, run `npm link` after `npm ci` with a user-writable global npm prefix. You can also use `node bin/claudegrid.js` wherever the examples below say `claudegrid`.

To install from an archive, build it in the repository and copy it to the destination machine if needed. npm installs the runtime dependencies there. Installing the package leaves your hooks and services untouched.

```sh
npm pack
npm install --global ./claudegrid-1.0.0.tgz
claudegrid setup
claudegrid start
```

### Start at login

Stop any foreground server with Ctrl+C first. The installer checks the port and waits for the service to respond.

```sh
claudegrid daemon install --dry-run
claudegrid daemon install
claudegrid doctor
claudegrid daemon status
```

| Platform | Login service |
| --- | --- |
| Linux | systemd user unit |
| macOS | LaunchAgent in the logged-in GUI session |
| Windows | PowerShell and Task Scheduler for observation |
| WSL | systemd user unit where available. Otherwise use `claudegrid start`. For managed sessions, run ClaudeGrid, tmux and your agents in the same distribution. |

Use `claudegrid daemon logs` to follow the log. The same command group supports `stop`, `start` and `restart`. Repeat `daemon install` if the CLI or Node moves. Run `setup` again after a hook bridge update.

<details>
<summary>Linux system service and migration</summary>

To install a system unit from the checkout, run `sudo node bin/claudegrid.js daemon install --system --user "$USER"`. The service runs as the named non-root user. Run hook setup as that user and add `--system` to subsequent daemon commands.

To migrate an existing system unit to a login service, check active sessions first. Run `sudo node bin/claudegrid.js daemon uninstall --system` before installing the user service.

</details>

## Configuration and troubleshooting

Run one server per data directory. If you change the port, match the server and hooks, then reopen existing agents.

```sh
claudegrid setup --port 4040
claudegrid daemon install --port 4040
claudegrid doctor --port 4040
```

For a foreground server on that port, use `claudegrid start --port 4040` in place of the daemon install step.

| Environment variable | Purpose |
| --- | --- |
| `CLAUDEGRID_PORT` | Server and hook port. Defaults to `3333`. |
| `CLAUDEGRID_URL` | Hook destination override. Use only a trusted base URL. |
| `CODEX_HOME`, `CLAUDE_CONFIG_DIR` | Provider settings folders. Default to `~/.codex` and `~/.claude`. |
| `CLAUDEGRID_HOME` | App folder. Defaults to `~/.claudegrid`. |
| `CLAUDEGRID_DATA_DIR` | Folder for `sessions.json`. Defaults to `data` under the app folder. |
| `CLAUDEGRID_CODEX_BIN`, `CLAUDEGRID_CLAUDE_BIN`, `CLAUDEGRID_TMUX_BIN` | Explicit paths to executables when the service has a different `PATH`. |

- **Connected but no activity?** Run `claudegrid doctor`. If the hook commands are stale, run `claudegrid setup` again. Restart the CLI and check `/hooks`. The doctor can check files on disk, but only the agent can confirm trust.
- **Agent exited?** Check the last terminal output and `claudegrid daemon logs`. Verify the executable paths and sign-in for the account running the service before restarting the session.

### Uninstall

Delete any unwanted managed sessions in the dashboard first. Skip steps for components you did not install. These commands leave managed session records and provider conversation histories in place.

```sh
claudegrid daemon uninstall
claudegrid hooks uninstall
npm uninstall --global claudegrid
```

## Development

```sh
npm test
npx playwright install chromium
npm run test:browser
npm run test:pack
npm run screenshot
```

The core tests exercise real tmux isolation when available. On Linux with the optional Wi-Fi dependencies, they also test nginx authentication on an isolated loopback address. The package test installs a temporary archive and checks both hook integrations. See the [HTTP and WebSocket reference](docs/CONTROL.md) for the session model and control endpoints.

The browser tests and screenshots use isolated, synthetic sessions. Set `CHROMIUM_PATH` to use an existing Chromium executable. To test another engine, install it with Playwright and set `CLAUDEGRID_BROWSER` to `firefox` or `webkit`.

After a visual change, `npm run screenshot` regenerates [the grid](example.png), [desktop terminal](docs/assets/terminal.png) and [phone layout](docs/assets/mobile.png) from the running UI.

[MIT license](LICENSE)
