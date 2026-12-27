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
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) throw new Error(data.error || `Request failed (HTTP ${response.status})`);
      return data;
    } catch (error) {
      if (timeout.signal.aborted && !signal?.aborted) throw new Error('Request timed out. Check the server connection.');
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
      clearTimeout(timer);
    }
  }

  createSession(options) { return this.request('POST', '', '', options); }
  listSessions() { return this.request('GET'); }
  getSession(id) { return this.request('GET', id); }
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

  select(id) {
    if (this.id === id) return;
    this.id = id;
    this.pending?.abort();
    this.pending = null;
    clearTimeout(this.timer);
    this.render('');
    if (id) this.poll();
  }

  refresh(delay = 200) {
    if (!this.id) return;
    if (this.pending) {
      this.again = true;
      return;
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.poll(), delay);
  }

  async poll() {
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
