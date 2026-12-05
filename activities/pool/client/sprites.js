// Offscreen-cached sprites for the pool table (felt, walnut rails, diamonds, pockets)
// and numbered solid/striped billiard balls.
import {
  TABLE_W,
  TABLE_H,
  HEAD_STRING_X,
  HEAD_SPOT,
  FOOT_SPOT,
  CORNER_MOUTH,
  SIDE_MOUTH,
  POCKETS,
  railDiamonds,
} from '../engine/index.js';

export const BALL_COLORS = Object.freeze({
  0: '#f8fafc',
  1: '#eab308',
  2: '#2563eb',
  3: '#dc2626',
  4: '#7c3aed',
  5: '#ea580c',
  6: '#16a34a',
  7: '#881337',
  8: '#111827',
  9: '#eab308',
  10: '#2563eb',
  11: '#dc2626',
  12: '#7c3aed',
  13: '#ea580c',
  14: '#16a34a',
  15: '#881337',
});

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

/**
 * Pre-renders the entire pool table (wood frame, cushions, tournament felt, grain, spots,
 * diamonds, and pockets) into an offscreen canvas.
 */
export function buildTableSprite(scale, railPx) {
  const playW = TABLE_W * scale;
  const playH = TABLE_H * scale;
  const totalW = Math.ceil(playW + railPx * 2);
  const totalH = Math.ceil(playH + railPx * 2);
  const canvas = makeCanvas(totalW, totalH);
  const ctx = canvas.getContext('2d');

  const rx = railPx;
  const ry = railPx;
  const outerR = Math.max(12, railPx * 0.42);

  // Outer drop shadow inside frame border
  ctx.save();
  roundRect(ctx, 2, 2, totalW - 4, totalH - 4, outerR);
  const woodGrad = ctx.createLinearGradient(0, 0, totalW, totalH);
  woodGrad.addColorStop(0, '#5a3622');
  woodGrad.addColorStop(0.3, '#442616');
  woodGrad.addColorStop(0.7, '#341c10');
  woodGrad.addColorStop(1, '#26130a');
  ctx.fillStyle = woodGrad;
  ctx.fill();

  // Subtle wood highlight bevel
  ctx.lineWidth = Math.max(1.5, scale * 1.4);
  ctx.strokeStyle = 'rgba(255, 215, 170, 0.18)';
  ctx.stroke();
  ctx.restore();

  // Brass corner accent plates
  const cornerPlate = railPx * 0.95;
  ctx.save();
  ctx.fillStyle = '#b48a4e';
  ctx.globalAlpha = 0.25;
  for (const [cx, cy] of [
    [0, 0],
    [totalW - cornerPlate, 0],
    [0, totalH - cornerPlate],
    [totalW - cornerPlate, totalH - cornerPlate],
  ]) {
    roundRect(ctx, cx + 3, cy + 3, cornerPlate - 6, cornerPlate - 6, outerR * 0.65);
    ctx.fill();
  }
  ctx.restore();

  // Inner cushion band (darker teal rubber cushion border around playfield)
  const cushionPad = railPx * 0.26;
  ctx.save();
  roundRect(
    ctx,
    rx - cushionPad,
    ry - cushionPad,
    playW + cushionPad * 2,
    playH + cushionPad * 2,
    Math.max(4, cushionPad * 0.4),
  );
  ctx.fillStyle = '#07352d';
  ctx.fill();
  ctx.restore();

  // Tournament emerald-teal felt playfield
  ctx.save();
  ctx.beginPath();
  ctx.rect(rx, ry, playW, playH);
  ctx.clip();

  const feltGrad = ctx.createRadialGradient(
    rx + playW * 0.5,
    ry + playH * 0.45,
    playH * 0.08,
    rx + playW * 0.5,
    ry + playH * 0.5,
    playW * 0.68,
  );
  feltGrad.addColorStop(0, '#116e5c');
  feltGrad.addColorStop(0.55, '#0c5749');
  feltGrad.addColorStop(1, '#073d33');
  ctx.fillStyle = feltGrad;
  ctx.fillRect(rx, ry, playW, playH);

  // Subtle deterministic felt grain
  ctx.fillStyle = 'rgba(255, 255, 255, 0.025)';
  let seed = 1337;
  const dots = Math.min(2200, Math.floor((playW * playH) / 140));
  for (let i = 0; i < dots; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const gx = rx + (seed % Math.max(1, Math.floor(playW)));
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const gy = ry + (seed % Math.max(1, Math.floor(playH)));
    ctx.fillRect(gx, gy, 1, 1);
  }

  // Head string (baulk/kitchen line)
  const headX = rx + HEAD_STRING_X * scale;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = Math.max(1, scale * 1.1);
  ctx.beginPath();
  ctx.moveTo(headX, ry);
  ctx.lineTo(headX, ry + playH);
  ctx.stroke();

  // Head spot & foot spot
  for (const spot of [HEAD_SPOT, FOOT_SPOT]) {
    ctx.beginPath();
    ctx.arc(rx + spot.x * scale, ry + spot.y * scale, Math.max(2.2, scale * 3), 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.fill();
  }

  // Inner cushion shadows along edges
  const sh = Math.max(6, scale * 11);
  const topSh = ctx.createLinearGradient(0, ry, 0, ry + sh);
  topSh.addColorStop(0, 'rgba(0,0,0,0.42)');
  topSh.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = topSh;
  ctx.fillRect(rx, ry, playW, sh);

  const botSh = ctx.createLinearGradient(0, ry + playH, 0, ry + playH - sh);
  botSh.addColorStop(0, 'rgba(0,0,0,0.34)');
  botSh.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = botSh;
  ctx.fillRect(rx, ry + playH - sh, playW, sh);

  const leftSh = ctx.createLinearGradient(rx, 0, rx + sh, 0);
  leftSh.addColorStop(0, 'rgba(0,0,0,0.38)');
  leftSh.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = leftSh;
  ctx.fillRect(rx, ry, sh, playH);

  const rightSh = ctx.createLinearGradient(rx + playW, 0, rx + playW - sh, 0);
  rightSh.addColorStop(0, 'rgba(0,0,0,0.34)');
  rightSh.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = rightSh;
  ctx.fillRect(rx + playW - sh, ry, sh, playH);
  ctx.restore();

  // Highlighted cushion bevel strips between pocket mouths
  const cm = CORNER_MOUTH * scale;
  const sm = SIDE_MOUTH * scale;
  const mid = playW / 2;
  ctx.save();
  ctx.strokeStyle = 'rgba(130, 240, 215, 0.2)';
  ctx.lineWidth = Math.max(1.2, scale * 1.4);
  ctx.beginPath();
  ctx.moveTo(rx + cm, ry);
  ctx.lineTo(rx + mid - sm, ry);
  ctx.moveTo(rx + mid + sm, ry);
  ctx.lineTo(rx + playW - cm, ry);
  ctx.moveTo(rx + cm, ry + playH);
  ctx.lineTo(rx + mid - sm, ry + playH);
  ctx.moveTo(rx + mid + sm, ry + playH);
  ctx.lineTo(rx + playW - cm, ry + playH);
  ctx.moveTo(rx, ry + cm);
  ctx.lineTo(rx, ry + playH - cm);
  ctx.moveTo(rx + playW, ry + cm);
  ctx.lineTo(rx + playW, ry + playH - cm);
  ctx.stroke();
  ctx.restore();

  // Mother-of-pearl rail diamonds
  const dSize = Math.max(2.6, railPx * 0.12);
  ctx.save();
  ctx.fillStyle = 'rgba(241, 245, 249, 0.72)';
  for (const d of railDiamonds()) {
    let dx = rx + d.x * scale;
    let dy = ry + d.y * scale;
    if (d.side === 'top') dy -= railPx * 0.56;
    else if (d.side === 'bottom') dy += railPx * 0.56;
    else if (d.side === 'left') dx -= railPx * 0.56;
    else if (d.side === 'right') dx += railPx * 0.56;
    ctx.beginPath();
    ctx.moveTo(dx, dy - dSize);
    ctx.lineTo(dx + dSize * 0.85, dy);
    ctx.lineTo(dx, dy + dSize);
    ctx.lineTo(dx - dSize * 0.85, dy);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // Pockets with dark leather wells & subtle rim
  for (const p of POCKETS) {
    const px = rx + p.x * scale;
    const py = ry + p.y * scale;
    const pr = p.r * scale * 0.96;

    // Outer leather collar
    ctx.beginPath();
    ctx.arc(px, py, pr + Math.max(2, scale * 2.5), 0, Math.PI * 2);
    ctx.fillStyle = '#1b110c';
    ctx.fill();

    // Inner deep pocket well
    const well = ctx.createRadialGradient(px, py, pr * 0.15, px, py, pr);
    well.addColorStop(0, '#020408');
    well.addColorStop(0.78, '#070a10');
    well.addColorStop(1, '#1c1816');
    ctx.beginPath();
    ctx.arc(px, py, pr, 0, Math.PI * 2);
    ctx.fillStyle = well;
    ctx.fill();

    // Rim gleam
    ctx.beginPath();
    ctx.arc(px, py, pr + Math.max(1.5, scale * 1.8), 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(212, 175, 110, 0.28)';
    ctx.lineWidth = Math.max(1, scale * 1.1);
    ctx.stroke();
  }

  return canvas;
}

/**
 * Pre-renders high-res sprites for balls 0..15.
 * Each sprite is square (size x size) centered at (size/2, size/2).
 */
export function buildBallSprites(radiusPx) {
  const r = Math.max(8, Math.ceil(radiusPx * 2)); // 2x supersampled
  const pad = 3;
  const size = (r + pad) * 2;
  const cx = size / 2;
  const cy = size / 2;
  const map = new Map();

  for (let id = 0; id <= 15; id++) {
    const canvas = makeCanvas(size, size);
    const ctx = canvas.getContext('2d');
    const color = BALL_COLORS[id];
    const isStripe = id >= 9;

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();

    // Base fill
    ctx.fillStyle = id === 0 || isStripe ? '#f6f5ef' : color;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);

    // Stripe band
    if (isStripe) {
      ctx.fillStyle = color;
      ctx.fillRect(cx - r, cy - r * 0.54, r * 2, r * 1.08);
    }

    // Cue ball alignment dot (makes rolling visible!)
    if (id === 0) {
      ctx.beginPath();
      ctx.arc(cx + r * 0.22, cy - r * 0.12, r * 0.13, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(220, 38, 38, 0.72)';
      ctx.fill();
    }

    // Number disc for object balls
    if (id > 0) {
      const discR = r * 0.45;
      ctx.beginPath();
      ctx.arc(cx, cy, discR, 0, Math.PI * 2);
      ctx.fillStyle = '#faf9f5';
      ctx.fill();

      ctx.fillStyle = '#0f172a';
      ctx.font = `800 ${Math.round(r * 0.62)}px system-ui, -apple-system, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(id), cx, cy + r * 0.03);
    }

    // 3D spherical shading overlay
    const shade = ctx.createRadialGradient(
      cx - r * 0.34,
      cy - r * 0.34,
      r * 0.08,
      cx,
      cy,
      r * 1.08,
    );
    shade.addColorStop(0, 'rgba(255, 255, 255, 0.38)');
    shade.addColorStop(0.28, 'rgba(255, 255, 255, 0.06)');
    shade.addColorStop(0.7, 'rgba(0, 0, 0, 0.06)');
    shade.addColorStop(1, 'rgba(0, 0, 0, 0.44)');
    ctx.fillStyle = shade;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);

    // Specular pinpoint highlight
    ctx.beginPath();
    ctx.ellipse(cx - r * 0.32, cy - r * 0.34, r * 0.22, r * 0.13, -0.6, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.52)';
    ctx.fill();

    ctx.restore();

    // Subtle crisp edge rim
    ctx.beginPath();
    ctx.arc(cx, cy, r - 0.5, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.28)';
    ctx.lineWidth = 1;
    ctx.stroke();

    map.set(id, { canvas, r, size });
  }

  return map;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}
