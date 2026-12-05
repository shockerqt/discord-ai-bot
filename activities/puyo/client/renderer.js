// DPR-aware Canvas2D renderer for Puyo Puyo Endless (single-board) and Versus (dual-board).
// Uses explicit bottom-up row indexing:
//   row 0      = bottom floor
//   rows 0..11 = visible 6x12 playfield
//   row 12     = hidden 13th row (peeks above well rim)
import {
  COLS,
  VISIBLE_ROWS,
  EMPTY,
  COLOR_RED,
  COLOR_BLUE,
  COLOR_GREEN,
  COLOR_YELLOW,
  NUISANCE,
  SPAWN_COL,
  ROT_OFFSETS,
  getSatellitePos,
  lowestEmptyRow,
  breakNuisanceIcons,
} from '../engine/index.js';

const PUYO_PALETTE = {
  [COLOR_RED]: {
    light: '#ff8da1',
    mid: '#f43f5e',
    dark: '#9f1239',
    glow: 'rgba(244, 63, 94, 0.45)',
    eyeStyle: 'round',
  },
  [COLOR_BLUE]: {
    light: '#7dd3fc',
    mid: '#38bdf8',
    dark: '#1d4ed8',
    glow: 'rgba(56, 189, 248, 0.45)',
    eyeStyle: 'cool',
  },
  [COLOR_GREEN]: {
    light: '#6ee7b7',
    mid: '#10b981',
    dark: '#047857',
    glow: 'rgba(16, 185, 129, 0.45)',
    eyeStyle: 'happy',
  },
  [COLOR_YELLOW]: {
    light: '#fde68a',
    mid: '#f59e0b',
    dark: '#b45309',
    glow: 'rgba(245, 158, 11, 0.45)',
    eyeStyle: 'bright',
  },
  [NUISANCE]: {
    light: '#f1f5f9',
    mid: '#94a3b8',
    dark: '#475569',
    glow: 'rgba(148, 163, 184, 0.35)',
    eyeStyle: 'ojama',
  },
};

