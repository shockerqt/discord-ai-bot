import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  getChainPower,
  getColorBonus,
  getGroupBonus,
  calculateStepScore,
  convertScoreToNuisance,
  applyNuisanceOffset,
  breakNuisanceIcons,
} from '../../activities/puyo/engine/index.js';

describe('puyo scoring & nuisance math', () => {
  it('computes Puyo Puyo Tsu chain power, color bonus, and group bonus tables', () => {
    assert.equal(getChainPower(1), 0);
    assert.equal(getChainPower(2), 8);
    assert.equal(getChainPower(3), 16);
    assert.equal(getChainPower(4), 32);
    assert.equal(getChainPower(5), 64);
    assert.equal(getChainPower(19), 512);
    assert.equal(getChainPower(25), 512);

    assert.equal(getColorBonus(1), 0);
    assert.equal(getColorBonus(2), 3);
    assert.equal(getColorBonus(3), 6);
    assert.equal(getColorBonus(4), 12);

    assert.equal(getGroupBonus([4]), 0);
    assert.equal(getGroupBonus([5]), 2);
    assert.equal(getGroupBonus([6]), 3);
    assert.equal(getGroupBonus([11]), 10);
    assert.equal(getGroupBonus([14]), 10);
    assert.equal(getGroupBonus([5, 6]), 5);
  });

  it('applies Tsu step formula (10 * popped) * clamp(chain + color + group, 1, 999)', () => {
    // 1-chain single 4-group: raw multiplier 0 -> clamped to 1 => 40
    const s1 = calculateStepScore({ chain: 1, groupSizes: [4], distinctColors: 1 });
    assert.equal(s1.multiplier, 1);
    assert.equal(s1.score, 40);

    // 2-chain double clear (2 colors, sizes 4 and 5): chainPower=8 + colorBonus=3 + groupBonus=2 = 13 => 10*9*13 = 1170
    const s2 = calculateStepScore({ chain: 2, groupSizes: [4, 5], distinctColors: 2 });
    assert.equal(s2.popped, 9);
    assert.equal(s2.multiplier, 13);
    assert.equal(s2.score, 1170);

    // Upper multiplier clamp at 999
    const sMax = calculateStepScore({
      chain: 19,
      groupSizes: Array(60).fill(11), // 60 * 10 = 600 + 512 + 12 > 999
      distinctColors: 4,
    });
    assert.equal(sMax.multiplier, 999);
  });

  it('converts chain score to nuisance at 70 pts/puyo with remainder carryover', () => {
    const a = convertScoreToNuisance(40, 0);
    assert.deepEqual(a, { nuisance: 0, remainder: 40 });

    const b = convertScoreToNuisance(40, a.remainder);
    assert.deepEqual(b, { nuisance: 1, remainder: 10 });

    const c = convertScoreToNuisance(320, b.remainder);
    assert.deepEqual(c, { nuisance: 4, remainder: 50 });
  });

  it('offsets own pending nuisance before sending surplus to opponent', () => {
    assert.deepEqual(applyNuisanceOffset(10, 4), { offset: 4, remainingPending: 6, outgoing: 0 });
    assert.deepEqual(applyNuisanceOffset(10, 10), { offset: 10, remainingPending: 0, outgoing: 0 });
    assert.deepEqual(applyNuisanceOffset(10, 15), { offset: 10, remainingPending: 0, outgoing: 5 });
    assert.deepEqual(applyNuisanceOffset(0, 7), { offset: 0, remainingPending: 0, outgoing: 7 });
  });

  it('breaks nuisance counts into warning tray icons (720/360/180/30/6/1)', () => {
    assert.deepEqual(breakNuisanceIcons(0), []);
    assert.deepEqual(breakNuisanceIcons(37), [
      { kind: 'rock', value: 30 },
      { kind: 'large', value: 6 },
      { kind: 'small', value: 1 },
    ]);
    assert.deepEqual(breakNuisanceIcons(720 + 360 + 180 + 30 + 6 + 1), [
      { kind: 'crown', value: 720 },
      { kind: 'moon', value: 360 },
      { kind: 'star', value: 180 },
      { kind: 'rock', value: 30 },
      { kind: 'large', value: 6 },
      { kind: 'small', value: 1 },
    ]);
  });
});
