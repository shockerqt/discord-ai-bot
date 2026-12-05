import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BALL_R,
  BALL_D,
  CUE_ID,
  EIGHT_ID,
  FOOT_SPOT,
  HEAD_STRING_X,
  PHASE,
  FOUL,
  GROUP,
  IN_HAND,
  WIN_REASON,
  createRack,
  createMatch,
  groupOf,
  validateShot,
  resolveShot,
  applyShotClockFoul,
  parseClientMessage,
  dist,
} from '../../activities/pool/engine/index.js';

function makeBalls(overrides = {}) {
  const m = createMatch({ seed: 1 });
  return m.balls.map((b) => (overrides[b.id] ? { ...b, ...overrides[b.id] } : b));
}

function makeShotResult(balls, partial = {}) {
  return {
    balls,
    events: [],
    firstContact: 1,
    railAfterContact: true,
    railBalls: [1, 2, 3, 4],
    pocketed: [],
    durationMs: 1000,
    timedOut: false,
    ...partial,
  };
}

describe('pool rules', () => {
  it('creates a valid deterministic 15-ball rack with 8 in center and mixed back corners', () => {
    const r1 = createRack(123);
    const r2 = createRack(123);
    assert.deepEqual(r1, r2);
    assert.equal(r1.length, 15);
    assert.equal(r1[4].id, EIGHT_ID);
    const c1 = groupOf(r1[10].id);
    const c2 = groupOf(r1[14].id);
    assert.notEqual(c1, c2);
    assert.ok(new Set([c1, c2]).has(GROUP.SOLID));
    assert.ok(new Set([c1, c2]).has(GROUP.STRIPE));
    // No overlapping balls
    for (let i = 0; i < r1.length; i++) {
      for (let j = i + 1; j < r1.length; j++) {
        assert.ok(dist(r1[i].x, r1[i].y, r1[j].x, r1[j].y) >= BALL_D);
      }
    }
  });

  it('enforces legal break vs illegal break', () => {
    const m = createMatch({ seed: 1 });
    // Legal break with 4 rails, no pocketed -> open table, turn passes, no foul
    const legal = resolveShot(m, makeShotResult(m.balls, { railBalls: [1, 2, 3, 4], pocketed: [] }));
    assert.equal(legal.outcome.legalBreak, true);
    assert.deepEqual(legal.outcome.fouls, []);
    assert.equal(legal.game.phase, PHASE.OPEN);
    assert.equal(legal.game.turn, 1);
    assert.equal(legal.game.ballInHand, null);

    // Legal break pocketing a ball -> open table, shooter continues
    const balls = makeBalls({ 1: { pocketed: true } });
    const pocketBreak = resolveShot(m, makeShotResult(balls, { railBalls: [2], pocketed: [1] }));
    assert.equal(pocketBreak.outcome.legalBreak, true);
    assert.equal(pocketBreak.game.phase, PHASE.OPEN);
    assert.equal(pocketBreak.game.turn, 0);
    assert.equal(pocketBreak.outcome.turnContinues, true);

    // Illegal break (< 4 rail balls and nothing pocketed) -> foul + ball in hand anywhere
    const illegal = resolveShot(m, makeShotResult(m.balls, { railBalls: [1, 2], pocketed: [] }));
    assert.equal(illegal.outcome.legalBreak, false);
    assert.ok(illegal.outcome.fouls.includes(FOUL.ILLEGAL_BREAK));
    assert.equal(illegal.game.turn, 1);
    assert.equal(illegal.game.ballInHand, IN_HAND.ANYWHERE);
  });

  it('respots 8-ball on clean break and loses on break-and-scratch with 8-ball', () => {
    const m = createMatch({ seed: 1 });
    const ballsClean = makeBalls({ 8: { x: 0, y: 0, pocketed: true } });
    const clean = resolveShot(m, makeShotResult(ballsClean, { pocketed: [8], railBalls: [] }));
    assert.equal(clean.outcome.respotted, true);
    assert.equal(clean.game.phase, PHASE.OPEN);
    assert.equal(clean.game.turn, 0);
    assert.equal(clean.game.winner, null);
    const eight = clean.game.balls.find((b) => b.id === EIGHT_ID);
    assert.equal(eight.pocketed, false);
    assert.ok(eight.x >= FOOT_SPOT.x);

    const ballsScratch = makeBalls({
      0: { x: 0, y: 0, pocketed: true },
      8: { x: 0, y: 0, pocketed: true },
    });
    const scratchEight = resolveShot(m, makeShotResult(ballsScratch, { pocketed: [8, 0], railBalls: [] }));
    assert.equal(scratchEight.game.phase, PHASE.FINISHED);
    assert.equal(scratchEight.game.winner, 1);
    assert.equal(scratchEight.game.winReason, WIN_REASON.EIGHT_WITH_FOUL);
  });

  it('gives ball in hand in kitchen after a scratch on the break', () => {
    const m = createMatch({ seed: 1 });
    const balls = makeBalls({ 0: { pocketed: true } });
    const res = resolveShot(m, makeShotResult(balls, { pocketed: [0], railBalls: [1, 2, 3, 4] }));
    assert.ok(res.outcome.fouls.includes(FOUL.SCRATCH));
    assert.equal(res.game.turn, 1);
    assert.equal(res.game.ballInHand, IN_HAND.KITCHEN);
  });

  it('assigns groups on an open table by first pocketed object ball', () => {
    const m = { ...createMatch({ seed: 1 }), phase: PHASE.OPEN, turn: 0 };
    const balls = makeBalls({ 11: { pocketed: true }, 2: { pocketed: true } });
    const res = resolveShot(m, makeShotResult(balls, { firstContact: 11, pocketed: [11, 2] }));
    assert.equal(res.game.phase, PHASE.ASSIGNED);
    assert.deepEqual(res.game.groups, [GROUP.STRIPE, GROUP.SOLID]);
    assert.equal(res.game.turn, 0);
    assert.deepEqual(res.outcome.assigned, { seat: 0, group: GROUP.STRIPE });
  });

  it('detects all standard fouls: SCRATCH, NO_CONTACT, WRONG_FIRST_CONTACT, NO_RAIL, SHOT_CLOCK', () => {
    const assigned = {
      ...createMatch({ seed: 1 }),
      phase: PHASE.ASSIGNED,
      turn: 0,
      groups: [GROUP.SOLID, GROUP.STRIPE],
    };

    // NO_CONTACT
    const noContact = resolveShot(assigned, makeShotResult(assigned.balls, { firstContact: null, railAfterContact: false }));
    assert.ok(noContact.outcome.fouls.includes(FOUL.NO_CONTACT));
    assert.equal(noContact.game.turn, 1);
    assert.equal(noContact.game.ballInHand, IN_HAND.ANYWHERE);

    // WRONG_FIRST_CONTACT (hitting stripe when assigned solid)
    const wrong = resolveShot(assigned, makeShotResult(assigned.balls, { firstContact: 10, railAfterContact: true }));
    assert.ok(wrong.outcome.fouls.includes(FOUL.WRONG_FIRST_CONTACT));
    assert.equal(wrong.game.ballInHand, IN_HAND.ANYWHERE);

    // Hitting 8-ball first on an open table is WRONG_FIRST_CONTACT
    const open = { ...assigned, phase: PHASE.OPEN, groups: [null, null] };
    const hitEightOpen = resolveShot(open, makeShotResult(open.balls, { firstContact: 8, railAfterContact: true }));
    assert.ok(hitEightOpen.outcome.fouls.includes(FOUL.WRONG_FIRST_CONTACT));

    // NO_RAIL (contact made, nothing pocketed, no rail touched after contact)
    const noRail = resolveShot(assigned, makeShotResult(assigned.balls, { firstContact: 1, railAfterContact: false, pocketed: [] }));
    assert.ok(noRail.outcome.fouls.includes(FOUL.NO_RAIL));
    assert.equal(noRail.game.ballInHand, IN_HAND.ANYWHERE);

    // SCRATCH
    const scratchBalls = makeBalls({ 0: { pocketed: true }, 1: { pocketed: true } });
    const scratch = resolveShot(assigned, makeShotResult(scratchBalls, { firstContact: 1, pocketed: [1, 0] }));
    assert.ok(scratch.outcome.fouls.includes(FOUL.SCRATCH));
    assert.equal(scratch.game.turn, 1);
    assert.equal(scratch.game.ballInHand, IN_HAND.ANYWHERE);

    // SHOT_CLOCK
    const clock = applyShotClockFoul(assigned);
    assert.deepEqual(clock.outcome.fouls, [FOUL.SHOT_CLOCK]);
    assert.equal(clock.game.turn, 1);
    assert.equal(clock.game.ballInHand, IN_HAND.ANYWHERE);
  });

  it('handles 8-ball win, early 8-ball loss, and 8-ball with foul loss', () => {
    // Clear all solids for seat 0
    const clearedBalls = makeBalls({
      1: { pocketed: true },
      2: { pocketed: true },
      3: { pocketed: true },
      4: { pocketed: true },
      5: { pocketed: true },
      6: { pocketed: true },
      7: { pocketed: true },
    });
    const onEight = {
      ...createMatch({ seed: 1 }),
      phase: PHASE.ASSIGNED,
      turn: 0,
      groups: [GROUP.SOLID, GROUP.STRIPE],
      balls: clearedBalls,
    };

    // Clean win
    const winBalls = clearedBalls.map((b) => (b.id === 8 ? { ...b, pocketed: true } : b));
    const win = resolveShot(onEight, makeShotResult(winBalls, { firstContact: 8, pocketed: [8] }));
    assert.equal(win.game.phase, PHASE.FINISHED);
    assert.equal(win.game.winner, 0);
    assert.equal(win.game.winReason, WIN_REASON.EIGHT_POCKETED);

    // 8-ball with scratch -> loss
    const foulWinBalls = winBalls.map((b) => (b.id === 0 ? { ...b, pocketed: true } : b));
    const foulLoss = resolveShot(onEight, makeShotResult(foulWinBalls, { firstContact: 8, pocketed: [8, 0] }));
    assert.equal(foulLoss.game.phase, PHASE.FINISHED);
    assert.equal(foulLoss.game.winner, 1);
    assert.equal(foulLoss.game.winReason, WIN_REASON.EIGHT_WITH_FOUL);

    // Early 8-ball (solids still on table) -> loss
    const earlyState = {
      ...createMatch({ seed: 1 }),
      phase: PHASE.ASSIGNED,
      turn: 0,
      groups: [GROUP.SOLID, GROUP.STRIPE],
    };
    const earlyBalls = makeBalls({ 8: { pocketed: true } });
    const earlyLoss = resolveShot(earlyState, makeShotResult(earlyBalls, { firstContact: 1, pocketed: [8] }));
    assert.equal(earlyLoss.game.phase, PHASE.FINISHED);
    assert.equal(earlyLoss.game.winner, 1);
    assert.equal(earlyLoss.game.winReason, WIN_REASON.EIGHT_EARLY);
  });

  it('validates shots including turn, power, ball-in-hand kitchen/anywhere and overlap', () => {
    const m = createMatch({ seed: 1 });
    assert.equal(validateShot(m, 1, { angle: 0, power: 0.5 }).code, 'NOT_YOUR_TURN');
    assert.equal(validateShot(m, 0, { angle: 0, power: 0 }).code, 'BAD_POWER');
    assert.equal(validateShot(m, 0, { angle: 0, power: 1.5 }).code, 'BAD_POWER');
    assert.equal(validateShot(m, 0, { angle: NaN, power: 0.5 }).code, 'BAD_ANGLE');
    assert.equal(validateShot(m, 0, { angle: 0, power: 0.5, cuePos: { x: 200, y: 200 } }).code, 'CUE_POS_NOT_ALLOWED');
    assert.equal(validateShot(m, 0, { angle: 0, power: 0.5 }).ok, true);

    const kitchen = { ...m, ballInHand: IN_HAND.KITCHEN };
    assert.equal(validateShot(kitchen, 0, { angle: 0, power: 0.5 }).code, 'CUE_POS_REQUIRED');
    assert.equal(validateShot(kitchen, 0, { angle: 0, power: 0.5, cuePos: { x: HEAD_STRING_X + 50, y: 250 } }).code, 'BAD_CUE_POS');
    assert.equal(validateShot(kitchen, 0, { angle: 0, power: 0.5, cuePos: { x: 150, y: 250 } }).ok, true);

    const anywhere = { ...m, ballInHand: IN_HAND.ANYWHERE };
    const apex = m.balls.find((b) => b.id !== CUE_ID);
    assert.equal(validateShot(anywhere, 0, { angle: 0, power: 0.5, cuePos: { x: apex.x, y: apex.y } }).code, 'BAD_CUE_POS');
    assert.equal(validateShot(anywhere, 0, { angle: 0, power: 0.5, cuePos: { x: BALL_R - 1, y: 250 } }).code, 'BAD_CUE_POS');
    assert.equal(validateShot(anywhere, 0, { angle: 0, power: 0.5, cuePos: { x: 500, y: 250 } }).ok, true);
  });

  it('parses and clamps protocol client messages and strips unknown keys', () => {
    const aim = parseClientMessage({ t: 'aim', angle: Math.PI * 3, power: 2.5, extra: 'drop' });
    assert.equal(aim.ok, true);
    assert.equal(aim.msg.power, 1);
    assert.ok(aim.msg.angle <= Math.PI && aim.msg.angle > -Math.PI);
    assert.equal('extra' in aim.msg, false);

    assert.equal(parseClientMessage({ t: 'shoot', angle: 0, power: 0 }).ok, false);
    assert.equal(parseClientMessage({ t: 'hello', instanceId: 'bad id!', playerId: 'p1' }).ok, false);
    assert.equal(parseClientMessage({ t: 'hello', instanceId: 'room_1', playerId: 'p-1', name: 'A\x00B' }).msg.name, 'AB');
  });
});
