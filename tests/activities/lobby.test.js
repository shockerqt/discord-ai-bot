import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createLobby } from '../../activities/shared/server/lobby.js';
import { createRoomRegistry } from '../../activities/shared/server/roomRegistry.js';
import {
  sanitizeRoomId,
  sanitizeName,
  safeParseJson,
  makeRateLimiter,
} from '../../activities/shared/server/validation.js';

function makeFakeClock(startMs = 1000) {
  let nowMs = startMs;
  let nextId = 1;
  const timers = new Map();

  return {
    now: () => nowMs,
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { at: nowMs + ms, fn, interval: null });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    setInterval(fn, ms) {
      const id = nextId++;
      timers.set(id, { at: nowMs + ms, fn, interval: ms });
      return id;
    },
    clearInterval(id) {
      timers.delete(id);
    },
    advance(ms) {
      const target = nowMs + ms;
      while (true) {
        let nextEntry = null;
        let nextKey = null;
        for (const [k, v] of timers.entries()) {
          if (v.at <= target && (!nextEntry || v.at < nextEntry.at)) {
            nextEntry = v;
            nextKey = k;
          }
        }
        if (!nextEntry) break;
        nowMs = nextEntry.at;
        if (nextEntry.interval !== null) {
          nextEntry.at += nextEntry.interval;
        } else {
          timers.delete(nextKey);
        }
        nextEntry.fn();
      }
      nowMs = target;
    },
  };
}

describe('shared lobby', () => {
  it('seats first two players, queues spectators FIFO, and supports leave/join queue', () => {
    const clock = makeFakeClock();
    const lobby = createLobby({ clock });

    const r1 = lobby.join('p1', 'Alice', { id: 1 });
    const r2 = lobby.join('p2', 'Bob', { id: 2 });
    const r3 = lobby.join('p3', 'Cara', { id: 3 });
    const r4 = lobby.join('p4', 'Dan', { id: 4 });

    assert.deepEqual(r1, { role: 'player', seat: 0, reconnected: false });
    assert.deepEqual(r2, { role: 'player', seat: 1, reconnected: false });
    assert.deepEqual(r3, { role: 'queued', seat: null, reconnected: false });
    assert.deepEqual(r4, { role: 'queued', seat: null, reconnected: false });
    assert.deepEqual(lobby.seats, ['p1', 'p2']);
    assert.deepEqual(lobby.queue, ['p3', 'p4']);

    // Cara leaves queue to just spectate
    assert.equal(lobby.leaveQueue('p3'), true);
    assert.equal(lobby.getRole('p3'), 'spectator');
    assert.deepEqual(lobby.queue, ['p4']);
    assert.equal(lobby.snapshot().spectators, 1);

    // Cara rejoins queue -> goes to back behind Dan
    assert.equal(lobby.joinQueue('p3'), true);
    assert.deepEqual(lobby.queue, ['p4', 'p3']);
    assert.equal(lobby.snapshot().spectators, 0);
  });

  it('implements winner-stays rotation when queue is non-empty', () => {
    const clock = makeFakeClock();
    const lobby = createLobby({ clock });

    lobby.join('p1', 'Alice', { id: 1 });
    lobby.join('p2', 'Bob', { id: 2 });
    lobby.join('p3', 'Cara', { id: 3 });
    lobby.join('p4', 'Dan', { id: 4 });
    lobby.setMatchActive(true);

    // Seat 0 (Alice) wins -> Bob moves to back of queue, Cara takes seat 1
    const res = lobby.endMatch(0);
    assert.equal(res.rotated, true);
    assert.equal(res.readyToStart, true);
    assert.deepEqual(lobby.seats, ['p1', 'p3']);
    assert.deepEqual(lobby.queue, ['p4', 'p2']);
  });

  it('handles rematch voting and 10s auto-countdown when queue is empty', () => {
    const clock = makeFakeClock();
    let rematches = 0;
    const lobby = createLobby({
      clock,
      rematchCountdownMs: 10000,
      onRematchReady: () => {
        rematches++;
      },
    });

    lobby.join('p1', 'Alice', { id: 1 });
    lobby.join('p2', 'Bob', { id: 2 });
    lobby.setMatchActive(true);

    const end1 = lobby.endMatch(1);
    assert.equal(end1.rotated, false);
    assert.equal(end1.rematchEndsAt, clock.now() + 10000);

    // One vote doesn't start immediately
    const v1 = lobby.voteRematch('p1');
    assert.equal(v1.started, false);
    assert.equal(rematches, 0);

    // Second vote starts immediately
    const v2 = lobby.voteRematch('p2');
    assert.equal(v2.started, true);
    assert.equal(rematches, 1);

    // Auto-countdown triggers rematch after 10s when nobody votes
    lobby.setMatchActive(true);
    lobby.endMatch(0);
    clock.advance(9999);
    assert.equal(rematches, 1);
    clock.advance(1);
    assert.equal(rematches, 2);
  });

  it('preserves seat during 20s disconnect grace and forfeits on expiry mid-match', () => {
    const clock = makeFakeClock();
    const forfeits = [];
    const lobby = createLobby({
      clock,
      graceMs: 20000,
      onForfeit: (winnerSeat, loserSeat, loserId) => {
        forfeits.push({ winnerSeat, loserSeat, loserId });
      },
    });

    const s1 = { id: 1 };
    const s2 = { id: 2 };
    const s3 = { id: 3 };
    lobby.join('p1', 'Alice', s1);
    lobby.join('p2', 'Bob', s2);
    lobby.join('p3', 'Cara', s3);
    lobby.setMatchActive(true);

    // Bob disconnects, then reconnects after 15s -> seat preserved, no forfeit
    lobby.disconnect('p2', s2);
    assert.equal(lobby.snapshot().seats[1].connected, false);
    clock.advance(15000);
    assert.equal(forfeits.length, 0);
    const s2b = { id: 22 };
    const reconn = lobby.join('p2', 'Bob', s2b);
    assert.equal(reconn.reconnected, true);
    assert.equal(reconn.seat, 1);
    clock.advance(10000);
    assert.equal(forfeits.length, 0);

    // Spectator disconnect removes immediately from queue
    lobby.disconnect('p3', s3);
    assert.deepEqual(lobby.queue, []);

    // Bob disconnects again and does NOT return within 20s -> forfeit to seat 0
    lobby.disconnect('p2', s2b);
    clock.advance(19999);
    assert.equal(forfeits.length, 0);
    clock.advance(1);
    assert.deepEqual(forfeits, [{ winnerSeat: 0, loserSeat: 1, loserId: 'p2' }]);
  });
});

