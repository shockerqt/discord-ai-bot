import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  COLOR_RED,
  COLOR_BLUE,
  NUISANCE,
  MAX_DROP_BONUS,
  MAX_NUISANCE_PER_DROP,
  WIN_REASON,
  createPairSequence,
  getPairAt,
  pickNuisanceCols,
  levelForPopped,
  dropIntervalForLevel,
  createEndlessMatch,
  applyEndlessLock,
  createVersusMatch,
  applyVersusLock,
  parseClientMessage,
} from '../../activities/puyo/engine/index.js';

describe('puyo deterministic PRNG & pair stream', () => {
  it('generates identical pair sequences for identical seeds and obeys 3-color opening rule', () => {
    const seqA = createPairSequence(123456);
    const seqB = createPairSequence(123456);

    for (let i = 0; i < 30; i++) {
      assert.deepEqual(seqA.at(i), seqB.at(i));
      assert.deepEqual(getPairAt(123456, i), seqA.at(i));
    }

    // Verify 3-color opening rule across many seeds (first 2 pairs use <= 3 distinct colors)
    for (let seed = 1; seed <= 50; seed++) {
      const p0 = getPairAt(seed, 0);
      const p1 = getPairAt(seed, 1);
      const colors = new Set([p0.pivot, p0.satellite, p1.pivot, p1.satellite]);
      assert.ok(colors.size <= 3, `seed ${seed} had ${colors.size} opening colors`);
    }

    // Deterministic nuisance column picker
    assert.deepEqual(pickNuisanceCols(99, 3, 4), pickNuisanceCols(99, 3, 4));
    assert.equal(new Set(pickNuisanceCols(99, 3, 4)).size, 4);
  });
});

describe('puyo Endless match engine', () => {
  it('ramps level and speed smoothly as puyos pop', () => {
    assert.equal(levelForPopped(0), 1);
    assert.equal(levelForPopped(16), 2);
    assert.equal(levelForPopped(320), 20);
    assert.equal(levelForPopped(9999), 20);
    assert.ok(dropIntervalForLevel(1) > dropIntervalForLevel(5));
    assert.ok(dropIntervalForLevel(5) > dropIntervalForLevel(20));
  });

  it('locks pieces, clamps dropBonus, and detects top-out', () => {
    let m = createEndlessMatch({ seed: 42 });
    const r1 = applyEndlessLock(m, { col: 2, rot: 0, dropBonus: 999 });
    assert.equal(r1.ok, true);
    assert.equal(r1.dropBonus, MAX_DROP_BONUS);
    assert.equal(r1.match.pairIndex, 1);
    assert.equal(r1.toppedOut, false);

    // Fill column 2 until top-out on (2, 12)
    m = createEndlessMatch({ seed: 7 });
    // Pre-fill col 2 up to row 10 with alternating non-popping colors
    for (let r = 0; r <= 10; r++) {
      m.board[r][2] = (r % 2 === 0) ? COLOR_RED : COLOR_BLUE;
    }
    const rTop = applyEndlessLock(m, { col: 2, rot: 0, dropBonus: 0 });
    assert.equal(rTop.ok, true);
    assert.equal(rTop.toppedOut, true);
    assert.equal(rTop.match.over, true);
    assert.equal(applyEndlessLock(rTop.match, { col: 0, rot: 0 }).ok, false);
  });
});

