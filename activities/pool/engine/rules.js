// 8-ball rules state machine. PURE: consumes simulateShot() output and returns new plain-JSON state.
//
// Bar rules (documented): no called pockets. The 8-ball pocketed cleanly on the break is re-spotted;
// pocketing the 8-ball on the break while scratching is a loss.
// Game state shape:
//   { phase: 'break'|'open'|'assigned'|'finished', turn: 0|1, balls: [{id,x,y,pocketed}],
//     groups: [null|'solid'|'stripe', null|'solid'|'stripe'], ballInHand: null|'kitchen'|'anywhere',
//     winner: null|0|1, winReason: string|null, shots: number }
import {
  BALL_R,
  BALL_D,
  TABLE_W,
  TABLE_H,
  HEAD_SPOT,
  FOOT_SPOT,
  HEAD_STRING_X,
  CUE_ID,
  EIGHT_ID,
  BREAK_RAIL_BALLS,
} from './constants.js';
import { createPrng } from './prng.js';
import { POCKETS, BOUNDS } from './table.js';

export const PHASE = Object.freeze({
  BREAK: 'break',
  OPEN: 'open',
  ASSIGNED: 'assigned',
  FINISHED: 'finished',
});

export const FOUL = Object.freeze({
  SCRATCH: 'SCRATCH',
  NO_CONTACT: 'NO_CONTACT',
  WRONG_FIRST_CONTACT: 'WRONG_FIRST_CONTACT',
  NO_RAIL: 'NO_RAIL',
  SHOT_CLOCK: 'SHOT_CLOCK',
  ILLEGAL_BREAK: 'ILLEGAL_BREAK',
});

export const GROUP = Object.freeze({ SOLID: 'solid', STRIPE: 'stripe' });
export const IN_HAND = Object.freeze({ KITCHEN: 'kitchen', ANYWHERE: 'anywhere' });

export const WIN_REASON = Object.freeze({
  EIGHT_POCKETED: 'EIGHT_POCKETED',
  EIGHT_EARLY: 'EIGHT_EARLY',
  EIGHT_WITH_FOUL: 'EIGHT_WITH_FOUL',
  FORFEIT: 'FORFEIT',
});

/** 'cue' | 'solid' | 'stripe' | 'eight' */
export function groupOf(id) {
  if (id === CUE_ID) return 'cue';
  if (id === EIGHT_ID) return 'eight';
  return id < EIGHT_ID ? GROUP.SOLID : GROUP.STRIPE;
}

const otherGroup = (g) => (g === GROUP.SOLID ? GROUP.STRIPE : GROUP.SOLID);

/** Number of balls of `group` still on the table. */
export function remaining(balls, group) {
  let n = 0;
  for (const b of balls) if (!b.pocketed && groupOf(b.id) === group) n++;
  return n;
}

/** Deterministic rack (cue ball excluded): apex on the foot spot, 8 in the center, mixed back corners. */
export function createRack(seed = 1) {
  const prng = createPrng(seed);
  const gap = 0.2;
  const dy = BALL_D + gap;
  const dx = (Math.sqrt(3) / 2) * dy;
  const spots = [];
  for (let r = 0; r < 5; r++) {
    for (let k = 0; k <= r; k++) {
      spots.push({ x: FOOT_SPOT.x + r * dx, y: FOOT_SPOT.y + (k - r / 2) * dy });
    }
  }
  const solids = [1, 2, 3, 4, 5, 6, 7];
  const stripes = [9, 10, 11, 12, 13, 14, 15];
  const cornerSolid = solids.splice(prng.int(solids.length), 1)[0];
  const cornerStripe = stripes.splice(prng.int(stripes.length), 1)[0];
  const flip = prng.next() < 0.5;
  const rest = prng.shuffle([...solids, ...stripes]);
  const ids = new Array(15);
  ids[4] = EIGHT_ID;
  ids[10] = flip ? cornerSolid : cornerStripe;
  ids[14] = flip ? cornerStripe : cornerSolid;
  let ri = 0;
  for (let i = 0; i < 15; i++) if (ids[i] === undefined) ids[i] = rest[ri++];
  return ids.map((id, i) => ({ id, x: spots[i].x, y: spots[i].y, pocketed: false }));
}

export function createMatch({ seed = 1, firstBreaker = 0 } = {}) {
  const balls = [{ id: CUE_ID, x: HEAD_SPOT.x, y: HEAD_SPOT.y, pocketed: false }, ...createRack(seed)];
  return {
    phase: PHASE.BREAK,
    turn: firstBreaker === 1 ? 1 : 0,
    balls,
    groups: [null, null],
    ballInHand: null,
    winner: null,
    winReason: null,
    shots: 0,
  };
}

export function cloneGame(game) {
  return {
    phase: game.phase,
    turn: game.turn,
    balls: game.balls.map((b) => ({ id: b.id, x: b.x, y: b.y, pocketed: !!b.pocketed })),
    groups: [game.groups[0], game.groups[1]],
    ballInHand: game.ballInHand,
    winner: game.winner,
    winReason: game.winReason,
    shots: game.shots,
  };
}

