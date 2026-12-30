# Local control API

The CLI binds to `http://127.0.0.1:3333` by default. Only use this API on a trusted machine. It grants access to managed agent terminals and eligible external tmux panes. Requests need a loopback Host header. Browsers must use the same origin. Cross-site requests are rejected.

## Session identity

Use `session.id` for every control operation. Managed rows have a stable grid ID, provider (`codex` or `claude`), name, directory, tmux session and pane, and a nullable `providerSessionId`. For old Claude clients the same external ID is exposed as `claudeSessionId`. A session's state can be `idle`, `working`, `compacting`, `waiting` or `offline`.

- A managed launch registers the row before starting tmux. The bridge sends `CLAUDEGRID_SESSION_ID` as `X-ClaudeGrid-Session` so two terminals in the same directory can be distinguished. A new `SessionStart` can change the provider thread without changing the grid ID.
- Hooks started elsewhere send `X-ClaudeGrid-Session: observed`. Observed IDs are `<provider>:<providerSessionId>`. These rows are read-only until connected to a verified tmux pane. They disappear on `SessionEnd`, [local agent exit](hooks.md#events-and-privacy) or server shutdown.
- Legacy events without the header first match a live provider thread. Directory linking is a fallback for a single unlinked live candidate of that provider. Old rows and events without a provider default to Claude Code.
- New launches default to Codex. Each Codex pane uses `--no-daemon --no-alt-screen` to isolate hook environments. A linked restart uses `codex resume <id>` or `claude --resume <id>`. Without a linked ID, restart starts a new conversation.

## HTTP

Use `Content-Type: application/json` for request bodies, up to 1 MiB. URL-encode the grid ID in paths. Successful responses contain `{"ok":true}` plus the indicated fields, except health which returns the report directly. Errors contain `{"ok":false,"error":"…"}`.

| Method and path | Body or parameters | Response |
| --- | --- | --- |
| `GET /api/health` | None | Name, version, PID, service mode, status, default provider, client and live session counts |
| `GET /api/sessions` | None | `sessions` including offline managed sessions |
| `POST /api/sessions` | Optional `name`, `directory`, `provider`, `continueSession`, `skipPermissions` | New `session` |
| `GET /api/sessions/:id` | None | `session` |
| `POST /api/sessions/:id/connect` | `paneId` from an observed session’s `tmuxChoices[].id` | Connected `session` |
| `POST /api/sessions/:id/disconnect` | None | Read-only observed `session`, leaving tmux running |
| `PATCH /api/sessions/:id` | `name`, 1 to 100 characters | Updated `session` |
| `DELETE /api/sessions/:id` | None | Closes the managed pane (whole session for legacy records) and removes the record |
| `GET /api/sessions/:id/output` | `lines` from 1 to 2000, default 100 | Plain text `output` |
| `POST /api/sessions/:id/prompt` | Nonempty `prompt` string | Updated `session` |
| `POST /api/sessions/:id/cancel` | None | Sends Escape to Codex or Ctrl+C to Claude Code and returns `session` |
| `POST /api/sessions/:id/permission` | `response` from a displayed option and its `permissionId` | Updated `session` |
| `POST /api/sessions/:id/restart` | None | Relaunched offline `session` |
| `POST /api/sessions/:id/link` | `providerSessionId` or legacy `claudeSessionId` | Linked `session` |
| `POST /api/events` | [Hook metadata](hooks.md) including `session_id` and `hook_event_name` | Acknowledgment |

The working directory must exist on the server and defaults to the server's current directory. `~` expands to the server account's home. Both boolean options default to false. `continueSession` asks the CLI for the last session in this folder. Only Claude Code accepts `skipPermissions: true`, which disables its normal permission checks for that launch.

### Connecting an observed terminal

When the local tmux server reports a matching foreground agent, the row includes `tmuxChoices`. Each choice has an opaque `id`, a display name in `tmuxSession` and a window and pane ID in `tmuxPane`. Send only the chosen `id` as `paneId`. The server checks the live process and target again. A stale or unavailable choice returns `409`. An unconnected pane’s output is never captured.

A connected row retains `observed: true` and adds `tmuxSession`, `tmuxSessionId` and `tmuxPane`. All clients can now read output, send prompts, cancel or answer verified permissions. Rename, link, restart and delete remain exclusive to managed sessions. Connections are in memory. Disconnecting revokes terminal access for all clients. It sends no input and leaves the process running.

```sh
curl -sS http://127.0.0.1:3333/api/health
curl -sS http://127.0.0.1:3333/api/sessions
```

The following request **starts an agent** in a managed tmux pane.

```sh
curl -sS -H 'Content-Type: application/json' \
  -d '{"provider":"codex","name":"Review","directory":"~"}' \
  http://127.0.0.1:3333/api/sessions
```

A `400` indicates invalid input, `404` an unknown session or path, `409` a state conflict or stale permission, `413` an oversized request and `415` an unsupported media type. On a timeout, check the latest session and terminal state before resending a prompt. An acknowledgment indicates delivery to tmux. Results arrive through hooks and terminal output.

## WebSocket

Connect to `/ws` on the same host. The initial `messageType: "init"` includes a complete `sessions` snapshot. Subsequent `type: "sessions"` messages replace that snapshot. Hook events use `messageType: "event"`, provider metadata and `gridSessionId`. There is no history replay on reconnect.

`PreCompact` puts the session in `compacting` until the provider reports completion. The server emits one `PostCompact` event for the first matching `PostCompact` or `SessionStart` with `source: "compact"`. The next snapshot restores `working` for a running turn or `idle` for a manual `/compact` or a session that was already idle. The session ID, connected terminal and active subagents stay in place. If the turn stops or is interrupted before compaction finishes, the session goes idle without a completion event.

| Client `type` | Other fields | Server `type` |
| --- | --- | --- |
| `ping` | None | `pong` |
| `get_sessions` | None | `sessions` |
| `send_prompt` | `sessionId`, `prompt` | `prompt_sent` |
| `cancel` | `sessionId` | `cancelled` |
| `permission_response` | `sessionId`, `permissionId`, `response` | `permission_sent` |

The server sends `type: "error"` with an `error` string on failure. Messages are capped at 1 MiB. The server checks protocol pongs every 30 seconds. Reconnect with backoff and wait for the new snapshot before enabling controls. Activity messages and snapshots can arrive before an action acknowledgment.

## Terminal and permission lifecycle

Managed panes are addressed by exact tmux session, window and pane IDs. The server serializes control actions per session. A failed pane on tmux 3.2 or newer stays readable with `exitStatus`. Restart can respawn that pane only if it is still dead. Older shell-backed sessions have no pane ID and must be controlled by attaching in tmux.

For external panes, the server checks the foreground agent before each capture, paste and key, including the Enter after a paste. tmux checks the server, session, window, pane, pane process and current command before running the operation. Leave copy mode and turn off synchronized panes to use these controls. When an agent exits without an end hook, the dashboard receives `SessionEnd` before the updated session snapshot. Managed records remain offline for restart.

A `waiting` state alone does not authorize a response. A recognized live menu adds `session.permission` with `id` and `prompt`. The prompt holds `text` and an `options` array of `{ number, label }`. The server also emits `type: "permission_prompt"` with `sessionId`, `permissionId` and `options` containing the prompt object. Send the selected `number` as a string. The server re-reads the pane and verifies the menu before sending a key. For unrecognized, translated or interactive menus, attach directly in tmux.
