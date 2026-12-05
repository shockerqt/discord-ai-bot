// Puyo Puyo WebSocket protocol client over shared wsClient with ~15 Hz piece_state throttling.
import { CLIENT_MSG } from '../engine/index.js';
import { wsUrl } from '../../shared/client/urls.js';
import { createWsClient } from '../../shared/client/wsClient.js';

const PIECE_THROTTLE_MS = 66; // ~15 Hz

export function createPuyoNet({
  instanceId,
  playerId,
  getName,
  mode = 'local',
  onStatus = () => {},
  onWelcome = () => {},
  onState = () => {},
  onPieceState = () => {},
  onTurnResolved = () => {},
  onMatchEnd = () => {},
  onError = () => {},
} = {}) {
  const url = wsUrl('../ws', import.meta.url);

  let lastPieceSentAt = 0;
  let pendingPiece = null;
  let pieceTimer = null;

  const client = createWsClient({
    url,
    buildHello: () => ({
      t: CLIENT_MSG.HELLO,
      instanceId,
      playerId,
      name: getName(),
      mode,
    }),
    onStatus,
    onMessage(msg) {
      switch (msg.t) {
        case 'welcome':
          onWelcome(msg);
          break;
        case 'state':
          onState(msg);
          break;
        case 'piece_state':
          onPieceState(msg);
          break;
        case 'turn_resolved':
          onTurnResolved(msg);
          break;
        case 'match_end':
          onMatchEnd(msg);
          break;
        case 'error':
          onError(msg);
          break;
      }
    },
  });

  function flushPiece() {
    if (!pendingPiece) return;
    const payload = pendingPiece;
    pendingPiece = null;
    lastPieceSentAt = performance.now();
    client.send({ t: CLIENT_MSG.PIECE_STATE, ...payload });
  }

  function sendPieceState(piece) {
    pendingPiece = piece;
    const now = performance.now();
    const wait = PIECE_THROTTLE_MS - (now - lastPieceSentAt);
    if (wait <= 0) {
      if (pieceTimer !== null) {
        clearTimeout(pieceTimer);
        pieceTimer = null;
      }
      flushPiece();
    } else if (pieceTimer === null) {
      pieceTimer = setTimeout(() => {
        pieceTimer = null;
        flushPiece();
      }, wait);
    }
  }

  function sendLockPiece(payload) {
    pendingPiece = null;
    if (pieceTimer !== null) {
      clearTimeout(pieceTimer);
      pieceTimer = null;
    }
    return client.send({ t: CLIENT_MSG.LOCK_PIECE, ...payload });
  }

  function sendSetMode(gameMode) {
    return client.send({ t: CLIENT_MSG.SET_MODE, mode: gameMode });
  }

  function sendRename(name) {
    return client.send({ t: CLIENT_MSG.RENAME, name });
  }

  function sendJoinQueue() {
    return client.send({ t: CLIENT_MSG.JOIN_QUEUE });
  }

  function sendLeaveQueue() {
    return client.send({ t: CLIENT_MSG.LEAVE_QUEUE });
  }

  function sendRematch() {
    return client.send({ t: CLIENT_MSG.REMATCH });
  }

  function close() {
    if (pieceTimer !== null) {
      clearTimeout(pieceTimer);
      pieceTimer = null;
    }
    client.close();
  }

  client.connect();

  return {
    sendSetMode,
    sendPieceState,
    sendLockPiece,
    sendRename,
    sendJoinQueue,
    sendLeaveQueue,
    sendRematch,
    close,
    get isOpen() {
      return client.isOpen;
    },
  };
}