/** What `seat` must hit first: 'break' | 'open' | 'solid' | 'stripe' | 'eight'. */
export function targetFor(game, seat) {
  if (game.phase === PHASE.BREAK) return 'break';
  if (game.phase === PHASE.OPEN) return 'open';
  const g = game.groups[seat];
  if (!g) return 'open';
  return remaining(game.balls, g) === 0 ? 'eight' : g;
}

/** Returns null when `pos` is a legal cue-ball placement, otherwise a reason string. */
export function checkCuePlacement(balls, pos, restriction) {
  if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return 'NOT_FINITE';
  if (pos.x < BOUNDS.minX || pos.x > BOUNDS.maxX || pos.y < BOUNDS.minY || pos.y > BOUNDS.maxY) {
    return 'OUT_OF_BOUNDS';
  }
  if (restriction === IN_HAND.KITCHEN && pos.x > HEAD_STRING_X) return 'OUTSIDE_KITCHEN';
  for (const p of POCKETS) {
    const dx = pos.x - p.x;
    const dy = pos.y - p.y;
    const lim = p.r + 2;
    if (dx * dx + dy * dy < lim * lim) return 'IN_POCKET';
  }
  for (const b of balls) {
    if (b.id === CUE_ID || b.pocketed) continue;
    const dx = pos.x - b.x;
    const dy = pos.y - b.y;
    if (dx * dx + dy * dy < BALL_D * BALL_D) return 'OVERLAP';
  }
  return null;
}

/**
 * Validates a shot request. Returns { ok: true, cuePos|null } or { ok: false, code, message }.
 * `cuePos` is required if and only if the shooter has ball in hand.
 */
export function validateShot(game, seat, shot) {
  const fail = (code, message) => ({ ok: false, code, message });
  if (game.phase === PHASE.FINISHED) return fail('GAME_OVER', 'The match is over');
  if (seat !== 0 && seat !== 1) return fail('NOT_A_PLAYER', 'Only seated players can shoot');
  if (seat !== game.turn) return fail('NOT_YOUR_TURN', 'It is not your turn');
  if (!shot || !Number.isFinite(shot.angle)) return fail('BAD_ANGLE', 'Invalid aim angle');
  if (!Number.isFinite(shot.power) || shot.power <= 0 || shot.power > 1) {
    return fail('BAD_POWER', 'Power must be in (0, 1]');
  }
  if (game.ballInHand) {
    if (!shot.cuePos) return fail('CUE_POS_REQUIRED', 'Place the cue ball first');
    const bad = checkCuePlacement(game.balls, shot.cuePos, game.ballInHand);
    if (bad) return fail('BAD_CUE_POS', `Illegal cue ball position (${bad})`);
    return { ok: true, cuePos: { x: shot.cuePos.x, y: shot.cuePos.y } };
  }
  if (shot.cuePos) return fail('CUE_POS_NOT_ALLOWED', 'Cue ball is not in hand');
  return { ok: true, cuePos: null };
}

/** Returns a copy of `balls` with the cue ball placed at `pos` (and un-pocketed). */
export function placeCue(balls, pos) {
  return balls.map((b) =>
    b.id === CUE_ID ? { id: CUE_ID, x: pos.x, y: pos.y, pocketed: false } : { id: b.id, x: b.x, y: b.y, pocketed: !!b.pocketed },
  );
}

function respotEight(balls) {
  const eight = balls.find((b) => b.id === EIGHT_ID);
  const others = balls.filter((b) => b.id !== EIGHT_ID && !b.pocketed);
  const free = (x, y) => others.every((o) => (o.x - x) * (o.x - x) + (o.y - y) * (o.y - y) >= BALL_D * BALL_D);
  let x = FOOT_SPOT.x;
  const y = FOOT_SPOT.y;
  while (x <= BOUNDS.maxX && !free(x, y)) x += 1;
  if (x > BOUNDS.maxX) {
    x = FOOT_SPOT.x;
    while (x >= BOUNDS.minX && !free(x, y)) x -= 1;
  }
  eight.x = x;
  eight.y = y;
  eight.pocketed = false;
}

function firstContactLegal(game, seat, first) {
  if (game.phase === PHASE.OPEN) return first !== EIGHT_ID;
  const t = targetFor(game, seat);
  if (t === 'open') return first !== EIGHT_ID;
  if (t === 'eight') return first === EIGHT_ID;
  return groupOf(first) === t;
}

function outcomeBase(game, seat, extra) {
  return {
    seat,
    fouls: [],
    pocketed: [],
    firstContact: null,
    legalBreak: null,
    assigned: null,
    respotted: false,
    turnContinues: false,
    nextTurn: game.turn,
    ballInHand: null,
    groups: [game.groups[0], game.groups[1]],
    phase: game.phase,
    winner: null,
    reason: null,
    ...extra,
  };
}

/**
 * Applies the result of simulateShot() to `game` (not mutated).
 * @returns {{ game: object, outcome: object }}
 */