describe('roomRegistry and validation', () => {
  it('sweeps idle rooms after TTL and enforces maxRooms cap', () => {
    const clock = makeFakeClock();
    const disposed = [];
    const reg = createRoomRegistry({ maxRooms: 2, idleTtlMs: 5 * 60 * 1000, clock });

    const makeRoom = (id, countRef) => ({
      socketCount: () => countRef.n,
      dispose: () => disposed.push(id),
    });

    const c1 = { n: 1 };
    const c2 = { n: 0 };
    assert.equal(reg.getOrCreate('pool:a', () => makeRoom('a', c1)).ok, true);
    assert.equal(reg.getOrCreate('pool:b', () => makeRoom('b', c2)).ok, true);
    assert.equal(reg.getOrCreate('pool:c', () => makeRoom('c', { n: 1 })).ok, false);

    reg.markEmpty('pool:b');
    clock.advance(4 * 60 * 1000);
    assert.equal(reg.sweep(), 0);
    clock.advance(60 * 1000);
    assert.equal(reg.sweep(), 1);
    assert.deepEqual(disposed, ['b']);
    assert.equal(reg.has('pool:b'), false);
    assert.equal(reg.has('pool:a'), true);

    // Now pool:c fits
    assert.equal(reg.getOrCreate('pool:c', () => makeRoom('c', { n: 1 })).ok, true);
    assert.equal(reg.findByInstance('a').length, 1);
  });

  it('sanitizes ids/names, safely parses JSON, and rate limits bursts', () => {
    assert.equal(sanitizeRoomId('valid_room-1'), 'valid_room-1');
    assert.equal(sanitizeRoomId('bad room!'), null);
    assert.equal(sanitizeName('  \x00Hello\n  World  '), 'Hello World');
    assert.equal(sanitizeName('   ', 'Guest'), 'Guest');
    assert.equal(sanitizeName('a'.repeat(30)).length, 20);

    assert.equal(safeParseJson('{"t":"ping"}').ok, true);
    assert.equal(safeParseJson('[]').ok, false);
    assert.equal(safeParseJson('x'.repeat(5000), 4096).error, 'PAYLOAD_TOO_LARGE');

    let now = 0;
    const rl = makeRateLimiter({ capacity: 3, refillPerSec: 1, abuseThreshold: 2, now: () => now });
    assert.equal(rl.take().allowed, true);
    assert.equal(rl.take().allowed, true);
    assert.equal(rl.take().allowed, true);
    const over1 = rl.take();
    assert.equal(over1.allowed, false);
    assert.equal(over1.abusive, false);
    const over2 = rl.take();
    assert.equal(over2.allowed, false);
    assert.equal(over2.abusive, true);
    now = 2000;
    assert.equal(rl.take().allowed, true);
  });
});
