// Reconnecting JSON WebSocket client with exponential backoff, hello replay, and heartbeat.

const MIN_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 8000;
const HEARTBEAT_MS = 20000;

export function createWsClient({
  url,
  buildHello,
  onStatus = () => {},
  onMessage = () => {},
  onClose = () => {},
} = {}) {
  let ws = null;
  let closedByUser = false;
  let reconnectTimer = null;
  let heartbeatTimer = null;
  let attempt = 0;

  function clearTimers() {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function startHeartbeat() {
    if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        send({ t: 'ping' });
      }
    }, HEARTBEAT_MS);
  }

  function scheduleReconnect() {
    if (closedByUser) return;
    const delay = Math.min(MAX_BACKOFF_MS, MIN_BACKOFF_MS * Math.pow(1.7, attempt));
    const jitter = delay * (0.85 + Math.random() * 0.3);
    attempt++;
    onStatus('reconnecting');
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, Math.round(jitter));
  }

  function connect() {
    if (closedByUser) return;
    clearTimers();
    onStatus(attempt === 0 ? 'connecting' : 'reconnecting');

    try {
      ws = new WebSocket(url);
    } catch {
      scheduleReconnect();
      return;
    }

    ws.addEventListener('open', () => {
      attempt = 0;
      onStatus('connected');
      const hello = buildHello?.();
      if (hello) send(hello);
      startHeartbeat();
    });

    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      if (msg.t === 'pong') return;
      onMessage(msg);
    });

    ws.addEventListener('close', (ev) => {
      clearTimers();
      onClose(ev);
      if (closedByUser) {
        onStatus('disconnected');
        return;
      }
      // Fatal protocol/room-full errors don't spin aggressively.
      if (ev.code === 4003 || ev.code === 4004) {
        onStatus('error');
        return;
      }
      scheduleReconnect();
    });

    ws.addEventListener('error', () => {
      // 'close' follows error and triggers reconnect.
    });
  }

  function send(payload) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  function close() {
    closedByUser = true;
    clearTimers();
    if (ws) {
      try {
        ws.close(1000, 'CLIENT_CLOSE');
      } catch {
        // ignore
      }
      ws = null;
    }
    onStatus('disconnected');
  }

  return {
    connect,
    send,
    close,
    get isOpen() {
      return !!ws && ws.readyState === WebSocket.OPEN;
    },
  };
}
