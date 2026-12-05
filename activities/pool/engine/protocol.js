// Shared WebSocket protocol constants and pure validators/clampers.
// PURE module: no DOM, no Node APIs, no globals.
import { TABLE_W, TABLE_H } from './constants.js';
import { clamp } from './vector.js';

export const CLIENT_MSG = Object.freeze({
  HELLO: 'hello',
  AIM: 'aim',
  SHOOT: 'shoot',
  RENAME: 'rename',
  JOIN_QUEUE: 'join_queue',
  LEAVE_QUEUE: 'leave_queue',
  REMATCH: 'rematch',
  PING: 'ping',
});

export const SERVER_MSG = Object.freeze({
  WELCOME: 'welcome',
  STATE: 'state',
  AIM: 'aim',
  SHOT: 'shot',
  MATCH_END: 'match_end',
  ERROR: 'error',
  PONG: 'pong',
});

export const ROOM_PHASE = Object.freeze({
  WAITING: 'waiting',
  AIMING: 'aiming',
  SIMULATING: 'simulating',
  FINISHED: 'finished',
});

const TWO_PI = Math.PI * 2;
const ROOM_RE = /^[A-Za-z0-9_-]{1,64}$/;
const PLAYER_RE = /^[A-Za-z0-9_-]{1,64}$/;

function normalizeAngle(a) {
  let r = a % TWO_PI;
  if (r > Math.PI) r -= TWO_PI;
  if (r <= -Math.PI) r += TWO_PI;
  return r;
}

function parseCuePos(raw) {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'INVALID_CUE_POS' };
  const x = Number(raw.x);
  const y = Number(raw.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, error: 'INVALID_CUE_POS' };
  return {
    ok: true,
    value: { x: clamp(x, 0, TABLE_W), y: clamp(y, 0, TABLE_H) },
  };
}

function cleanString(v, maxLen) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, maxLen);
}

/**
 * Validates and normalizes an incoming client message object, stripping unknown keys
 * and clamping numerical values.
 * @returns {{ ok: true, msg: object } | { ok: false, error: string }}
 */
export function parseClientMessage(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'INVALID_MESSAGE' };
  }
  const t = raw.t;
  if (typeof t !== 'string') return { ok: false, error: 'MISSING_TYPE' };

  switch (t) {
    case CLIENT_MSG.HELLO: {
      const instanceId = cleanString(raw.instanceId, 64);
      const playerId = cleanString(raw.playerId, 64);
      const name = cleanString(raw.name, 20);
      const mode = raw.mode === 'discord' ? 'discord' : 'local';
      if (!ROOM_RE.test(instanceId)) return { ok: false, error: 'INVALID_INSTANCE_ID' };
      if (!PLAYER_RE.test(playerId)) return { ok: false, error: 'INVALID_PLAYER_ID' };
      return { ok: true, msg: { t, instanceId, playerId, name, mode } };
    }
    case CLIENT_MSG.AIM: {
      const angle = Number(raw.angle);
      const power = Number(raw.power);
      if (!Number.isFinite(angle)) return { ok: false, error: 'INVALID_ANGLE' };
      if (!Number.isFinite(power)) return { ok: false, error: 'INVALID_POWER' };
      const cp = parseCuePos(raw.cuePos);
      if (!cp.ok) return cp;
      const msg = { t, angle: normalizeAngle(angle), power: clamp(power, 0, 1) };
      if (cp.value) msg.cuePos = cp.value;
      return { ok: true, msg };
    }
    case CLIENT_MSG.SHOOT: {
      const angle = Number(raw.angle);
      const power = Number(raw.power);
      if (!Number.isFinite(angle)) return { ok: false, error: 'INVALID_ANGLE' };
      if (!Number.isFinite(power) || power <= 0) return { ok: false, error: 'INVALID_POWER' };
      const cp = parseCuePos(raw.cuePos);
      if (!cp.ok) return cp;
      const msg = { t, angle: normalizeAngle(angle), power: clamp(power, 0.001, 1) };
      if (cp.value) msg.cuePos = cp.value;
      return { ok: true, msg };
    }
    case CLIENT_MSG.RENAME: {
      const name = cleanString(raw.name, 20);
      if (!name) return { ok: false, error: 'INVALID_NAME' };
      return { ok: true, msg: { t, name } };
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
