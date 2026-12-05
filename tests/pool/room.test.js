import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createPoolRoom } from '../../activities/pool/server/poolRoom.js';
import { FOUL, ROOM_PHASE } from '../../activities/pool/engine/index.js';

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

describe('PoolRoom authoritative server', () => {
  it('starts a match once two players join, enforces turns, and relays throttled aim', () => {
    const clock = makeFakeClock();
    const room = createPoolRoom({ clock, nextSeed: () => 42 });
    const ws1 = makeFakeSocket();
    const ws2 = makeFakeSocket();
    const ws3 = makeFakeSocket();

    room.handleJoin(ws1, { instanceId: 'r1', playerId: 'p1', name: 'Alice', mode: 'local' });
    assert.equal(room.phase, ROOM_PHASE.WAITING);
    assert.equal(ws1.last('welcome').you.seat, 0);

    room.handleJoin(ws2, { instanceId: 'r1', playerId: 'p2', name: 'Bob', mode: 'local' });
    assert.equal(room.phase, ROOM_PHASE.AIMING);
    assert.equal(ws2.last('welcome').you.seat, 1);
    assert.equal(ws1.last('state').phase, ROOM_PHASE.AIMING);

    // Third player joins as queued spectator
    room.handleJoin(ws3, { instanceId: 'r1', playerId: 'p3', name: 'Cara', mode: 'local' });
    assert.equal(ws3.last('welcome').you.role, 'queued');

    // Out-of-turn player cannot shoot
    room.handleMessage(ws2, { t: 'shoot', angle: 0, power: 0.8 });
    assert.equal(ws2.last('error').code, 'NOT_YOUR_TURN');

    // Out-of-turn aim is ignored
    room.handleMessage(ws2, { t: 'aim', angle: 1.0, power: 0.5 });
    assert.equal(ws1.all('aim').length, 0);

    // Current player aim is relayed to others, throttled to <= 20/s
    room.handleMessage(ws1, { t: 'aim', angle: 0.2, power: 0.6 });
    assert.equal(ws2.all('aim').length, 1);
    assert.equal(ws3.all('aim').length, 1);
    assert.equal(ws1.all('aim').length, 0);

    // Rapid follow-up within 50ms is throttled
    clock.advance(20);
    room.handleMessage(ws1, { t: 'aim', angle: 0.3, power: 0.7 });
    assert.equal(ws2.all('aim').length, 1);

    clock.advance(35);
    room.handleMessage(ws1, { t: 'aim', angle: 0.4, power: 0.8 });
    assert.equal(ws2.all('aim').length, 2);
  });

  it('rejects invalid payloads and locks input during simulating phase', () => {
    const clock = makeFakeClock();
    const room = createPoolRoom({ clock, nextSeed: () => 42 });
    const ws1 = makeFakeSocket();
    const ws2 = makeFakeSocket();
    room.handleJoin(ws1, { instanceId: 'r1', playerId: 'p1', name: 'Alice', mode: 'local' });
    room.handleJoin(ws2, { instanceId: 'r1', playerId: 'p2', name: 'Bob', mode: 'local' });

    // Invalid power
    room.handleMessage(ws1, { t: 'shoot', angle: 0, power: 0 });
    assert.equal(ws1.last('error').code, 'INVALID_POWER');

    // Valid break shot
    room.handleMessage(ws1, { t: 'shoot', angle: 0.01, power: 1.0 });
    assert.equal(room.phase, ROOM_PHASE.SIMULATING);
    const shotMsg = ws1.last('shot');
    assert.ok(shotMsg);
    assert.equal(ws2.last('shot').seq, shotMsg.seq);
    assert.ok(shotMsg.cue && Number.isFinite(shotMsg.cue.vx));

    // Shooting while simulating is rejected
    room.handleMessage(ws1, { t: 'shoot', angle: 0, power: 0.5 });
    assert.equal(ws1.last('error').code, 'NOT_AIMING');

    // After durationMs + 300ms, returns to aiming and broadcasts authoritative state
    clock.advance(shotMsg.durationMs + 300);
    assert.equal(room.phase, ROOM_PHASE.AIMING);
    assert.equal(ws1.last('state').phase, ROOM_PHASE.AIMING);
  });

  it('applies shot clock foul after 60s of inactivity', () => {
    const clock = makeFakeClock();
    const room = createPoolRoom({ clock, shotClockMs: 60000, nextSeed: () => 42 });
    const ws1 = makeFakeSocket();
    const ws2 = makeFakeSocket();
    room.handleJoin(ws1, { instanceId: 'r1', playerId: 'p1', name: 'Alice', mode: 'local' });
    room.handleJoin(ws2, { instanceId: 'r1', playerId: 'p2', name: 'Bob', mode: 'local' });

    assert.equal(room.game.turn, 0);
    clock.advance(59999);
    assert.equal(room.game.turn, 0);

    clock.advance(1);
    assert.equal(room.game.turn, 1);
    assert.equal(ws2.last('state').notice.type, 'foul');
    assert.deepEqual(ws2.last('state').notice.fouls, [FOUL.SHOT_CLOCK]);
    assert.ok(ws2.last('state').game.ballInHand);
  });

  it('forfeits match after disconnect grace expires and rotates winner-stays', () => {
    const clock = makeFakeClock();
    const room = createPoolRoom({ clock, graceMs: 20000, rotationDelayMs: 3000, nextSeed: () => 42 });
    const ws1 = makeFakeSocket();
    const ws2 = makeFakeSocket();
    const ws3 = makeFakeSocket();

    room.handleJoin(ws1, { instanceId: 'r1', playerId: 'p1', name: 'Alice', mode: 'local' });
    room.handleJoin(ws2, { instanceId: 'r1', playerId: 'p2', name: 'Bob', mode: 'local' });
    room.handleJoin(ws3, { instanceId: 'r1', playerId: 'p3', name: 'Cara', mode: 'local' });

    room.handleDisconnect(ws2);
    clock.advance(20000);

    const end = ws1.last('match_end');
    assert.ok(end);
    assert.equal(end.winner.playerId, 'p1');
    assert.equal(end.reason, 'FORFEIT');
    assert.equal(end.rotated, true);
    assert.deepEqual(end.nextSeats, ['p1', 'p3']);

    // After rotation delay, new match starts automatically with p1 vs p3
    clock.advance(3000);
    assert.equal(room.phase, ROOM_PHASE.AIMING);
    assert.equal(ws3.last('state').seats[1].playerId, 'p3');
  });
});
