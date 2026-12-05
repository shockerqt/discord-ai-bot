// Pure Puyo Puyo board grid, pair movement/rotation with wall & floor kicks,
// split-column locking, gravity cascade, visible-row-only 4-color flood-fill pop,
// adjacent nuisance clearing, nuisance drop, and top-out check.
//
// Bottom-up row indexing:
//   board[0]       = bottom floor
//   board[0..11]   = visible 6x12 playfield
//   board[12]      = hidden 13th row (no popping; top-out checked at board[12][2])
import {
  COLS,
  VISIBLE_ROWS,
  TOTAL_ROWS,
  SPAWN_ROW,
  TOP_OUT_COL,
  TOP_OUT_ROW,
  EMPTY,
  NUISANCE,
  ROT_OFFSETS,
  MIN_GROUP_SIZE,
  MAX_NUISANCE_PER_DROP,
} from './constants.js';
import { calculateStepScore } from './scoring.js';

export function createBoard() {
  const board = [];
  for (let r = 0; r < TOTAL_ROWS; r++) {
    board.push(new Array(COLS).fill(EMPTY));
  }
  return board;
}

export function cloneBoard(board) {
  return board.map((row) => row.slice());
}

export function inBounds(col, row) {
  return col >= 0 && col < COLS && row >= 0 && row < TOTAL_ROWS;
}

export function isColorCell(value) {
  return value >= 1 && value <= 4;
}

export function normalizeRot(rot) {
  return ((rot % 4) + 4) % 4;
}

export function getSatellitePos(col, row, rot) {
  const [dc, dr] = ROT_OFFSETS[normalizeRot(rot)];
  return { col: col + dc, row: row + dr };
}

export function canPlacePair(board, col, row, rot) {
  if (!inBounds(col, row)) return false;
  if (board[row][col] !== EMPTY) return false;
  const sat = getSatellitePos(col, row, rot);
  if (!inBounds(sat.col, sat.row)) return false;
  if (board[sat.row][sat.col] !== EMPTY) return false;
  return true;
}

export function tryMovePair(board, piece, dCol, dRow) {
  const nextCol = piece.col + dCol;
  const nextRow = piece.row + dRow;
  if (!canPlacePair(board, nextCol, nextRow, piece.rot)) return null;
  return { ...piece, col: nextCol, row: nextRow };
}

/**
 * Rotates a pair CW (dir = +1) or CCW (dir = -1) with wall-kick, floor-kick,
 * and 180-degree quick-turn shaft flip when squeezed vertically between walls/stacks.
 */
export function tryRotatePair(board, piece, dir, { allowDoubleFlip = true } = {}) {
  const step = dir >= 0 ? 1 : -1;
  const nextRot = normalizeRot(piece.rot + step);

  // Ordered kick table tailored to the target satellite direction.
  const kicks = [[0, 0]];
  if (nextRot === 1) {
    // Satellite pointing right -> kick left first, then up.
    kicks.push([-1, 0], [0, 1], [-1, 1]);
  } else if (nextRot === 3) {
    // Satellite pointing left -> kick right first, then up.
    kicks.push([1, 0], [0, 1], [1, 1]);
  } else if (nextRot === 2) {
    // Satellite pointing down -> floor-kick up first, then side kicks.
    kicks.push([0, 1], [-1, 0], [1, 0]);
  } else {
    // Satellite pointing up -> try shifting down if against ceiling row 12.
    kicks.push([0, -1], [-1, 0], [1, 0]);
  }

  for (const [dc, dr] of kicks) {
    const nc = piece.col + dc;
    const nr = piece.row + dr;
    if (canPlacePair(board, nc, nr, nextRot)) {
      return {
        ...piece,
        col: nc,
        row: nr,
        rot: nextRot,
        kicked: dc !== 0 || dr !== 0,
        flipped: false,
      };
    }
  }

  // Classic Puyo Puyo shaft flip (180-degree quick turn) when vertical and blocked on both sides.
  if (allowDoubleFlip && (piece.rot === 0 || piece.rot === 2)) {
    const flippedRot = piece.rot === 0 ? 2 : 0;
    const flippedRow = piece.rot === 0 ? piece.row + 1 : piece.row - 1;
    if (canPlacePair(board, piece.col, flippedRow, flippedRot)) {
      return {
        ...piece,
        col: piece.col,
        row: flippedRow,
        rot: flippedRot,
        kicked: false,
        flipped: true,
      };
    }
  }

  return null;
}

/**
 * Computes the lowest valid pivot row for (col, rot) dropping down from startRow.
 * Returns -1 if the pair cannot be placed at startRow (e.g. out of bounds or blocked).
 */
