// Pure Endless (solo) and Versus (1v1) Puyo Puyo match state machines.
import {
  COLS,
  MAX_LEVEL,
  PUYOS_PER_LEVEL,
  BASE_DROP_MS,
  MIN_DROP_MS,
  MAX_DROP_BONUS,
  MAX_NUISANCE_PER_DROP,
} from './constants.js';
import { normalizeSeed, getPairAt, pickNuisanceCols } from './prng.js';
import { createBoard, lockPairToBoard, resolveChains, dropNuisance, isToppedOut } from './board.js';
import { convertScoreToNuisance, applyNuisanceOffset } from './scoring.js';
import { WIN_REASON } from './protocol.js';

export function clampDropBonus(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(MAX_DROP_BONUS, Math.floor(value)));
}

export function levelForPopped(totalPopped) {
  const n = Math.max(0, Math.floor(totalPopped));
  return Math.min(MAX_LEVEL, 1 + Math.floor(n / PUYOS_PER_LEVEL));
}

export function dropIntervalForLevel(level) {
  const lv = Math.max(1, Math.min(MAX_LEVEL, Math.floor(level)));
  const span = BASE_DROP_MS - MIN_DROP_MS;
  return Math.round(MIN_DROP_MS + span * Math.pow(0.86, lv - 1));
}

/** Creates an Endless solo match state. */
export function createEndlessMatch({ seed = 1 } = {}) {
  const s = normalizeSeed(seed);
  return {
    seed: s,
    board: createBoard(),
    pairIndex: 0,
    score: 0,
    totalPopped: 0,
    clears: 0,
    maxChain: 0,
    level: 1,
    dropIntervalMs: dropIntervalForLevel(1),
    over: false,
  };
}

/** Applies a piece lock to an Endless match state and resolves chains + level ramp. */
export function applyEndlessLock(match, { col, rot, dropBonus = 0 }) {
  if (match.over) return { ok: false, error: 'MATCH_OVER' };
  const clampedDrop = clampDropBonus(dropBonus);
  const pair = getPairAt(match.seed, match.pairIndex);
  const locked = lockPairToBoard(match.board, pair, col, rot);
  if (!locked.ok) return { ok: false, error: locked.error };

  const chain = resolveChains(locked.board);
  const scoreDelta = chain.totalScore + clampedDrop;
  const totalPopped = match.totalPopped + chain.totalColoredPopped;
  const clears = match.clears + chain.steps.length;
  const maxChain = Math.max(match.maxChain, chain.chainCount);
  const level = levelForPopped(totalPopped);
  const toppedOut = isToppedOut(chain.board);

  const nextMatch = {
    ...match,
    board: chain.board,
    pairIndex: match.pairIndex + 1,
    score: match.score + scoreDelta,
    totalPopped,
    clears,
    maxChain,
    level,
    dropIntervalMs: dropIntervalForLevel(level),
    over: toppedOut,
  };

  return {
    ok: true,
    match: nextMatch,
    pairIndex: match.pairIndex,
    pair,
    placed: locked.placed,
    steps: chain.steps,
    chainCount: chain.chainCount,
    chainScore: chain.totalScore,
    dropBonus: clampedDrop,
    scoreDelta,
    toppedOut,
  };
}

/** Creates a 1v1 Versus match state sharing one deterministic seed between both seats. */
export function createVersusMatch({ seed = 1 } = {}) {
  const s = normalizeSeed(seed);
  return {
    seed: s,
    boards: [createBoard(), createBoard()],
    pairIndices: [0, 0],
    scores: [0, 0],
    maxChains: [0, 0],
    totalPopped: [0, 0],
    pendingNuisance: [0, 0],
    nuisanceRemainder: [0, 0],
    nuisanceDropCounts: [0, 0],
    winner: null,
    winReason: null,
    over: false,
  };
}

/**
 * Authoritatively locks a pair for `seat` (0 or 1), resolves chains, computes nuisance
 * strictly from chainScore (dropBonus is clamped and excluded from nuisance), offsets
 * own pending nuisance, sends surplus to opponent, drops remaining pending nuisance
 * (capped at 30 per drop), and checks top-out on (col 2, row 12).
 */
