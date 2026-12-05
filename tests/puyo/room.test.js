import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createPuyoRoom } from '../../activities/puyo/server/puyoRoom.js';
import {
  GAME_MODE,
  ROOM_PHASE,
  WIN_REASON,
  MAX_DROP_BONUS,
} from '../../activities/puyo/engine/index.js';

function makeFakeClock(start = 1000) {
  let now = start;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    advance(ms) {
      const target = now + ms;
      while (true) {
        let next = null;
        let nextKey = null;
        for (const [k, v] of timers.entries()) {
          if (v.at <= target && (!next || v.at < next.at)) {
            next = v;
            nextKey = k;
          }
        }
        if (!next) break;
        now = next.at;
        timers.delete(nextKey);
        next.fn();
      }
      now = target;
    },
  };
}

function makeFakeSocket() {
  const sent = [];
  return {
    readyState: 1,
    sent,
    send(raw) {
      sent.push(JSON.parse(raw));
    },
    last(type) {
      for (let i = sent.length - 1; i >= 0; i--) {
        if (!type || sent[i].t === type) return sent[i];
      }
      return null;
    },
    all(type) {
      return type ? sent.filter((m) => m.t === type) : sent;
    },
  };
}

describe('PuyoRoom authoritative server', () => {
  it('starts Versus once two players join, relays throttled piece_state, and resolves lock_piece', () => {
    const clock = makeFakeClock();
    const room = createPuyoRoom({ clock, nextSeed: () => 42 });
    const ws1 = makeFakeSocket();
    const ws2 = makeFakeSocket();
    const ws3 = makeFakeSocket();

    room.handleJoin(ws1, { instanceId: 'r1', playerId: 'p1', name: 'Alice', mode: 'local' });
    assert.equal(room.phase, ROOM_PHASE.WAITING);
    assert.equal(ws1.last('welcome').you.seat, 0);

    room.handleJoin(ws2, { instanceId: 'r1', playerId: 'p2', name: 'Bob', mode: 'local' });
    assert.equal(room.phase, ROOM_PHASE.PLAYING);
    assert.equal(ws2.last('welcome').you.seat, 1);
    assert.equal(ws2.last('welcome').state.game.seed, 42);
    assert.equal(ws1.last('state').phase, ROOM_PHASE.PLAYING);

    // 3rd player enters queue
    room.handleJoin(ws3, { instanceId: 'r1', playerId: 'p3', name: 'Cara', mode: 'local' });
    assert.equal(ws3.last('welcome').you.role, 'queued');

    // Live piece_state relay throttled to <= 20/s
    room.handleMessage(ws1, { t: 'piece_state', pairIndex: 0, col: 2, row: 10, rot: 0 });
    assert.equal(ws2.all('piece_state').length, 1);
    assert.equal(ws3.all('piece_state').length, 1);
    assert.equal(ws1.all('piece_state').length, 0);

    clock.advance(20);
    room.handleMessage(ws1, { t: 'piece_state', pairIndex: 0, col: 3, row: 9, rot: 1 });
    assert.equal(ws2.all('piece_state').length, 1); // throttled

    clock.advance(35);
    room.handleMessage(ws1, { t: 'piece_state', pairIndex: 0, col: 3, row: 8, rot: 1 });
    assert.equal(ws2.all('piece_state').length, 2);

    // Out-of-bounds lock_piece rejected
    room.handleMessage(ws1, { t: 'lock_piece', pairIndex: 0, col: 5, rot: 1, dropBonus: 5 });
    assert.equal(ws1.last('error').code, 'INVALID_PLACEMENT');

    // Valid lock_piece with forged dropBonus clamps dropBonus and broadcasts turn_resolved
    room.handleMessage(ws1, { t: 'lock_piece', pairIndex: 0, col: 2, rot: 0, dropBonus: 9999 });
    const resolved = ws2.last('turn_resolved');
    assert.ok(resolved);
    assert.equal(resolved.seat, 0);
    assert.equal(resolved.pairIndex, 0);
    assert.equal(resolved.scoreDelta, MAX_DROP_BONUS);
    assert.equal(resolved.nuisanceGenerated, 0);
    assert.equal(resolved.pairIndices[0], 1);
    assert.equal(resolved.pairIndices[1], 0);

    // Spectator cannot lock pieces
    room.handleMessage(ws3, { t: 'lock_piece', pairIndex: 0, col: 2, rot: 0 });
    assert.equal(ws3.last('error').code, 'NOT_SEATED');
  });

  it('does not pull an active Endless player into Versus on 2nd join or after rematch/rotation timers', () => {
    const clock = makeFakeClock();
    const room = createPuyoRoom({ clock, rematchCountdownMs: 10000, rotationDelayMs: 3000, nextSeed: () => 100 });
    const ws1 = makeFakeSocket();
    const ws2 = makeFakeSocket();

    // Solo player enters Endless actively
    room.handleJoin(ws1, { instanceId: 'r1', playerId: 'p1', name: 'Alice', mode: 'local' });
    room.handleMessage(ws1, { t: 'set_mode', mode: GAME_MODE.ENDLESS });
    assert.equal(room.phase, ROOM_PHASE.WAITING);

    // Second player joins -> room MUST stay waiting because p1 is in Endless
    room.handleJoin(ws2, { instanceId: 'r1', playerId: 'p2', name: 'Bob', mode: 'local' });
    assert.equal(room.phase, ROOM_PHASE.WAITING);
    assert.equal(ws1.last('state').seats[1].playerMode, GAME_MODE.VERSUS);

    // Once p1 switches to Versus, match starts immediately
    room.handleMessage(ws1, { t: 'set_mode', mode: GAME_MODE.VERSUS });
    assert.equal(room.phase, ROOM_PHASE.PLAYING);

    // Now p1 switches back to Endless mid-match -> forfeits cleanly to p2
    room.handleMessage(ws1, { t: 'set_mode', mode: GAME_MODE.ENDLESS });
    assert.equal(room.phase, ROOM_PHASE.FINISHED);
    const end = ws2.last('match_end');
    assert.equal(end.winner.playerId, 'p2');
    assert.equal(end.reason, WIN_REASON.MODE_SWITCH);
    assert.equal(end.rematchEndsAt, null);

    // Advancing past the 10 s lobby rematchCountdownMs MUST NOT pull p1 back into Versus!
    clock.advance(12000);
    assert.equal(room.phase, ROOM_PHASE.WAITING);
    assert.equal(room.game, null);
  });

  it('forfeits match after disconnect grace expires and rotates winner-stays with queued challenger', () => {
    const clock = makeFakeClock();
    const room = createPuyoRoom({ clock, graceMs: 20000, rotationDelayMs: 3000, nextSeed: () => 55 });
    const ws1 = makeFakeSocket();
    const ws2 = makeFakeSocket();
    const ws3 = makeFakeSocket();

    room.handleJoin(ws1, { instanceId: 'r1', playerId: 'p1', name: 'Alice', mode: 'local' });
    room.handleJoin(ws2, { instanceId: 'r1', playerId: 'p2', name: 'Bob', mode: 'local' });
    room.handleJoin(ws3, { instanceId: 'r1', playerId: 'p3', name: 'Cara', mode: 'local' });
    assert.equal(room.phase, ROOM_PHASE.PLAYING);

    room.handleDisconnect(ws2);
    clock.advance(20000);

    const end = ws1.last('match_end');
    assert.ok(end);
    assert.equal(end.winner.playerId, 'p1');
    assert.equal(end.reason, WIN_REASON.FORFEIT);
    assert.equal(end.rotated, true);
    assert.deepEqual(end.nextSeats, ['p1', 'p3']);

    // After rotation delay, p1 vs p3 starts automatically (both in Versus)
    clock.advance(3000);
    assert.equal(room.phase, ROOM_PHASE.PLAYING);
    assert.equal(ws3.last('state').seats[1].playerId, 'p3');
  });

  it('supports rematch voting and 10 s rematch countdown when both seats are in Versus', () => {
    let seed = 10;
    const clock = makeFakeClock();
    const room = createPuyoRoom({ clock, rematchCountdownMs: 10000, nextSeed: () => ++seed });
    const ws1 = makeFakeSocket();
    const ws2 = makeFakeSocket();

    room.handleJoin(ws1, { instanceId: 'r1', playerId: 'p1', name: 'Alice', mode: 'local' });
    room.handleJoin(ws2, { instanceId: 'r1', playerId: 'p2', name: 'Bob', mode: 'local' });
    assert.equal(room.phase, ROOM_PHASE.PLAYING);

    // Top-out p1 by stacking column 2 repeatedly
    for (let i = 0; i < 8; i++) {
      if (room.phase !== ROOM_PHASE.PLAYING) break;
      room.handleMessage(ws1, { t: 'lock_piece', pairIndex: i, col: 2, rot: 0 });
    }
    assert.equal(room.phase, ROOM_PHASE.FINISHED);
    const end = ws2.last('match_end');
    assert.equal(end.winner.playerId, 'p2');
    assert.equal(end.reason, WIN_REASON.TOP_OUT);
    assert.ok(end.rematchEndsAt);

    // Both vote rematch -> immediate restart with fresh seed
    room.handleMessage(ws1, { t: 'rematch' });
    assert.equal(room.phase, ROOM_PHASE.FINISHED);
    room.handleMessage(ws2, { t: 'rematch' });
    assert.equal(room.phase, ROOM_PHASE.PLAYING);
    assert.equal(room.game.seed, 12);
  });
});
