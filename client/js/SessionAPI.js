export class SessionAPI {
  async request(method, id = '', action = '', body, signal) {
    const path = id ? '/' + encodeURIComponent(id) : '';
    const timeout = new AbortController();
    const abort = () => timeout.abort();
    const timer = setTimeout(abort, 15000);
    signal?.addEventListener('abort', abort, { once: true });
    try {
      const response = await fetch(`/api/sessions${path}${action}`, {
        method, signal: timeout.signal,
        headers: body && { 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body)
      });
      const data = await response.json().catch(error => {
        if (error instanceof SyntaxError) throw new Error(`Unexpected server response (HTTP ${response.status})`);
        throw error;
      });
      if (!response.ok || !data.ok) throw new Error(data.error || `Request failed (HTTP ${response.status})`);
      return data;
    } catch (error) {
      if (!signal?.aborted && (timeout.signal.aborted || error instanceof TypeError)) {
        const cause = timeout.signal.aborted ? 'Request timed out.' : 'Lost the connection to ClaudeGrid.';
        const hint = method === 'GET' ? 'Retrying…' : 'Check the session before retrying.';
        throw new Error(cause + ' ' + hint);
      }
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
      clearTimeout(timer);
    }
  }

  createSession(options) { return this.request('POST', '', '', options); }
  listSessions() { return this.request('GET'); }
  getSession(id) { return this.request('GET', id); }
  connectPane(id, paneId) { return this.request('POST', id, '/connect', { paneId }); }
  disconnectPane(id) { return this.request('POST', id, '/disconnect'); }
  sendPrompt(id, prompt) { return this.request('POST', id, '/prompt', { prompt }); }
  cancelSession(id) { return this.request('POST', id, '/cancel'); }
  deleteSession(id) { return this.request('DELETE', id); }
  restartSession(id) { return this.request('POST', id, '/restart'); }
  renameSession(id, name) { return this.request('PATCH', id, '', { name }); }
  linkSession(id, providerSessionId) { return this.request('POST', id, '/link', { providerSessionId }); }
  sendPermission(id, response, permissionId) {
    return this.request('POST', id, '/permission', { response, permissionId });
  }
  getOutput(id, lines = 200, signal) { return this.request('GET', id, '/output?lines=' + lines, undefined, signal); }
}

// One request at a time. Hook bursts request an earlier refresh, and a change
// of selection invalidates every pending response from the previous terminal.
export class OutputPoller {
  constructor(api, render) {
    this.api = api;
    this.render = render;
  }

  select(id, paused = false) {
    const changed = this.id !== id;
    if (!changed && this.paused === paused) return;
    this.id = id;
    this.paused = paused;
    this.pending?.abort();
    this.pending = null;
    this.due = null;
    clearTimeout(this.timer);
    if (changed) this.render('');
    if (id && !paused) this.poll();
  }

  refresh(delay = 200) {
    if (!this.id || this.paused) return;
    if (this.pending) {
      this.again = true;
      return;
    }
    // A steady stream of hooks must not postpone output indefinitely.
    const due = Date.now() + delay;
    if (this.due && this.due <= due) return;
    this.due = due;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.poll(), delay);
  }

  async poll() {
    this.due = null;
    const request = this.pending = new AbortController();
    this.again = false;
    try {
      const { output } = await this.api.getOutput(this.id, 200, request.signal);
      if (!request.signal.aborted) this.render(output);
    } catch (error) {
      if (!request.signal.aborted) this.render('', error.message);
    } finally {
      if (this.pending === request) {
        this.pending = null;
        this.refresh(this.again ? 200 : 3000);
      }
    }
  }
}
