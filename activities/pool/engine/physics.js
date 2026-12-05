// Deterministic fixed-step pool physics. PURE: only + - * / and Math.sqrt/ceil/floor/round are used
// inside the step loop, so every IEEE-754 engine produces identical results. Trig is only used by
// cueVelocity(), which the server runs once; clients receive the resulting (vx, vy) vector.
import {
  BALL_R,
  BALL_D,
  DT,
  MAX_SPEED,
  MIN_SPEED,
  ROLL_DECEL,
  STOP_SPEED,
  BALL_RESTITUTION,
  CUSHION_RESTITUTION,
  CUSHION_TANGENT_DAMP,
  MAX_STEPS,
  SUBSTEP_FRACTION,
  CUE_ID,
} from './constants.js';
import { CUSHIONS, POCKETS, pocketAt } from './table.js';
import { closestPointOnSegment } from './vector.js';

const MIN_EVENT_SPEED = 0.5;

/** power in (0, 1] -> launch speed in units/s. */
export function speedFromPower(power) {
  return MIN_SPEED + (MAX_SPEED - MIN_SPEED) * power;
}

/** (angle, power) -> { vx, vy }. Uses trig: call on the server only and send the vector. */
export function cueVelocity(angle, power) {
  const s = speedFromPower(power);
  return { vx: Math.cos(angle) * s, vy: Math.sin(angle) * s };
}

/** Builds a mutable simulation world from plain balls ({ id, x, y, pocketed? }). */
export function createWorld(balls) {
  const list = balls
    .map((b) => ({
      id: b.id,
      x: b.x,
      y: b.y,
      vx: b.vx || 0,
      vy: b.vy || 0,
      pocketed: !!b.pocketed,
      pocket: b.pocketed && Number.isInteger(b.pocket) ? b.pocket : -1,
    }))
    .sort((a, b) => a.id - b.id);
  return {
    balls: list,
    events: [],
    steps: 0,
    tMs: 0,
    firstContact: null,
    railAfterContact: false,
    railBalls: [],
    pocketed: [],
    timedOut: false,
  };
}

function record(world, ev) {
  world.events.push({ t: Math.round(world.tMs * 100) / 100, ...ev });
}

function resolveBallPairs(world) {
  const balls = world.balls;
  for (let i = 0; i < balls.length; i++) {
    const a = balls[i];
    if (a.pocketed) continue;
    for (let j = i + 1; j < balls.length; j++) {
      const b = balls[j];
      if (b.pocketed) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d2 = dx * dx + dy * dy;
      if (d2 >= BALL_D * BALL_D) continue;
      let nx = 1;
      let ny = 0;
      let d = Math.sqrt(d2);
      if (d > 1e-9) {
        nx = dx / d;
        ny = dy / d;
      } else {
        d = 0;
      }
      // separate
      const push = (BALL_D - d) / 2;
      a.x -= nx * push;
      a.y -= ny * push;
      b.x += nx * push;
      b.y += ny * push;
      // relative approach speed along the normal
      const vn = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
      if (vn > 0) {
        const j2 = ((1 + BALL_RESTITUTION) * vn) / 2;
        a.vx -= j2 * nx;
        a.vy -= j2 * ny;
        b.vx += j2 * nx;
        b.vy += j2 * ny;
        if (vn > MIN_EVENT_SPEED) {
          record(world, { type: 'ball', a: a.id, b: b.id, speed: vn });
          if (world.firstContact === null && (a.id === CUE_ID || b.id === CUE_ID)) {
            world.firstContact = a.id === CUE_ID ? b.id : a.id;
          }
        }
      }
    }
  }
}

function resolveCushions(world) {
  const balls = world.balls;
  for (let i = 0; i < balls.length; i++) {
    const b = balls[i];
    if (b.pocketed) continue;
    for (let k = 0; k < CUSHIONS.length; k++) {
      const c = CUSHIONS[k];
      const q = closestPointOnSegment(b.x, b.y, c.ax, c.ay, c.bx, c.by);
      const dx = b.x - q.x;
      const dy = b.y - q.y;
      const d2 = dx * dx + dy * dy;
      if (d2 >= BALL_R * BALL_R) continue;
      let nx = c.nx;
      let ny = c.ny;
      const d = Math.sqrt(d2);
      if (d > 1e-9) {
        nx = dx / d;
        ny = dy / d;
      }
      b.x = q.x + nx * BALL_R;
      b.y = q.y + ny * BALL_R;
      const vn = b.vx * nx + b.vy * ny;
      if (vn < 0) {
        const tx = b.vx - vn * nx;
        const ty = b.vy - vn * ny;
        const keep = 1 - CUSHION_TANGENT_DAMP;
        b.vx = tx * keep - CUSHION_RESTITUTION * vn * nx;
        b.vy = ty * keep - CUSHION_RESTITUTION * vn * ny;
        if (-vn > MIN_EVENT_SPEED) {
          record(world, { type: 'cushion', a: b.id, speed: -vn });
          if (b.id !== CUE_ID && world.railBalls.indexOf(b.id) === -1) world.railBalls.push(b.id);
          if (world.firstContact !== null) world.railAfterContact = true;
        }
      }
    }
  }
}