describe('puyo Versus match engine', () => {
  it('excludes dropBonus from nuisance generation, offsets pending nuisance, caps drops at 30, and resolves win/loss', () => {
    let m = createVersusMatch({ seed: 777 });

    // Forged huge dropBonus does NOT generate nuisance!
    const noChain = applyVersusLock(m, 0, { pairIndex: 0, col: 0, rot: 0, dropBonus: 99999 });
    assert.equal(noChain.ok, true);
    assert.equal(noChain.dropBonus, MAX_DROP_BONUS);
    assert.equal(noChain.nuisanceGenerated, 0);
    assert.equal(noChain.nuisanceSent, 0);
    assert.equal(noChain.match.pendingNuisance[1], 0);

    // Pair index mismatch rejected
    const mismatch = applyVersusLock(noChain.match, 0, { pairIndex: 0, col: 0, rot: 0 });
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.error, 'PAIR_INDEX_MISMATCH');

    // Setup a 2-chain for seat 0 while seat 0 has 3 pending nuisance -> offsets 3, sends surplus to seat 1
    m = createVersusMatch({ seed: 777 });
    const nextPair = getPairAt(777, 0);
    const cA = nextPair.pivot;
    const cB = (cA % 4) + 1;
    const cC = (cB % 4) + 1;
    // Place a spacer cC at (0,0) so satellite landing at (0,1) cannot connect orthogonally to pivot at (1,0)
    m.boards[0][0][0] = cC;
    m.boards[0][0][2] = cA;
    m.boards[0][1][2] = cA;
    m.boards[0][2][2] = cA;
    m.boards[0][3][2] = cB; // drops to (2,0) after cA clears!
    m.boards[0][0][3] = cB;
    m.boards[0][1][3] = cB;
    m.boards[0][2][3] = cB;
    m.pendingNuisance[0] = 3;

    // Drop pair horizontally (rot 3: pivot col 1 -> lands (1,0) touching (2,0) cA!; sat col 0 -> lands (0,1))
    const chainRes = applyVersusLock(m, 0, { pairIndex: 0, col: 1, rot: 3, dropBonus: 10 });
    assert.equal(chainRes.ok, true);
    assert.equal(chainRes.chainCount, 2);
    // Step 1: 4*10*1 = 40; Step 2: 4*10*8 = 320 -> total chainScore = 360 -> floor(360/70) = 5 nuisance
    assert.equal(chainRes.chainScore, 360);
    assert.equal(chainRes.nuisanceGenerated, 5);
    assert.equal(chainRes.nuisanceOffset, 3);
    assert.equal(chainRes.nuisanceSent, 2);
    assert.equal(chainRes.nuisanceDropped, 0);
    assert.equal(chainRes.match.pendingNuisance[0], 0);
    assert.equal(chainRes.match.pendingNuisance[1], 2);

    // Seat 1 has 40 pending nuisance and locks without chaining -> drops capped at 30, 10 remain pending
    const mHeavy = createVersusMatch({ seed: 101 });
    mHeavy.pendingNuisance[1] = 40;
    const heavyRes = applyVersusLock(mHeavy, 1, { pairIndex: 0, col: 0, rot: 0 });
    assert.equal(heavyRes.ok, true);
    assert.equal(heavyRes.nuisanceDropped, MAX_NUISANCE_PER_DROP);
    assert.equal(heavyRes.match.pendingNuisance[1], 10);
    assert.equal(heavyRes.match.boards[1][4][5], NUISANCE);

    // Top-out by seat 1 awards victory to seat 0 with WIN_REASON.TOP_OUT
    const mTop = createVersusMatch({ seed: 55 });
    for (let r = 0; r <= 10; r++) {
      mTop.boards[1][r][2] = (r % 2 === 0) ? COLOR_RED : COLOR_BLUE;
    }
    const topRes = applyVersusLock(mTop, 1, { pairIndex: 0, col: 2, rot: 0 });
    assert.equal(topRes.ok, true);
    assert.equal(topRes.toppedOut, true);
    assert.equal(topRes.winner, 0);
    assert.equal(topRes.match.winReason, WIN_REASON.TOP_OUT);
  });

  it('strictly validates and clamps client messages in protocol.parseClientMessage', () => {
    const okLock = parseClientMessage({ t: 'lock_piece', pairIndex: 2, col: 4, rot: 1, dropBonus: 999 });
    assert.equal(okLock.ok, true);
    assert.equal(okLock.msg.dropBonus, MAX_DROP_BONUS);

    const negLock = parseClientMessage({ t: 'lock_piece', pairIndex: 2, col: 4, rot: 1, dropBonus: -5 });
    assert.equal(negLock.ok, true);
    assert.equal(negLock.msg.dropBonus, 0);

    // Satellite out of 6-column bounds rejected
    assert.equal(parseClientMessage({ t: 'lock_piece', pairIndex: 0, col: 5, rot: 1 }).ok, false);
    assert.equal(parseClientMessage({ t: 'lock_piece', pairIndex: 0, col: 0, rot: 3 }).ok, false);
    assert.equal(parseClientMessage({ t: 'lock_piece', pairIndex: 0, col: 2, rot: 5 }).ok, false);
    assert.equal(parseClientMessage({ t: 'set_mode', mode: 'arcade' }).ok, false);
    assert.equal(parseClientMessage({ t: 'set_mode', mode: 'endless' }).ok, true);
  });
});