export function computeDropRow(board, col, rot, startRow = SPAWN_ROW) {
  const normRot = normalizeRot(rot);
  if (!canPlacePair(board, col, startRow, normRot)) return -1;
  let r = startRow;
  while (r > 0 && canPlacePair(board, col, r - 1, normRot)) {
    r--;
  }
  return r;
}

/** Finds the lowest empty row index in `col` (0..TOTAL_ROWS-1), or TOTAL_ROWS if full. */
export function lowestEmptyRow(board, col) {
  for (let r = 0; r < TOTAL_ROWS; r++) {
    if (board[r][col] === EMPTY) return r;
  }
  return TOTAL_ROWS;
}

/**
 * Validates (col, rot) strictly against the 6-column board and locks the pair onto a cloned
 * board with independent split-column settling.
 */
export function lockPairToBoard(board, pair, col, rot) {
  if (!Number.isInteger(col) || !Number.isInteger(rot) || rot < 0 || rot > 3) {
    return { ok: false, error: 'INVALID_PLACEMENT' };
  }
  const [dc] = ROT_OFFSETS[rot];
  const satCol = col + dc;
  if (col < 0 || col >= COLS || satCol < 0 || satCol >= COLS) {
    return { ok: false, error: 'OUT_OF_BOUNDS' };
  }

  const next = cloneBoard(board);
  const placed = [];

  if (rot === 0) {
    // Pivot below, satellite above in the same column.
    const rPivot = lowestEmptyRow(next, col);
    if (rPivot < TOTAL_ROWS) {
      next[rPivot][col] = pair.pivot;
      placed.push({ col, row: rPivot, color: pair.pivot });
    }
    const rSat = lowestEmptyRow(next, col);
    if (rSat < TOTAL_ROWS) {
      next[rSat][col] = pair.satellite;
      placed.push({ col, row: rSat, color: pair.satellite });
    }
  } else if (rot === 2) {
    // Satellite below, pivot above in the same column.
    const rSat = lowestEmptyRow(next, col);
    if (rSat < TOTAL_ROWS) {
      next[rSat][col] = pair.satellite;
      placed.push({ col, row: rSat, color: pair.satellite });
    }
    const rPivot = lowestEmptyRow(next, col);
    if (rPivot < TOTAL_ROWS) {
      next[rPivot][col] = pair.pivot;
      placed.push({ col, row: rPivot, color: pair.pivot });
    }
  } else {
    // Horizontal (rot === 1 or 3): each puyo falls independently in its column.
    const rPivot = lowestEmptyRow(next, col);
    if (rPivot < TOTAL_ROWS) {
      next[rPivot][col] = pair.pivot;
      placed.push({ col, row: rPivot, color: pair.pivot });
    }
    const rSat = lowestEmptyRow(next, satCol);
    if (rSat < TOTAL_ROWS) {
      next[rSat][satCol] = pair.satellite;
      placed.push({ col: satCol, row: rSat, color: pair.satellite });
    }
  }

  return { ok: true, board: next, placed };
}

/** Compacts all non-empty cells downward toward row 0 in every column. */
export function applyGravity(board) {
  const next = createBoard();
  let moved = false;
  for (let c = 0; c < COLS; c++) {
    let writeRow = 0;
    for (let r = 0; r < TOTAL_ROWS; r++) {
      const cell = board[r][c];
      if (cell !== EMPTY) {
        next[writeRow][c] = cell;
        if (writeRow !== r) moved = true;
        writeRow++;
      }
    }
  }
  return { board: next, moved };
}

const ORTHO = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/**
 * Finds all 4-connected colored puyo groups of size >= 4 strictly inside VISIBLE rows (0..11).
 * Hidden row 12 (row 13) NEVER participates in flood-fill popping.
 * Adjacent visible NUISANCE puyos touching any popping colored cell are collected separately.
 */
export function findPopGroups(board) {
  const visited = [];
  for (let r = 0; r < VISIBLE_ROWS; r++) {
    visited.push(new Array(COLS).fill(false));
  }

  const groups = [];
  const coloredCells = [];
  const colorSet = new Set();
  const nuisanceKeySet = new Set();
  const nuisanceCells = [];

  for (let r = 0; r < VISIBLE_ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      if (visited[r][c]) continue;
      const val = board[r][c];
      if (!isColorCell(val)) continue;

      const queue = [{ col: c, row: r }];
      visited[r][c] = true;
      const cells = [];

      while (queue.length > 0) {
        const cur = queue.shift();
        cells.push(cur);
        for (const [dc, dr] of ORTHO) {
          const nc = cur.col + dc;
          const nr = cur.row + dr;
          if (nc < 0 || nc >= COLS || nr < 0 || nr >= VISIBLE_ROWS) continue;
          if (!visited[nr][nc] && board[nr][nc] === val) {
            visited[nr][nc] = true;
            queue.push({ col: nc, row: nr });
          }
        }
      }

      if (cells.length >= MIN_GROUP_SIZE) {
        groups.push({ color: val, cells });
        colorSet.add(val);
        for (const cell of cells) {
          coloredCells.push(cell);
          for (const [dc, dr] of ORTHO) {
            const nc = cell.col + dc;
            const nr = cell.row + dr;
            if (nc < 0 || nc >= COLS || nr < 0 || nr >= VISIBLE_ROWS) continue;
            if (board[nr][nc] === NUISANCE) {
              const k = nr * COLS + nc;
              if (!nuisanceKeySet.has(k)) {
                nuisanceKeySet.add(k);
                nuisanceCells.push({ col: nc, row: nr });
              }
            }
          }
        }
      }
    }
  }

  return {
    groups,
    coloredCells,
    nuisanceCells,
    coloredCount: coloredCells.length,
    nuisanceCount: nuisanceCells.length,
    colors: Array.from(colorSet).sort((a, b) => a - b),
  };
}

