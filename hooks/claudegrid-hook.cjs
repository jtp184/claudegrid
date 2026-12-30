// ClaudeGrid event bridge. Installed as a standalone file, including from npx.
// Keep this dependency-free and silent. Hook stdout can affect the agent.
const http = require('node:http');
const https = require('node:https');

function port(value = process.env.CLAUDEGRID_PORT || '3333') {
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
    throw new Error('Port must be an integer from 1 to 65535');
  }
  return Number(value);
}

function localUrl(value) {
  return `http://127.0.0.1:${port(value)}`;
}

function eventUrl(fallback = localUrl()) {
  const base = process.env.CLAUDEGRID_URL || (process.env.CLAUDEGRID_PORT ? localUrl() : fallback);
  const url = new URL(base);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('CLAUDEGRID_URL must be an HTTP(S) base URL without credentials, query or fragment');
  }
  url.pathname = url.pathname.replace(/\/+$/, '') + '/api/events';
  return url;
}

// Only send fields used by the dashboard. Prompts, command arguments,
// transcripts, file contents and tool output stay with the agent.
function metadata(input, provider) {
  const event = { provider };
  for (const key of ['session_id', 'hook_event_name', 'cwd', 'tool_name', 'tool_use_id',
    'notification_type', 'agent_id', 'agent_type', 'parent_session_id']) {
    if (typeof input[key] === 'string') event[key] = input[key].slice(0, 4096);
  }
  // Both providers can report a compacted context as another SessionStart
  // on the same thread. It must never reset the turn or rebind the terminal.
  if (event.hook_event_name === 'SessionStart' && input.source === 'compact') event.hook_event_name = 'PostCompact';
  if (event.hook_event_name === 'PreCompact' && ['manual', 'auto'].includes(input.trigger)) event.trigger = input.trigger;
  const file = input.tool_input?.file_path || input.tool_input?.path;
  if (typeof file === 'string') event.tool_input = { file_path: file.slice(0, 4096) };
  const result = input.tool_response;
  if (input.tool_use_blocked || input.hook_event_name === 'PostToolUseFailure' ||
      result?.isError || result?.is_error || (typeof result?.exit_code === 'number' && result.exit_code !== 0)) {
    event.tool_use_blocked = true;
  }
  return event;
}

async function send([provider = 'claude', fallback]) {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 16 * 1024 * 1024) return;
    chunks.push(chunk);
  }
  const event = metadata(JSON.parse(Buffer.concat(chunks)), provider);
  if (!event.session_id || !event.hook_event_name) return;
  const url = eventUrl(fallback);
  const headers = { 'Content-Type': 'application/json' };
  headers['X-ClaudeGrid-Session'] = process.env.CLAUDEGRID_SESSION_ID || 'observed';
  // Only the local server can look up the caller. A provider's shared daemon
  // can inherit a different terminal's TMUX_PANE, so never forward it as a target.
  if (headers['X-ClaudeGrid-Session'] === 'observed' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    headers['X-ClaudeGrid-Parent-Pid'] = String(process.ppid);
  }
  const transport = url.protocol === 'https:' ? https : http;
  const family = url.hostname === 'localhost' ? 4 : 0;
  const request = transport.request(url, { method: 'POST', headers, family, agent: false }, res => res.resume());
  request.on('error', () => {});
  request.end(JSON.stringify(event));
}

if (require.main === module) {
  // A missing server, broken pipe or stalled DNS lookup must never block a turn.
  setTimeout(() => process.exit(0), 1500).unref();
  send(process.argv.slice(2)).catch(() => {});
}

module.exports = { port, localUrl, eventUrl, metadata };
