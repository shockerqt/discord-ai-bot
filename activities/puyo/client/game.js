// Puyo Puyo mount/unmount module shared by the Lumi Arcade Hub and standalone /activities/puyo/.
// Explicit Solo/Multiplayer entry, live Versus sync, and client-side landing and cascade animation.
import {
  GAME_MODE,
  ROOM_PHASE,
  SPAWN_COL,
  SPAWN_ROW,
  SPAWN_ROT,
  LOCK_DELAY_MS,
  MAX_DROP_BONUS,
  createBoard,
  getPairAt,
  canPlacePair,
  tryMovePair,
  tryRotatePair,
  computeDropRow,
  lockPairToBoard,
  clearPoppedCells,
  applyGravity,
  createEndlessMatch,
  applyEndlessLock,
} from '../engine/index.js';
import { setDisplayName } from '../../shared/client/identity.js';
import { createRenderer } from './renderer.js';
import { createInput } from './input.js';
import { createHud } from './hud.js';
import { createPuyoNet } from './net.js';
import { displayRow, gravityTracks, landingTracks, motionDuration, sampleTracks } from './motion.js';

const PUYO_CSS_ATTR = 'data-lumi-puyo-css';
const BEST_SCORE_KEY = 'lumi_puyo_best_score_v1';
const VERSUS_DROP_MS = 640;
const STEP_ANIM_MS = 270;
const REDUCED_STEP_ANIM_MS = 70;
const MAX_LOCK_RESETS = 10;

function ensurePuyoStylesheet() {
  if (typeof document === 'undefined' || !document.head) return;
  const href = new URL('./puyo.css', import.meta.url).href;
  const existing = document.head.querySelector(
    `link[${PUYO_CSS_ATTR}="1"], link[rel="stylesheet"][href$="/puyo.css"], link[rel="stylesheet"][href="./client/puyo.css"]`,
  );
  if (existing) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.setAttribute(PUYO_CSS_ATTR, '1');
  document.head.appendChild(link);
}

function loadBestScore() {
  try {
    const raw = localStorage.getItem(BEST_SCORE_KEY);
    const num = Number(raw);
    return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
  } catch {
    return 0;
  }
}

function saveBestScore(score) {
  try {
    localStorage.setItem(BEST_SCORE_KEY, String(Math.floor(score)));
  } catch {
    // ignore storage errors
  }
}

