// Table geometry: cushions, pockets, head string and spots. PURE.
import {
  TABLE_W,
  TABLE_H,
  CORNER_MOUTH,
  SIDE_MOUTH,
  CORNER_CAPTURE_R,
  SIDE_CAPTURE_R,
  HEAD_STRING_X,
  BALL_R,
} from './constants.js';

const MID = TABLE_W / 2;

/**
 * Pockets in a stable order: TL, TM, TR, BL, BM, BR.
 * (x, y) is the capture center (slightly outside the playfield), r the capture radius.
 */
export const POCKETS = Object.freeze([
  { index: 0, name: 'TL', kind: 'corner', x: -6, y: -6, r: CORNER_CAPTURE_R },
  { index: 1, name: 'TM', kind: 'side', x: MID, y: -9, r: SIDE_CAPTURE_R },
  { index: 2, name: 'TR', kind: 'corner', x: TABLE_W + 6, y: -6, r: CORNER_CAPTURE_R },
  { index: 3, name: 'BL', kind: 'corner', x: -6, y: TABLE_H + 6, r: CORNER_CAPTURE_R },
  { index: 4, name: 'BM', kind: 'side', x: MID, y: TABLE_H + 9, r: SIDE_CAPTURE_R },
  { index: 5, name: 'BR', kind: 'corner', x: TABLE_W + 6, y: TABLE_H + 6, r: CORNER_CAPTURE_R },
].map((p) => Object.freeze(p)));

/**
 * Cushion face segments. Ball centers are kept at distance >= BALL_R from these.
 * The ends of a segment are the cushion tips at the pocket mouths (closest-point collision
 * handles them like a rounded nose). (nx, ny) is the inward normal, used for the degenerate case.
 */
export const CUSHIONS = Object.freeze([
  // top
  { ax: CORNER_MOUTH, ay: 0, bx: MID - SIDE_MOUTH, by: 0, nx: 0, ny: 1 },
  { ax: MID + SIDE_MOUTH, ay: 0, bx: TABLE_W - CORNER_MOUTH, by: 0, nx: 0, ny: 1 },
  // bottom
  { ax: CORNER_MOUTH, ay: TABLE_H, bx: MID - SIDE_MOUTH, by: TABLE_H, nx: 0, ny: -1 },
  { ax: MID + SIDE_MOUTH, ay: TABLE_H, bx: TABLE_W - CORNER_MOUTH, by: TABLE_H, nx: 0, ny: -1 },
  // left
  { ax: 0, ay: CORNER_MOUTH, bx: 0, by: TABLE_H - CORNER_MOUTH, nx: 1, ny: 0 },
  // right
  { ax: TABLE_W, ay: CORNER_MOUTH, bx: TABLE_W, by: TABLE_H - CORNER_MOUTH, nx: -1, ny: 0 },
].map((c) => Object.freeze(c)));

/** Diamond sight markers along the rails (for rendering only). */
export function railDiamonds() {
  const out = [];
  for (let i = 1; i <= 7; i++) {
    if (i === 4) continue;
    out.push({ x: (TABLE_W / 8) * i, y: 0, side: 'top' });
    out.push({ x: (TABLE_W / 8) * i, y: TABLE_H, side: 'bottom' });
  }
  for (let i = 1; i <= 3; i++) {
    out.push({ x: 0, y: (TABLE_H / 4) * i, side: 'left' });
    out.push({ x: TABLE_W, y: (TABLE_H / 4) * i, side: 'right' });
  }
  return out;
}

/** Playfield bounds for ball centers. */
export const BOUNDS = Object.freeze({
  minX: BALL_R,
  maxX: TABLE_W - BALL_R,
  minY: BALL_R,
  maxY: TABLE_H - BALL_R,
});

export const isInKitchen = (x) => x <= HEAD_STRING_X;

/** True if the point lies outside the playfield rectangle (only possible inside a pocket mouth). */
export const isOutOfBounds = (x, y) => x < 0 || x > TABLE_W || y < 0 || y > TABLE_H;

/** Index of the pocket whose capture circle contains (x, y), the nearest one when out of bounds, or -1. */
export function pocketAt(x, y) {
  let best = -1;
  let bestD2 = Infinity;
  for (let i = 0; i < POCKETS.length; i++) {
    const p = POCKETS[i];
    const dx = x - p.x;
    const dy = y - p.y;
    const d2 = dx * dx + dy * dy;
    if (d2 < p.r * p.r && d2 < bestD2) {
      best = i;
      bestD2 = d2;
    }
  }
  if (best === -1 && isOutOfBounds(x, y)) {
    for (let i = 0; i < POCKETS.length; i++) {
      const p = POCKETS[i];
      const dx = x - p.x;
      const dy = y - p.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        best = i;
        bestD2 = d2;
      }
    }
  }
  return best;
}
