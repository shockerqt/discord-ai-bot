// Game-agnostic 2-seat lobby with FIFO spectator queue, winner-stays rotation,
// rematch voting + auto-countdown, and disconnect grace / forfeit.

const defaultClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
};

export function createLobby({
  graceMs = 20000,
  rematchCountdownMs = 10000,
  clock = defaultClock,
  onChange = () => {},
  onForfeit = () => {},
  onRematchReady = () => {},
} = {}) {
  /** @type {Map<string, { playerId: string, name: string, sockets: Set<any>, connected: boolean, graceTimer: any }>} */
  const members = new Map();
  /** @type {[string|null, string|null]} */
  const seats = [null, null];
  /** @type {string[]} */
  const queue = [];

  let matchActive = false;
  const rematchVotes = new Set();
  let rematchTimer = null;
  let rematchEndsAt = null;

  function clearRematch() {
    rematchVotes.clear();
    rematchEndsAt = null;
    if (rematchTimer !== null) {
      clock.clearTimeout(rematchTimer);
      rematchTimer = null;
    }
  }

  function clearGrace(member) {
    if (member && member.graceTimer !== null) {
      clock.clearTimeout(member.graceTimer);
      member.graceTimer = null;
    }
  }

  function seatOf(playerId) {
    if (seats[0] === playerId) return 0;
    if (seats[1] === playerId) return 1;
    return -1;
  }

  function getRole(playerId) {
    if (seatOf(playerId) !== -1) return 'player';
    if (queue.includes(playerId)) return 'queued';
    return 'spectator';
  }

  function removeFromQueue(playerId) {
    const idx = queue.indexOf(playerId);
    if (idx !== -1) {
      queue.splice(idx, 1);
      return true;
    }
    return false;
  }

  function popNextQueued() {
    while (queue.length > 0) {
      const nextId = queue.shift();
      const m = members.get(nextId);
      if (m && m.connected && seatOf(nextId) === -1) {
        return nextId;
      }
    }
    return null;
  }

  function fillOpenSeatsFromQueue() {
    let filled = false;
    for (let s = 0; s < 2; s++) {
      if (seats[s] === null) {
        const nextId = popNextQueued();
        if (nextId !== null) {
          seats[s] = nextId;
          filled = true;
        }
      }
    }
    return filled;
  }

  function join(playerId, name, socket) {
    let member = members.get(playerId);
    let reconnected = false;

    if (member) {
      if (name) member.name = name;
      if (socket) member.sockets.add(socket);
      if (!member.connected) {
        member.connected = true;
        clearGrace(member);
        reconnected = true;
      }
    } else {
      member = {
        playerId,
        name: name || 'Player',
        sockets: new Set(socket ? [socket] : []),
        connected: true,
        graceTimer: null,
      };
      members.set(playerId, member);

      if (seats[0] === null) {
        seats[0] = playerId;
      } else if (seats[1] === null) {
        seats[1] = playerId;
      } else {
        queue.push(playerId);
      }
    }

    const seat = seatOf(playerId);
    const role = getRole(playerId);
    onChange();
    return { role, seat: seat === -1 ? null : seat, reconnected };
  }

  function disconnect(playerId, socket) {
    const member = members.get(playerId);
    if (!member) return;
    if (socket) member.sockets.delete(socket);
    if (member.sockets.size > 0) return;

    member.connected = false;
    const seat = seatOf(playerId);

    if (seat === -1) {
      removeFromQueue(playerId);
      members.delete(playerId);
      onChange();
      return;
    }

    // Seated player gets a reconnect grace period before vacating / forfeiting.
    clearGrace(member);
    member.graceTimer = clock.setTimeout(() => {
      member.graceTimer = null;
      if (member.connected) return;
      const currentSeat = seatOf(playerId);
      if (currentSeat === -1) {
        members.delete(playerId);
        return;
      }

      if (matchActive) {
        const opponentSeat = 1 - currentSeat;
        const opponentId = seats[opponentSeat];
        // Remove disconnected player before calling onForfeit / rotation.
        seats[currentSeat] = null;
        members.delete(playerId);
        if (opponentId !== null) {
          onForfeit(opponentSeat, currentSeat, playerId);
        } else {
          matchActive = false;
          fillOpenSeatsFromQueue();
          onChange();
        }
      } else {
        clearRematch();
        seats[currentSeat] = null;
        members.delete(playerId);
        fillOpenSeatsFromQueue();
        onChange();
      }
    }, graceMs);

    onChange();
  }

  function rename(playerId, name) {
    const member = members.get(playerId);
    if (!member || !name) return false;
    member.name = name;
    onChange();
    return true;
  }

  function joinQueue(playerId) {
    const member = members.get(playerId);
    if (!member || !member.connected) return false;
    if (seatOf(playerId) !== -1) return false;
    if (queue.includes(playerId)) return false;

    if (!matchActive && seats[0] === null) {
      seats[0] = playerId;
    } else if (!matchActive && seats[1] === null) {
      seats[1] = playerId;
    } else {
      queue.push(playerId);
    }
    onChange();
    return true;
  }

  function leaveQueue(playerId) {
    const removed = removeFromQueue(playerId);
    if (removed) onChange();
    return removed;
  }

  function setMatchActive(active) {
    matchActive = !!active;
    if (matchActive) clearRematch();
  }

  function bothSeated() {
    return seats[0] !== null && seats[1] !== null;
  }

  /**
   * Finishes the match with `winnerSeat` (0 or 1).
   * Winner stays: if the queue is non-empty, loser rotates to the back of the queue
   * and the queue head takes the loser's seat. Otherwise both stay and a rematch
   * vote/countdown starts.
   */
  function endMatch(winnerSeat) {
    matchActive = false;
    clearRematch();

    const loserSeat = 1 - winnerSeat;
    const loserId = seats[loserSeat];
    const loserMember = loserId ? members.get(loserId) : null;

    // Clean out any disconnected non-graced loser first.
    if (loserId && (!loserMember || !loserMember.connected)) {
      clearGrace(loserMember);
      seats[loserSeat] = null;
      if (loserMember) members.delete(loserId);
    }

    const nextChallenger = popNextQueued();
    if (nextChallenger !== null) {
      if (seats[loserSeat] !== null) {
        queue.push(seats[loserSeat]);
      }
      seats[loserSeat] = nextChallenger;
      return {
        rotated: true,
        nextSeats: [seats[0], seats[1]],
        readyToStart: seats[0] !== null && seats[1] !== null,
        rematchEndsAt: null,
      };
    }

    // No queue: fill any vacated seat if possible, otherwise keep both and start rematch timer.
    fillOpenSeatsFromQueue();
    if (seats[0] !== null && seats[1] !== null) {
      rematchEndsAt = clock.now() + rematchCountdownMs;
      rematchTimer = clock.setTimeout(() => {
        rematchTimer = null;
        rematchEndsAt = null;
        rematchVotes.clear();
        if (!matchActive && seats[0] !== null && seats[1] !== null) {
          onRematchReady();
        }
      }, rematchCountdownMs);
    }
    return {
      rotated: false,
      nextSeats: [seats[0], seats[1]],
      readyToStart: false,
      rematchEndsAt,
    };
  }

  function voteRematch(playerId) {
    if (matchActive) return { ok: false, reason: 'MATCH_ACTIVE' };
    if (seatOf(playerId) === -1) return { ok: false, reason: 'NOT_SEATED' };
    if (!bothSeated()) return { ok: false, reason: 'NEED_OPPONENT' };

    rematchVotes.add(playerId);
    const allVoted = rematchVotes.has(seats[0]) && rematchVotes.has(seats[1]);
    if (allVoted) {
      clearRematch();
      onRematchReady();
      return { ok: true, started: true, votes: 2 };
    }
    onChange();
    return { ok: true, started: false, votes: rematchVotes.size };
  }

  function snapshot() {
    const seatViews = seats.map((pid) => {
      if (!pid) return null;
      const m = members.get(pid);
      if (!m) return null;
      return { playerId: m.playerId, name: m.name, connected: m.connected };
    });

    const queueViews = queue
      .map((pid) => members.get(pid))
      .filter((m) => m && m.connected)
      .map((m) => ({ playerId: m.playerId, name: m.name }));

    const seatedSet = new Set(seats.filter(Boolean));
    const queuedSet = new Set(queue);
    let spectators = 0;
    for (const m of members.values()) {
      if (m.connected && !seatedSet.has(m.playerId) && !queuedSet.has(m.playerId)) {
        spectators++;
      }
    }

    return {
      seats: seatViews,
      queue: queueViews,
      spectators,
      rematchVotes: Array.from(rematchVotes),
      rematchEndsAt,
    };
  }

  function socketCount() {
    let total = 0;
    for (const m of members.values()) total += m.sockets.size;
    return total;
  }

  function allSockets() {
    const out = [];
    for (const m of members.values()) {
      for (const s of m.sockets) out.push(s);
    }
    return out;
  }

  function getMember(playerId) {
    return members.get(playerId) ?? null;
  }

  function dispose() {
    clearRematch();
    for (const m of members.values()) clearGrace(m);
    members.clear();
    seats[0] = null;
    seats[1] = null;
    queue.length = 0;
  }

  return {
    join,
    disconnect,
    rename,
    joinQueue,
    leaveQueue,
    setMatchActive,
    bothSeated,
    endMatch,
    voteRematch,
    seatOf,
    getRole,
    getMember,
    snapshot,
    socketCount,
    allSockets,
    dispose,
    get seats() {
      return [seats[0], seats[1]];
    },
    get queue() {
      return queue.slice();
    },
    get matchActive() {
      return matchActive;
    },
    get rematchEndsAt() {
      return rematchEndsAt;
    },
  };
}