function randomLocalSeed() {
  return ((Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0) || 1;
}

let activeInstance = null;

export function unmount() {
  if (activeInstance) {
    const inst = activeInstance;
    activeInstance = null;
    inst.unmount();
  }
}

export function mount(rootEl, ctx) {
  unmount();
  ensurePuyoStylesheet();

  const myPlayerId = ctx.identity.playerId;
  let myName = ctx.identity.name;
  let bestScore = loadBestScore();
  const reducedMotion =
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const stepDurationMs = reducedMotion ? REDUCED_STEP_ANIM_MS : STEP_ANIM_MS;

  let viewMode = null;
  let net = null;
  let netGeneration = 0;
  let paused = false;

  let endless = createEndlessMatch({ seed: randomLocalSeed() });
  let endlessPiece = null;
  let endlessDropAcc = 0;
  let endlessLockAcc = 0;
  let endlessLockResets = 0;
  let endlessSoftDropPts = 0;

  // Versus runtime state
  let roomState = null;
  let vsPiece = null;
  let vsDropAcc = 0;
  let vsLockAcc = 0;
  let vsLockResets = 0;
  let vsSoftDropPts = 0;
  let vsAwaitingLock = false;
  let vsSeed = null;
  const remotePieces = [null, null];

  // Visual chain animation & popup state per board ('endless', 'seat0', 'seat1')
  const boardFx = {
    endless: { anim: null, dropTween: null, popups: [] },
    seat0: { anim: null, dropTween: null, popups: [] },
    seat1: { anim: null, dropTween: null, popups: [] },
  };

  let rafId = null;
  let lastFrameMs = 0;

  function mySeatIndex() {
    if (!roomState?.seats) return -1;
    return roomState.seats.findIndex((s) => s && s.playerId === myPlayerId);
  }

  function spawnPiece(seed, pairIndex, board) {
    const pair = getPairAt(seed, pairIndex);
    const piece = {
      pairIndex,
      col: SPAWN_COL,
      row: SPAWN_ROW,
      rot: SPAWN_ROT,
      pivot: pair.pivot,
      satellite: pair.satellite,
    };
    if (!canPlacePair(board, piece.col, piece.row, piece.rot)) {
      return null;
    }
    return piece;
  }

  function addPopup(slotKey, text, sub = '', color = '#fef08a') {
    const slot = boardFx[slotKey];
    if (!slot) return;
    slot.popups.push({
      text,
      sub,
      color,
      bornAt: performance.now(),
      durationMs: 1150,
    });
    if (slot.popups.length > 6) slot.popups.shift();
  }

  function beginPop(slotKey, anim, now) {
    const step = anim.steps[anim.stepIdx];
    if (!step) {
      boardFx[slotKey].anim = null;
      anim.onDone();
      return;
    }
    anim.phase = 'pop';
    anim.startedAt = now;
    addPopup(
      slotKey,
      step.chain > 1 ? `${step.chain} CHAIN!` : 'POP!',
      `+${step.stepScore}`,
      step.chain >= 3 ? '#f472b6' : '#fef08a',
    );
  }

  function startTurnAnim(slotKey, previousBoard, placed, origin, steps, onDone) {
    const slot = boardFx[slotKey];
    const now = performance.now();
    const tracks = reducedMotion ? [] : landingTracks(origin, placed.placed);
    const anim = {
      board: previousBoard,
      endBoard: placed.board,
      phase: 'landing',
      tracks,
      steps,
      stepIdx: 0,
      startedAt: now,
      onDone,
    };
    slot.anim = anim;
    slot.dropTween = null;
    if (tracks.length === 0) {
      anim.board = anim.endBoard;
      beginPop(slotKey, anim, now);
    }
  }

  function advanceAnim(slotKey, now) {
    const anim = boardFx[slotKey].anim;
    if (!anim) return;
    const elapsed = now - anim.startedAt;
    if (anim.phase === 'pop') {
      if (elapsed < stepDurationMs) return;
      const cleared = clearPoppedCells(anim.board, anim.steps[anim.stepIdx]);
      const settled = applyGravity(cleared).board;
      anim.stepIdx++;
      const visual = reducedMotion ? null : gravityTracks(cleared);
      if (visual?.tracks.length) {
        anim.phase = 'cascade';
        anim.board = visual.board;
        anim.endBoard = settled;
        anim.tracks = visual.tracks;
        anim.startedAt = now;
      } else {
        anim.board = settled;
        beginPop(slotKey, anim, now);
      }
    } else if (elapsed >= motionDuration(anim.tracks)) {
      anim.board = anim.endBoard;
      beginPop(slotKey, anim, now);
    }
  }

  function animateStep(slotKey, from, to) {
    if (reducedMotion) return;
    const now = performance.now();
    const slot = boardFx[slotKey];
    slot.dropTween = { from: displayRow(from, slot.dropTween, now), to, startedAt: now };
  }

  function positionForDisplay(slotKey, piece, now = performance.now()) {
    if (!piece) return null;
    return { ...piece, row: displayRow(piece.row, boardFx[slotKey].dropTween, now) };
  }

  function restartEndless() {
    endless = createEndlessMatch({ seed: randomLocalSeed() });
    endlessPiece = spawnPiece(endless.seed, endless.pairIndex, endless.board);
    endlessDropAcc = 0;
    endlessLockAcc = 0;
    endlessLockResets = 0;
    endlessSoftDropPts = 0;
    paused = false;
    boardFx.endless.anim = null;
    boardFx.endless.dropTween = null;
    boardFx.endless.popups = [];
    syncHud();
  }

  function resetVersusPresentation() {
    remotePieces.fill(null);
    vsPiece = null;
    vsSeed = null;
    vsAwaitingLock = false;
    for (const slot of [boardFx.seat0, boardFx.seat1]) {
      slot.anim = null;
      slot.dropTween = null;
      slot.popups = [];
    }
  }

  function disconnectVersus({ forfeit = false } = {}) {
    const connection = net;
    net = null;
    netGeneration++;
    if (forfeit) connection?.sendSetMode(GAME_MODE.ENDLESS);
    connection?.close();
    roomState = null;
    resetVersusPresentation();
  }

  function showModes() {
    if (viewMode === GAME_MODE.VERSUS) disconnectVersus({ forfeit: true });
    viewMode = null;
    input.clearHeld();
    hud.showModes();
  }

  function selectMode(targetMode) {
    if (targetMode === viewMode) return;
    if (viewMode === GAME_MODE.VERSUS) disconnectVersus({ forfeit: true });
    input.clearHeld();
    viewMode = targetMode;
    paused = false;
    hud.showGame();
    renderer.resize();
    if (targetMode === GAME_MODE.ENDLESS) {
      hud.setStatus('solo');
      if (endless.over || (!endlessPiece && !boardFx.endless.anim)) restartEndless();
    } else {
      connectVersus();
    }
    syncHud();
  }

  function syncVersusPiece(forceReset = false) {
    const seat = mySeatIndex();
    if (
      !roomState ||
      roomState.phase !== ROOM_PHASE.PLAYING ||
      !roomState.game ||
      seat === -1
    ) {
      vsPiece = null;
      vsAwaitingLock = false;
      return;
    }

    const expectedIdx = roomState.game.pairIndices[seat];
    const seedChanged = vsSeed !== roomState.game.seed;
    vsSeed = roomState.game.seed;

    if (forceReset || seedChanged || !vsPiece || vsPiece.pairIndex !== expectedIdx) {
      boardFx[`seat${seat}`].dropTween = null;
      vsPiece = spawnPiece(roomState.game.seed, expectedIdx, roomState.game.boards[seat]);
      vsDropAcc = 0;
      vsLockAcc = 0;
      vsLockResets = 0;
      vsSoftDropPts = 0;
      vsAwaitingLock = false;
      if (vsPiece) {
        net.sendPieceState({
          pairIndex: vsPiece.pairIndex,
          col: vsPiece.col,
          row: vsPiece.row,
          rot: vsPiece.rot,
        });
      }
    }
  }

  function canActEndless() {
    return (
      viewMode === GAME_MODE.ENDLESS &&
      !paused &&
      !endless.over &&
      !!endlessPiece &&
      !boardFx.endless.anim
    );
  }

  function canActVersus() {
    const seat = mySeatIndex();
    if (seat === -1) return false;
    const fxKey = seat === 0 ? 'seat0' : 'seat1';
    return (
      viewMode === GAME_MODE.VERSUS &&
      roomState?.phase === ROOM_PHASE.PLAYING &&
      !!roomState?.game &&
      !!vsPiece &&
      !vsAwaitingLock &&
      !boardFx[fxKey].anim
    );
  }

  function lockActiveEndless(extraDropBonus = 0) {
    if (!endlessPiece || endless.over) return;
    const totalBonus = Math.min(MAX_DROP_BONUS, endlessSoftDropPts + extraDropBonus);
    const previousBoard = endless.board;
    const origin = positionForDisplay('endless', endlessPiece);
    const pair = { pivot: endlessPiece.pivot, satellite: endlessPiece.satellite };
    const preChainBoard = lockPairToBoard(previousBoard, pair, endlessPiece.col, endlessPiece.rot);
    const res = applyEndlessLock(endless, {
      col: endlessPiece.col,
      rot: endlessPiece.rot,
      dropBonus: totalBonus,
    });
    if (!res.ok) return;

    endless = res.match;
    endlessPiece = null;
    endlessDropAcc = 0;
    endlessLockAcc = 0;
    endlessLockResets = 0;
    endlessSoftDropPts = 0;

    if (endless.score > bestScore) {
      bestScore = endless.score;
      saveBestScore(bestScore);
    }

    const spawnNext = () => {
      if (!endless.over) {
        endlessPiece = spawnPiece(endless.seed, endless.pairIndex, endless.board);
        if (!endlessPiece) {
          endless = { ...endless, over: true };
        }
      }
      syncHud();
    };

    if (preChainBoard.ok) {
      startTurnAnim('endless', previousBoard, preChainBoard, origin, res.steps, spawnNext);
    } else {
      spawnNext();
    }
    syncHud();
  }

  function lockActiveVersus(extraDropBonus = 0) {
    if (!canActVersus()) return;
    const totalBonus = Math.min(MAX_DROP_BONUS, vsSoftDropPts + extraDropBonus);
    const payload = {
      pairIndex: vsPiece.pairIndex,
      col: vsPiece.col,
      rot: vsPiece.rot,
      dropBonus: totalBonus,
    };
    vsAwaitingLock = true;
    vsDropAcc = 0;
    vsLockAcc = 0;
    vsLockResets = 0;
    vsSoftDropPts = 0;
    net.sendLockPiece(payload);
  }

  function handleMove(dCol) {
    if (canActEndless()) {
      const moved = tryMovePair(endless.board, endlessPiece, dCol, 0);
      if (moved) {
        endlessPiece = moved;
        if (endlessLockAcc > 0 && endlessLockResets < MAX_LOCK_RESETS) {
          endlessLockAcc = 0;
          endlessLockResets++;
        }
      }
    } else if (canActVersus()) {
      const seat = mySeatIndex();
      const moved = tryMovePair(roomState.game.boards[seat], vsPiece, dCol, 0);
      if (moved) {
        vsPiece = moved;
        if (vsLockAcc > 0 && vsLockResets < MAX_LOCK_RESETS) {
          vsLockAcc = 0;
          vsLockResets++;
        }
        net.sendPieceState({
          pairIndex: vsPiece.pairIndex,
          col: vsPiece.col,
          row: vsPiece.row,
          rot: vsPiece.rot,
        });
      }
    }
  }

  function handleRotate(dir) {
    if (canActEndless()) {
      const rotated = tryRotatePair(endless.board, endlessPiece, dir);
      if (rotated) {
        endlessPiece = rotated;
        if (endlessLockAcc > 0 && endlessLockResets < MAX_LOCK_RESETS) {
          endlessLockAcc = 0;
          endlessLockResets++;
        }
      }
    } else if (canActVersus()) {
      const seat = mySeatIndex();
      const rotated = tryRotatePair(roomState.game.boards[seat], vsPiece, dir);
      if (rotated) {
        vsPiece = rotated;
        if (vsLockAcc > 0 && vsLockResets < MAX_LOCK_RESETS) {
          vsLockAcc = 0;
          vsLockResets++;
        }
        net.sendPieceState({
          pairIndex: vsPiece.pairIndex,
          col: vsPiece.col,
          row: vsPiece.row,
          rot: vsPiece.rot,
        });
      }
    }
  }

  function handleSoftDropStep() {
    if (canActEndless()) {
      const down = tryMovePair(endless.board, endlessPiece, 0, -1);
      if (down) {
        animateStep('endless', endlessPiece.row, down.row);
        endlessPiece = down;
        endlessDropAcc = 0;
        endlessSoftDropPts = Math.min(MAX_DROP_BONUS, endlessSoftDropPts + 1);
      } else {
        lockActiveEndless(0);
      }
    } else if (canActVersus()) {
      const seat = mySeatIndex();
      const down = tryMovePair(roomState.game.boards[seat], vsPiece, 0, -1);
      if (down) {
        animateStep(`seat${seat}`, vsPiece.row, down.row);
        vsPiece = down;
        vsDropAcc = 0;
        vsSoftDropPts = Math.min(MAX_DROP_BONUS, vsSoftDropPts + 1);
        net.sendPieceState({
          pairIndex: vsPiece.pairIndex,
          col: vsPiece.col,
          row: vsPiece.row,
          rot: vsPiece.rot,
        });
      } else {
        lockActiveVersus(0);
      }
    }
  }

  function handleHardDrop() {
    if (canActEndless()) {
      const dropRow = computeDropRow(endless.board, endlessPiece.col, endlessPiece.rot, endlessPiece.row);
      const dist = dropRow >= 0 ? Math.max(0, endlessPiece.row - dropRow) : 0;
      lockActiveEndless(Math.min(MAX_DROP_BONUS, dist * 2));
    } else if (canActVersus()) {
      const seat = mySeatIndex();
      const dropRow = computeDropRow(
        roomState.game.boards[seat],
        vsPiece.col,
        vsPiece.rot,
        vsPiece.row,
      );
      const dist = dropRow >= 0 ? Math.max(0, vsPiece.row - dropRow) : 0;
      lockActiveVersus(Math.min(MAX_DROP_BONUS, dist * 2));
    }
  }

  const hud = createHud({
    rootEl,
    mode: ctx.mode,
    initialName: myName,
    onExit: ctx.onExit ?? null,
    onSelectMode: selectMode,
    onShowModes: showModes,
    onPauseToggle() {
      if (viewMode !== GAME_MODE.ENDLESS || endless.over) return;
      paused = !paused;
      input.clearHeld();
      syncHud();
    },
    onRestartEndless() {
      if (viewMode !== GAME_MODE.ENDLESS) return;
      restartEndless();
    },
    onRename(rawName) {
      myName = setDisplayName(rawName);
      ctx.identity.name = myName;
      hud.setDisplayNameValue(myName);
      net?.sendRename(myName);
    },
    onToggleQueue() {
      if (!roomState) return;
      const inQueue = roomState.queue.some((q) => q.playerId === myPlayerId);
      if (inQueue) net.sendLeaveQueue();
      else net.sendJoinQueue();
    },
    onRematch() {
      net?.sendRematch();
    },
    onTouchAction(action, down) {
      if (action === 'left') input.pressLeft(down);
      else if (action === 'right') input.pressRight(down);
      else if (action === 'down') input.pressSoftDrop(down);
      else if (action === 'hardDrop' && down) input.tapHardDrop();
      else if (action === 'cw' && down) input.tapRotateCW();
      else if (action === 'ccw' && down) input.tapRotateCCW();
    },
  });

  const renderer = createRenderer(hud.canvas);
  renderer.resize();
  const ro = new ResizeObserver(() => renderer.resize());
  ro.observe(hud.canvas);

  const input = createInput({
    onMoveLeft: () => handleMove(-1),
    onMoveRight: () => handleMove(1),
    onSoftDropStep: () => handleSoftDropStep(),
    onHardDrop: () => handleHardDrop(),
    onRotateCW: () => handleRotate(1),
    onRotateCCW: () => handleRotate(-1),
    onPause: () => {
      if (viewMode === GAME_MODE.ENDLESS && !endless.over) {
        paused = !paused;
        input.clearHeld();
        syncHud();
      }
    },
    onRestart: () => {
      if (viewMode === GAME_MODE.ENDLESS) {
        restartEndless();
      }
    },
  });

  function syncHud() {
    hud.update({
      viewMode,
      endless,
      bestScore,
      paused,
      roomState,
      myPlayerId,

    });
  }

  function applyRoomState(st, freshConnection = false) {
    const previousPhase = roomState?.phase;
    const previousSeed = roomState?.game?.seed;
    const previousSeat = mySeatIndex();
    roomState = st;

    const seat = mySeatIndex();
    const newBoard =
      freshConnection || previousPhase !== ROOM_PHASE.PLAYING ||
      previousSeed !== st.game?.seed || previousSeat !== seat;
    if (st.phase === ROOM_PHASE.PLAYING && newBoard) {
      resetVersusPresentation();
      syncVersusPiece(true);
    } else if (st.phase === ROOM_PHASE.PLAYING) {
      if (!boardFx[`seat${seat}`]?.anim) syncVersusPiece(false);
    } else {
      vsPiece = null;
      vsAwaitingLock = false;
    }

    syncHud();
  }

  function connectVersus() {
    const generation = ++netGeneration;
    const current = () => generation === netGeneration;
    net = createPuyoNet({
      instanceId: ctx.instanceId,
      playerId: myPlayerId,
      getName: () => myName,
      mode: ctx.mode,
      onStatus(status) {
        if (current()) hud.setStatus(status);
      },
      onWelcome(msg) {
        if (!current()) return;
        applyRoomState(msg.state, true);
        net.sendSetMode(GAME_MODE.VERSUS);
      },
      onState(msg) {
        if (current()) applyRoomState(msg);
      },
      onPieceState(msg) {
        if (!current()) return;
        if (msg.seat === 0 || msg.seat === 1) {
          const seed = roomState?.game?.seed;
          if (!seed || msg.pairIndex !== roomState.game.pairIndices[msg.seat]) return;
          const before = remotePieces[msg.seat];
          if (before?.pairIndex === msg.pairIndex && before.col === msg.col && before.rot === msg.rot && before.row > msg.row) {
            animateStep(`seat${msg.seat}`, before.row, msg.row);
          }
          const pair = getPairAt(seed, msg.pairIndex);
          remotePieces[msg.seat] = {
            pairIndex: msg.pairIndex,
            col: msg.col,
            row: msg.row,
            rot: msg.rot,
            pivot: pair.pivot,
            satellite: pair.satellite,
          };
        }
      },
      onTurnResolved(msg) {
        if (!current() || !roomState?.game || msg.pairIndex !== roomState.game.pairIndices[msg.seat]) return;
        const mySeat = mySeatIndex();
        const fxKey = `seat${msg.seat}`;
        const candidate = msg.seat === mySeat ? vsPiece : remotePieces[msg.seat];
        const prevBoard = roomState.game.boards[msg.seat];
        const seed = roomState.game.seed;
        const pair = getPairAt(seed, msg.pairIndex);
        const locked = lockPairToBoard(prevBoard, pair, msg.col, msg.rot);
        const contactRow = computeDropRow(prevBoard, msg.col, msg.rot, SPAWN_ROW);
        const origin = candidate?.pairIndex === msg.pairIndex && candidate.col === msg.col && candidate.rot === msg.rot
          ? positionForDisplay(fxKey, candidate)
          : { col: msg.col, rot: msg.rot, row: Math.max(0, contactRow) };

        roomState.game.boards = msg.boards;
        roomState.game.pendingNuisance = msg.pendingNuisance;
        roomState.game.scores = msg.scores;
        roomState.game.maxChains = msg.maxChains;
        roomState.game.pairIndices = msg.pairIndices;
        remotePieces[msg.seat] = null;

        if (msg.nuisanceSent > 0) {
          addPopup(fxKey, `SENT ${msg.nuisanceSent}!`, 'OJAMA', '#fb7185');
        } else if (msg.nuisanceOffset > 0) {
          addPopup(fxKey, `OFFSET ${msg.nuisanceOffset}!`, '', '#2dd4bf');
        }
        if (msg.nuisanceDropped > 0) {
          addPopup(fxKey, `-${msg.nuisanceDropped} OJAMA`, '', '#cbd5e1');
        }

        const finishTurn = () => {
          if (msg.seat === mySeat) {
            vsAwaitingLock = false;
            syncVersusPiece(true);
          }
          syncHud();
        };

        if (locked.ok) {
          startTurnAnim(fxKey, prevBoard, locked, origin, msg.steps || [], finishTurn);
        } else {
          finishTurn();
        }
        syncHud();
      },
      onMatchEnd(msg) {
        if (current() && roomState) {
          roomState.phase = ROOM_PHASE.FINISHED;
          roomState.winner = msg.winner;
          roomState.rematchEndsAt = msg.rematchEndsAt ?? null;
          vsPiece = null;
          vsAwaitingLock = false;
          syncHud();
        }
      },
      onError(msg) {
        if (!current()) return;
        if (msg.code === 'PAIR_INDEX_MISMATCH') {
          vsAwaitingLock = false;
          syncVersusPiece(true);
        } else if (msg.message) {
          hud.toast(msg.message, 'foul');
        }
      },
    });
  }

  function stepGravity(dtMs) {
    if (canActEndless()) {
      const below = tryMovePair(endless.board, endlessPiece, 0, -1);
      if (below) {
        endlessLockAcc = 0;
        endlessDropAcc += dtMs;
        if (endlessDropAcc >= endless.dropIntervalMs) {
          endlessDropAcc -= endless.dropIntervalMs;
          animateStep('endless', endlessPiece.row, below.row);
          endlessPiece = below;
        }
      } else {
        endlessLockAcc += dtMs;
        if (endlessLockAcc >= LOCK_DELAY_MS) {
          lockActiveEndless(0);
        }
      }
    } else if (canActVersus()) {
      const seat = mySeatIndex();
      const board = roomState.game.boards[seat];
      const below = tryMovePair(board, vsPiece, 0, -1);
      if (below) {
        vsLockAcc = 0;
        vsDropAcc += dtMs;
        if (vsDropAcc >= VERSUS_DROP_MS) {
          vsDropAcc -= VERSUS_DROP_MS;
          animateStep(`seat${seat}`, vsPiece.row, below.row);
          vsPiece = below;
          net.sendPieceState({
            pairIndex: vsPiece.pairIndex,
            col: vsPiece.col,
            row: vsPiece.row,
            rot: vsPiece.rot,
          });
        }
      } else {
        vsLockAcc += dtMs;
        if (vsLockAcc >= LOCK_DELAY_MS) {
          lockActiveVersus(0);
        }
      }
    }
  }

  function buildBoardRenderData(slotKey, board, activePiece, showGhost, pendingNuisance, label, highlight, dimmed) {
    const fx = boardFx[slotKey];
    let renderBoard = board;
    let popCells = null;
    let popProgress = 0;
    let movingCells = [];
    const now = performance.now();
    if (fx.anim) {
      const { phase, board: animatedBoard, startedAt, steps, stepIdx, tracks } = fx.anim;
      renderBoard = animatedBoard;
      const elapsed = Math.max(0, now - startedAt);
      if (phase === 'pop') {
        const step = steps[stepIdx];
        popCells = [...step.coloredCells, ...step.nuisanceCells];
        popProgress = Math.min(1, elapsed / stepDurationMs);
      } else {
        movingCells = sampleTracks(tracks, elapsed);
      }
    }
    return {
      board: renderBoard,
      activePiece: fx.anim ? null : positionForDisplay(slotKey, activePiece, now),
      movingCells,
      showGhost: showGhost && !fx?.anim,
      pendingNuisance,
      popCells,
      popProgress,
      popups: fx ? fx.popups : [],
      label,
      highlight,
      dimmed,
    };
  }

  const emptyBoard = createBoard();

  function loop(nowMs) {
    const dtMs = lastFrameMs ? Math.min(60, Math.max(0, nowMs - lastFrameMs)) : 16;
    lastFrameMs = nowMs;

    if (viewMode === null) {
      rafId = requestAnimationFrame(loop);
      return;
    }
    if (viewMode === GAME_MODE.ENDLESS) advanceAnim('endless', nowMs);
    else {
      advanceAnim('seat0', nowMs);
      advanceAnim('seat1', nowMs);
    }

    input.tick(dtMs);
    stepGravity(dtMs);

    if (viewMode === GAME_MODE.ENDLESS) {
      const nextPairs = [
        getPairAt(endless.seed, endless.pairIndex + 1),
        getPairAt(endless.seed, endless.pairIndex + 2),
      ];
      renderer.render(
        {
          layout: 'endless',
          primary: buildBoardRenderData(
            'endless',
            endless.board,
            endlessPiece,
            true,
            0,
            `ENDLESS · LV ${endless.level}`,
            true,
            paused || endless.over,
          ),
          nextPairs,
        },
        nowMs,
      );
    } else {
      const seats = roomState?.seats || [null, null];
      const mySeat = mySeatIndex();
      const leftIdx = mySeat === 1 ? 1 : 0;
      const rightIdx = 1 - leftIdx;
      const g = roomState?.game;

      const leftBoard = g ? g.boards[leftIdx] : emptyBoard;
      const rightBoard = g ? g.boards[rightIdx] : emptyBoard;
      const leftPending = g ? g.pendingNuisance[leftIdx] : 0;
      const rightPending = g ? g.pendingNuisance[rightIdx] : 0;
      const leftActive = leftIdx === mySeat ? vsPiece : remotePieces[leftIdx];
      const rightActive = rightIdx === mySeat ? vsPiece : remotePieces[rightIdx];

      const queueIdx = g ? g.pairIndices[leftIdx] : 0;
      const nextPairs = g
        ? [getPairAt(g.seed, queueIdx + 1), getPairAt(g.seed, queueIdx + 2)]
        : [getPairAt(1, 0), getPairAt(1, 1)];

      const playing = roomState?.phase === ROOM_PHASE.PLAYING;
      renderer.render(
        {
          layout: 'versus',
          left: buildBoardRenderData(
            leftIdx === 0 ? 'seat0' : 'seat1',
            leftBoard,
            playing ? leftActive : null,
            leftIdx === mySeat && playing,
            leftPending,
            seats[leftIdx]?.name || 'Player 1',
            leftIdx === mySeat,
            !playing,
          ),
          right: buildBoardRenderData(
            rightIdx === 0 ? 'seat0' : 'seat1',
            rightBoard,
            playing ? rightActive : null,
            false,
            rightPending,
            seats[rightIdx]?.name || 'Player 2',
            false,
            !playing,
          ),
          nextPairs,
        },
        nowMs,
      );

      if (roomState?.phase === ROOM_PHASE.FINISHED && roomState?.rematchEndsAt) {
        syncHud();
      }
    }

    rafId = requestAnimationFrame(loop);
  }

  hud.showModes(false);
  rafId = requestAnimationFrame(loop);

  const handle = {
    unmount() {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      ro.disconnect();
      input.destroy();
      disconnectVersus();
      rootEl.textContent = '';
    },
  };

  activeInstance = handle;
  return handle;
}
