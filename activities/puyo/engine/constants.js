// Pure Puyo Puyo board dimensions, cell constants, scoring tables, and speed parameters.
// Row indexing is explicitly BOTTOM-UP across engine and renderer:
//   row 0      = bottom floor
//   rows 0..11 = 12 visible rows (VISIBLE_ROWS)
//   row 12     = hidden 13th row (ghost row)
//   top-out    = board[TOP_OUT_ROW][TOP_OUT_COL] !== EMPTY (i.e. board[12][2])

export const COLS = 6;
export const VISIBLE_ROWS = 12;
export const HIDDEN_ROWS = 1;
export const TOTAL_ROWS = VISIBLE_ROWS + HIDDEN_ROWS; // 13 rows (0..12)

// Initial spawned vertical pair fits inside rows 0..12:
// pivot at (2, 11) and satellite at (2, 12) when rot = 0 (up).
export const SPAWN_COL = 2;
export const SPAWN_ROW = 11;
export const SPAWN_ROT = 0;

// Classic Puyo Puyo top-out cell: 3rd column (index 2), hidden row 13 (index 12).
export const TOP_OUT_COL = 2;
export const TOP_OUT_ROW = 12;

export const EMPTY = 0;
export const COLOR_RED = 1;
export const COLOR_BLUE = 2;
export const COLOR_GREEN = 3;
export const COLOR_YELLOW = 4;
export const COLORS = Object.freeze([COLOR_RED, COLOR_BLUE, COLOR_GREEN, COLOR_YELLOW]);
export const NUISANCE = 5;

// Satellite offset [dCol, dRow] relative to pivot in bottom-up coordinates (+row is UP).
// 0 = UP, 1 = RIGHT, 2 = DOWN, 3 = LEFT.
export const ROT_OFFSETS = Object.freeze([
  Object.freeze([0, 1]),
  Object.freeze([1, 0]),
  Object.freeze([0, -1]),
  Object.freeze([-1, 0]),
]);

// Puyo Puyo Tsu chain & bonus tables.
export const MIN_GROUP_SIZE = 4;
export const CHAIN_POWER = Object.freeze([
  0, // unused index 0
  0, // 1-chain
  8, // 2-chain
  16, // 3-chain
  32, // 4-chain
  64, // 5-chain
  96, // 6-chain
  128, // 7-chain
  160, // 8-chain
  192, // 9-chain
  224, // 10-chain
  256, // 11-chain
  288, // 12-chain
  320, // 13-chain
  352, // 14-chain
  384, // 15-chain
  416, // 16-chain
  448, // 17-chain
  480, // 18-chain
  512, // 19+ chain
]);

export const COLOR_BONUS = Object.freeze([0, 0, 3, 6, 12, 24]);

// Index = group size (4 -> 0, 5 -> 2, 6 -> 3, 7 -> 4, 8 -> 5, 9 -> 6, 10 -> 7, 11+ -> 10).
export const GROUP_BONUS = Object.freeze([0, 0, 0, 0, 0, 2, 3, 4, 5, 6, 7, 10]);

export const MIN_MULTIPLIER = 1;
export const MAX_MULTIPLIER = 999;

// Nuisance (Ojama) parameters.
export const NUISANCE_TARGET_POINTS = 70;
export const MAX_NUISANCE_PER_DROP = 30; // 5 full rows per drop
export const MAX_DROP_BONUS = 24; // Tight upper bound for soft/hard drop points on lock

export const NUISANCE_ICONS = Object.freeze([
  Object.freeze({ kind: 'crown', value: 720 }),
  Object.freeze({ kind: 'moon', value: 360 }),
  Object.freeze({ kind: 'star', value: 180 }),
  Object.freeze({ kind: 'rock', value: 30 }),
  Object.freeze({ kind: 'large', value: 6 }),
  Object.freeze({ kind: 'small', value: 1 }),
]);

// Endless mode level & gravity ramp.
export const MAX_LEVEL = 20;
export const PUYOS_PER_LEVEL = 16;
export const BASE_DROP_MS = 820;
export const MIN_DROP_MS = 110;
export const LOCK_DELAY_MS = 450;
