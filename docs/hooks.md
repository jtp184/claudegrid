# Connecting Codex and Claude Code

Run `claudegrid setup` from the same account that runs your agents. It configures both providers. Select one with `--provider codex` or `--provider claude`.

| Provider | Settings | Installed script |
| --- | --- | --- |
| Codex | `$CODEX_HOME/hooks.json`, normally `~/.codex/hooks.json` | `hooks/claudegrid-hook-codex.cjs` next to the settings file |
| Claude Code | `$CLAUDE_CONFIG_DIR/settings.json`, normally `~/.claude/settings.json` | `hooks/claudegrid-hook-claude.cjs` next to the settings file |

Setup validates all selected settings files before writing, preserves unrelated entries in shared hook groups and replaces each changed file atomically. A malformed file is left in place for repair. Repeating setup updates the bridge and its commands. On Windows, keep `node.exe` on the agent's PATH.

## Activate and check

1. Start the dashboard with `claudegrid start` or `claudegrid daemon install`.
2. Restart the CLI. Use `/hooks` in Codex to review and trust the installed commands. Trust is a separate user decision. Claude Code users can inspect `/hooks` in a new conversation.
3. Run `claudegrid doctor`. Check that the agent and server use the same account and port. The report checks the files on disk. It cannot confirm the agent has trusted or loaded them.
4. Open the Activity panel and use the agent. A session started outside ClaudeGrid appears under Observed.

```sh
claudegrid hooks status
claudegrid hooks install --provider codex --port 4040
claudegrid hooks uninstall --provider codex
```

For a non-default port, start the server with that port too. At delivery time `CLAUDEGRID_URL` takes precedence, followed by `CLAUDEGRID_PORT` and finally the URL saved during setup. Use a base URL such as `http://127.0.0.1:4040` without `/api/events`. Managed panes receive their local server's URL at launch. Reopen existing agents after changing ports.

The old `--install-hooks` and `--uninstall-hooks` CLI flags still work. `node hooks/install.js --uninstall` is also supported. Reinstall to replace older shell hooks with the standalone Node bridge.

## Events and privacy

| Events | Dashboard response |
| --- | --- |
| `SessionStart` | Link a managed thread or show an observed session |
| `UserPromptSubmit` | Mark the session working and clear prior activity |
| `PreToolUse`, `PostToolUse` | Show active tools and briefly signal results |
| `SubagentStart`, `SubagentStop` | Add or remove an orbiting agent |
| `PreCompact` | Hold a red starburst and show **Compacting** while the agent summarizes context |
| `PostCompact`, `SessionStart` with `source: "compact"` | Burst and reform the same Bit once, even if the agent sends both events |
| `PermissionRequest` | Show a waiting state. Only verified terminal menus can receive an answer |
| `Stop`, `Interrupt` | Clear transient work and show idle |
| `SessionEnd` | Remove an observed session or mark a managed one offline |
| `PostToolUseFailure`, `Notification` | Claude Code also reports failures, permission prompts and idle notifications |

The bridge reads one JSON object from stdin and posts selected metadata to `/api/events`. It forwards provider and session IDs, event names, working directory, tool and agent identifiers, file paths, notification type, compaction trigger (`auto` or `manual`) and failure status when available. Prompts, compaction instructions and summaries, tool arguments other than the file path, tool output and transcripts are excluded. File and folder names may still be sensitive.

For observed sessions on loopback, the bridge also sends its parent process ID in the `X-ClaudeGrid-Parent-Pid` header. The server uses `ps` to find the calling agent under its own account on Linux, macOS and WSL. It checks the process start time and terminal every half second. The process details stay in memory and are excluded from browser events and session snapshots. If the agent exits before `SessionEnd`, the server sends the same end event to the dashboard. Idle time alone never expires a session.

A shared Codex daemon can keep a thread loaded [after the client disconnects](https://developers.openai.com/codex/hooks/#sessionend). It can also inherit another terminal’s `TMUX_PANE`. ClaudeGrid looks for foreground Codex clients in the hook’s directory using `/proc` on Linux or `lsof` on macOS.

If several clients match, use **Connect tmux** to pick the correct pane. ClaudeGrid then watches that specific client for exit, even after you disconnect the controls. Without a selection, the Bit can remain until all matching clients exit or the end hook arrives. To give each terminal its own process tree, run `codex --no-daemon`.

On native Windows, with older hooks or when the process cannot be identified, observed sessions still rely on `SessionEnd`. Run `claudegrid setup` again after upgrading the bridge. Restart the agent and check `/hooks`.

The bridge is silent and makes no approval decisions. Invalid input, a server outage or an event over 16 MiB drops the event. A 1.5 second deadline bounds delivery. Delivery has no replay queue. Agent permissions and actions remain under the provider's control.

Browser prompts and captured terminal output travel through separate [local control endpoints](CONTROL.md) and can contain sensitive content. The server stores only managed session identity in its JSON file. tmux and each provider manage their own histories.

## Test event delivery without a real prompt

In a POSIX shell, send two synthetic events through the installed Codex bridge. Look for a new session in the dashboard before sending the second command. Use a different test ID if you already have one named `bridge-check`.

```sh
bridge="${CODEX_HOME:-$HOME/.codex}/hooks/claudegrid-hook-codex.cjs"
printf '%s' '{"session_id":"bridge-check","hook_event_name":"SessionStart"}' | CLAUDEGRID_SESSION_ID=observed node "$bridge" codex
printf '%s' '{"session_id":"bridge-check","hook_event_name":"SessionEnd"}' | CLAUDEGRID_SESSION_ID=observed node "$bridge" codex
```

These direct invocations use the default port or the environment overrides. For a custom port, set `CLAUDEGRID_PORT` first. This checks the bridge and network path independently of CLI trust.

For the full upstream contracts, see [Codex hooks](https://developers.openai.com/codex/hooks/) and [Claude Code hooks](https://code.claude.com/docs/en/hooks).
