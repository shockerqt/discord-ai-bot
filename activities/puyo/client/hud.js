// Puyo Puyo DOM HUD overlay: Endless/Versus switcher, Endless stats + pause/restart,
// Versus seat cards/queue/rematch banner, touch arcade controls, toasts, and display name.
// Security invariant: uses textContent only (zero innerHTML).
import { GAME_MODE, WIN_REASON } from '../engine/index.js';

const WIN_LABELS = {
  [WIN_REASON.TOP_OUT]: 'Opponent topped out!',
  [WIN_REASON.FORFEIT]: 'Opponent disconnected.',
  [WIN_REASON.MODE_SWITCH]: 'Opponent switched to Endless.',
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function buildStatChip(labelText, initialValue) {
  const chip = el('div', 'puyo-stat');
  const label = el('span', 'puyo-stat__label', labelText);
  const value = el('span', 'puyo-stat__value', initialValue);
  chip.append(label, value);
  return { chip, value };
}

function buildSeatCard(side) {
  const card = el('div', `puyo-seat puyo-seat--${side}`);
  const row = el('div', 'puyo-seat__row');
  const dot = el('span', 'puyo-seat__dot');
  const name = el('span', 'puyo-seat__name', 'Open Seat');
  row.append(dot, name);
  const meta = el('span', 'puyo-seat__meta', 'Waiting…');
  card.append(row, meta);
  return { card, name, meta };
}

function bindHoldButton(btn, onChange) {
  btn.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    btn.setPointerCapture?.(ev.pointerId);
    onChange(true);
  });
  const release = (ev) => {
    ev.preventDefault();
    onChange(false);
  };
  btn.addEventListener('pointerup', release);
  btn.addEventListener('pointercancel', release);
  btn.addEventListener('lostpointercapture', () => onChange(false));
}

