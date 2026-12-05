// Pool DOM HUD overlay: scoreboard, groups, pocketed trays, SVG shot-clock ring,
// queue/spectators, toasts, winner banner, rematch button, and editable name.
// Security invariant: uses textContent only (never innerHTML with dynamic/user data).
import { SHOT_CLOCK_MS, FOUL, WIN_REASON } from '../engine/index.js';
import { BALL_COLORS } from './sprites.js';

const CLOCK_RADIUS = 19;
const CLOCK_CIRC = 2 * Math.PI * CLOCK_RADIUS;

const FOUL_LABELS = {
  [FOUL.SCRATCH]: 'Scratch! Ball in hand',
  [FOUL.NO_CONTACT]: 'Foul: No ball hit — ball in hand',
  [FOUL.WRONG_FIRST_CONTACT]: 'Foul: Wrong ball hit first — ball in hand',
  [FOUL.NO_RAIL]: 'Foul: No ball hit a rail — ball in hand',
  [FOUL.SHOT_CLOCK]: 'Shot clock expired! Ball in hand',
  [FOUL.ILLEGAL_BREAK]: 'Illegal break — ball in hand',
};

const WIN_LABELS = {
  [WIN_REASON.EIGHT_POCKETED]: 'Pocketed the 8-Ball cleanly!',
  [WIN_REASON.EIGHT_EARLY]: 'Opponent pocketed the 8-Ball early.',
  [WIN_REASON.EIGHT_WITH_FOUL]: 'Opponent fouled on the 8-Ball.',
  [WIN_REASON.FORFEIT]: 'Opponent disconnected.',
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function buildPlayerCard(side) {
  const card = el('div', `pool-player pool-player--${side}`);
  const info = el('div', 'pool-player__info');
  const nameRow = el('div', 'pool-player__name-row');
  const dot = el('span', 'pool-player__dot');
  const name = el('span', 'pool-player__name', 'Waiting…');
  nameRow.append(dot, name);
  const group = el('span', 'pool-player__group', 'Open Seat');
  info.append(nameRow, group);
  const tray = el('div', 'pool-tray');
  card.append(info, tray);
  return { card, name, group, tray };
}

function buildClock() {
  const wrap = el('div', 'pool-clock');
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 48 48');

  const track = document.createElementNS(ns, 'circle');
  track.setAttribute('class', 'pool-clock__track');
  track.setAttribute('cx', '24');
  track.setAttribute('cy', '24');
  track.setAttribute('r', String(CLOCK_RADIUS));

  const arc = document.createElementNS(ns, 'circle');
  arc.setAttribute('class', 'pool-clock__arc');
  arc.setAttribute('cx', '24');
  arc.setAttribute('cy', '24');
  arc.setAttribute('r', String(CLOCK_RADIUS));
  arc.setAttribute('stroke-dasharray', String(CLOCK_CIRC));
  arc.setAttribute('stroke-dashoffset', '0');

  svg.append(track, arc);
  const text = el('span', 'pool-clock__text', '60');
  wrap.append(svg, text);
  return { wrap, arc, text };
}

export function createHud({
  rootEl,
  mode = 'local',
  initialName = 'Player',
  onExit = null,
  onRename = () => {},
  onToggleQueue = () => {},
  onRematch = () => {},
  onPowerInput = () => {},
  onShootClick = () => {},
} = {}) {
  const app = el('div', 'pool-app');

  // Top bar
  const topbar = el('header', 'pool-topbar');
  let backBtn = null;
  if (typeof onExit === 'function') {
    backBtn = el('button', 'la-btn la-btn--ghost pool-back-btn', '← Hub');
    backBtn.type = 'button';
    backBtn.addEventListener('click', onExit);
  } else {
    backBtn = el('div');
  }

  const p0 = buildPlayerCard('left');
  const clock = buildClock();
  const p1 = buildPlayerCard('right');

  const connWrap = el('div', 'pool-conn-wrap');
  const connPill = el('span', `la-pill la-pill--${mode === 'discord' ? 'discord' : 'local'}`);
  connPill.append(el('span', 'la-pill__dot'));
  const connLabel = el('span', '', mode === 'discord' ? 'Discord' : 'Local');
  connPill.append(connLabel);
  connWrap.append(connPill);

  topbar.append(backBtn, p0.card, clock.wrap, p1.card, connWrap);

  // Stage + canvas + power dock
  const stage = el('div', 'pool-stage');
  const canvas = el('canvas', 'pool-canvas');
  stage.append(canvas);

  const powerDock = el('div', 'pool-power-dock');
  powerDock.hidden = true;
  const powerSlider = document.createElement('input');
  powerSlider.type = 'range';
  powerSlider.min = '0';
  powerSlider.max = '100';
  powerSlider.value = '55';
  powerSlider.className = 'pool-power-slider';
  powerSlider.setAttribute('aria-label', 'Shot power');
  const powerPct = el('span', 'pool-power-pct', '55%');
  const shootBtn = el('button', 'la-btn la-btn--primary pool-shoot-btn', 'Shoot');
  shootBtn.type = 'button';

  powerSlider.addEventListener('input', () => {
    const val = Number(powerSlider.value);
    powerPct.textContent = `${val}%`;
    onPowerInput(val / 100);
  });
  shootBtn.addEventListener('click', () => {
    onShootClick(Number(powerSlider.value) / 100);
  });
  powerDock.append(powerPct, powerSlider, shootBtn);
  stage.append(powerDock);

  // Toast stack
  const toastStack = el('div', 'la-toast-stack');
  stage.append(toastStack);

  // Winner banner
  const banner = el('div', 'pool-banner');
  banner.hidden = true;
  const bannerCard = el('div', 'pool-banner__card');
  const bannerTitle = el('h2', 'pool-banner__title', '');
  const bannerSub = el('p', 'pool-banner__sub', '');
  const bannerActions = el('div', 'pool-banner__actions');
  const rematchBtn = el('button', 'la-btn la-btn--primary', 'Rematch');
  rematchBtn.type = 'button';
  rematchBtn.addEventListener('click', onRematch);
  bannerActions.append(rematchBtn);
  bannerCard.append(bannerTitle, bannerSub, bannerActions);
  banner.append(bannerCard);
  stage.append(banner);

  // Bottom bar
  const bottombar = el('footer', 'pool-bottombar');
  const prompt = el('div', 'pool-prompt', 'Connecting to table…');

  const controls = el('div', 'pool-controls');
  const queueChip = el('span', 'pool-queue-chip', 'Queue: 0');
  const queueBtn = el('button', 'la-btn la-btn--ghost', 'Join Queue');
  queueBtn.type = 'button';
  queueBtn.hidden = true;
  queueBtn.addEventListener('click', onToggleQueue);

  const nameInput = el('input', 'pool-name-input');
  nameInput.type = 'text';
  nameInput.maxLength = 20;
  nameInput.value = initialName;
  nameInput.setAttribute('aria-label', 'Display name');
  nameInput.addEventListener('change', () => {
    onRename(nameInput.value);
  });

  controls.append(queueChip, queueBtn, nameInput);
  bottombar.append(prompt, controls);

  app.append(topbar, stage, bottombar);
  rootEl.textContent = '';
  rootEl.append(app);

  function renderTray(trayEl, group, balls) {
    trayEl.textContent = '';
    if (!group || !balls) return;
    const ids = group === 'solid' ? [1, 2, 3, 4, 5, 6, 7] : [9, 10, 11, 12, 13, 14, 15];
    const pocketedSet = new Set(balls.filter((b) => b.pocketed).map((b) => b.id));
    for (const id of ids) {
      const dot = el(
        'span',
        `pool-tray__ball${group === 'stripe' ? ' pool-tray__ball--stripe' : ''}${pocketedSet.has(id) ? ' pool-tray__ball--pocketed' : ''}`,
      );
      dot.style.background = BALL_COLORS[id];
      dot.style.setProperty('--ball-color', BALL_COLORS[id]);
      dot.title = `Ball ${id}`;
      trayEl.append(dot);
    }
  }

  function updateSeat(view, seatData, isTurn, balls, myPlayerId) {
    if (!seatData) {
      view.name.textContent = 'Open Seat';
      view.group.textContent = 'Waiting for player…';
      view.tray.textContent = '';
      view.card.classList.remove('pool-player--active', 'pool-player--disconnected');
      return;
    }
    const isMe = seatData.playerId === myPlayerId;
    view.name.textContent = isMe ? `${seatData.name} (You)` : seatData.name;
    view.group.textContent = seatData.group
      ? `${seatData.group === 'solid' ? 'Solids (1–7)' : 'Stripes (9–15)'} · ${seatData.remaining} left`
      : 'Open Table';
    view.card.classList.toggle('pool-player--active', !!isTurn);
    view.card.classList.toggle('pool-player--disconnected', !seatData.connected);
    renderTray(view.tray, seatData.group, balls);
  }

  function toast(message, kind = 'info') {
    const item = el('div', `la-toast la-toast--${kind}`, message);
    toastStack.append(item);
    setTimeout(() => {
      item.remove();
    }, 3400);
  }

  function setStatus(status) {
    connPill.className = 'la-pill';
    if (status === 'connected') {
      connPill.classList.add(mode === 'discord' ? 'la-pill--discord' : 'la-pill--local');
      connLabel.textContent = mode === 'discord' ? 'Discord' : 'Local';
    } else if (status === 'reconnecting' || status === 'connecting') {
      connPill.classList.add('la-pill--reconnecting');
      connLabel.textContent = 'Reconnecting…';
    } else {
      connPill.classList.add('la-pill--error');
      connLabel.textContent = 'Disconnected';
    }
  }

  function updateClock(shotClockEndsAt, isAiming) {
    if (!isAiming || !shotClockEndsAt) {
      clock.text.textContent = '—';
      clock.arc.setAttribute('stroke-dashoffset', String(CLOCK_CIRC));
      clock.wrap.classList.remove('pool-clock--warn', 'pool-clock--danger');
      return;
    }
    const leftMs = Math.max(0, shotClockEndsAt - Date.now());
    const frac = Math.min(1, leftMs / SHOT_CLOCK_MS);
    const secs = Math.ceil(leftMs / 1000);
    clock.text.textContent = String(secs);
    clock.arc.setAttribute('stroke-dashoffset', String(CLOCK_CIRC * (1 - frac)));
    clock.wrap.classList.toggle('pool-clock--warn', secs <= 15 && secs > 7);
    clock.wrap.classList.toggle('pool-clock--danger', secs <= 7);
  }

  function update(state, myPlayerId) {
    if (!state) return;
    const balls = state.game?.balls ?? null;
    const isAiming = state.phase === 'aiming';
    const turn = state.game?.turn ?? null;

    updateSeat(p0, state.seats[0], isAiming && turn === 0, balls, myPlayerId);
    updateSeat(p1, state.seats[1], isAiming && turn === 1, balls, myPlayerId);

    const mySeat = state.seats.findIndex((s) => s && s.playerId === myPlayerId);
    const inQueue = state.queue.some((q) => q.playerId === myPlayerId);
    const isMyTurn = mySeat !== -1 && isAiming && turn === mySeat;

    // Power dock visible on your turn (works smoothly on both touch and mouse!)
    powerDock.hidden = !isMyTurn;

    // Prompt text
    prompt.classList.toggle('pool-prompt--turn', isMyTurn);
    if (state.phase === 'waiting') {
      prompt.textContent = 'Waiting for a second player to join the table…';
    } else if (state.phase === 'finished') {
      prompt.textContent = state.winner ? `${state.winner.name} won the rack!` : 'Match finished';
    } else if (state.phase === 'simulating') {
      prompt.textContent = 'Shot in motion…';
    } else if (isMyTurn) {
      if (state.game?.ballInHand === 'kitchen') {
        prompt.textContent = 'Your turn · Drag cue ball in the kitchen, then pull back to shoot';
      } else if (state.game?.ballInHand === 'anywhere') {
        prompt.textContent = 'Your turn · Ball in hand — drag cue ball anywhere, then shoot';
      } else if (state.game?.phase === 'break') {
        prompt.textContent = 'Your turn to break! Aim & pull back (or use power bar)';
      } else {
        prompt.textContent = 'Your turn · Pull back to shoot (Esc cancels)';
      }
    } else if (mySeat !== -1) {
      const opp = state.seats[1 - mySeat];
      prompt.textContent = `${opp?.name || 'Opponent'} is aiming…`;
    } else {
      const activePlayer = turn !== null ? state.seats[turn] : null;
      prompt.textContent = inQueue
        ? `Queued (#${state.queue.findIndex((q) => q.playerId === myPlayerId) + 1}) · Watching ${activePlayer?.name || 'match'}`
        : `Spectating · ${activePlayer?.name || 'Table'}`;
    }

    // Queue chip & toggle button
    const qNames = state.queue.map((q) => q.name).slice(0, 3).join(', ');
    queueChip.textContent =
      state.queue.length > 0
        ? `Queue (${state.queue.length}): ${qNames}${state.queue.length > 3 ? '…' : ''}`
        : state.spectators > 0
          ? `Spectators: ${state.spectators}`
          : 'Queue: empty';

    if (mySeat === -1) {
      queueBtn.hidden = false;
      queueBtn.textContent = inQueue ? 'Leave Queue' : 'Join Queue';
    } else {
      queueBtn.hidden = true;
    }

    // Winner banner
    if (state.phase === 'finished' && state.winner) {
      banner.hidden = false;
      bannerTitle.textContent =
        state.winner.playerId === myPlayerId ? 'You Win!' : `${state.winner.name} Wins!`;
      bannerSub.textContent = WIN_LABELS[state.winner.reason] || 'Match complete.';
      if (mySeat !== -1 && state.seats[0] && state.seats[1]) {
        rematchBtn.hidden = false;
        const voted = state.rematchVotes?.includes(myPlayerId);
        const votes = state.rematchVotes?.length || 0;
        const secsLeft = state.rematchEndsAt
          ? Math.max(0, Math.ceil((state.rematchEndsAt - Date.now()) / 1000))
          : null;
        if (state.queue.length > 0) {
          rematchBtn.hidden = true;
          bannerSub.textContent = `${bannerSub.textContent} Rotating next challenger in…`;
        } else {
          rematchBtn.disabled = !!voted;
          rematchBtn.textContent = voted
            ? `Rematch Ready (${votes}/2)${secsLeft !== null ? ` · ${secsLeft}s` : ''}`
            : `Rematch (${votes}/2)${secsLeft !== null ? ` · ${secsLeft}s` : ''}`;
        }
      } else {
        rematchBtn.hidden = true;
      }
    } else {
      banner.hidden = true;
    }
  }

  function showNotice(notice) {
    if (!notice) return;
    if (notice.type === 'foul' && Array.isArray(notice.fouls) && notice.fouls.length > 0) {
      const label = FOUL_LABELS[notice.fouls[0]] || `Foul: ${notice.fouls[0]}`;
      toast(label, 'foul');
    } else if (notice.type === 'assigned') {
      toast(`Groups assigned: ${notice.group === 'solid' ? 'Solids (1–7)' : 'Stripes (9–15)'}`, 'info');
    } else if (notice.type === 'respotted') {
      toast('8-Ball pocketed on break — re-spotted!', 'info');
    }
  }

  function setDisplayNameValue(name) {
    if (document.activeElement !== nameInput) {
      nameInput.value = name;
    }
  }

  return {
    canvas,
    update,
    updateClock,
    setStatus,
    toast,
    showNotice,
    setDisplayNameValue,
  };
}