function resolvePockets(world) {
  const balls = world.balls;
  for (let i = 0; i < balls.length; i++) {
    const b = balls[i];
    if (b.pocketed) continue;
    const p = pocketAt(b.x, b.y);
    if (p === -1) continue;
    b.pocketed = true;
    b.pocket = p;
    b.vx = 0;
    b.vy = 0;
    b.x = POCKETS[p].x;
    b.y = POCKETS[p].y;
    world.pocketed.push(b.id);
    record(world, { type: 'pocket', a: b.id, pocket: p });
  }
}

function applyFriction(world) {
  const balls = world.balls;
  let moving = false;
  for (let i = 0; i < balls.length; i++) {
    const b = balls[i];
    if (b.pocketed) continue;
    const s = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
    if (s === 0) continue;
    const ns = s - ROLL_DECEL * DT;
    if (ns < STOP_SPEED) {
      b.vx = 0;
      b.vy = 0;
    } else {
      const k = ns / s;
      b.vx *= k;
      b.vy *= k;
      moving = true;
    }
  }
  return moving;
}

/** Advances the world by one DT step (with adaptive substeps). Returns true while any ball moves. */
export function stepWorld(world) {
  const balls = world.balls;
  let maxV2 = 0;
  for (let i = 0; i < balls.length; i++) {
    const b = balls[i];
    if (b.pocketed) continue;
    const v2 = b.vx * b.vx + b.vy * b.vy;
    if (v2 > maxV2) maxV2 = v2;
  }
  const n = Math.max(1, Math.ceil((Math.sqrt(maxV2) * DT) / (SUBSTEP_FRACTION * BALL_R)));
  const dt = DT / n;
  for (let s = 0; s < n; s++) {
    world.tMs = (world.steps + s / n) * DT * 1000;
    for (let i = 0; i < balls.length; i++) {
      const b = balls[i];
      if (b.pocketed) continue;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
    }
    resolveBallPairs(world);
    resolveCushions(world);
    resolvePockets(world);
  }
  world.steps++;
  world.tMs = world.steps * DT * 1000;
  return applyFriction(world);
}

const snapshot = (world) =>
  world.balls.map((b) => ({ id: b.id, x: b.x, y: b.y, pocketed: b.pocketed, pocket: b.pocket }));

/**
 * Simulates one shot to rest. `balls` are plain { id, x, y, pocketed? } (not mutated).
 * `cue` is the launch velocity vector { vx, vy } for ball CUE_ID.
 * Returns { balls, events, firstContact, railAfterContact, railBalls, pocketed, durationMs, timedOut, frames? }.
 */
export function simulateShot(balls, cue, opts = {}) {
  const world = createWorld(balls);
  const cueBall = world.balls.find((b) => b.id === CUE_ID);
  if (cueBall && !cueBall.pocketed) {
    cueBall.vx = cue.vx;
    cueBall.vy = cue.vy;
  }
  const frames = opts.recordFrames ? [snapshot(world)] : null;
  let moving = !!cueBall && !cueBall.pocketed && (cue.vx !== 0 || cue.vy !== 0);
  while (moving && world.steps < MAX_STEPS) {
    moving = stepWorld(world);
    if (frames) frames.push(snapshot(world));
  }
  if (moving) {
    world.timedOut = true;
    for (const b of world.balls) {
      b.vx = 0;
      b.vy = 0;
    }
    record(world, { type: 'timeout' });
  }
  const out = {
    balls: snapshot(world),
    events: world.events,
    firstContact: world.firstContact,
    railAfterContact: world.railAfterContact,
    railBalls: world.railBalls,
    pocketed: world.pocketed,
    durationMs: Math.round(world.steps * DT * 1000),
    timedOut: world.timedOut,
  };
  if (frames) out.frames = frames;
  return out;
}
