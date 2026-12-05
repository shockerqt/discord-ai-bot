import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  COLOR_BLUE,
  COLOR_GREEN,
  COLOR_RED,
  EMPTY,
  applyGravity,
  createBoard,
  lockPairToBoard,
} from '../../activities/puyo/engine/index.js';
import {
  displayRow,
  gravityTracks,
  landingTracks,
  motionDuration,
  sampleTracks,
} from '../../activities/puyo/client/motion.js';

test('a horizontal hard drop shares a trajectory through first contact before splitting', () => {
  const board = createBoard();
  board[0][2] = COLOR_RED;
  board[1][2] = COLOR_RED;
  board[2][2] = COLOR_RED;
  const pair = { col: 2, row: 9, rot: 1, pivot: COLOR_BLUE, satellite: COLOR_GREEN };
  const locked = lockPairToBoard(board, pair, pair.col, pair.rot);
  const tracks = landingTracks(pair, locked.placed);

  assert.deepEqual(tracks.map(({ from, to }) => [from, to]), [[9, 3], [9, 0]]);
  const falling = sampleTracks(tracks, 100);
  assert.ok(falling[0].row < 9 && falling[0].row > 3);
  assert.ok(Math.abs(falling[0].row - falling[1].row) < 0.0001);

  const split = sampleTracks(tracks, 200);
  assert.equal(split[0].row, 3);
  assert.ok(split[0].squash > 0);
  assert.ok(split[1].row > 0 && split[1].row < 3);
  assert.deepEqual(sampleTracks(tracks, motionDuration(tracks)).map(({ row }) => row), [3, 0]);
  assert.equal(board[3][2], EMPTY);
  assert.equal(locked.board[3][2], COLOR_BLUE);
  assert.equal(locked.board[0][3], COLOR_GREEN);
});

test('an upside-down same-color pair preserves bottom-first vertical track order', () => {
  const board = createBoard();
  const pair = { col: 2, row: 8, rot: 2, pivot: COLOR_GREEN, satellite: COLOR_GREEN };
  const locked = lockPairToBoard(board, pair, pair.col, pair.rot);
  const tracks = landingTracks(pair, locked.placed);

  assert.deepEqual(tracks.map(({ from, to }) => [from, to]), [[7, 0], [8, 1]]);
  const [bottom, top] = sampleTracks(tracks, 120);
  assert.ok(Math.abs(top.row - bottom.row - 1) < 0.0001);
});

test('post-pop animation masks moving pieces and converges to the engine compaction', () => {
  const board = createBoard();
  board[0][1] = COLOR_GREEN;
  board[3][1] = COLOR_RED;
  board[5][1] = COLOR_BLUE;
  const { board: stationary, tracks } = gravityTracks(board);

  assert.equal(board[3][1], COLOR_RED);
  assert.equal(stationary[3][1], EMPTY);
  assert.equal(stationary[5][1], EMPTY);
  assert.equal(stationary[0][1], COLOR_GREEN);
  const intermediate = sampleTracks(tracks, 50);
  assert.ok(intermediate[0].row > 1 && intermediate[0].row < 3);
  assert.ok(intermediate[1].row > 2 && intermediate[1].row < 5);
  for (const { row, col, color } of sampleTracks(tracks, motionDuration(tracks))) {
    stationary[row][col] = color;
  }
  assert.deepEqual(stationary, applyGravity(board).board);
});

test('normal drop steps interpolate the display row without modifying the logical row', () => {
  const tween = { from: 9, to: 8, startedAt: 20 };
  assert.equal(displayRow(8, tween, 20), 9);
  assert.equal(displayRow(8, tween, 66), 8.5);
  assert.equal(displayRow(8, tween, 112), 8);
  assert.equal(displayRow(7, tween, 66), 7);
});
