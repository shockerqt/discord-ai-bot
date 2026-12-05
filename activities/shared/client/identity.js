// Per-tab player identity (sessionStorage) + persistent sanitized display name (localStorage).
// No Discord OAuth required; two local tabs automatically become two distinct players.

const PLAYER_ID_KEY = 'lumi_arcade_player_id';
const DISPLAY_NAME_KEY = 'lumi_arcade_display_name';

function generatePlayerId() {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  }
  const bytes = new Uint8Array(8);
  globalThis.crypto?.getRandomValues?.(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('') || `p${Date.now().toString(36)}`;
}

export function sanitizeDisplayName(value, fallback = 'Player') {
  if (typeof value !== 'string') return fallback;
  const cleaned = value
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 20);
  return cleaned || fallback;
}

function safeStorageGet(storage, key) {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function safeStorageSet(storage, key, val) {
  try {
    storage?.setItem(key, val);
  } catch {
    // Sandboxed iframes or private mode may deny storage access.
  }
}

let cachedPlayerId = null;

export function getPlayerId() {
  if (cachedPlayerId) return cachedPlayerId;
  let id = safeStorageGet(globalThis.sessionStorage, PLAYER_ID_KEY);
  if (!id || !/^[A-Za-z0-9_-]{4,64}$/.test(id)) {
    id = generatePlayerId();
    safeStorageSet(globalThis.sessionStorage, PLAYER_ID_KEY, id);
  }
  cachedPlayerId = id;
  return id;
}

export function getDisplayName() {
  const pid = getPlayerId();
  const fallback = `Player-${pid.slice(0, 4).toUpperCase()}`;
  const stored = safeStorageGet(globalThis.localStorage, DISPLAY_NAME_KEY);
  return sanitizeDisplayName(stored, fallback);
}

export function setDisplayName(name) {
  const pid = getPlayerId();
  const fallback = `Player-${pid.slice(0, 4).toUpperCase()}`;
  const clean = sanitizeDisplayName(name, fallback);
  safeStorageSet(globalThis.localStorage, DISPLAY_NAME_KEY, clean);
  return clean;
}

export function getIdentity() {
  return {
    playerId: getPlayerId(),
    name: getDisplayName(),
  };
}
