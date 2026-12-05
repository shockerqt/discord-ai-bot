// Deterministic client-side shot replay with frame interpolation, pocket drop & impact FX,
// snapping to the authoritative outcome.balls at completion.
import { DT, POCKETS, simulateShot } from '../engine/index.js';

const POCKET_FX_MS = 380;
const IMPACT_FX_MS = 240;

export function createAnimator({ onComplete = () => {} } = {}) {
  let active = null;
  let pocketFx = [];
  let impactFx = [];
  const spinAngles = new Map(); // ballId -> accumulated roll angle for visual polish

  function startShot(shotMsg, nowMs = performance.now()) {
    const sim = simulateShot(shotMsg.start.balls, shotMsg.cue, { recordFrames: true });
    active = {
      startMs: nowMs,
      durationMs: Math.max(16, sim.durationMs),
      frames: sim.frames,
      events: sim.events,
      eventIdx: 0,
      outcomeBalls: shotMsg.outcome.balls,
      prevPositions: new Map(shotMsg.start.balls.map((b) => [b.id, { x: b.x, y: b.y }])),
    };
  }

  function updateSpin(balls) {
    if (!active) return;
    for (const b of balls) {
      if (b.pocketed) continue;
      const prev = active.prevPositions.get(b.id);
      if (prev) {
        const dx = b.x - prev.x;
        const dy = b.y - prev.y;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d > 0.01) {
          spinAngles.set(b.id, ((spinAngles.get(b.id) || 0) + d * 0.09) % (Math.PI * 2));
        }
      }
      active.prevPositions.set(b.id, { x: b.x, y: b.y });
    }
  }

  function spawnEventsUpTo(elapsedMs, nowMs, interpolatedBalls) {
    while (active && active.eventIdx < active.events.length) {
      const ev = active.events[active.eventIdx];
      if (ev.t > elapsedMs) break;
      active.eventIdx++;

      if (ev.type === 'pocket') {
        const p = POCKETS[ev.pocket];
        if (p) {
          pocketFx.push({
            id: ev.a,
            x: p.x,
            y: p.y,
            startMs: nowMs,
            durationMs: POCKET_FX_MS,
          });
        }
      } else if (ev.type === 'ball' && ev.speed > 40) {
        const a = interpolatedBalls.find((b) => b.id === ev.a);
        const b = interpolatedBalls.find((b) => b.id === ev.b);
        if (a && b) {
          impactFx.push({
            x: (a.x + b.x) / 2,
            y: (a.y + b.y) / 2,
            strength: Math.min(1, ev.speed / 900),
            kind: 'ball',
            startMs: nowMs,
            durationMs: IMPACT_FX_MS,
          });
        }
      } else if (ev.type === 'cushion' && ev.speed > 90) {
        const a = interpolatedBalls.find((b) => b.id === ev.a);
        if (a) {
          impactFx.push({
            x: a.x,
            y: a.y,
            strength: Math.min(0.75, ev.speed / 1000),
            kind: 'cushion',
            startMs: nowMs,
            durationMs: IMPACT_FX_MS,
          });
        }
      }
    }
  }

  function sample(nowMs = performance.now()) {
    pocketFx = pocketFx.filter((fx) => nowMs - fx.startMs < fx.durationMs);
    impactFx = impactFx.filter((fx) => nowMs - fx.startMs < fx.durationMs);

    if (!active) {
      return { playing: false, balls: null, pocketFx, impactFx, spinAngles };
    }

    const elapsedMs = Math.max(0, nowMs - active.startMs);
    const totalFrames = active.frames.length;

    if (elapsedMs >= active.durationMs || totalFrames <= 1) {
      const finalBalls = active.outcomeBalls;
      spawnEventsUpTo(Infinity, nowMs, finalBalls);
      active = null;
      onComplete(finalBalls);
      return { playing: false, balls: finalBalls, pocketFx, impactFx, spinAngles };
    }

    const exactIdx = (elapsedMs / 1000) / DT;
    const i0 = Math.min(totalFrames - 1, Math.floor(exactIdx));
    const i1 = Math.min(totalFrames - 1, i0 + 1);
    const alpha = exactIdx - i0;
    const f0 = active.frames[i0];
    const f1 = active.frames[i1];

    const balls = f0.map((b0, idx) => {
      const b1 = f1[idx];
      if (b0.pocketed || b1.pocketed) {
        return { ...b1 };
      }
      return {
        id: b0.id,
        x: b0.x + (b1.x - b0.x) * alpha,
        y: b0.y + (b1.y - b0.y) * alpha,
        pocketed: false,
        pocket: -1,
      };
    });

    updateSpin(balls);
    spawnEventsUpTo(elapsedMs, nowMs, balls);

    return { playing: true, balls, pocketFx, impactFx, spinAngles };
  }

  function snap() {
    if (!active) return null;
    const finalBalls = active.outcomeBalls;
    active = null;
    return finalBalls;
  }

  function reset() {
    active = null;
    pocketFx = [];
    impactFx = [];
    spinAngles.clear();
  }

  return {
    startShot,
    sample,
    snap,
    reset,
    get isPlaying() {
      return active !== null;
    },
    get spinAngles() {
      return spinAngles;
    },
  };
}
