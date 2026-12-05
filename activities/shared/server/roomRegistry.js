// Keyed room registry with capacity cap and idle TTL sweep using an injectable clock.

const defaultClock = {
  now: () => Date.now(),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (id) => clearInterval(id),
};

export function createRoomRegistry({
  maxRooms = 500,
  idleTtlMs = 5 * 60 * 1000,
  sweepIntervalMs = 60 * 1000,
  clock = defaultClock,
} = {}) {
  const entries = new Map();
  let sweepHandle = null;

  function get(key) {
    return entries.get(key)?.room ?? null;
  }

  function has(key) {
    return entries.has(key);
  }

  function getOrCreate(key, factory) {
    const existing = entries.get(key);
    if (existing) {
      existing.emptySince = null;
      return { ok: true, room: existing.room, created: false };
    }
    if (entries.size >= maxRooms) {
      // Try an eager sweep before rejecting.
      sweep();
      if (entries.size >= maxRooms) {
        return { ok: false, error: 'ROOM_LIMIT' };
      }
    }
    const room = factory(key);
    entries.set(key, { key, room, emptySince: null });
    return { ok: true, room, created: true };
  }

  function markActive(key) {
    const entry = entries.get(key);
    if (entry) entry.emptySince = null;
  }

  function markEmpty(key) {
    const entry = entries.get(key);
    if (entry && entry.emptySince === null) {
      entry.emptySince = clock.now();
    }
  }

  function remove(key) {
    const entry = entries.get(key);
    if (!entry) return false;
    entries.delete(key);
    entry.room.dispose?.();
    return true;
  }

  function sweep() {
    const now = clock.now();
    let removed = 0;
    for (const [key, entry] of entries.entries()) {
      const count = typeof entry.room.socketCount === 'function' ? entry.room.socketCount() : 0;
      if (count > 0) {
        entry.emptySince = null;
        continue;
      }
      if (entry.emptySince === null) {
        entry.emptySince = now;
        continue;
      }
      if (now - entry.emptySince >= idleTtlMs) {
        entries.delete(key);
        entry.room.dispose?.();
        removed++;
      }
    }
    return removed;
  }

  function startSweep() {
    if (sweepHandle !== null) return;
    sweepHandle = clock.setInterval(() => sweep(), sweepIntervalMs);
    sweepHandle?.unref?.();
  }

  function stopSweep() {
    if (sweepHandle === null) return;
    clock.clearInterval(sweepHandle);
    sweepHandle = null;
  }

  /** Finds active rooms matching a given Discord/local instanceId across all games. */
  function findByInstance(instanceId) {
    const suffix = `:${instanceId}`;
    const matches = [];
    for (const [key, entry] of entries.entries()) {
      if (!key.endsWith(suffix)) continue;
      const gameId = key.slice(0, key.length - suffix.length);
      const count = typeof entry.room.socketCount === 'function' ? entry.room.socketCount() : 0;
      if (count > 0) {
        matches.push({ gameId, key, room: entry.room, players: count });
      }
    }
    return matches;
  }

  function disposeAll() {
    stopSweep();
    for (const entry of entries.values()) {
      entry.room.dispose?.();
    }
    entries.clear();
  }

  return {
    get,
    has,
    getOrCreate,
    markActive,
    markEmpty,
    remove,
    sweep,
    startSweep,
    stopSweep,
    findByInstance,
    disposeAll,
    get size() {
      return entries.size;
    },
  };
}