export function clearPoppedCells(board, popResult) {
  const next = cloneBoard(board);
  for (const cell of popResult.coloredCells) {
    next[cell.row][cell.col] = EMPTY;
  }
  for (const cell of popResult.nuisanceCells) {
    next[cell.row][cell.col] = EMPTY;
  }
  return next;
}

/**
 * Resolves all gravity + pop chains until the board stabilizes.
 * Step scoring counts ONLY colored puyos cleared (never adjacent nuisance puyos).
 */
export function resolveChains(board) {
  let cur = applyGravity(board).board;
  const steps = [];
  let chain = 0;
  let totalScore = 0;
  let totalColoredPopped = 0;
  let totalNuisanceCleared = 0;

  while (true) {
    const pop = findPopGroups(cur);
    if (pop.groups.length === 0) break;

    chain++;
    const groupSizes = pop.groups.map((g) => g.cells.length);
    const scoreInfo = calculateStepScore({
      chain,
      groupSizes,
      distinctColors: pop.colors.length,
    });

    const cleared = clearPoppedCells(cur, pop);
    const settled = applyGravity(cleared).board;

    steps.push({
      chain,
      coloredCells: pop.coloredCells,
      nuisanceCells: pop.nuisanceCells,
      coloredCount: pop.coloredCount,
      nuisanceCount: pop.nuisanceCount,
      colors: pop.colors,
      groupSizes,
      stepScore: scoreInfo.score,
      multiplier: scoreInfo.multiplier,
      chainPower: scoreInfo.chainPower,
      colorBonus: scoreInfo.colorBonus,
      groupBonus: scoreInfo.groupBonus,
    });

    totalScore += scoreInfo.score;
    totalColoredPopped += pop.coloredCount;
    totalNuisanceCleared += pop.nuisanceCount;
    cur = settled;
  }

  return {
    board: cur,
    steps,
    chainCount: chain,
    totalScore,
    totalColoredPopped,
    totalNuisanceCleared,
  };
}

/**
 * Drops up to MAX_NUISANCE_PER_DROP (30) nuisance puyos onto the board.
 * Full rows (multiples of 6) drop evenly across all 6 columns; remainder (< 6)
 * uses the provided `remainderCols` (from deterministic pickNuisanceCols).
 */
export function dropNuisance(board, count, remainderCols = []) {
  const actual = Math.max(0, Math.min(MAX_NUISANCE_PER_DROP, Math.floor(count)));
  if (actual === 0) {
    return { board: cloneBoard(board), dropped: 0, placed: [], remainderCols: [] };
  }

  const next = cloneBoard(board);
  const placed = [];
  const fullRows = Math.floor(actual / COLS);
  const rem = actual % COLS;

  for (let rowIdx = 0; rowIdx < fullRows; rowIdx++) {
    for (let c = 0; c < COLS; c++) {
      const r = lowestEmptyRow(next, c);
      if (r < TOTAL_ROWS) {
        next[r][c] = NUISANCE;
        placed.push({ col: c, row: r });
      }
    }
  }

  const usedRemCols = [];
  for (let i = 0; i < rem; i++) {
    const c = remainderCols[i] !== undefined ? remainderCols[i] : i;
    if (c < 0 || c >= COLS) continue;
    usedRemCols.push(c);
    const r = lowestEmptyRow(next, c);
    if (r < TOTAL_ROWS) {
      next[r][c] = NUISANCE;
      placed.push({ col: c, row: r });
    }
  }

  return {
    board: next,
    dropped: actual,
    placed,
    remainderCols: usedRemCols,
  };
}

/**
 * Classic Puyo Puyo top-out check: occupied spawn cell at (col 2, row 12).
 */
export function isToppedOut(board) {
  return board[TOP_OUT_ROW][TOP_OUT_COL] !== EMPTY;
}