export function applyVersusLock(match, seat, { pairIndex, col, rot, dropBonus = 0 }) {
  if (match.over) return { ok: false, error: 'MATCH_OVER' };
  if (seat !== 0 && seat !== 1) return { ok: false, error: 'INVALID_SEAT' };
  const expectedIndex = match.pairIndices[seat];
  if (pairIndex !== expectedIndex) {
    return { ok: false, error: 'PAIR_INDEX_MISMATCH' };
  }

  const clampedDrop = clampDropBonus(dropBonus);
  const pair = getPairAt(match.seed, expectedIndex);
  const locked = lockPairToBoard(match.boards[seat], pair, col, rot);
  if (!locked.ok) return { ok: false, error: locked.error };

  const chain = resolveChains(locked.board);

  // Only chainScore generates nuisance; dropBonus only adds to displayed score.
  const conv = convertScoreToNuisance(chain.totalScore, match.nuisanceRemainder[seat]);
  const offsetRes = applyNuisanceOffset(match.pendingNuisance[seat], conv.nuisance);

  const opp = 1 - seat;
  let finalBoard = chain.board;
  let remainingSelfPending = offsetRes.remainingPending;
  let nuisanceDropped = 0;
  let nuisanceCols = [];
  let dropCount = match.nuisanceDropCounts[seat];

  if (remainingSelfPending > 0) {
    const toDrop = Math.min(remainingSelfPending, MAX_NUISANCE_PER_DROP);
    const rem = toDrop % COLS;
    const pickedCols = pickNuisanceCols(match.seed, seat * 100000 + dropCount, rem);
    const dropRes = dropNuisance(finalBoard, toDrop, pickedCols);
    finalBoard = dropRes.board;
    nuisanceDropped = dropRes.dropped;
    nuisanceCols = dropRes.remainderCols;
    remainingSelfPending -= dropRes.dropped;
    dropCount++;
  }

  const toppedOut = isToppedOut(finalBoard);
  const boards = [match.boards[0], match.boards[1]];
  boards[seat] = finalBoard;

  const pairIndices = [match.pairIndices[0], match.pairIndices[1]];
  pairIndices[seat] = expectedIndex + 1;

  const scoreDelta = chain.totalScore + clampedDrop;
  const scores = [match.scores[0], match.scores[1]];
  scores[seat] += scoreDelta;

  const maxChains = [match.maxChains[0], match.maxChains[1]];
  maxChains[seat] = Math.max(maxChains[seat], chain.chainCount);

  const totalPopped = [match.totalPopped[0], match.totalPopped[1]];
  totalPopped[seat] += chain.totalColoredPopped;

  const pendingNuisance = [match.pendingNuisance[0], match.pendingNuisance[1]];
  pendingNuisance[seat] = remainingSelfPending;
  pendingNuisance[opp] += offsetRes.outgoing;

  const nuisanceRemainder = [match.nuisanceRemainder[0], match.nuisanceRemainder[1]];
  nuisanceRemainder[seat] = conv.remainder;

  const nuisanceDropCounts = [match.nuisanceDropCounts[0], match.nuisanceDropCounts[1]];
  nuisanceDropCounts[seat] = dropCount;

  const winner = toppedOut ? opp : null;
  const winReason = toppedOut ? WIN_REASON.TOP_OUT : null;

  const nextMatch = {
    ...match,
    boards,
    pairIndices,
    scores,
    maxChains,
    totalPopped,
    pendingNuisance,
    nuisanceRemainder,
    nuisanceDropCounts,
    winner,
    winReason,
    over: toppedOut,
  };

  return {
    ok: true,
    match: nextMatch,
    seat,
    pairIndex: expectedIndex,
    pair,
    placed: locked.placed,
    steps: chain.steps,
    chainCount: chain.chainCount,
    chainScore: chain.totalScore,
    dropBonus: clampedDrop,
    scoreDelta,
    nuisanceGenerated: conv.nuisance,
    nuisanceOffset: offsetRes.offset,
    nuisanceSent: offsetRes.outgoing,
    nuisanceDropped,
    nuisanceCols,
    toppedOut,
    winner,
  };
}
