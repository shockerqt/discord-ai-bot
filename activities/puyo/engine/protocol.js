// Pure Puyo Puyo protocol constants and strict client message validator/clamper.
import { COLS, TOTAL_ROWS, ROT_OFFSETS, MAX_DROP_BONUS } from './constants.js';

export const GAME_MODE = Object.freeze({
  ENDLESS: 'endless',
  VERSUS: 'versus',
});

export const ROOM_PHASE = Object.freeze({
  WAITING: 'waiting',
  PLAYING: 'playing',
  FINISHED: 'finished',
});

export const WIN_REASON = Object.freeze({
  TOP_OUT: 'TOP_OUT',
  FORFEIT: 'FORFEIT',
  MODE_SWITCH: 'MODE_SWITCH',
});

export const CLIENT_MSG = Object.freeze({
  HELLO: 'hello',
  SET_MODE: 'set_mode',
  PIECE_STATE: 'piece_state',
  LOCK_PIECE: 'lock_piece',
  RENAME: 'rename',
  JOIN_QUEUE: 'join_queue',
  LEAVE_QUEUE: 'leave_queue',
  REMATCH: 'rematch',
  PING: 'ping',
});

export const SERVER_MSG = Object.freeze({
  WELCOME: 'welcome',
  STATE: 'state',
  PIECE_STATE: 'piece_state',
  TURN_RESOLVED: 'turn_resolved',
  MATCH_END: 'match_end',
  ERROR: 'error',
  PONG: 'pong',
});

function isValidColRot(col, rot) {
  if (!Number.isInteger(col) || !Number.isInteger(rot)) return false;
  if (rot < 0 || rot > 3) return false;
  if (col < 0 || col >= COLS) return false;
  const satCol = col + ROT_OFFSETS[rot][0];
  if (satCol < 0 || satCol >= COLS) return false;
  return true;
}

/**
 * Validates and normalizes an incoming client WebSocket message.
 * Tightly clamps `dropBonus` to integer 0..MAX_DROP_BONUS and validates col/rot bounds.
 */
export function parseClientMessage(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'INVALID_MESSAGE' };
  }
  const { t } = raw;
  if (typeof t !== 'string') {
    return { ok: false, error: 'MISSING_TYPE' };
  }

  switch (t) {
    case CLIENT_MSG.SET_MODE: {
      if (raw.mode !== GAME_MODE.ENDLESS && raw.mode !== GAME_MODE.VERSUS) {
        return { ok: false, error: 'INVALID_MODE' };
      }
      return { ok: true, msg: { t, mode: raw.mode } };
    }

    case CLIENT_MSG.PIECE_STATE: {
      const { pairIndex, col, row, rot } = raw;
      if (!Number.isInteger(pairIndex) || pairIndex < 0) {
        return { ok: false, error: 'INVALID_PAIR_INDEX' };
      }
      if (!isValidColRot(col, rot)) {
        return { ok: false, error: 'INVALID_PLACEMENT' };
      }
      if (typeof row !== 'number' || !Number.isFinite(row) || row < 0 || row >= TOTAL_ROWS) {
        return { ok: false, error: 'INVALID_ROW' };
      }
      return {
        ok: true,
        msg: { t, pairIndex, col, row, rot },
      };
    }

    case CLIENT_MSG.LOCK_PIECE: {
      const { pairIndex, col, rot, dropBonus } = raw;
      if (!Number.isInteger(pairIndex) || pairIndex < 0) {
        return { ok: false, error: 'INVALID_PAIR_INDEX' };
      }
      if (!isValidColRot(col, rot)) {
        return { ok: false, error: 'INVALID_PLACEMENT' };
      }
      let clampedDropBonus = 0;
      if (dropBonus !== undefined) {
        if (typeof dropBonus !== 'number' || !Number.isFinite(dropBonus)) {
          return { ok: false, error: 'INVALID_DROP_BONUS' };
        }
        clampedDropBonus = Math.max(0, Math.min(MAX_DROP_BONUS, Math.floor(dropBonus)));
      }
      return {
        ok: true,
        msg: { t, pairIndex, col, rot, dropBonus: clampedDropBonus },
      };
    }

    case CLIENT_MSG.RENAME: {
      if (typeof raw.name !== 'string') {
        return { ok: false, error: 'INVALID_NAME' };
      }
      return { ok: true, msg: { t, name: raw.name } };
    }

    case CLIENT_MSG.JOIN_QUEUE:
    case CLIENT_MSG.LEAVE_QUEUE:
    case CLIENT_MSG.REMATCH:
    case CLIENT_MSG.PING:
      return { ok: true, msg: { t } };

    default:
      return { ok: false, error: 'UNKNOWN_TYPE' };
  }
}