export function resolveShot(game, shot) {
  const seat = game.turn;
  const opp = 1 - seat;
  const breaking = game.phase === PHASE.BREAK;
  const next = cloneGame(game);
  next.balls = shot.balls.map((b) => ({ id: b.id, x: b.x, y: b.y, pocketed: !!b.pocketed }));
  next.shots = game.shots + 1;
  next.ballInHand = null;

  const pocketed = shot.pocketed.slice();
  const objPocketed = pocketed.filter((id) => id !== CUE_ID);
  const cueScratch = pocketed.includes(CUE_ID);
  const fouls = [];

  if (cueScratch) fouls.push(FOUL.SCRATCH);
  if (shot.firstContact === null || shot.firstContact === undefined) {
    fouls.push(FOUL.NO_CONTACT);
  } else {
    if (!breaking && !firstContactLegal(game, seat, shot.firstContact)) fouls.push(FOUL.WRONG_FIRST_CONTACT);
    if (!breaking && objPocketed.length === 0 && !shot.railAfterContact) fouls.push(FOUL.NO_RAIL);
  }
  let legalBreak = null;
  if (breaking) {
    legalBreak = objPocketed.length > 0 || shot.railBalls.length >= BREAK_RAIL_BALLS;
    if (!legalBreak) fouls.push(FOUL.ILLEGAL_BREAK);
  }

  const outcome = outcomeBase(game, seat, {
    fouls,
    pocketed,
    firstContact: shot.firstContact ?? null,
    legalBreak,
  });

  // 8-ball
  const eightIn = objPocketed.includes(EIGHT_ID);
  if (eightIn && !breaking) {
    const cleared = game.phase === PHASE.ASSIGNED && remaining(game.balls, game.groups[seat]) === 0;
    next.phase = PHASE.FINISHED;
    if (cleared && fouls.length === 0) {
      next.winner = seat;
      next.winReason = WIN_REASON.EIGHT_POCKETED;
    } else {
      next.winner = opp;
      next.winReason = cleared ? WIN_REASON.EIGHT_WITH_FOUL : WIN_REASON.EIGHT_EARLY;
    }
    outcome.phase = next.phase;
    outcome.winner = next.winner;
    outcome.reason = next.winReason;
    outcome.nextTurn = seat;
    return { game: next, outcome };
  }

  if (eightIn && breaking) {
    if (cueScratch) {
      next.phase = PHASE.FINISHED;
      next.winner = opp;
      next.winReason = WIN_REASON.EIGHT_WITH_FOUL;
      outcome.phase = next.phase;
      outcome.winner = next.winner;
      outcome.reason = next.winReason;
      outcome.nextTurn = seat;
      return { game: next, outcome };
    }
    respotEight(next.balls);
    outcome.respotted = true;
  }

  // Group assignment on an open table (non-foul shots only).
  if (game.phase === PHASE.OPEN && fouls.length === 0) {
    const first = objPocketed.find((id) => id !== EIGHT_ID);
    if (first !== undefined) {
      const g = groupOf(first);
      next.groups[seat] = g;
      next.groups[opp] = otherGroup(g);
      next.phase = PHASE.ASSIGNED;
      outcome.assigned = { seat, group: g };
    }
  }
  if (breaking) next.phase = PHASE.OPEN;

  let continues = false;
  if (fouls.length === 0) {
    if (breaking) continues = objPocketed.length > 0;
    else if (game.phase === PHASE.OPEN) continues = objPocketed.some((id) => id !== EIGHT_ID);
    else continues = objPocketed.some((id) => groupOf(id) === game.groups[seat]);
  }
  outcome.turnContinues = continues;
  if (continues) {
    next.turn = seat;
  } else {
    next.turn = opp;
    if (fouls.length > 0) next.ballInHand = breaking && cueScratch ? IN_HAND.KITCHEN : IN_HAND.ANYWHERE;
  }

  outcome.nextTurn = next.turn;
  outcome.ballInHand = next.ballInHand;
  outcome.groups = [next.groups[0], next.groups[1]];
  outcome.phase = next.phase;
  return { game: next, outcome };
}

/** Shot clock expiry: the current player fouls without shooting. */
export function applyShotClockFoul(game) {
  const seat = game.turn;
  const next = cloneGame(game);
  next.turn = 1 - seat;
  next.ballInHand = game.phase === PHASE.BREAK ? IN_HAND.KITCHEN : IN_HAND.ANYWHERE;
  const outcome = outcomeBase(game, seat, {
    fouls: [FOUL.SHOT_CLOCK],
    nextTurn: next.turn,
    ballInHand: next.ballInHand,
  });
  return { game: next, outcome };
}

/** Ends the match in favor of `winnerSeat` (disconnect forfeit). */
export function forfeitGame(game, winnerSeat, reason = WIN_REASON.FORFEIT) {
  const next = cloneGame(game);
  next.phase = PHASE.FINISHED;
  next.winner = winnerSeat;
  next.winReason = reason;
  next.ballInHand = null;
  return next;
}

export const TABLE_SIZE = Object.freeze({ w: TABLE_W, h: TABLE_H });
