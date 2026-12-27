export class Connection {
  constructor(onMessage, onStatus) {
    this.onMessage = onMessage;
    this.onStatus = onStatus;
    this.attempt = 0;
    this.retry = this.connect.bind(this);
    this.visible = () => {
      if (!document.hidden && (!this.socket || Date.now() - this.lastSeen > 35000)) this.connect();
    };
    window.addEventListener('online', this.retry);
    document.addEventListener('visibilitychange', this.visible);
    this.connect();
  }

  connect() {
    this.reset();
    this.onStatus('Connecting');
    const url = new URL('/ws', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = this.socket = new WebSocket(url);
    this.lastSeen = Date.now();
    // Require a fresh snapshot even when a proxy accepts the handshake.
    this.timeout = setTimeout(() => this.disconnected(), 10000);
    socket.onclose = () => this.disconnected();
    socket.onerror = () => this.disconnected();
    socket.onmessage = ({ data }) => {
      let message;
      try { message = JSON.parse(data); }
      catch { return; }
      if (!message || typeof message !== 'object') return;
      if ((message.messageType === 'init' || message.type === 'sessions') && !Array.isArray(message.sessions)) {
        this.disconnected();
        return;
      }
      this.lastSeen = Date.now();
      if (message.messageType === 'init') {
        clearTimeout(this.timeout);
        clearInterval(this.heartbeat);
        this.attempt = 0;
        this.onMessage(message);
        this.onStatus('Connected');
        this.heartbeat = setInterval(() => {
          if (Date.now() - this.lastSeen > 35000) this.disconnected();
          else if (socket.readyState === WebSocket.OPEN) socket.send('{"type":"ping"}');
        }, 15000);
      } else if (this.heartbeat) this.onMessage(message);
    };
  }

  disconnected() {
    this.reset();
    this.onStatus('Reconnecting');
    const delay = Math.min(15000, 750 * 2 ** this.attempt++);
    this.timeout = setTimeout(this.retry, delay * (0.8 + Math.random() * 0.4));
  }

  reset() {
    clearInterval(this.heartbeat);
    this.heartbeat = null;
    clearTimeout(this.timeout);
    if (this.socket) {
      this.socket.onclose = this.socket.onerror = this.socket.onmessage = null;
      this.socket.close();
      this.socket = null;
    }
  }

  dispose() {
    this.reset();
    window.removeEventListener('online', this.retry);
    document.removeEventListener('visibilitychange', this.visible);
  }
}
