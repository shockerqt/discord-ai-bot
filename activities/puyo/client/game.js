// Puyo Puyo mount/unmount module shared by the Lumi Arcade Hub and standalone /activities/puyo/.
// Supports immediate solo Endless play, seamless [Endless | Versus] switching, live Versus sync,
// chain animations, and DPR-aware Canvas2D rendering.
import {
  GAME_MODE,
  ROOM_PHASE,
  SPAWN_COL,
  SPAWN_ROW,
  SPAWN_ROT,
  LOCK_DELAY_MS,
  MAX_DROP_BONUS,
  createBoard,
  cloneBoard,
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

  // View mode starts immediately playable in Endless while solo!
  // Until the player locks a piece or explicitly chooses Endless, server mode stays 'versus'
  // so 2-tab quick-testing auto-starts Versus cleanly.
  let viewMode = GAME_MODE.ENDLESS;
  let endlessActiveRun = false;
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
    endless: { anim: null, popups: [] },
    seat0: { anim: null, popups: [] },
    seat1: { anim: null, popups: [] },
  };

  let rafId = null;
  let lastFrameMs = 0;

  function mySeatIndex() {
    if (!roomState?.seats) return -1;
    return roomState.seats.findIndex((s) => s && s.playerId === myPlayerId);
  }

  function isOpponentReadyInVersus() {
    if (!roomState?.seats) return false;
    const seat = mySeatIndex();
    if (seat === -1) return false;
    const opp = roomState.seats[1 - seat];
    return !!opp && opp.connected && opp.playerMode === GAME_MODE.VERSUS;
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

  function startChainAnim(slotKey, startBoard, steps, finalBoard, onDone = () => {}) {
    const slot = boardFx[slotKey];
    if (!slot || !steps || steps.length === 0) {
      onDone();
      return;
    }
    slot.anim = {
      board: cloneBoard(startBoard),
      steps,
      finalBoard: cloneBoard(finalBoard),
      stepIdx: 0,
      startedAt: performance.now(),
      onDone,
    };
    const first = steps[0];
    addPopup(
      slotKey,
      first.chain > 1 ? `${first.chain} CHAIN!` : 'POP!',
      `+${first.stepScore}`,
      first.chain >= 3 ? '#f472b6' : '#fef08a',
    );
  }

  function advanceAnim(slotKey, nowMs) {
    const slot = boardFx[slotKey];
    if (!slot || !slot.anim) return;
    const anim = slot.anim;
    const elapsed = nowMs - anim.startedAt;
    if (elapsed >= stepDurationMs) {
      const step = anim.steps[anim.stepIdx];
      const cleared = clearPoppedCells(anim.board, {
        coloredCells: step.coloredCells,
        nuisanceCells: step.nuisanceCells,
      });
      anim.board = applyGravity(cleared).board;
      anim.stepIdx++;
      if (anim.stepIdx >= anim.steps.length) {
        const done = anim.onDone;
        slot.anim = null;
        done();
      } else {
        anim.startedAt = nowMs;
        const nextStep = anim.steps[anim.stepIdx];
        addPopup(
          slotKey,
          `${nextStep.chain} CHAIN!`,
          `+${nextStep.stepScore}`,
          nextStep.chain >= 4 ? '#38bdf8' : '#f472b6',
        );
      }
    }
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
    boardFx.endless.popups = [];
    syncHud();
  }

  function selectMode(targetMode) {
    if (targetMode === viewMode) {
      if (targetMode === GAME_MODE.ENDLESS && !endlessActiveRun) {
        endlessActiveRun = true;
        net.sendSetMode(GAME_MODE.ENDLESS);
      }
      return;
    }

    input.clearHeld();
    if (targetMode === GAME_MODE.ENDLESS) {
      viewMode = GAME_MODE.ENDLESS;
      endlessActiveRun = true;
      paused = false;
      if (endless.over || !endlessPiece) {
        restartEndless();
      }
      net.sendSetMode(GAME_MODE.ENDLESS);
      syncHud();
    } else {
      viewMode = GAME_MODE.VERSUS;
      paused = false;
      net.sendSetMode(GAME_MODE.VERSUS);
      syncVersusPiece(true);
      syncHud();
    }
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
    if (!endlessActiveRun) {
      endlessActiveRun = true;
      net.sendSetMode(GAME_MODE.ENDLESS);
    }

    const totalBonus = Math.min(MAX_DROP_BONUS, endlessSoftDropPts + extraDropBonus);
    const pair = { pivot: endlessPiece.pivot, satellite: endlessPiece.satellite };
    const preChainBoard = lockPairToBoard(endless.board, pair, endlessPiece.col, endlessPiece.rot);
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

    if (res.steps.length > 0 && preChainBoard.ok) {
      startChainAnim('endless', preChainBoard.board, res.steps, endless.board, spawnNext);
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
      if (dropRow >= 0) endlessPiece = { ...endlessPiece, row: dropRow };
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
      if (dropRow >= 0) vsPiece = { ...vsPiece, row: dropRow };
      lockActiveVersus(Math.min(MAX_DROP_BONUS, dist * 2));
    }
  }

  const hud = createHud({
    rootEl,
    mode: ctx.mode,
    initialName: myName,
    onExit: ctx.onExit ?? null,
    onSelectMode: selectMode,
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
      net.sendRename(myName);
    },
    onToggleQueue() {
      if (!roomState) return;
      const inQueue = roomState.queue.some((q) => q.playerId === myPlayerId);
      if (inQueue) net.sendLeaveQueue();
      else net.sendJoinQueue();
    },
    onRematch() {
      net.sendRematch();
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
      opponentReadyInVersus: isOpponentReadyInVersus(),
    });
  }

  function applyRoomState(st) {
    const prevPhase = roomState?.phase;
    roomState = st;

    const mySeat = mySeatIndex();
    const myServerMode = mySeat !== -1 ? st.seats[mySeat]?.playerMode : GAME_MODE.VERSUS;

    // If a Versus match starts while the player hasn't locked into an Endless run, switch cleanly into Versus!
    if (st.phase === ROOM_PHASE.PLAYING && myServerMode === GAME_MODE.VERSUS && !endlessActiveRun) {
      viewMode = GAME_MODE.VERSUS;
      paused = false;
    }

    if (st.phase === ROOM_PHASE.PLAYING && prevPhase !== ROOM_PHASE.PLAYING) {
      remotePieces[0] = null;
      remotePieces[1] = null;
      boardFx.seat0.anim = null;
      boardFx.seat1.anim = null;
      syncVersusPiece(true);
    } else if (st.phase === ROOM_PHASE.PLAYING) {
      syncVersusPiece(false);
    } else {
      vsPiece = null;
      vsAwaitingLock = false;
    }

    syncHud();
  }

  const net = createPuyoNet({
    instanceId: ctx.instanceId,
    playerId: myPlayerId,
    getName: () => myName,
    mode: ctx.mode,
    onStatus(status) {
      hud.setStatus(status);
    },
    onWelcome(msg) {
      applyRoomState(msg.state);
      // If user already started playing Endless before WS connected, sync mode to server
      if (endlessActiveRun && viewMode === GAME_MODE.ENDLESS) {
        net.sendSetMode(GAME_MODE.ENDLESS);
      }
    },
    onState(msg) {
      applyRoomState(msg);
    },
    onPieceState(msg) {
      if (msg.seat === 0 || msg.seat === 1) {
        const seed = roomState?.game?.seed;
        if (!seed) return;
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
      if (!roomState || !roomState.game) return;
      const prevBoard = roomState.game.boards[msg.seat];
      const seed = roomState.game.seed;
      const pair = getPairAt(seed, msg.pairIndex);
      const locked = lockPairToBoard(prevBoard, pair, msg.col, msg.rot);

      roomState.game.boards = msg.boards;
      roomState.game.pendingNuisance = msg.pendingNuisance;
      roomState.game.scores = msg.scores;
      roomState.game.maxChains = msg.maxChains;
      roomState.game.pairIndices = msg.pairIndices;
      remotePieces[msg.seat] = null;

      const fxKey = msg.seat === 0 ? 'seat0' : 'seat1';
      if (msg.nuisanceSent > 0) {
        addPopup(fxKey, `SENT ${msg.nuisanceSent}!`, 'OJAMA', '#fb7185');
      } else if (msg.nuisanceOffset > 0) {
        addPopup(fxKey, `OFFSET ${msg.nuisanceOffset}!`, '', '#2dd4bf');
      }
      if (msg.nuisanceDropped > 0) {
        addPopup(fxKey, `-${msg.nuisanceDropped} OJAMA`, '', '#cbd5e1');
      }

      const mySeat = mySeatIndex();
      const finishTurn = () => {
        if (msg.seat === mySeat) {
          vsAwaitingLock = false;
          syncVersusPiece(true);
        }
        syncHud();
      };

      if (msg.steps && msg.steps.length > 0 && locked.ok) {
        startChainAnim(fxKey, locked.board, msg.steps, msg.boards[msg.seat], finishTurn);
      } else {
        finishTurn();
      }
      syncHud();
    },
    onMatchEnd(msg) {
      if (roomState) {
        roomState.phase = ROOM_PHASE.FINISHED;
        roomState.winner = msg.winner;
        roomState.rematchEndsAt = msg.rematchEndsAt ?? null;
        vsPiece = null;
        vsAwaitingLock = false;
        syncHud();
      }
    },
    onError(msg) {
      if (msg.code === 'PAIR_INDEX_MISMATCH') {
        vsAwaitingLock = false;
        syncVersusPiece(true);
      } else if (msg.message) {
        hud.toast(msg.message, 'foul');
      }
    },
  });

  function stepGravity(dtMs) {
    if (canActEndless()) {
      const below = tryMovePair(endless.board, endlessPiece, 0, -1);
      if (below) {
        endlessLockAcc = 0;
        endlessDropAcc += dtMs;
        if (endlessDropAcc >= endless.dropIntervalMs) {
          endlessDropAcc -= endless.dropIntervalMs;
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
    if (fx?.anim) {
      renderBoard = fx.anim.board;
      const step = fx.anim.steps[fx.anim.stepIdx];
      if (step) {
        popCells = [...step.coloredCells, ...step.nuisanceCells];
        popProgress = Math.min(1, (performance.now() - fx.anim.startedAt) / stepDurationMs);
      }
    }
    return {
      board: renderBoard,
      activePiece: fx?.anim ? null : activePiece,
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

    advanceAnim('endless', nowMs);
    advanceAnim('seat0', nowMs);
    advanceAnim('seat1', nowMs);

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

  // Spawn initial Endless piece immediately on mount so solo play is instant!
  endlessPiece = spawnPiece(endless.seed, endless.pairIndex, endless.board);
  syncHud();
  rafId = requestAnimationFrame(loop);

  const handle = {
    unmount() {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      ro.disconnect();
      input.destroy();
      net.close();
      rootEl.textContent = '';
    },
  };

  activeInstance = handle;
  return handle;
}
