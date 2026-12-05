// Tiny 2D vector helpers on plain numbers. PURE.

export const len = (x, y) => Math.sqrt(x * x + y * y);

export const dot = (ax, ay, bx, by) => ax * bx + ay * by;

export function dist(ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  return Math.sqrt(dx * dx + dy * dy);
}

/** Normalizes (x, y). Returns { x: 1, y: 0 } for the zero vector. */
export function normalize(x, y) {
  const l = Math.sqrt(x * x + y * y);
  if (l === 0) return { x: 1, y: 0 };
  return { x: x / l, y: y / l };
}

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** Closest point to (px, py) on the segment (ax, ay)-(bx, by). */
export function closestPointOnSegment(px, py, ax, ay, bx, by) {
  const abx = bx - ax;
  const aby = by - ay;
  const l2 = abx * abx + aby * aby;
  if (l2 === 0) return { x: ax, y: ay };
  const t = clamp(((px - ax) * abx + (py - ay) * aby) / l2, 0, 1);
  return { x: ax + abx * t, y: ay + aby * t };
}
