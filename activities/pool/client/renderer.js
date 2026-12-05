// DPR-aware Canvas 2D renderer for the pool table, balls, cue pull-back, aim guide,
// opponent live aim, ball-in-hand placement, and pocket/impact effects.
import {
  TABLE_W,
  TABLE_H,
  BALL_R,
  CUE_ID,
  HEAD_STRING_X,
  castAim,
} from '../engine/index.js';
import { buildTableSprite, buildBallSprites } from './sprites.js';

const RAIL_RATIO = 0.056; // rail width as fraction of TABLE_W

export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  const reducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  let cssW = 800;
  let cssH = 420;
  let dpr = 1;
  let scale = 1;
  let railPx = 40;
  let originX = 0;
  let originY = 0;

  let cachedScaleKey = '';
  let tableSprite = null;
  let ballSprites = null;

  function resize() {
    const rect = canvas.getBoundingClientRect();
    cssW = Math.max(240, rect.width || 800);
    cssH = Math.max(140, rect.height || 420);
    dpr = Math.min(2, window.devicePixelRatio || 1);

    const backingW = Math.round(cssW * dpr);
    const backingH = Math.round(cssH * dpr);
    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW;
      canvas.height = backingH;
    }

    // Reserve breathing room for the cue stick pull-back around the table.
    const padX = Math.max(28, cssW * 0.05);
    const padY = Math.max(22, cssH * 0.05);
    const availW = Math.max(120, cssW - padX * 2);
    const availH = Math.max(80, cssH - padY * 2);

    const totalWorldW = TABLE_W * (1 + RAIL_RATIO * 2);
    const totalWorldH = TABLE_H + TABLE_W * RAIL_RATIO * 2;
    scale = Math.min(availW / totalWorldW, availH / totalWorldH);
    railPx = TABLE_W * RAIL_RATIO * scale;

    const playW = TABLE_W * scale;
    const playH = TABLE_H * scale;
    originX = (cssW - playW) / 2;
    originY = (cssH - playH) / 2;

    const key = `${Math.round(scale * dpr * 100)}:${Math.round(railPx * dpr)}`;
    if (key !== cachedScaleKey) {
      cachedScaleKey = key;
      tableSprite = buildTableSprite(scale * dpr, railPx * dpr);
      ballSprites = buildBallSprites(BALL_R * scale * dpr);
    }
  }

  function worldToScreen(wx, wy) {
    return { x: originX + wx * scale, y: originY + wy * scale };
  }

  function screenToWorld(sx, sy) {
    return { x: (sx - originX) / scale, y: (sy - originY) / scale };
  }

  function drawBall(b, spinAngle = 0, alpha = 1, scaleFactor = 1) {
    const sprite = ballSprites?.get(b.id);
    if (!sprite) return;
    const pos = worldToScreen(b.x, b.y);
    const r = BALL_R * scale * scaleFactor;

    ctx.save();
    ctx.globalAlpha = alpha;

    // Soft contact shadow on felt
    ctx.beginPath();
    ctx.ellipse(pos.x + r * 0.16, pos.y + r * 0.22, r * 1.02, r * 0.92, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
    ctx.fill();

    // Draw pre-rendered 3D ball sprite with subtle roll rotation
    const drawSize = (sprite.size / sprite.r) * r;
    ctx.translate(pos.x, pos.y);
    if (spinAngle && !reducedMotion) {
      ctx.rotate(spinAngle);
    }
    ctx.drawImage(sprite.canvas, -drawSize / 2, -drawSize / 2, drawSize, drawSize);
    ctx.restore();
  }

  function drawAimGuide(balls, cuePos, angle, isOpponent = false) {
    const hit = castAim(balls, cuePos, angle);
    const start = worldToScreen(cuePos.x, cuePos.y);
    const end = worldToScreen(hit.point.x, hit.point.y);
    const r = BALL_R * scale;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.setLineDash([6, 6]);
    ctx.lineWidth = isOpponent ? 1.5 : 2;
    ctx.strokeStyle = isOpponent ? 'rgba(129, 140, 248, 0.42)' : 'rgba(248, 250, 252, 0.72)';

    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();
    ctx.setLineDash([]);

    if (hit.hit === 'ball') {
      // Ghost ball circle
      ctx.beginPath();
      ctx.arc(end.x, end.y, r, 0, Math.PI * 2);
      ctx.strokeStyle = isOpponent ? 'rgba(129, 140, 248, 0.5)' : 'rgba(45, 212, 191, 0.85)';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // Object ball projected line
      const objLen = (48 + 75 * Math.max(0.15, hit.objectFactor)) * scale;
      const targetBall = balls.find((b) => b.id === hit.targetId);
      if (targetBall) {
        const tPos = worldToScreen(targetBall.x, targetBall.y);
        ctx.beginPath();
        ctx.moveTo(tPos.x, tPos.y);
        ctx.lineTo(tPos.x + hit.objectDir.x * objLen, tPos.y + hit.objectDir.y * objLen);
        ctx.strokeStyle = isOpponent ? 'rgba(129, 140, 248, 0.45)' : 'rgba(45, 212, 191, 0.9)';
        ctx.lineWidth = 2.2;
        ctx.stroke();
      }

      // Cue ball deflection stub
      if (hit.cueDir && !isOpponent && hit.cueFactor > 0.08) {
        const cueLen = 58 * hit.cueFactor * scale;
        ctx.beginPath();
        ctx.moveTo(end.x, end.y);
        ctx.lineTo(end.x + hit.cueDir.x * cueLen, end.y + hit.cueDir.y * cueLen);
        ctx.strokeStyle = 'rgba(248, 250, 252, 0.45)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    } else if (hit.hit === 'cushion' && !isOpponent) {
      // Subtle cushion bounce hint
      const bLen = 52 * scale;
      ctx.beginPath();
      ctx.moveTo(end.x, end.y);
      ctx.lineTo(end.x + hit.bounceDir.x * bLen, end.y + hit.bounceDir.y * bLen);
      ctx.strokeStyle = 'rgba(248, 250, 252, 0.35)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    ctx.restore();
  }

  function drawCueStick(cuePos, angle, power, isOpponent = false) {
    const pos = worldToScreen(cuePos.x, cuePos.y);
    const r = BALL_R * scale;
    const pullPx = (10 + power * 68) * scale;
    const cueLen = 300 * scale;
    const tipHalf = Math.max(1.8, 2.3 * scale);
    const buttHalf = Math.max(4.4, 5.8 * scale);

    ctx.save();
    ctx.globalAlpha = isOpponent ? 0.48 : 0.96;
    ctx.translate(pos.x, pos.y);
    ctx.rotate(angle + Math.PI);

    const x0 = r + pullPx;
    const x1 = x0 + cueLen;
    const wrapStart = x0 + cueLen * 0.62;

    // Soft shadow under cue
    ctx.beginPath();
    ctx.moveTo(x0, -tipHalf + 5);
    ctx.lineTo(x1, -buttHalf + 7);
    ctx.lineTo(x1, buttHalf + 7);
    ctx.lineTo(x0, tipHalf + 5);
    ctx.closePath();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    ctx.fill();

    // Maple shaft
    const shaftGrad = ctx.createLinearGradient(0, -buttHalf, 0, buttHalf);
    shaftGrad.addColorStop(0, '#f6e1c3');
    shaftGrad.addColorStop(0.5, '#dfb47c');
    shaftGrad.addColorStop(1, '#9d6b3b');

    ctx.beginPath();
    ctx.moveTo(x0 + 6 * scale, -tipHalf);
    ctx.lineTo(wrapStart, -(tipHalf + (buttHalf - tipHalf) * 0.62));
    ctx.lineTo(wrapStart, tipHalf + (buttHalf - tipHalf) * 0.62);
    ctx.lineTo(x0 + 6 * scale, tipHalf);
    ctx.closePath();
    ctx.fillStyle = shaftGrad;
    ctx.fill();

    // Dark grip butt
    const buttGrad = ctx.createLinearGradient(0, -buttHalf, 0, buttHalf);
    buttGrad.addColorStop(0, '#334155');
    buttGrad.addColorStop(0.5, '#1e293b');
    buttGrad.addColorStop(1, '#090d16');

    ctx.beginPath();
    ctx.moveTo(wrapStart, -(tipHalf + (buttHalf - tipHalf) * 0.62));
    ctx.lineTo(x1, -buttHalf);
    ctx.lineTo(x1, buttHalf);
    ctx.lineTo(wrapStart, tipHalf + (buttHalf - tipHalf) * 0.62);
    ctx.closePath();
    ctx.fillStyle = buttGrad;
    ctx.fill();

    // Teal accent ring at wrap joint
    ctx.fillStyle = isOpponent ? '#818cf8' : '#2dd4bf';
    ctx.fillRect(wrapStart - 2 * scale, -(tipHalf + (buttHalf - tipHalf) * 0.62), 4 * scale, (tipHalf + (buttHalf - tipHalf) * 0.62) * 2);

    // Ivory ferrule + chalked blue tip
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(x0 + 2 * scale, -tipHalf, 4 * scale, tipHalf * 2);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(x0, -tipHalf, 2.5 * scale, tipHalf * 2);

    ctx.restore();
  }

  function render(frameState, nowMs = performance.now()) {
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    // Draw cached table sprite
    if (tableSprite) {
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.58)';
      ctx.shadowBlur = 32;
      ctx.shadowOffsetY = 12;
      ctx.drawImage(
        tableSprite,
        originX - railPx,
        originY - railPx,
        tableSprite.width / dpr,
        tableSprite.height / dpr,
      );
      ctx.restore();
    }

    // Highlight kitchen zone when ball-in-hand is restricted to kitchen
    if (frameState.canAct && frameState.ballInHand === 'kitchen') {
      ctx.save();
      ctx.fillStyle = 'rgba(45, 212, 191, 0.09)';
      ctx.fillRect(originX, originY, HEAD_STRING_X * scale, TABLE_H * scale);
      ctx.strokeStyle = 'rgba(45, 212, 191, 0.45)';
      ctx.setLineDash([6, 5]);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(originX + HEAD_STRING_X * scale, originY);
      ctx.lineTo(originX + HEAD_STRING_X * scale, originY + TABLE_H * scale);
      ctx.stroke();
      ctx.restore();
    }

    const balls = frameState.balls || [];
    const spinAngles = frameState.spinAngles;

    // Pocket drop animations (behind active balls)
    if (!reducedMotion && frameState.pocketFx) {
      for (const fx of frameState.pocketFx) {
        const p = Math.min(1, (nowMs - fx.startMs) / fx.durationMs);
        const s = 1 - p * 0.65;
        const alpha = 1 - p;
        drawBall({ id: fx.id, x: fx.x, y: fx.y }, p * 5, alpha, s);
      }
    }

    // Active balls
    for (const b of balls) {
      if (b.pocketed) continue;
      // If we are actively placing cue ball in hand, draw cue ball at placement preview instead
      if (b.id === CUE_ID && frameState.placementPreview) continue;
      drawBall(b, spinAngles?.get(b.id) || 0, 1, 1);
    }

    // Ball-in-hand placement preview
    if (frameState.placementPreview) {
      const { x, y, valid } = frameState.placementPreview;
      drawBall({ id: CUE_ID, x, y }, 0, valid ? 0.95 : 0.55, 1);
      const p = worldToScreen(x, y);
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, (BALL_R + 5) * scale, 0, Math.PI * 2);
      ctx.strokeStyle = valid ? '#34d399' : '#fb7185';
      ctx.lineWidth = 2.2;
      ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.restore();
    }

    // Impact flashes
    if (!reducedMotion && frameState.impactFx) {
      for (const fx of frameState.impactFx) {
        const p = Math.min(1, (nowMs - fx.startMs) / fx.durationMs);
        const pos = worldToScreen(fx.x, fx.y);
        const rad = (6 + p * 18 * fx.strength) * scale;
        ctx.save();
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, rad, 0, Math.PI * 2);
        ctx.strokeStyle =
          fx.kind === 'ball'
            ? `rgba(255, 255, 255, ${(1 - p) * 0.7 * fx.strength})`
            : `rgba(45, 212, 191, ${(1 - p) * 0.6 * fx.strength})`;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
      }
    }

    // Cue & aim guide (local player or opponent live aim)
    const cueBall = frameState.placementPreview
      ? { x: frameState.placementPreview.x, y: frameState.placementPreview.y, pocketed: false }
      : balls.find((b) => b.id === CUE_ID && !b.pocketed);

    if (cueBall && frameState.aim && !frameState.isSimulating) {
      const { angle, power, isOpponent } = frameState.aim;
      drawAimGuide(balls, cueBall, angle, isOpponent);
      drawCueStick(cueBall, angle, power, isOpponent);
    }

    ctx.restore();
  }

  return {
    resize,
    render,
    worldToScreen,
    screenToWorld,
    get metrics() {
      return { cssW, cssH, scale, originX, originY, railPx };
    },
  };
}
