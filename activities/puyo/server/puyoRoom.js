// Authoritative Puyo Puyo room composing the shared lobby with the pure Versus engine.
// Handles mode switching (Endless vs Versus), live piece_state relay throttling,
// authoritative lock_piece resolution, nuisance sync, rematch, forfeit, and queue rotation.
import {
  GAME_MODE,
  ROOM_PHASE,
  WIN_REASON,
  CLIENT_MSG,
  SERVER_MSG,
  createVersusMatch,
  applyVersusLock,
  parseClientMessage,
} from '../engine/index.js';
import { createLobby } from '../../shared/server/lobby.js';
import { sanitizeName } from '../../shared/server/validation.js';

const defaultClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
};

export function createPuyoRoom({
  key = 'puyo:default',
  instanceId = 'default',
  clock = defaultClock,
  graceMs = 20000,
  rematchCountdownMs = 10000,
  rotationDelayMs = 3000,
  pieceMinIntervalMs = 50,
  nextSeed = () => ((clock.now() ^ (Math.random() * 0x7fffffff)) >>> 0) || 1,
} = {}) {
  /** @type {Map<any, string>} */
  const socketToPlayer = new Map();
  /** @type {Map<string, string>} */
  const playerModes = new Map();

  let phase = ROOM_PHASE.WAITING;
  let game = null;
  let seq = 0;
  let rotationTimer = null;
  let lastWinner = null;
  let lastNotice = null;
  const lastPieceAt = [0, 0];

  function clearRotationTimer() {
    if (rotationTimer !== null) {
      clock.clearTimeout(rotationTimer);
      rotationTimer = null;
    }
  }

  function getPlayerMode(playerId) {
    return playerModes.get(playerId) ?? GAME_MODE.VERSUS;
  }

  function send(ws, msg) {
    if (ws && ws.readyState === 1) {
      ws.send(JSON.stringify(msg));
    }
  }

  function broadcast(msg, excludeWs = null) {
    const encoded = JSON.stringify(msg);
    for (const ws of lobby.allSockets()) {
      if (ws === excludeWs) continue;
      if (ws && ws.readyState === 1) {
        ws.send(encoded);
      }
    }
  }

  const lobby = createLobby({
    graceMs,
    rematchCountdownMs,
    clock,
    onForfeit(winnerSeat, _loserSeat, loserId) {
      clearRotationTimer();
      playerModes.delete(loserId);
      if (game && !game.over) {
        game = {
          ...game,
          winner: winnerSeat,
          winReason: WIN_REASON.FORFEIT,
          over: true,
        };
      }
      finishMatch(winnerSeat, WIN_REASON.FORFEIT);
    },
    onRematchReady() {
      // Gate auto-rematch strictly on BOTH seated players currently being in Versus mode
      // so an Endless player is never pulled back into Versus after the 10 s countdown.
      if (bothSeatedVersus()) {
        startMatch();
        broadcastState();
      } else {
        phase = ROOM_PHASE.WAITING;
        game = null;
        broadcastState();
      }
    },
  });

  function bothSeatedVersus() {
    if (!lobby.bothSeated()) return false;
    const [s0, s1] = lobby.seats;
    return getPlayerMode(s0) === GAME_MODE.VERSUS && getPlayerMode(s1) === GAME_MODE.VERSUS;
  }

  function startMatch() {
    clearRotationTimer();
    game = createVersusMatch({ seed: nextSeed() });
    phase = ROOM_PHASE.PLAYING;
    lastWinner = null;
    lastNotice = null;
    lastPieceAt[0] = 0;
    lastPieceAt[1] = 0;
    lobby.setMatchActive(true);
  }

  function finishMatch(winnerSeat, reason) {
    clearRotationTimer();

    const winnerId = lobby.seats[winnerSeat];
    const winnerMember = winnerId ? lobby.getMember(winnerId) : null;
    lastWinner = {
      seat: winnerSeat,
      playerId: winnerId,
      name: winnerMember?.name ?? `Player ${winnerSeat + 1}`,
      reason,
    };

    const res = lobby.endMatch(winnerSeat);
    phase = ROOM_PHASE.FINISHED;
    seq++;

    const effectiveRematchEndsAt = bothSeatedVersus() ? res.rematchEndsAt : null;

    broadcast({
      t: SERVER_MSG.MATCH_END,
      seq,
      winner: lastWinner,
      reason,
      nextSeats: res.nextSeats,
      rotated: res.rotated,
      rematchEndsAt: effectiveRematchEndsAt,
    });
    broadcastState();

    if (res.rotated && res.readyToStart) {
      rotationTimer = clock.setTimeout(() => {
        rotationTimer = null;
        if (phase === ROOM_PHASE.FINISHED && bothSeatedVersus()) {
          startMatch();
          broadcastState();
        } else if (phase === ROOM_PHASE.FINISHED && !bothSeatedVersus()) {
          phase = ROOM_PHASE.WAITING;
          game = null;
          broadcastState();
        }
      }, rotationDelayMs);
    }
  }

  function buildState() {
    const snap = lobby.snapshot();
    const seats = snap.seats.map((s, idx) => {
      if (!s) return null;
      return {
        ...s,
        playerMode: getPlayerMode(s.playerId),
        score: game ? game.scores[idx] : 0,
        maxChain: game ? game.maxChains[idx] : 0,
        pendingNuisance: game ? game.pendingNuisance[idx] : 0,
      };
    });

    return {
      seq,
      roomKey: key,
      instanceId,
      phase,
      seats,
      queue: snap.queue,
      spectators: snap.spectators,
      rematchVotes: snap.rematchVotes,
      rematchEndsAt: bothSeatedVersus() ? snap.rematchEndsAt : null,
      game: game
        ? {
            seed: game.seed,
            boards: game.boards,
            pairIndices: game.pairIndices,
            scores: game.scores,
            maxChains: game.maxChains,
            pendingNuisance: game.pendingNuisance,
            over: game.over,
          }
        : null,
      winner: lastWinner,
      notice: lastNotice,
    };
  }

  function broadcastState(excludeWs = null) {
    seq++;
    broadcast({ t: SERVER_MSG.STATE, ...buildState() }, excludeWs);
  }

  function handleJoin(ws, hello) {
    const name = sanitizeName(hello.name, `Player-${hello.playerId.slice(0, 4)}`);
    socketToPlayer.set(ws, hello.playerId);
    if (!playerModes.has(hello.playerId)) {
      playerModes.set(hello.playerId, GAME_MODE.VERSUS);
    }
    const joined = lobby.join(hello.playerId, name, ws);

    if (
      (phase === ROOM_PHASE.WAITING || phase === ROOM_PHASE.FINISHED) &&
      !lobby.matchActive &&
      bothSeatedVersus() &&
      !lobby.rematchEndsAt &&
      rotationTimer === null
    ) {
      startMatch();
    }

    seq++;
    const state = buildState();
    send(ws, {
      t: SERVER_MSG.WELCOME,
      you: {
        playerId: hello.playerId,
        role: joined.role,
        seat: joined.seat,
        reconnected: joined.reconnected,
        playerMode: getPlayerMode(hello.playerId),
      },
      state,
    });
    broadcast({ t: SERVER_MSG.STATE, ...state }, ws);
  }

  function handleDisconnect(ws) {
    const playerId = socketToPlayer.get(ws);
    socketToPlayer.delete(ws);
    if (!playerId) return;
    lobby.disconnect(playerId, ws);

    if (!lobby.getMember(playerId)) {
      playerModes.delete(playerId);
    }

    if (!lobby.bothSeated() && !lobby.matchActive && phase !== ROOM_PHASE.WAITING) {
      clearRotationTimer();
      phase = ROOM_PHASE.WAITING;
      game = null;
      lastWinner = null;
    }
    broadcastState();
  }

  function handleMessage(ws, raw) {
    const playerId = socketToPlayer.get(ws);
    if (!playerId) return;

    const parsed = parseClientMessage(raw);
    if (!parsed.ok) {
      send(ws, { t: SERVER_MSG.ERROR, code: parsed.error, message: 'Invalid message' });
      return;
    }

    const msg = parsed.msg;
    switch (msg.t) {
      case CLIENT_MSG.SET_MODE: {
        const prevMode = getPlayerMode(playerId);
        playerModes.set(playerId, msg.mode);
        const seat = lobby.seatOf(playerId);

        if (msg.mode === GAME_MODE.ENDLESS) {
          if (phase === ROOM_PHASE.PLAYING && game && !game.over && seat !== -1) {
            const winnerSeat = 1 - seat;
            game = {
              ...game,
              winner: winnerSeat,
              winReason: WIN_REASON.MODE_SWITCH,
              over: true,
            };
            finishMatch(winnerSeat, WIN_REASON.MODE_SWITCH);
            return;
          }
          if (prevMode !== msg.mode) {
            broadcastState();
          }
          return;
        }

        // Switching to VERSUS
        if (
          (phase === ROOM_PHASE.WAITING || phase === ROOM_PHASE.FINISHED) &&
          !lobby.matchActive &&
          bothSeatedVersus() &&
          rotationTimer === null
        ) {
          startMatch();
          broadcastState();
          return;
        }

        if (prevMode !== msg.mode) {
          broadcastState();
        }
        return;
      }

      case CLIENT_MSG.PIECE_STATE: {
        if (phase !== ROOM_PHASE.PLAYING || !game || game.over) return;
        const seat = lobby.seatOf(playerId);
        if (seat === -1) return;
        const now = clock.now();
        if (now - lastPieceAt[seat] < pieceMinIntervalMs) return;
        lastPieceAt[seat] = now;
        broadcast(
          {
            t: SERVER_MSG.PIECE_STATE,
            seat,
            playerId,
            pairIndex: msg.pairIndex,
            col: msg.col,
            row: msg.row,
            rot: msg.rot,
          },
          ws,
        );
        return;
      }

      case CLIENT_MSG.LOCK_PIECE: {
        if (phase !== ROOM_PHASE.PLAYING || !game || game.over) {
          send(ws, { t: SERVER_MSG.ERROR, code: 'NOT_PLAYING', message: 'No active Versus match' });
          return;
        }
        const seat = lobby.seatOf(playerId);
        if (seat === -1) {
          send(ws, { t: SERVER_MSG.ERROR, code: 'NOT_SEATED', message: 'Only seated players can lock pieces' });
          return;
        }

        const res = applyVersusLock(game, seat, {
          pairIndex: msg.pairIndex,
          col: msg.col,
          rot: msg.rot,
          dropBonus: msg.dropBonus,
        });
        if (!res.ok) {
          send(ws, { t: SERVER_MSG.ERROR, code: res.error, message: 'Invalid piece lock' });
          return;
        }

        game = res.match;
        seq++;

        if (res.chainCount >= 2) {
          lastNotice = {
            type: 'chain',
            seat,
            chainCount: res.chainCount,
            nuisanceSent: res.nuisanceSent,
          };
        }

        broadcast({
          t: SERVER_MSG.TURN_RESOLVED,
          seq,
          seat,
          pairIndex: res.pairIndex,
          col: msg.col,
          rot: msg.rot,
          placed: res.placed,
          steps: res.steps,
          chainCount: res.chainCount,
          scoreDelta: res.scoreDelta,
          nuisanceGenerated: res.nuisanceGenerated,
          nuisanceOffset: res.nuisanceOffset,
          nuisanceSent: res.nuisanceSent,
          nuisanceDropped: res.nuisanceDropped,
          nuisanceCols: res.nuisanceCols,
          boards: game.boards,
          pendingNuisance: game.pendingNuisance,
          scores: game.scores,
          maxChains: game.maxChains,
          pairIndices: game.pairIndices,
          toppedOut: res.toppedOut,
          winner: res.winner,
        });

        if (res.toppedOut && res.winner !== null) {
          finishMatch(res.winner, WIN_REASON.TOP_OUT);
        }
        return;
      }

      case CLIENT_MSG.RENAME: {
        const clean = sanitizeName(msg.name, '');
        if (!clean) {
          send(ws, { t: SERVER_MSG.ERROR, code: 'INVALID_NAME', message: 'Invalid display name' });
          return;
        }
        lobby.rename(playerId, clean);
        broadcastState();
        return;
      }

      case CLIENT_MSG.JOIN_QUEUE: {
        if (lobby.joinQueue(playerId)) {
          if (phase === ROOM_PHASE.WAITING && bothSeatedVersus()) {
            startMatch();
          }
          broadcastState();
        }
        return;
      }

      case CLIENT_MSG.LEAVE_QUEUE: {
        if (lobby.leaveQueue(playerId)) {
          broadcastState();
        }
        return;
      }

      case CLIENT_MSG.REMATCH: {
        playerModes.set(playerId, GAME_MODE.VERSUS);
        const res = lobby.voteRematch(playerId);
        if (!res.ok) {
          send(ws, { t: SERVER_MSG.ERROR, code: res.reason, message: 'Cannot vote for rematch now' });
          return;
        }
        if (!res.started) {
          broadcastState();
        }
        return;
      }

      default:
        send(ws, { t: SERVER_MSG.ERROR, code: 'UNHANDLED', message: 'Unhandled message type' });
    }
  }

  function socketCount() {
    return lobby.socketCount();
  }

  function activeInfo() {
    return {
      gameId: 'puyo',
      players: socketCount(),
      phase,
    };
  }

  function dispose() {
    clearRotationTimer();
    lobby.dispose();
    socketToPlayer.clear();
    playerModes.clear();
  }

  return {
    key,
    instanceId,
    handleJoin,
    handleDisconnect,
    handleMessage,
    socketCount,
    activeInfo,
    buildState,
    dispose,
    get phase() {
      return phase;
    },
    get game() {
      return game;
    },
  };
}