export function createHud({
  rootEl,
  mode = 'local',
  initialName = 'Player',
  onExit = null,
  onSelectMode = () => {},
  onShowModes = () => {},
  onPauseToggle = () => {},
  onRestartEndless = () => {},
  onRename = () => {},
  onToggleQueue = () => {},
  onRematch = () => {},
  onTouchAction = () => {},
} = {}) {
  const app = el('div', 'puyo-app');
  const menu = el('section', 'puyo-mode-menu');
  menu.setAttribute('aria-labelledby', 'puyo-mode-title');
  const menuInner = el('div', 'puyo-mode-menu__inner');
  if (typeof onExit === 'function') {
    const exit = el('button', 'puyo-mode-menu__exit', 'Lumi Arcade');
    exit.type = 'button';
    exit.addEventListener('click', onExit);
    menuInner.append(exit);
  }

  const menuTitle = el('h1', 'puyo-mode-menu__title', 'Puyo');
  menuTitle.id = 'puyo-mode-title';
  const menuChoices = el('div', 'puyo-mode-menu__choices');
  function addChoice(gameMode, title, description, colors) {
    const button = el('button', 'puyo-mode-choice');
    button.type = 'button';
    const icons = el('span', 'puyo-mode-choice__icons');
    icons.setAttribute('aria-hidden', 'true');
    for (const color of colors) icons.append(el('span', `puyo-mode-choice__icon puyo-mode-choice__icon--${color}`));
    const copy = el('span', 'puyo-mode-choice__copy');
    copy.append(el('strong', '', title), el('span', '', description));
    button.append(icons, copy);
    button.addEventListener('click', () => onSelectMode(gameMode));
    menuChoices.append(button);
    return button;
  }
  const soloChoice = addChoice(GAME_MODE.ENDLESS, 'Solo', 'Endless · beat your high score', ['green']);
  addChoice(GAME_MODE.VERSUS, 'Multiplayer', 'Versus · play a 1v1 match', ['blue', 'red']);
  menuInner.append(menuTitle, el('p', 'puyo-mode-menu__intro', 'Choose how to play.'), menuChoices);
  menu.append(menuInner);

  // Top bar
  const topbar = el('header', 'puyo-topbar');

  const leftCluster = el('div', 'puyo-topbar__left');
  if (typeof onExit === 'function') {
    const backBtn = el('button', 'la-btn la-btn--ghost puyo-back-btn', '← Hub');
    backBtn.type = 'button';
    backBtn.addEventListener('click', onExit);
    leftCluster.append(backBtn);
  }

  const modesButton = el('button', 'la-btn la-btn--ghost puyo-back-btn', 'Modes');
  modesButton.type = 'button';
  modesButton.addEventListener('click', onShowModes);
  leftCluster.append(modesButton);

  // Center area: Endless stats bar OR Versus seat cards
  const centerWrap = el('div', 'puyo-topbar__center');

  const endlessBar = el('div', 'puyo-endless-bar');
  const statScore = buildStatChip('SCORE', '0');
  const statLevel = buildStatChip('LV', '1');
  const statChain = buildStatChip('MAX CHAIN', '0');
  const statClears = buildStatChip('CLEARS', '0');
  const statBest = buildStatChip('BEST', '0');

  const pauseBtn = el('button', 'la-btn la-btn--ghost puyo-icon-btn', 'Pause');
  pauseBtn.type = 'button';
  pauseBtn.addEventListener('click', onPauseToggle);

  const restartBtn = el('button', 'la-btn la-btn--ghost puyo-icon-btn', 'Restart');
  restartBtn.type = 'button';
  restartBtn.addEventListener('click', onRestartEndless);

  endlessBar.append(
    statScore.chip,
    statLevel.chip,
    statChain.chip,
    statClears.chip,
    statBest.chip,
    pauseBtn,
    restartBtn,
  );

  const versusBar = el('div', 'puyo-versus-bar');
  versusBar.hidden = true;
  const seat0Card = buildSeatCard('left');
  const vsBadge = el('span', 'puyo-vs-badge', 'VS');
  const seat1Card = buildSeatCard('right');
  versusBar.append(seat0Card.card, vsBadge, seat1Card.card);

  centerWrap.append(endlessBar, versusBar);

  // Right connection pill
  const rightCluster = el('div', 'puyo-topbar__right');
  const connPill = el('span', `la-pill la-pill--${mode === 'discord' ? 'discord' : 'local'}`);
  connPill.append(el('span', 'la-pill__dot'));
  const connLabel = el('span', '', mode === 'discord' ? 'Discord' : 'Local');
  connPill.append(connLabel);
  rightCluster.append(connPill);

  topbar.append(leftCluster, centerWrap, rightCluster);

  // Main Canvas stage
  const stage = el('div', 'puyo-stage');
  const canvas = el('canvas', 'puyo-canvas');
  canvas.tabIndex = -1;
  canvas.setAttribute('aria-label', 'Puyo board');
  stage.append(canvas);

  // Toast stack
  const toastStack = el('div', 'la-toast-stack');
  stage.append(toastStack);

  // Modal overlay banner (Pause / Endless Game Over / Versus Result / Versus Waiting)
  const banner = el('div', 'puyo-banner');
  banner.hidden = true;
  const bannerCard = el('div', 'puyo-banner__card');
  const bannerTitle = el('h2', 'puyo-banner__title', '');
  const bannerSub = el('p', 'puyo-banner__sub', '');
  const bannerActions = el('div', 'puyo-banner__actions');
  const primaryActionBtn = el('button', 'la-btn la-btn--primary', 'Play Again');
  primaryActionBtn.type = 'button';
  const secondaryActionBtn = el('button', 'la-btn la-btn--ghost', 'Play Endless');
  secondaryActionBtn.type = 'button';
  bannerActions.append(primaryActionBtn, secondaryActionBtn);
  bannerCard.append(bannerTitle, bannerSub, bannerActions);
  banner.append(bannerCard);
  stage.append(banner);

  let primaryHandler = null;
  let secondaryHandler = null;
  primaryActionBtn.addEventListener('click', () => primaryHandler?.());
  secondaryActionBtn.addEventListener('click', () => secondaryHandler?.());

  // Touch / arcade button pad
  const touchPad = el('div', 'puyo-touchpad');
  const padMove = el('div', 'puyo-touchpad__group');
  const btnLeft = el('button', 'puyo-pad-btn', '◀');
  btnLeft.type = 'button';
  btnLeft.setAttribute('aria-label', 'Move left');
  const btnDown = el('button', 'puyo-pad-btn', '▼');
  btnDown.type = 'button';
  btnDown.setAttribute('aria-label', 'Soft drop');
  const btnRight = el('button', 'puyo-pad-btn', '▶');
  btnRight.type = 'button';
  btnRight.setAttribute('aria-label', 'Move right');
  padMove.append(btnLeft, btnDown, btnRight);

  const padAct = el('div', 'puyo-touchpad__group');
  const btnDrop = el('button', 'puyo-pad-btn puyo-pad-btn--accent', '⤓');
  btnDrop.type = 'button';
  btnDrop.setAttribute('aria-label', 'Hard drop');
  const btnCCW = el('button', 'puyo-pad-btn', '↺');
  btnCCW.type = 'button';
  btnCCW.setAttribute('aria-label', 'Rotate counter-clockwise');
  const btnCW = el('button', 'puyo-pad-btn', '↻');
  btnCW.type = 'button';
  btnCW.setAttribute('aria-label', 'Rotate clockwise');
  padAct.append(btnDrop, btnCCW, btnCW);

  bindHoldButton(btnLeft, (down) => onTouchAction('left', down));
  bindHoldButton(btnRight, (down) => onTouchAction('right', down));
  bindHoldButton(btnDown, (down) => onTouchAction('down', down));
  btnDrop.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    onTouchAction('hardDrop', true);
  });
  btnCCW.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    onTouchAction('ccw', true);
  });
  btnCW.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    onTouchAction('cw', true);
  });

  touchPad.append(padMove, padAct);

  // Bottom bar
  const bottombar = el('footer', 'puyo-bottombar');
  const prompt = el(
    'div',
    'puyo-prompt',
    '←/→ Move · Z/X Rotate · ↓ Soft Drop · Space Hard Drop · P Pause',
  );

  const controls = el('div', 'puyo-controls');
  const queueChip = el('span', 'puyo-queue-chip', 'Solo Endless');
  const queueBtn = el('button', 'la-btn la-btn--ghost', 'Join Queue');
  queueBtn.type = 'button';
  queueBtn.hidden = true;
  queueBtn.addEventListener('click', onToggleQueue);

  const nameInput = el('input', 'puyo-name-input');
  nameInput.type = 'text';
  nameInput.maxLength = 20;
  nameInput.value = initialName;
  nameInput.setAttribute('aria-label', 'Display name');
  nameInput.addEventListener('change', () => onRename(nameInput.value));

  controls.append(queueChip, queueBtn, nameInput);
  bottombar.append(prompt, controls);

  app.append(topbar, stage, touchPad, bottombar);
  rootEl.textContent = '';
  rootEl.append(menu, app);
  app.hidden = true;

  function toast(message, kind = 'info') {
    const item = el('div', `la-toast la-toast--${kind}`, message);
    toastStack.append(item);
    setTimeout(() => {
      item.remove();
    }, 3200);
  }

  function setStatus(status) {
    connPill.className = 'la-pill';
    if (status === 'solo') {
      connLabel.textContent = 'Solo';
    } else if (status === 'connected') {
      connPill.classList.add(mode === 'discord' ? 'la-pill--discord' : 'la-pill--local');
      connLabel.textContent = mode === 'discord' ? 'Discord' : 'Local';
    } else if (status === 'reconnecting' || status === 'connecting') {
      connPill.classList.add('la-pill--reconnecting');
      connLabel.textContent = 'Connecting…';
    } else {
      connPill.classList.add('la-pill--error');
      connLabel.textContent = 'Offline';
    }
  }

  function updateSeatView(view, seatData, myPlayerId, score, maxChain, pendingNuisance) {
    if (!seatData) {
      view.name.textContent = 'Open Seat';
      view.meta.textContent = 'Waiting for opponent…';
      view.card.classList.remove('puyo-seat--me', 'puyo-seat--disconnected');
      return;
    }
    const isMe = seatData.playerId === myPlayerId;
    view.name.textContent = isMe ? `${seatData.name} (You)` : seatData.name;
    const modeNote = seatData.playerMode === GAME_MODE.ENDLESS ? ' · In Endless' : '';
    const ojamaNote = pendingNuisance > 0 ? ` · ⚠ ${pendingNuisance}` : '';
    view.meta.textContent = `${score.toLocaleString()} pts · ${maxChain}x max${ojamaNote}${modeNote}`;
    view.card.classList.toggle('puyo-seat--me', isMe);
    view.card.classList.toggle('puyo-seat--disconnected', !seatData.connected);
  }

  function setBanner({ visible, title = '', sub = '', primary = null, secondary = null }) {
    banner.hidden = !visible;
    if (!visible) return;
    bannerTitle.textContent = title;
    bannerSub.textContent = sub;
    if (primary) {
      primaryActionBtn.hidden = false;
      primaryActionBtn.disabled = !!primary.disabled;
      primaryActionBtn.textContent = primary.label;
      primaryHandler = primary.onClick;
    } else {
      primaryActionBtn.hidden = true;
      primaryHandler = null;
    }
    if (secondary) {
      secondaryActionBtn.hidden = false;
      secondaryActionBtn.disabled = !!secondary.disabled;
      secondaryActionBtn.textContent = secondary.label;
      secondaryHandler = secondary.onClick;
    } else {
      secondaryActionBtn.hidden = true;
      secondaryHandler = null;
    }
  }

  function update({
    viewMode,
    endless,
    bestScore,
    paused,
    roomState,
    myPlayerId,
  }) {
    if (viewMode === null) return;
    const isEndless = viewMode === GAME_MODE.ENDLESS;

    endlessBar.hidden = !isEndless;
    versusBar.hidden = isEndless;

    if (isEndless) {
      statScore.value.textContent = endless.score.toLocaleString();
      statLevel.value.textContent = String(endless.level);
      statChain.value.textContent = `${endless.maxChain}x`;
      statClears.value.textContent = String(endless.clears);
      statBest.value.textContent = Math.max(bestScore, endless.score).toLocaleString();
      pauseBtn.textContent = paused ? 'Resume' : 'Pause';

      prompt.textContent =
        '←/→ Move · Z/X Rotate · ↓ Soft Drop · Space Hard Drop · P Pause · R Restart';
      queueChip.textContent = 'Endless Solo';
      queueBtn.hidden = true;

      if (endless.over) {
        setBanner({
          visible: true,
          title: 'Topped Out!',
          sub: `Score: ${endless.score.toLocaleString()} · Best: ${Math.max(bestScore, endless.score).toLocaleString()} · Max Chain: ${endless.maxChain}x`,
          primary: { label: 'Play Again (R)', onClick: onRestartEndless },
        });
      } else if (paused) {
        setBanner({
          visible: true,
          title: 'Paused',
          sub: `Level ${endless.level} · Score ${endless.score.toLocaleString()}`,
          primary: { label: 'Resume (P)', onClick: onPauseToggle },
          secondary: { label: 'Restart (R)', onClick: onRestartEndless },
        });
      } else {
        setBanner({ visible: false });
      }
      return;
    }

    // Versus HUD
    const seats = roomState?.seats || [null, null];
    const scores = roomState?.game?.scores || [seats[0]?.score || 0, seats[1]?.score || 0];
    const maxChains = roomState?.game?.maxChains || [seats[0]?.maxChain || 0, seats[1]?.maxChain || 0];
    const pending = roomState?.game?.pendingNuisance || [0, 0];

    const mySeat = seats.findIndex((s) => s && s.playerId === myPlayerId);
    const leftIdx = mySeat === 1 ? 1 : 0;
    const rightIdx = 1 - leftIdx;

    updateSeatView(seat0Card, seats[leftIdx], myPlayerId, scores[leftIdx], maxChains[leftIdx], pending[leftIdx]);
    updateSeatView(seat1Card, seats[rightIdx], myPlayerId, scores[rightIdx], maxChains[rightIdx], pending[rightIdx]);

    const queue = roomState?.queue || [];
    const inQueue = queue.some((q) => q.playerId === myPlayerId);
    const qNames = queue.map((q) => q.name).slice(0, 3).join(', ');
    queueChip.textContent =
      queue.length > 0
        ? `Queue (${queue.length}): ${qNames}${queue.length > 3 ? '…' : ''}`
        : (roomState?.spectators || 0) > 0
          ? `Spectators: ${roomState.spectators}`
          : 'Queue: empty';

    if (mySeat === -1 && roomState) {
      queueBtn.hidden = false;
      queueBtn.textContent = inQueue ? 'Leave Queue' : 'Join Queue';
    } else {
      queueBtn.hidden = true;
    }

    const phase = roomState?.phase || 'waiting';
    if (phase === 'playing') {
      prompt.textContent =
        mySeat !== -1
          ? 'Versus 1v1 · Chain 4+ to offset & send nuisance puyos!'
          : inQueue
            ? `Queued (#${queue.findIndex((q) => q.playerId === myPlayerId) + 1}) · Watching live match`
            : 'Spectating live Versus match';
      setBanner({ visible: false });
    } else if (phase === 'finished' && roomState?.winner) {
      const iWon = roomState.winner.playerId === myPlayerId;
      const reasonText = WIN_LABELS[roomState.winner.reason] || 'Match complete.';
      prompt.textContent = `${roomState.winner.name} won the round!`;

      let primary = null;
      if (mySeat !== -1 && seats[0] && seats[1]) {
        const oppSeat = seats[1 - mySeat];
        if (queue.length > 0) {
          primary = null;
        } else if (oppSeat?.playerMode === GAME_MODE.ENDLESS) {
          primary = null;
        } else {
          const voted = roomState.rematchVotes?.includes(myPlayerId);
          const votes = roomState.rematchVotes?.length || 0;
          const secsLeft = roomState.rematchEndsAt
            ? Math.max(0, Math.ceil((roomState.rematchEndsAt - Date.now()) / 1000))
            : null;
          primary = {
            label: voted
              ? `Rematch Ready (${votes}/2)${secsLeft !== null ? ` · ${secsLeft}s` : ''}`
              : `Rematch (${votes}/2)${secsLeft !== null ? ` · ${secsLeft}s` : ''}`,
            disabled: !!voted,
            onClick: onRematch,
          };
        }
      }

      const subExtra =
        queue.length > 0 ? ' Rotating next challenger in…' : '';
      setBanner({
        visible: true,
        title: iWon ? 'You Win!' : `${roomState.winner.name} Wins!`,
        sub: `${reasonText}${subExtra}`,
        primary,
        secondary: { label: 'Play Endless', onClick: () => onSelectMode(GAME_MODE.ENDLESS) },
      });
    } else {
      const oppSeat = mySeat !== -1 ? seats[1 - mySeat] : null;
      const waitingSub = oppSeat && oppSeat.playerMode === GAME_MODE.ENDLESS
        ? `${oppSeat.name} is currently playing Endless.`
        : 'Share this room or invite a friend in Discord voice to battle 1v1.';
      prompt.textContent = 'Waiting for a Versus opponent…';
      setBanner({
        visible: true,
        title: 'Waiting for Opponent',
        sub: waitingSub,
        primary: { label: 'Play Endless Solo', onClick: () => onSelectMode(GAME_MODE.ENDLESS) },
        secondary: null,
      });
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
    setStatus,
    toast,
    setDisplayNameValue,
    showModes(focus = true) {
      menu.hidden = false;
      app.hidden = true;
      if (focus) soloChoice.focus();
    },
    showGame() {
      menu.hidden = true;
      app.hidden = false;
      canvas.focus();
    },
  };
}
