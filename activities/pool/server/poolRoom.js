// Authoritative 8-Ball Pool room combining the shared lobby with the pure pool engine.
import {
  SHOT_CLOCK_MS,
  PHASE,
  WIN_REASON,
  CLIENT_MSG,
  SERVER_MSG,
  ROOM_PHASE,
  createMatch,
  validateShot,
  placeCue,
  cueVelocity,
  simulateShot,
  resolveShot,
  applyShotClockFoul,
  forfeitGame,
  remaining,
  parseClientMessage,
} from '../engine/index.js';
import { createLobby } from '../../shared/server/lobby.js';
import { sanitizeName } from '../../shared/server/validation.js';

const defaultClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
};

export function createPoolRoom({
  key = 'pool:default',
  instanceId = 'default',
  clock = defaultClock,
  graceMs = 20000,
  rematchCountdownMs = 10000,
  rotationDelayMs = 3000,
  shotClockMs = SHOT_CLOCK_MS,
  simBufferMs = 300,
  aimMinIntervalMs = 50,
  nextSeed = () => ((clock.now() ^ (Math.random() * 0x7fffffff)) >>> 0) || 1,
} = {}) {
  /** @type {Map<any, string>} */
  const socketToPlayer = new Map();

  let phase = ROOM_PHASE.WAITING;
  let game = null;
  let seq = 0;
  let shotClockTimer = null;
  let shotClockEndsAt = null;
  let simTimer = null;
  let rotationTimer = null;
  let lastAimAt = 0;
  let lastWinner = null;
  let lastNotice = null;
  let nextBreaker = 0;

  function clearShotClock() {
    shotClockEndsAt = null;
    if (shotClockTimer !== null) {
      clock.clearTimeout(shotClockTimer);
      shotClockTimer = null;
    }
  }

  function clearSimTimer() {
    if (simTimer !== null) {
      clock.clearTimeout(simTimer);
      simTimer = null;
    }
  }

  function clearRotationTimer() {
    if (rotationTimer !== null) {
      clock.clearTimeout(rotationTimer);
      rotationTimer = null;
    }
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
    onForfeit(winnerSeat) {
      clearShotClock();
      clearSimTimer();
      clearRotationTimer();
      if (game && game.phase !== PHASE.FINISHED) {
        game = forfeitGame(game, winnerSeat, WIN_REASON.FORFEIT);
      }
      finishMatch(winnerSeat, WIN_REASON.FORFEIT);
    },
    onRematchReady() {
      if (lobby.bothSeated()) {
        startMatch(nextBreaker);
        broadcastState();
      }
    },
  });

  function startShotClock() {
    clearShotClock();
    if (phase !== ROOM_PHASE.AIMING || !game) return;
    shotClockEndsAt = clock.now() + shotClockMs;
    shotClockTimer = clock.setTimeout(() => {
      shotClockTimer = null;
      shotClockEndsAt = null;
      if (phase !== ROOM_PHASE.AIMING || !game) return;
      const { game: nextGame, outcome } = applyShotClockFoul(game);
      game = nextGame;
      lastNotice = { type: 'foul', fouls: outcome.fouls, seat: outcome.seat };
      startShotClock();
      broadcastState();
    }, shotClockMs);
  }

  function startMatch(firstBreaker = 0) {
    clearShotClock();
    clearSimTimer();
    clearRotationTimer();
    game = createMatch({ seed: nextSeed(), firstBreaker });
    phase = ROOM_PHASE.AIMING;
    lastWinner = null;
    lastNotice = null;
    lastAimAt = 0;
    lobby.setMatchActive(true);
    startShotClock();
  }

  function finishMatch(winnerSeat, reason) {
    clearShotClock();
    clearSimTimer();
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
    nextBreaker = winnerSeat;
    seq++;

    broadcast({
      t: SERVER_MSG.MATCH_END,
      seq,
      winner: lastWinner,
      reason,
      nextSeats: res.nextSeats,
      rotated: res.rotated,
      rematchEndsAt: res.rematchEndsAt,
    });
    broadcastState();

    if (res.rotated && res.readyToStart) {
      rotationTimer = clock.setTimeout(() => {
        rotationTimer = null;
        if (phase === ROOM_PHASE.FINISHED && lobby.bothSeated()) {
          startMatch(winnerSeat);
          broadcastState();
        }
      }, rotationDelayMs);
    }
  }

  function buildState() {
    const snap = lobby.snapshot();
    const seats = snap.seats.map((s, idx) => {
      if (!s) return null;
      const group = game ? game.groups[idx] : null;
      return {
        ...s,
        group,
        remaining: game && group ? remaining(game.balls, group) : 7,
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
      rematchEndsAt: snap.rematchEndsAt,
      game: game
        ? {
            balls: game.balls,
            turn: game.turn,
            phase: game.phase,
            open: game.phase === PHASE.OPEN || game.phase === PHASE.BREAK,
            ballInHand: game.ballInHand,
            shotClockEndsAt,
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
    const joined = lobby.join(hello.playerId, name, ws);

    if ((phase === ROOM_PHASE.WAITING || phase === ROOM_PHASE.FINISHED) && !lobby.matchActive && lobby.bothSeated() && !lobby.rematchEndsAt && rotationTimer === null) {
      startMatch(0);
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
      case CLIENT_MSG.AIM: {
        if (phase !== ROOM_PHASE.AIMING || !game) return;
        const seat = lobby.seatOf(playerId);
        if (seat !== game.turn) return;
        const now = clock.now();
        if (now - lastAimAt < aimMinIntervalMs) return;
        lastAimAt = now;
        const relay = { t: SERVER_MSG.AIM, playerId, angle: msg.angle, power: msg.power };
        if (msg.cuePos && game.ballInHand) relay.cuePos = msg.cuePos;
        broadcast(relay, ws);
        return;
      }

      case CLIENT_MSG.SHOOT: {
        if (phase !== ROOM_PHASE.AIMING || !game) {
          send(ws, { t: SERVER_MSG.ERROR, code: 'NOT_AIMING', message: 'Cannot shoot right now' });
          return;
        }
        const seat = lobby.seatOf(playerId);
        const check = validateShot(game, seat, msg);
        if (!check.ok) {
          send(ws, { t: SERVER_MSG.ERROR, code: check.code, message: check.message });
          return;
        }

        clearShotClock();
        lastNotice = null;

        const startBalls = check.cuePos
          ? placeCue(game.balls, check.cuePos)
          : game.balls.map((b) => ({ ...b }));
        const cue = cueVelocity(msg.angle, msg.power);
        const sim = simulateShot(startBalls, cue);
        const { game: nextGame, outcome } = resolveShot(game, sim);

        game = nextGame;
        phase = ROOM_PHASE.SIMULATING;
        seq++;

        if (outcome.fouls.length > 0) {
          lastNotice = { type: 'foul', fouls: outcome.fouls, seat };
        } else if (outcome.assigned) {
          lastNotice = { type: 'assigned', ...outcome.assigned };
        } else if (outcome.respotted) {
          lastNotice = { type: 'respotted', seat };
        }

        broadcast({
          t: SERVER_MSG.SHOT,
          seq,
          shooter: { seat, playerId },
          start: { balls: startBalls },
          cue,
          outcome: {
            balls: nextGame.balls,
            events: sim.events,
            fouls: outcome.fouls,
            pocketed: outcome.pocketed,
            respotted: outcome.respotted,
            assigned: outcome.assigned,
            turnContinues: outcome.turnContinues,
            nextTurn: outcome.nextTurn,
            ballInHand: outcome.ballInHand,
            groups: outcome.groups,
            phase: outcome.phase,
            winner: outcome.winner,
            reason: outcome.reason,
          },
          durationMs: sim.durationMs,
        });

        simTimer = clock.setTimeout(() => {
          simTimer = null;
          if (!game) return;
          if (game.phase === PHASE.FINISHED && game.winner !== null) {
            finishMatch(game.winner, game.winReason);
          } else {
            phase = ROOM_PHASE.AIMING;
            startShotClock();
            broadcastState();
          }
        }, sim.durationMs + simBufferMs);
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
          if (phase === ROOM_PHASE.WAITING && lobby.bothSeated()) {
            startMatch(0);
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
      gameId: 'pool',
      players: socketCount(),
      phase,
    };
  }

  function dispose() {
    clearShotClock();
    clearSimTimer();
    clearRotationTimer();
    lobby.dispose();
    socketToPlayer.clear();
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
