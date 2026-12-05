// Aim guide raycast: first ball or cushion along the cue path, ghost ball and deflection vectors.
// PURE (trig on the supplied angle only; used by client rendering and tests, never for authority).
import { BALL_R, BALL_D, CUE_ID } from './constants.js';
import { BOUNDS } from './table.js';
import { normalize } from './vector.js';

/**
 * @param {{id:number,x:number,y:number,pocketed?:boolean}[]} balls
 * @param {{x:number,y:number}} cue cue-ball center (may differ from the stored cue ball when placing)
 * @param {number} angle radians (0 = +x, PI/2 = +y)
 */
export function castAim(balls, cue, angle) {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);

  let tBall = Infinity;
  let target = null;
  for (const b of balls) {
    if (b.id === CUE_ID || b.pocketed) continue;
    const px = b.x - cue.x;
    const py = b.y - cue.y;
    const proj = px * dx + py * dy;
    if (proj <= 0) continue;
    const perp2 = px * px + py * py - proj * proj;
    if (perp2 >= BALL_D * BALL_D) continue;
    const t = Math.max(0, proj - Math.sqrt(BALL_D * BALL_D - perp2));
    if (t < tBall) {
      tBall = t;
      target = b;
    }
  }

  let tWall = Infinity;
  if (dx > 1e-9) tWall = Math.min(tWall, (BOUNDS.maxX - cue.x) / dx);
  else if (dx < -1e-9) tWall = Math.min(tWall, (BOUNDS.minX - cue.x) / dx);
  if (dy > 1e-9) tWall = Math.min(tWall, (BOUNDS.maxY - cue.y) / dy);
  else if (dy < -1e-9) tWall = Math.min(tWall, (BOUNDS.minY - cue.y) / dy);
  tWall = Math.max(0, tWall);

  if (target && tBall <= tWall) {
    const ghost = { x: cue.x + dx * tBall, y: cue.y + dy * tBall };
    const n = normalize(target.x - ghost.x, target.y - ghost.y);
    const along = dx * n.x + dy * n.y;
    const tx = dx - along * n.x;
    const ty = dy - along * n.y;
    const tl = Math.sqrt(tx * tx + ty * ty);
    return {
      hit: 'ball',
      dist: tBall,
      point: ghost,
      ghost,
      targetId: target.id,
      objectDir: n,
      objectFactor: along,
      cueDir: tl > 1e-6 ? { x: tx / tl, y: ty / tl } : null,
      cueFactor: tl,
    };
  }

  const point = { x: cue.x + dx * tWall, y: cue.y + dy * tWall };
  const hitX = point.x <= BOUNDS.minX + 1e-6 || point.x >= BOUNDS.maxX - 1e-6;
  const hitY = point.y <= BOUNDS.minY + 1e-6 || point.y >= BOUNDS.maxY - 1e-6;
  return {
    hit: 'cushion',
    dist: tWall,
    point,
    bounceDir: { x: hitX ? -dx : dx, y: hitY ? -dy : dy },
  };
}

export const AIM_BALL_RADIUS = BALL_R;
