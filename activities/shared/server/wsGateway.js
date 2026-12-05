// Single WebSocket upgrade gateway routing /activities/<gameId>/ws to registered games.
// Enforces payload limits, hello timeout, per-room socket cap, rate limiting, and heartbeat pings.
import { WebSocketServer } from 'ws';
import {
  sanitizeRoomId,
  sanitizePlayerId,
  sanitizeName,
  safeParseJson,
  makeRateLimiter,
} from './validation.js';

const WS_PATH_RE = /^\/activities\/([a-z0-9-]+)\/ws$/;

export function createWsGateway({
  games = [],
  registry,
  heartbeatMs = 25000,
  helloTimeoutMs = 5000,
  maxSocketsPerRoom = 32,
  maxPayload = 4096,
  rateLimit = { capacity: 40, refillPerSec: 40, abuseThreshold: 20 },
  clock = {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (id) => clearInterval(id),
  },
} = {}) {
  const gamesById = new Map();
  for (const g of games) gamesById.set(g.id, g);

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload,
    perMessageDeflate: false,
  });

  let heartbeatTimer = null;

  function startHeartbeat() {
    if (heartbeatTimer !== null) return;
    heartbeatTimer = clock.setInterval(() => {
      for (const ws of wss.clients) {
        if (ws.isAlive === false) {
          ws.terminate();
          continue;
        }
        ws.isAlive = false;
        try {
          ws.ping();
        } catch {
          ws.terminate();
        }
      }
    }, heartbeatMs);
    heartbeatTimer?.unref?.();
  }

  function stopHeartbeat() {
    if (heartbeatTimer !== null) {
      clock.clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function sendJson(ws, payload) {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify(payload));
    }
  }

  function onConnection(ws, game) {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    const limiter = makeRateLimiter({ ...rateLimit, now: clock.now });
    let room = null;
    let roomKey = null;
    let greeted = false;

    const helloTimer = clock.setTimeout(() => {
      if (!greeted) {
        ws.close(4001, 'HELLO_TIMEOUT');
      }
    }, helloTimeoutMs);

    function clearHelloTimer() {
      clock.clearTimeout(helloTimer);
    }

    ws.on('message', (raw) => {
      ws.isAlive = true;
      const limit = limiter.take(1);
      if (!limit.allowed) {
        if (limit.abusive) {
          ws.close(4008, 'RATE_LIMITED');
        }
        return;
      }

      const parsed = safeParseJson(raw, maxPayload);
      if (!parsed.ok) {
        sendJson(ws, { t: 'error', code: parsed.error, message: 'Malformed message' });
        return;
      }

      const msg = parsed.data;

      if (!greeted) {
        if (msg.t !== 'hello') {
          ws.close(4001, 'EXPECTED_HELLO');
          return;
        }
        const instanceId = sanitizeRoomId(msg.instanceId);
        const playerId = sanitizePlayerId(msg.playerId);
        if (!instanceId || !playerId) {
          ws.close(4002, 'INVALID_HELLO');
          return;
        }
        const name = sanitizeName(msg.name, `Player-${playerId.slice(0, 4)}`);
        const mode = msg.mode === 'discord' ? 'discord' : 'local';

        const key = `${game.id}:${instanceId}`;
        const res = registry.getOrCreate(key, (k) => game.createRoom(k, { instanceId }));
        if (!res.ok) {
          ws.close(4004, res.error);
          return;
        }
        if (res.room.socketCount() >= maxSocketsPerRoom) {
          ws.close(4003, 'ROOM_FULL');
          return;
        }

        greeted = true;
        clearHelloTimer();
        room = res.room;
        roomKey = key;
        registry.markActive(roomKey);
        room.handleJoin(ws, { instanceId, playerId, name, mode });
        return;
      }

      if (msg.t === 'ping') {
        sendJson(ws, { t: 'pong' });
        return;
      }

      room.handleMessage(ws, msg);
    });

    ws.on('close', () => {
      clearHelloTimer();
      if (room) {
        room.handleDisconnect(ws);
        if (room.socketCount() === 0 && roomKey) {
          registry.markEmpty(roomKey);
        }
      }
    });

    ws.on('error', () => {
      // Errors are followed by 'close'; swallow to prevent uncaught crashes.
    });
  }

  function handleUpgrade(req, socket, head) {
    const rawUrl = req.url || '';
    const pathname = rawUrl.split('?')[0];
    const match = WS_PATH_RE.exec(pathname);
    const game = match ? gamesById.get(match[1]) : null;
    if (!game) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
      onConnection(ws, game);
    });
  }

  function attach(httpServer) {
    startHeartbeat();
    registry.startSweep();
    httpServer.on('upgrade', handleUpgrade);
    httpServer.on('close', close);
    return () => {
      httpServer.off('upgrade', handleUpgrade);
      close();
    };
  }

  function close() {
    stopHeartbeat();
    registry.stopSweep();
    for (const ws of wss.clients) {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    }
    wss.close();
  }

  return {
    attach,
    handleUpgrade,
    close,
    wss,
  };
}
