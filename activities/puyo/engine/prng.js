// Pure deterministic PRNG (mulberry32), shared pair sequence with 3-color opening rule,
// and deterministic nuisance column selector. Zero nondeterministic globals.
import { COLS, COLORS } from './constants.js';

export function normalizeSeed(seed) {
  const s = (Number(seed) >>> 0);
  return s === 0 ? 1 : s;
}

/** Deterministic mulberry32 PRNG returning floats in [0, 1). */
export function createPrng(seed) {
  let state = normalizeSeed(seed);
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeedAndIndex(seed, index, salt = 0) {
  let h = normalizeSeed(seed);
  h = Math.imul(h ^ ((index | 0) + 0x9e3779b9), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ ((salt | 0) + 0xc2b2ae35), 0x27d4eb2d) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  return h === 0 ? 1 : h;
}

/** Returns the 3-color opening pool for a given match seed (first 2 pairs use 3 colors). */
function openingColorsForSeed(seed) {
  const rng = createPrng(hashSeedAndIndex(seed, 0, 0x517cc1b7));
  const excludedIdx = Math.floor(rng() * COLORS.length);
  return COLORS.filter((_, i) => i !== excludedIdx);
}

/**
 * Deterministic pair generator at an arbitrary 0-based `index` for a match `seed`.
 * First 2 pairs (index 0 and 1) obey the Puyo Puyo Tsu 3-color opening rule.
 */
export function getPairAt(seed, index) {
  const idx = Math.max(0, Math.floor(index));
  const pool = idx < 2 ? openingColorsForSeed(seed) : COLORS;
  const rng = createPrng(hashSeedAndIndex(seed, idx, 0x1b873593));
  const pivot = pool[Math.floor(rng() * pool.length)];
  const satellite = pool[Math.floor(rng() * pool.length)];
  return { pivot, satellite };
}

/** Convenience wrapper exposing random-access and lookahead slices over a match seed. */
export function createPairSequence(seed) {
  const s = normalizeSeed(seed);
  return {
    seed: s,
    at(index) {
      return getPairAt(s, index);
    },
    slice(start, count) {
      const out = [];
      for (let i = 0; i < count; i++) {
        out.push(getPairAt(s, start + i));
      }
      return out;
    },
  };
}

/**
 * Picks `count` distinct column indices in [0, COLS-1] deterministically via Fisher-Yates.
 */
export function pickNuisanceCols(seed, salt, count) {
  const n = Math.max(0, Math.min(COLS, Math.floor(count)));
  if (n === 0) return [];
  const cols = [];
  for (let c = 0; c < COLS; c++) cols.push(c);
  const rng = createPrng(hashSeedAndIndex(seed, salt, 0x2c1b3c6d));
  for (let i = cols.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = cols[i];
    cols[i] = cols[j];
    cols[j] = tmp;
  }
  return cols.slice(0, n);
}