function roundRectPath(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function isColor(v) {
  return v >= 1 && v <= 4;
}

export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  let width = 800;
  let height = 600;
  let dpr = 1;
  const reducedMotion =
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  function resize() {
    const rect = canvas.getBoundingClientRect();
    width = Math.max(260, Math.floor(rect.width));
    height = Math.max(260, Math.floor(rect.height));
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /** Maps bottom-up board row (0 = bottom, 11 = top visible, 12 = hidden row 13) to canvas Y. */
  function rowToY(well, row, cell) {
    return well.y + (VISIBLE_ROWS - 1 - row) * cell;
  }

  function drawPuyoCell(cx, cy, radius, colorVal, {
    alpha = 1,
    scale = 1,
    flash = 0,
    isPivot = false,
    squash = 0,
  } = {}) {
    const pal = PUYO_PALETTE[colorVal];
    if (!pal) return;
    const r = radius * scale;
    if (r <= 1) return;

    ctx.save();
    ctx.globalAlpha = alpha;
    if (squash > 0) {
      ctx.translate(cx, cy + r);
      ctx.scale(1 + squash * 0.65, 1 - squash);
      ctx.translate(-cx, -cy - r);
    }

    // Soft drop shadow
    ctx.beginPath();
    ctx.arc(cx, cy + r * 0.1, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(2, 6, 23, 0.42)';
    ctx.fill();

    // Glossy body radial gradient
    const grad = ctx.createRadialGradient(
      cx - r * 0.32,
      cy - r * 0.34,
      r * 0.1,
      cx,
      cy + r * 0.08,
      r * 1.04,
    );
    grad.addColorStop(0, pal.light);
    grad.addColorStop(0.55, pal.mid);
    grad.addColorStop(1, pal.dark);

    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();

    // Rim outline
    ctx.lineWidth = Math.max(1, r * 0.09);
    ctx.strokeStyle = isPivot ? 'rgba(255, 255, 255, 0.72)' : 'rgba(255, 255, 255, 0.22)';
    ctx.stroke();

    // Specular highlight bubble
    ctx.beginPath();
    ctx.ellipse(cx - r * 0.32, cy - r * 0.36, r * 0.28, r * 0.17, -0.5, 0, Math.PI * 2);
    ctx.fillStyle = colorVal === NUISANCE ? 'rgba(255, 255, 255, 0.55)' : 'rgba(255, 255, 255, 0.45)';
    ctx.fill();

    // Expressive eyes
    const eyeY = cy - r * 0.03;
    const eyeSep = r * 0.29;
    const eyeRx = r * 0.19;
    const eyeRy = pal.eyeStyle === 'cool' ? r * 0.16 : r * 0.22;

    if (pal.eyeStyle === 'ojama') {
      // Translucent hollow worried eyes for nuisance puyo
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.7)';
      ctx.lineWidth = Math.max(1.2, r * 0.1);
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(cx + side * eyeSep, eyeY, r * 0.14, 0, Math.PI * 2);
        ctx.stroke();
      }
    } else {
      for (const side of [-1, 1]) {
        const ex = cx + side * eyeSep;
        ctx.beginPath();
        ctx.ellipse(ex, eyeY, eyeRx, eyeRy, 0, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();

        // Pupil
        const px = ex - side * r * 0.03;
        const py = eyeY + r * 0.03;
        ctx.beginPath();
        ctx.arc(px, py, r * 0.095, 0, Math.PI * 2);
        ctx.fillStyle = '#0f172a';
        ctx.fill();

        // Tiny glint
        ctx.beginPath();
        ctx.arc(px - r * 0.03, py - r * 0.04, r * 0.035, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
      }
    }

    // Pop flash overlay
    if (flash > 0) {
      ctx.beginPath();
      ctx.arc(cx, cy, r * (1 + flash * 0.18), 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(0.85, flash)})`;
      ctx.fill();
    }

    ctx.restore();
  }

  function drawConnectionBridge(x1, y1, x2, y2, radius, colorVal) {
    const pal = PUYO_PALETTE[colorVal];
    if (!pal) return;
    ctx.save();
    ctx.strokeStyle = pal.mid;
    ctx.lineWidth = radius * 1.18;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    // Inner highlight strip along bridge
    ctx.strokeStyle = pal.light;
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = radius * 0.42;
    ctx.beginPath();
    ctx.moveTo(x1 - radius * 0.1, y1 - radius * 0.1);
    ctx.lineTo(x2 - radius * 0.1, y2 - radius * 0.1);
    ctx.stroke();
    ctx.restore();
  }

  function drawGhostRing(cx, cy, radius, colorVal) {
    const pal = PUYO_PALETTE[colorVal];
    if (!pal) return;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 0.84, 0, Math.PI * 2);
    ctx.fillStyle = pal.glow;
    ctx.globalAlpha = 0.25;
    ctx.fill();
    ctx.globalAlpha = 0.72;
    ctx.lineWidth = Math.max(1.5, radius * 0.12);
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = pal.light;
    ctx.stroke();
    ctx.restore();
  }

  function drawNuisanceTray(well, pendingCount, cell) {
    const trayH = Math.max(22, Math.round(cell * 0.78));
    const trayY = well.y - trayH - 8;
    ctx.save();
    roundRectPath(ctx, well.x, trayY, well.w, trayH, 8);
    ctx.fillStyle = pendingCount > 0 ? 'rgba(30, 20, 42, 0.9)' : 'rgba(15, 23, 42, 0.72)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = pendingCount > 0 ? 'rgba(251, 113, 133, 0.6)' : 'rgba(148, 163, 184, 0.18)';
    ctx.stroke();

    if (pendingCount <= 0) {
      ctx.fillStyle = 'rgba(148, 163, 184, 0.5)';
      ctx.font = `600 ${Math.max(10, Math.round(trayH * 0.42))}px var(--font-sans, system-ui)`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('CLEAR', well.x + well.w / 2, trayY + trayH / 2 + 0.5);
      ctx.restore();
      return;
    }

    const icons = breakNuisanceIcons(pendingCount).slice(0, 7);
    const padX = 8;
    const countLabelW = 36;
    const availW = Math.max(20, well.w - padX * 2 - countLabelW);
    const stepX = Math.min(trayH * 0.9, availW / Math.max(1, icons.length));
    const midY = trayY + trayH / 2;

    for (let i = 0; i < icons.length; i++) {
      const icon = icons[i];
      const ix = well.x + padX + stepX * (i + 0.5);
      const r =
        icon.kind === 'small'
          ? trayH * 0.22
          : icon.kind === 'large'
            ? trayH * 0.31
            : trayH * 0.37;

      ctx.beginPath();
      ctx.arc(ix, midY, r, 0, Math.PI * 2);
      if (icon.kind === 'crown') ctx.fillStyle = '#fbbf24';
      else if (icon.kind === 'moon') ctx.fillStyle = '#c084fc';
      else if (icon.kind === 'star') ctx.fillStyle = '#38bdf8';
      else if (icon.kind === 'rock') ctx.fillStyle = '#fb7185';
      else if (icon.kind === 'large') ctx.fillStyle = '#e2e8f0';
      else ctx.fillStyle = '#94a3b8';
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.8)';
      ctx.stroke();

      if (icon.kind === 'crown' || icon.kind === 'moon' || icon.kind === 'star' || icon.kind === 'rock') {
        ctx.fillStyle = '#0f172a';
        ctx.font = `800 ${Math.max(8, Math.round(r * 1.15))}px system-ui`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const glyph =
          icon.kind === 'crown' ? 'C' : icon.kind === 'moon' ? 'M' : icon.kind === 'star' ? '★' : '●';
        ctx.fillText(glyph, ix, midY + 0.5);
      }
    }

    ctx.fillStyle = '#fecdd3';
    ctx.font = `700 ${Math.max(11, Math.round(trayH * 0.48))}px ui-monospace, monospace`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(`+${pendingCount}`, well.x + well.w - 8, midY + 0.5);
    ctx.restore();
  }

  function drawNextPanel(x, y, panelW, pairs, label, cell) {
    const puyoR = Math.min(cell * 0.38, panelW * 0.28);
    const boxH = Math.round(puyoR * 5.2);

    ctx.save();
    // Next 1 box
    roundRectPath(ctx, x, y, panelW, boxH, 12);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.86)';
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = 'rgba(244, 114, 182, 0.36)';
    ctx.stroke();

    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 10px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(label, x + panelW / 2, y + 7);

    const next1 = pairs[0];
    if (next1) {
      const cx = x + panelW / 2;
      const topY = y + 26 + puyoR;
      const botY = topY + puyoR * 2.02;
      drawPuyoCell(cx, topY, puyoR, next1.satellite);
      drawPuyoCell(cx, botY, puyoR, next1.pivot, { isPivot: true });
    }

    // Next 2 box (slightly smaller underneath)
    const next2 = pairs[1];
    if (next2) {
      const y2 = y + boxH + 10;
      const r2 = puyoR * 0.82;
      const h2 = Math.round(r2 * 5.2);
      roundRectPath(ctx, x + panelW * 0.08, y2, panelW * 0.84, h2, 10);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
      ctx.stroke();

      ctx.fillStyle = '#64748b';
      ctx.font = '700 9px system-ui, sans-serif';
      ctx.fillText('NEXT 2', x + panelW / 2, y2 + 6);

      const cx = x + panelW / 2;
      const topY = y2 + 22 + r2;
      const botY = topY + r2 * 2.0;
      drawPuyoCell(cx, topY, r2, next2.satellite);
      drawPuyoCell(cx, botY, r2, next2.pivot);
    }

    ctx.restore();
  }

  function drawBoard(well, cell, data, nowMs) {
    const {
      board,
      activePiece = null,
      movingCells = [],
      showGhost = false,
      pendingNuisance = 0,
      showNuisanceTray = false,
      popCells = null,
      popProgress = 0,
      popups = [],
      label = '',
      highlight = false,
      dimmed = false,
    } = data;

    if (showNuisanceTray) {
      drawNuisanceTray(well, pendingNuisance, cell);
    }

    // Well backdrop + border
    ctx.save();
    roundRectPath(ctx, well.x - 4, well.y - 4, well.w + 8, well.h + 8, 14);
    ctx.fillStyle = 'rgba(8, 12, 22, 0.92)';
    ctx.fill();
    ctx.lineWidth = highlight ? 2 : 1.5;
    ctx.strokeStyle = highlight ? 'rgba(244, 114, 182, 0.75)' : 'rgba(148, 163, 184, 0.24)';
    ctx.stroke();

    // Subtle grid cells inside visible 6x12 area
    ctx.save();
    roundRectPath(ctx, well.x, well.y, well.w, well.h, 10);
    ctx.clip();

    const bgGrad = ctx.createLinearGradient(well.x, well.y, well.x, well.y + well.h);
    bgGrad.addColorStop(0, '#10182b');
    bgGrad.addColorStop(1, '#090e1a');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(well.x, well.y, well.w, well.h);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.07)';
    ctx.lineWidth = 1;
    for (let c = 1; c < COLS; c++) {
      const gx = Math.round(well.x + c * cell) + 0.5;
      ctx.beginPath();
      ctx.moveTo(gx, well.y);
      ctx.lineTo(gx, well.y + well.h);
      ctx.stroke();
    }
    for (let r = 1; r < VISIBLE_ROWS; r++) {
      const gy = Math.round(well.y + r * cell) + 0.5;
      ctx.beginPath();
      ctx.moveTo(well.x, gy);
      ctx.lineTo(well.x + well.w, gy);
      ctx.stroke();
    }

    // Classic top-out warning X marker at spawn column (col 2, top visible row 11)
    let col2Height = 0;
    if (board) {
      for (let r = 0; r < VISIBLE_ROWS; r++) {
        if (board[r][SPAWN_COL] !== EMPTY) col2Height = r + 1;
      }
    }
    const dangerPulse =
      col2Height >= 9 && !reducedMotion ? 0.5 + 0.5 * Math.sin(nowMs * 0.01) : col2Height >= 9 ? 0.8 : 0.35;
    const xCx = well.x + (SPAWN_COL + 0.5) * cell;
    const xCy = rowToY(well, VISIBLE_ROWS - 1, cell) + cell * 0.5;
    const xRad = cell * 0.25;
    ctx.save();
    ctx.strokeStyle = `rgba(251, 113, 133, ${0.32 + dangerPulse * 0.58})`;
    ctx.lineWidth = Math.max(2, cell * 0.09);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(xCx - xRad, xCy - xRad);
    ctx.lineTo(xCx + xRad, xCy + xRad);
    ctx.moveTo(xCx + xRad, xCy - xRad);
    ctx.lineTo(xCx - xRad, xCy + xRad);
    ctx.stroke();
    ctx.restore();

    const puyoR = cell * 0.44;
    const popSet = new Set();
    if (popCells) {
      for (const p of popCells) popSet.add(`${p.col},${p.row}`);
    }

    // Draw orthogonal same-color connection bridges FIRST for visible rows 0..11
    if (board) {
      for (let r = 0; r < VISIBLE_ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
          const val = board[r][c];
          if (!isColor(val)) continue;
          if (popSet.has(`${c},${r}`)) continue;
          const x1 = well.x + (c + 0.5) * cell;
          const y1 = rowToY(well, r, cell) + cell * 0.5;
          // Right neighbor
          if (c + 1 < COLS && board[r][c + 1] === val && !popSet.has(`${c + 1},${r}`)) {
            drawConnectionBridge(x1, y1, well.x + (c + 1.5) * cell, y1, puyoR, val);
          }
          // Up neighbor (r + 1 in bottom-up indexing, strictly inside visible rows)
          if (r + 1 < VISIBLE_ROWS && board[r + 1][c] === val && !popSet.has(`${c},${r + 1}`)) {
            drawConnectionBridge(x1, y1, x1, rowToY(well, r + 1, cell) + cell * 0.5, puyoR, val);
          }
        }
      }

      // Draw settled puyo cells on visible rows 0..11
      for (let r = 0; r < VISIBLE_ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
          const val = board[r][c];
          if (val === EMPTY) continue;
          const cx = well.x + (c + 0.5) * cell;
          const cy = rowToY(well, r, cell) + cell * 0.5;
          const isPopping = popSet.has(`${c},${r}`);
          if (isPopping) {
            const scale = reducedMotion ? 1 : 1 + Math.sin(popProgress * Math.PI) * 0.22;
            const alpha = Math.max(0.1, 1 - popProgress * 0.85);
            drawPuyoCell(cx, cy, puyoR, val, {
              alpha,
              scale,
              flash: Math.min(1, popProgress * 1.4),
            });
          } else {
            drawPuyoCell(cx, cy, puyoR, val);
          }
        }
      }
    }

    // Ghost landing preview (accounts for independent split-column settling!)
    if (showGhost && activePiece && board) {
      const { col, rot, pivot, satellite } = activePiece;
      const [dc] = ROT_OFFSETS[((rot % 4) + 4) % 4];
      const satCol = col + dc;
      if (col >= 0 && col < COLS && satCol >= 0 && satCol < COLS) {
        let pRow;
        let sRow;
        if (rot === 0) {
          pRow = lowestEmptyRow(board, col);
          sRow = pRow + 1;
        } else if (rot === 2) {
          sRow = lowestEmptyRow(board, col);
          pRow = sRow + 1;
        } else {
          pRow = lowestEmptyRow(board, col);
          sRow = lowestEmptyRow(board, satCol);
        }
        if (pRow < VISIBLE_ROWS) {
          drawGhostRing(
            well.x + (col + 0.5) * cell,
            rowToY(well, pRow, cell) + cell * 0.5,
            puyoR,
            pivot,
          );
        }
        if (sRow < VISIBLE_ROWS) {
          drawGhostRing(
            well.x + (satCol + 0.5) * cell,
            rowToY(well, sRow, cell) + cell * 0.5,
            puyoR,
            satellite,
          );
        }
      }
    }

    // Active falling pair (drawn inside clip for rows 0..11)
    if (activePiece) {
      const sat = getSatellitePos(activePiece.col, activePiece.row, activePiece.rot);
      const px = well.x + (activePiece.col + 0.5) * cell;
      const py = rowToY(well, activePiece.row, cell) + cell * 0.5;
      const sx = well.x + (sat.col + 0.5) * cell;
      const sy = rowToY(well, sat.row, cell) + cell * 0.5;
      drawPuyoCell(px, py, puyoR, activePiece.pivot, { isPivot: true });
      drawPuyoCell(sx, sy, puyoR, activePiece.satellite);
    }

    function drawMovingCell(cellPose, alpha = 1) {
      drawPuyoCell(
        well.x + (cellPose.col + 0.5) * cell,
        rowToY(well, cellPose.row, cell) + cell * 0.5,
        puyoR,
        cellPose.color,
        { squash: cellPose.squash, alpha },
      );
    }
    for (const cellPose of movingCells) drawMovingCell(cellPose);

    // Pop ring FX
    if (popCells && popCells.length > 0 && !reducedMotion) {
      ctx.save();
      for (const p of popCells) {
        const cx = well.x + (p.col + 0.5) * cell;
        const cy = rowToY(well, p.row, cell) + cell * 0.5;
        ctx.beginPath();
        ctx.arc(cx, cy, puyoR * (0.8 + popProgress * 1.1), 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255, 255, 255, ${Math.max(0, 0.75 - popProgress * 0.75)})`;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.restore();
    }

    if (dimmed) {
      ctx.fillStyle = 'rgba(7, 10, 18, 0.45)';
      ctx.fillRect(well.x, well.y, well.w, well.h);
    }

    ctx.restore(); // end well clip

    // Peek hidden row 13 (row 12) slightly above the well rim if occupied or active piece is there
    const peekClipTop = well.y - cell * 0.55;
    ctx.save();
    ctx.beginPath();
    ctx.rect(well.x, peekClipTop, well.w, cell * 0.58);
    ctx.clip();
    if (board) {
      for (let c = 0; c < COLS; c++) {
        const val = board[VISIBLE_ROWS][c];
        if (val !== EMPTY) {
          drawPuyoCell(
            well.x + (c + 0.5) * cell,
            rowToY(well, VISIBLE_ROWS, cell) + cell * 0.5,
            puyoR,
            val,
            { alpha: 0.55 },
          );
        }
      }
    }
    if (activePiece) {
      const sat = getSatellitePos(activePiece.col, activePiece.row, activePiece.rot);
      if (activePiece.row > VISIBLE_ROWS - 1) {
        drawPuyoCell(
          well.x + (activePiece.col + 0.5) * cell,
          rowToY(well, activePiece.row, cell) + cell * 0.5,
          puyoR,
          activePiece.pivot,
          { alpha: 0.75, isPivot: true },
        );
      }
      if (sat.row > VISIBLE_ROWS - 1) {
        drawPuyoCell(
          well.x + (sat.col + 0.5) * cell,
          rowToY(well, sat.row, cell) + cell * 0.5,
          puyoR,
          activePiece.satellite,
          { alpha: 0.75 },
        );
      }
    }
    for (const cellPose of movingCells) {
      if (cellPose.row > VISIBLE_ROWS - 1) drawMovingCell(cellPose, 0.75);
    }
    ctx.restore();

    // Floating chain / score / nuisance popups
    for (const pop of popups) {
      const age = (nowMs - pop.bornAt) / pop.durationMs;
      if (age < 0 || age > 1) continue;
      const lift = reducedMotion ? 0 : age * 34;
      const alpha = age < 0.7 ? 1 : Math.max(0, 1 - (age - 0.7) / 0.3);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = `800 ${Math.max(15, Math.round(cell * 0.62))}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const tx = well.x + well.w / 2;
      const ty = well.y + well.h * 0.42 - lift;
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(7, 10, 18, 0.85)';
      ctx.strokeText(pop.text, tx, ty);
      ctx.fillStyle = pop.color || '#fef08a';
      ctx.fillText(pop.text, tx, ty);
      if (pop.sub) {
        ctx.font = `700 ${Math.max(11, Math.round(cell * 0.38))}px ui-monospace, monospace`;
        ctx.strokeText(pop.sub, tx, ty + cell * 0.62);
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(pop.sub, tx, ty + cell * 0.62);
      }
      ctx.restore();
    }

    // Optional board footer label
    if (label) {
      ctx.save();
      ctx.fillStyle = highlight ? '#f9a8d4' : '#94a3b8';
      ctx.font = '700 12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(label, well.x + well.w / 2, well.y + well.h + 8);
      ctx.restore();
    }

    ctx.restore();
  }

  function render(state, nowMs) {
    ctx.clearRect(0, 0, width, height);

    if (state.layout === 'endless') {
      const topPad = 18;
      const botPad = 24;
      const sideGap = 16;
      const maxCellH = (height - topPad - botPad) / VISIBLE_ROWS;
      const maxCellW = (width - 40 - sideGap) / (COLS + 2.5);
      const cell = Math.max(16, Math.floor(Math.min(maxCellH, maxCellW)));

      const wellW = cell * COLS;
      const wellH = cell * VISIBLE_ROWS;
      const panelW = Math.max(66, Math.round(cell * 2.2));
      const totalW = wellW + sideGap + panelW;

      const wellX = Math.floor((width - totalW) / 2);
      const wellY = Math.floor((height - wellH) / 2);
      const well = { x: wellX, y: wellY, w: wellW, h: wellH };

      drawBoard(well, cell, state.primary, nowMs);
      drawNextPanel(wellX + wellW + sideGap, wellY, panelW, state.nextPairs || [], 'NEXT', cell);
      return;
    }

    // Dual-board Versus layout: Left well | Center Next queue | Right well
    const traySpace = 36;
    const topPad = traySpace + 12;
    const botPad = 28;
    const gap = Math.max(10, Math.min(20, Math.floor(width * 0.02)));

    const maxCellH = (height - topPad - botPad) / VISIBLE_ROWS;
    // Total horizontal units: 6 + 6 + ~2.2 center panel
    const maxCellW = (width - 28 - gap * 2) / (COLS * 2 + 2.4);
    const cell = Math.max(14, Math.floor(Math.min(maxCellH, maxCellW)));

    const wellW = cell * COLS;
    const wellH = cell * VISIBLE_ROWS;
    const panelW = Math.max(58, Math.round(cell * 2.15));
    const totalW = wellW * 2 + panelW + gap * 2;

    const startX = Math.floor((width - totalW) / 2);
    const wellY = Math.floor(topPad + (height - topPad - botPad - wellH) / 2);

    const leftWell = { x: startX, y: wellY, w: wellW, h: wellH };
    const rightWell = { x: startX + wellW + gap * 2 + panelW, y: wellY, w: wellW, h: wellH };

    drawBoard(leftWell, cell, { ...state.left, showNuisanceTray: true }, nowMs);
    drawNextPanel(startX + wellW + gap, wellY, panelW, state.nextPairs || [], 'NEXT', cell);
    drawBoard(rightWell, cell, { ...state.right, showNuisanceTray: true }, nowMs);
  }

  return {
    resize,
    render,
  };
}
