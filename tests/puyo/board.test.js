import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  COLS,
  VISIBLE_ROWS,
  TOTAL_ROWS,
  SPAWN_COL,
  SPAWN_ROW,
  SPAWN_ROT,
  TOP_OUT_COL,
  TOP_OUT_ROW,
  EMPTY,
  COLOR_RED,
  COLOR_BLUE,
  COLOR_GREEN,
  COLOR_YELLOW,
  NUISANCE,
  MAX_NUISANCE_PER_DROP,
  createBoard,
  canPlacePair,
  getSatellitePos,
  tryMovePair,
  tryRotatePair,
  computeDropRow,
  lockPairToBoard,
  applyGravity,
  findPopGroups,
  resolveChains,
  dropNuisance,
  isToppedOut,
} from '../../activities/puyo/engine/index.js';

describe('puyo board geometry & bottom-up indexing', () => {
  it('creates a 6x13 board (12 visible rows 0..11 + 1 hidden row 12) and fits spawn pair in 0..12', () => {
    const b = createBoard();
    assert.equal(b.length, TOTAL_ROWS);
    assert.equal(TOTAL_ROWS, 13);
    assert.equal(VISIBLE_ROWS, 12);
    assert.equal(b[0].length, COLS);
    assert.equal(COLS, 6);

    const sat = getSatellitePos(SPAWN_COL, SPAWN_ROW, SPAWN_ROT);
    assert.deepEqual({ col: SPAWN_COL, row: SPAWN_ROW }, { col: 2, row: 11 });
    assert.deepEqual(sat, { col: 2, row: 12 });
    assert.equal(canPlacePair(b, SPAWN_COL, SPAWN_ROW, SPAWN_ROT), true);
  });

  it('performs wall-kick, floor-kick, and squeezed vertical shaft-flip rotations', () => {
    const b = createBoard();

    // Wall-kick against left wall (col 0, rot 0 -> CCW rot 3 kicks right to col 1)
    const leftKick = tryRotatePair(b, { col: 0, row: 5, rot: 0 }, -1);
    assert.ok(leftKick);
    assert.equal(leftKick.col, 1);
    assert.equal(leftKick.rot, 3);
    assert.equal(leftKick.kicked, true);

    // Wall-kick against right wall (col 5, rot 0 -> CW rot 1 kicks left to col 4)
    const rightKick = tryRotatePair(b, { col: 5, row: 5, rot: 0 }, 1);
    assert.ok(rightKick);
    assert.equal(rightKick.col, 4);
    assert.equal(rightKick.rot, 1);
    assert.equal(rightKick.kicked, true);

    // Floor-kick at row 0 (rot 1 -> CW rot 2 wants satellite at row -1 -> kicks pivot up to row 1)
    const floorKick = tryRotatePair(b, { col: 2, row: 0, rot: 1 }, 1);
    assert.ok(floorKick);
    assert.equal(floorKick.row, 1);
    assert.equal(floorKick.rot, 2);
    assert.equal(floorKick.kicked, true);

    // Squeezed vertical pair between walls/stacks triggers 180-degree shaft flip
    const squeezed = createBoard();
    for (let r = 0; r < 6; r++) {
      squeezed[r][1] = COLOR_RED;
      squeezed[r][3] = COLOR_BLUE;
    }
    const flipped = tryRotatePair(squeezed, { col: 2, row: 2, rot: 0 }, 1);
    assert.ok(flipped);
    assert.equal(flipped.col, 2);
    assert.equal(flipped.row, 3);
    assert.equal(flipped.rot, 2);
    assert.equal(flipped.flipped, true);
  });

  it('moves pairs within bounds and computes drop row', () => {
    const b = createBoard();
    b[0][2] = COLOR_RED;
    b[1][2] = COLOR_BLUE;
    assert.equal(tryMovePair(b, { col: 0, row: 5, rot: 0 }, -1, 0), null);
    const moved = tryMovePair(b, { col: 0, row: 5, rot: 0 }, 1, 0);
    assert.equal(moved.col, 1);

    assert.equal(computeDropRow(b, 2, 0, SPAWN_ROW), 2);
    assert.equal(computeDropRow(b, 5, 1, SPAWN_ROW), -1); // satellite out of bounds
  });

  it('locks pairs with split-column gravity and rejects out-of-bounds col/rot', () => {
    const b = createBoard();
    b[0][2] = COLOR_RED;
    b[1][2] = COLOR_RED;
    // col 3 is empty; horizontal pair (rot = 1: pivot col 2, sat col 3) splits independently
    const res = lockPairToBoard(b, { pivot: COLOR_BLUE, satellite: COLOR_GREEN }, 2, 1);
    assert.equal(res.ok, true);
    assert.equal(res.board[2][2], COLOR_BLUE);
    assert.equal(res.board[0][3], COLOR_GREEN);

    // Out-of-bounds checks
    assert.equal(lockPairToBoard(b, { pivot: 1, satellite: 2 }, 5, 1).ok, false);
    assert.equal(lockPairToBoard(b, { pivot: 1, satellite: 2 }, 0, 3).ok, false);
    assert.equal(lockPairToBoard(b, { pivot: 1, satellite: 2 }, -1, 0).ok, false);
    assert.equal(lockPairToBoard(b, { pivot: 1, satellite: 2 }, 2, 4).ok, false);
  });
});

