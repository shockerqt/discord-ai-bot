import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  TABLE_W,
  TABLE_H,
  BALL_R,
  BALL_D,
  CUE_ID,
  MAX_SPEED,
  POCKETS,
  simulateShot,
  cueVelocity,
  castAim,
  createMatch,
  dist,
} from '../../activities/pool/engine/index.js';

describe('pool physics', () => {
  it('stops a rolling ball smoothly under friction', () => {
    const balls = [{ id: CUE_ID, x: 200, y: 250, pocketed: false }];
    const res = simulateShot(balls, { vx: 400, vy: 0 });
    assert.equal(res.timedOut, false);
    assert.equal(res.pocketed.length, 0);
    assert.ok(res.balls[0].x > 350 && res.balls[0].x < 500, `unexpected stop x=${res.balls[0].x}`);
    assert.equal(res.balls[0].y, 250);
    assert.ok(res.durationMs > 500 && res.durationMs < 2000);
  });

  it('resolves elastic head-on ball-ball collisions and records firstContact', () => {
    const balls = [
      { id: CUE_ID, x: 200, y: 250, pocketed: false },
      { id: 1, x: 350, y: 250, pocketed: false },
    ];
    const res = simulateShot(balls, { vx: 600, vy: 0 });
    assert.equal(res.firstContact, 1);
    assert.ok(res.events.some((e) => e.type === 'ball' && e.a === 0 && e.b === 1));
    const cue = res.balls.find((b) => b.id === 0);
    const obj = res.balls.find((b) => b.id === 1);
    // Cue ball transfers nearly all momentum and stops near the impact point; object ball travels far.
    assert.ok(cue.x < 380, `cue traveled too far: ${cue.x}`);
    assert.ok(obj.x > 650, `object ball did not receive momentum: ${obj.x}`);
  });

  it('rebounds off cushions and tracks railAfterContact', () => {
    const balls = [
      { id: CUE_ID, x: 200, y: 250, pocketed: false },
      { id: 2, x: 300, y: 250, pocketed: false },
    ];
    // Shoot hard so ball 2 hits the right rail and rebounds
    const res = simulateShot(balls, { vx: 1200, vy: 0 });
    assert.equal(res.firstContact, 2);
    assert.equal(res.railAfterContact, true);
    assert.ok(res.railBalls.includes(2));
    assert.ok(res.events.some((e) => e.type === 'cushion' && e.a === 2));
    // Rebounded ball stays inside bounds
    const b2 = res.balls.find((b) => b.id === 2);
    assert.ok(b2.x >= BALL_R && b2.x <= TABLE_W - BALL_R);
    assert.ok(b2.y >= BALL_R && b2.y <= TABLE_H - BALL_R);
  });

  it('captures balls entering corner and side pockets', () => {
    // Corner pocket (TL: 0, 0)
    const cornerBalls = [
      { id: CUE_ID, x: 200, y: 200, pocketed: false },
      { id: 3, x: 100, y: 100, pocketed: false },
    ];
    const vCorner = cueVelocity(-Math.PI * 0.75, 0.55);
    const rCorner = simulateShot(cornerBalls, vCorner);
    assert.ok(rCorner.pocketed.includes(3), `expected ball 3 pocketed, got ${JSON.stringify(rCorner.pocketed)}`);
    assert.ok(rCorner.events.some((e) => e.type === 'pocket' && e.a === 3 && e.pocket === 0));

    // Side pocket (TM: 500, 0)
    const sideBalls = [
      { id: CUE_ID, x: 500, y: 250, pocketed: false },
      { id: 4, x: 500, y: 120, pocketed: false },
    ];
    const rSide = simulateShot(sideBalls, { vx: 0, vy: -700 });
    assert.ok(rSide.pocketed.includes(4), `expected ball 4 in side pocket, got ${JSON.stringify(rSide.pocketed)}`);
    assert.ok(rSide.events.some((e) => e.type === 'pocket' && e.a === 4 && e.pocket === 1));
  });

  it('prevents tunneling at maximum power along both axes and into pocket jaws', () => {
    // Shoot at MAX_SPEED straight into right cushion (away from pockets)
    const rRight = simulateShot([{ id: CUE_ID, x: 500, y: 250, pocketed: false }], { vx: MAX_SPEED, vy: 0 });
    assert.equal(rRight.pocketed.length, 0);
    assert.ok(rRight.events.some((e) => e.type === 'cushion'));
    assert.ok(rRight.balls[0].x >= BALL_R && rRight.balls[0].x <= TABLE_W - BALL_R);

    // Shoot at MAX_SPEED straight into top cushion (offset from side pocket)
    const rTop = simulateShot([{ id: CUE_ID, x: 250, y: 250, pocketed: false }], { vx: 0, vy: -MAX_SPEED });
    assert.equal(rTop.pocketed.length, 0);
    assert.ok(rTop.events.some((e) => e.type === 'cushion'));
    assert.ok(rTop.balls[0].y >= BALL_R && rTop.balls[0].y <= TABLE_H - BALL_R);

    // Shoot at MAX_SPEED into a tight ball line — must collide with ball 1, never skip through
    const lineBalls = [
      { id: CUE_ID, x: 150, y: 250, pocketed: false },
      { id: 1, x: 400, y: 250, pocketed: false },
      { id: 2, x: 400 + BALL_D + 0.5, y: 250, pocketed: false },
    ];
    const rLine = simulateShot(lineBalls, { vx: MAX_SPEED, vy: 0 });
    assert.equal(rLine.firstContact, 1);

    // Shoot at MAX_SPEED toward cushion jaw near TL pocket
    const jawBalls = [{ id: CUE_ID, x: 200, y: 120, pocketed: false }];
    const angle = Math.atan2(0 - 120, 42 - 200);
    const rJaw = simulateShot(jawBalls, cueVelocity(angle, 1));
    assert.equal(rJaw.timedOut, false);
    const b = rJaw.balls[0];
    if (!b.pocketed) {
      assert.ok(b.x >= BALL_R - 1e-3 && b.x <= TABLE_W - BALL_R + 1e-3);
      assert.ok(b.y >= BALL_R - 1e-3 && b.y <= TABLE_H - BALL_R + 1e-3);
    }
  });

  it('is strictly deterministic for identical inputs on a full 16-ball break', () => {
    const match = createMatch({ seed: 42 });
    const v = cueVelocity(0.01, 1);
    const a = simulateShot(match.balls, v);
    const b = simulateShot(match.balls, v);
    assert.deepEqual(a, b);
    assert.equal(a.timedOut, false);
    assert.ok(a.events.length > 10, 'break should produce many collision events');
    assert.ok(a.railBalls.length >= 4 || a.pocketed.length > 0, 'full power break should be legal');
  });

  it('records frames when opts.recordFrames is true and terminates with zero overlap', () => {
    const match = createMatch({ seed: 7 });
    const res = simulateShot(match.balls, cueVelocity(-0.02, 0.85), { recordFrames: true });
    assert.ok(Array.isArray(res.frames));
    assert.ok(res.frames.length > 10);
    assert.deepEqual(res.frames[res.frames.length - 1], res.balls);
    const active = res.balls.filter((b) => !b.pocketed);
    for (let i = 0; i < active.length; i++) {
      for (let j = i + 1; j < active.length; j++) {
        assert.ok(dist(active[i].x, active[i].y, active[j].x, active[j].y) >= BALL_D - 0.5);
      }
    }
  });

  it('castAim finds target ball, ghost ball and cushion fallback', () => {
    const balls = [
      { id: CUE_ID, x: 200, y: 250, pocketed: false },
      { id: 5, x: 400, y: 250, pocketed: false },
    ];
    const hitBall = castAim(balls, balls[0], 0);
    assert.equal(hitBall.hit, 'ball');
    assert.equal(hitBall.targetId, 5);
    assert.ok(Math.abs(hitBall.ghost.x - (400 - BALL_D)) < 1e-6);
    assert.ok(Math.abs(hitBall.objectDir.x - 1) < 1e-6);

    const hitWall = castAim(balls, balls[0], Math.PI);
    assert.equal(hitWall.hit, 'cushion');
    assert.ok(Math.abs(hitWall.point.x - BALL_R) < 1e-6);
    assert.ok(hitWall.bounceDir.x > 0);
  });

  it('has 6 pockets in expected order', () => {
    assert.equal(POCKETS.length, 6);
    assert.deepEqual(
      POCKETS.map((p) => p.name),
      ['TL', 'TM', 'TR', 'BL', 'BM', 'BR'],
    );
  });
});
