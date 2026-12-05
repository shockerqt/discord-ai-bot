// Pure Puyo Puyo Tsu scoring, nuisance point conversion, offsetting, and warning tray breakdown.
import {
  MIN_GROUP_SIZE,
  CHAIN_POWER,
  COLOR_BONUS,
  GROUP_BONUS,
  MIN_MULTIPLIER,
  MAX_MULTIPLIER,
  NUISANCE_TARGET_POINTS,
  NUISANCE_ICONS,
} from './constants.js';

export function getChainPower(chain) {
  const c = Math.floor(chain);
  if (c < 1) return 0;
  if (c >= CHAIN_POWER.length) return CHAIN_POWER[CHAIN_POWER.length - 1];
  return CHAIN_POWER[c];
}

export function getColorBonus(distinctColors) {
  const n = Math.floor(distinctColors);
  if (n < 1) return 0;
  if (n >= COLOR_BONUS.length) return COLOR_BONUS[COLOR_BONUS.length - 1];
  return COLOR_BONUS[n];
}

export function getGroupBonus(groupSizes) {
  if (!Array.isArray(groupSizes) || groupSizes.length === 0) return 0;
  let total = 0;
  for (const rawSize of groupSizes) {
    const size = Math.floor(rawSize);
    if (size < MIN_GROUP_SIZE) continue;
    const idx = Math.min(size, GROUP_BONUS.length - 1);
    total += GROUP_BONUS[idx];
  }
  return total;
}

/**
 * Calculates Puyo Puyo Tsu chain step score:
 *   score = (10 * popped) * clamp(chainPower + colorBonus + groupBonus, 1, 999)
 * IMPORTANT: `groupSizes` MUST contain ONLY colored puyo group sizes (never nuisance puyos).
 */
export function calculateStepScore({ chain, groupSizes, distinctColors }) {
  const popped = Array.isArray(groupSizes)
    ? groupSizes.reduce((acc, s) => acc + (s >= MIN_GROUP_SIZE ? Math.floor(s) : 0), 0)
    : 0;
  if (popped === 0) {
    return {
      score: 0,
      popped: 0,
      multiplier: 0,
      chainPower: 0,
      colorBonus: 0,
      groupBonus: 0,
    };
  }
  const chainPower = getChainPower(chain);
  const colorBonus = getColorBonus(distinctColors);
  const groupBonus = getGroupBonus(groupSizes);
  const multiplier = Math.max(
    MIN_MULTIPLIER,
    Math.min(MAX_MULTIPLIER, chainPower + colorBonus + groupBonus),
  );
  return {
    score: 10 * popped * multiplier,
    popped,
    multiplier,
    chainPower,
    colorBonus,
    groupBonus,
  };
}

/**
 * Converts chain score points to nuisance (ojama) puyos at 70 pts/puyo with remainder carryover.
 * Soft/hard drop bonuses MUST NOT be passed here.
 */
export function convertScoreToNuisance(chainScore, prevRemainder = 0) {
  const pts = Math.max(0, Math.floor(chainScore)) + Math.max(0, Math.floor(prevRemainder));
  const nuisance = Math.floor(pts / NUISANCE_TARGET_POINTS);
  const remainder = pts % NUISANCE_TARGET_POINTS;
  return { nuisance, remainder };
}

/**
 * Offsets the player's own pending nuisance first; any surplus becomes outgoing nuisance.
 */
export function applyNuisanceOffset(pendingNuisance, generatedNuisance) {
  const pending = Math.max(0, Math.floor(pendingNuisance));
  const generated = Math.max(0, Math.floor(generatedNuisance));
  const offset = Math.min(pending, generated);
  return {
    offset,
    remainingPending: pending - offset,
    outgoing: generated - offset,
  };
}

/**
 * Greedy breakdown of a nuisance count into warning tray icons (720/360/180/30/6/1).
 */
export function breakNuisanceIcons(count) {
  let remaining = Math.max(0, Math.floor(count));
  const icons = [];
  for (const def of NUISANCE_ICONS) {
    while (remaining >= def.value) {
      icons.push({ kind: def.kind, value: def.value });
      remaining -= def.value;
    }
  }
  return icons;
}