describe('puyo chains, hidden row 13, nuisance clearing & top-out', () => {
  it('resolves multi-step chains via gravity cascade', () => {
    // Classic 2-chain setup:
    // Col 0: R, R, R (rows 0..2)
    // Col 1: B, B, B, R (rows 0..3 -> R at row 3 drops onto R? No, put B on top of R!)
    // Better:
    // Col 0: R(0), R(1), R(2)
    // Col 1: B(0), B(1), B(2), B(3) -> 4 blues pop first! Wait: if R is at (1,4), it drops to (1,0) and touches col 0 R(0)!
    const b = createBoard();
    b[0][0] = COLOR_RED;
    b[1][0] = COLOR_RED;
    b[2][0] = COLOR_RED;
    b[0][1] = COLOR_BLUE;
    b[1][1] = COLOR_BLUE;
    b[2][1] = COLOR_BLUE;
    b[3][1] = COLOR_BLUE;
    b[4][1] = COLOR_RED; // Falls to (1, 0) after blues clear -> triggers 2-chain of 4 reds!

    const res = resolveChains(b);
    assert.equal(res.chainCount, 2);
    assert.equal(res.steps.length, 2);
    assert.equal(res.steps[0].coloredCount, 4);
    assert.equal(res.steps[0].stepScore, 40); // 10 * 4 * 1
    assert.equal(res.steps[1].coloredCount, 4);
    assert.equal(res.steps[1].stepScore, 320); // 10 * 4 * 8
    assert.equal(res.totalScore, 360);
    assert.equal(res.board[0][0], EMPTY);
    assert.equal(res.board[0][1], EMPTY);
  });

  it('never pops puyos in hidden row 13 (row 12), but pops them once dropped into visible rows 0..11', () => {
    const b = createBoard();
    // 3 reds in visible rows 9, 10, 11 and 4th red in hidden row 12 -> MUST NOT pop
    for (let r = 0; r < 9; r++) b[r][0] = (r % 2 === 0) ? COLOR_BLUE : COLOR_GREEN;
    b[9][0] = COLOR_RED;
    b[10][0] = COLOR_RED;
    b[11][0] = COLOR_RED;
    b[12][0] = COLOR_RED;

    const pop = findPopGroups(b);
    assert.equal(pop.groups.length, 0);

    // Put 4 reds directly on hidden row 12 horizontally -> STILL must not pop
    const b2 = createBoard();
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 12; r++) b2[r][c] = ((r + c) % 2 === 0) ? COLOR_BLUE : COLOR_GREEN;
      b2[12][c] = COLOR_RED;
    }
    assert.equal(findPopGroups(b2).groups.length, 0);

    // If a cell beneath col 0 clears, row 12 red falls into row 11 and now 4 visible reds pop
    const b3 = createBoard();
    b3[8][0] = COLOR_RED;
    b3[9][0] = COLOR_RED;
    b3[10][0] = COLOR_RED;
    b3[12][0] = COLOR_RED;
    const afterGrav = applyGravity(b3).board;
    assert.equal(findPopGroups(afterGrav).groups.length, 1);
  });

  it('clears orthogonally adjacent visible nuisance puyos without counting them in scored popped puyos', () => {
    const b = createBoard();
    // 4 reds at (0,0), (1,0), (2,0), (3,0)
    b[0][0] = COLOR_RED;
    b[0][1] = COLOR_RED;
    b[0][2] = COLOR_RED;
    b[0][3] = COLOR_RED;
    // Adjacent nuisance at (0,1) and (4,0), non-adjacent nuisance at (5,0)
    b[1][0] = NUISANCE;
    b[0][4] = NUISANCE;
    b[0][5] = NUISANCE;

    const res = resolveChains(b);
    assert.equal(res.chainCount, 1);
    assert.equal(res.steps[0].coloredCount, 4);
    assert.equal(res.steps[0].nuisanceCount, 2);
    // Score MUST be 10 * 4 * 1 = 40 (NOT 10 * 6 * 1 = 60!)
    assert.equal(res.steps[0].stepScore, 40);
    assert.equal(res.board[1][0], EMPTY);
    assert.equal(res.board[0][4], EMPTY);
    assert.equal(res.board[0][5], NUISANCE); // Non-adjacent survives
  });

  it('drops nuisance capped at 30 per drop and detects top-out strictly on (col 2, row 12)', () => {
    const b = createBoard();
    const res = dropNuisance(b, 42, [0, 2, 4]);
    assert.equal(res.dropped, MAX_NUISANCE_PER_DROP); // Capped at 30 (5 full rows)
    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < COLS; c++) {
        assert.equal(res.board[r][c], NUISANCE);
      }
    }
    assert.equal(res.board[5][0], EMPTY);

    // Remainder < 6 uses specified columns
    const b2 = createBoard();
    const res2 = dropNuisance(b2, 8, [4, 1]); // 1 full row (6) + 2 remainder in cols 4 and 1
    assert.equal(res2.dropped, 8);
    assert.equal(res2.board[1][4], NUISANCE);
    assert.equal(res2.board[1][1], NUISANCE);
    assert.equal(res2.board[1][0], EMPTY);

    // Top-out check strictly at board[12][2]
    const b3 = createBoard();
    b3[12][0] = COLOR_RED;
    b3[12][1] = COLOR_RED;
    b3[12][3] = COLOR_RED;
    b3[11][2] = COLOR_RED;
    assert.equal(isToppedOut(b3), false);

    b3[TOP_OUT_ROW][TOP_OUT_COL] = COLOR_YELLOW;
    assert.equal(isToppedOut(b3), true);
  });
});
