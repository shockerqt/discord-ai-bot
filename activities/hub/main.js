// Lumi Arcade Hub SPA: boots discordBridge once, renders the game catalog from api/config,
// auto-opens an active game for this Discord instance, and mounts games in place.
import { initDiscordBridge } from '../shared/client/discordBridge.js';
import { setDisplayName } from '../shared/client/identity.js';
import { httpUrl } from '../shared/client/urls.js';

const hubRoot = document.getElementById('hub-root');
const gameStage = document.getElementById('game-stage');

let activeUnmount = null;
let activityCtx = null;
let games = [];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function showHub() {
  if (activeUnmount) {
    try {
      activeUnmount();
    } catch (err) {
      console.error('[hub] unmount failed:', err);
    }
    activeUnmount = null;
  }
  gameStage.textContent = '';
  gameStage.hidden = true;
  hubRoot.hidden = false;
  if (location.hash) {
    history.replaceState(null, '', location.pathname + location.search);
  }
}

async function launchGame(game, trigger) {
  if (!game) return;
  if (activeUnmount) {
    try {
      activeUnmount();
    } catch {
      // ignore
    }
    activeUnmount = null;
  }

  hubRoot.hidden = true;
  gameStage.hidden = false;
  gameStage.textContent = '';

  const returnToHub = () => {
    showHub();
    trigger?.focus();
  };

  const entryUrl = httpUrl(`../${game.entry}`, import.meta.url);
  try {
    const mod = await import(entryUrl);
    if (typeof mod.mount !== 'function') {
      throw new Error(`Game entry ${game.entry} missing mount() export`);
    }
    location.hash = `#${game.id}`;
    const handle = await mod.mount(gameStage, {
      ...activityCtx,
      onExit: returnToHub,
    });
    activeUnmount = typeof handle === 'function' ? handle : handle?.unmount ?? null;
  } catch (err) {
    console.error('[hub] failed to launch game:', err);
    returnToHub();
  }
}

function gameCover(game) {
  const cover = el('span', 'hub-cover');
  cover.setAttribute('aria-hidden', 'true');

  if (game.id === 'pool') {
    cover.classList.add('hub-cover--pool');
    cover.append(
      el('span', 'hub-pool__cue'),
      el('span', 'hub-pool__ball'),
      el('span', 'hub-pool__eight', '8'),
    );
  } else {
    if (game.accent) cover.style.setProperty('--cover-accent', game.accent);
    cover.append(el('span', 'hub-cover__letter', Array.from(game.title)[0]));
  }

  return cover;
}

function renderHub(ctx, gameList, activeInstance) {
  hubRoot.textContent = '';

  const header = el('header', 'hub-header');
  const brand = el('div', 'hub-brand', 'Lumi ');
  brand.append(el('span', '', 'Arcade'));

  const nameBox = el('label', 'hub-name-box');
  nameBox.append(el('span', '', 'Display name'));
  const nameInput = el('input', 'hub-name-input');
  nameInput.type = 'text';
  nameInput.maxLength = 20;
  nameInput.value = ctx.identity.name;
  nameInput.addEventListener('change', () => {
    const clean = setDisplayName(nameInput.value);
    nameInput.value = clean;
    ctx.identity.name = clean;
  });
  nameBox.append(nameInput);

  header.append(brand, nameBox);

  const main = el('main', 'hub-main');
  main.append(el('h1', 'hub-title', 'Choose a game'));

  if (ctx.mode === 'local') {
    const roomLabel = ctx.fallbackReason ? 'Discord unavailable · Local room' : 'Local room';
    main.append(el('p', 'hub-room', `${roomLabel} · ${ctx.instanceId}`));
  }

  const grid = el('div', 'hub-grid');
  for (const [index, game] of gameList.entries()) {
    const card = el('button', 'hub-card');
    card.type = 'button';
    card.setAttribute('aria-label', `Play ${game.title}`);

    const tagline = el('span', 'hub-card__tagline', game.tagline || '');
    tagline.id = `hub-game-tagline-${index}`;

    const status = activeInstance?.activeGame === game.id && activeInstance.players > 0
      ? `${activeInstance.players} in room`
      : game.players;
    const players = el('span', 'hub-card__players', status || '');
    players.id = `hub-game-players-${index}`;
    card.setAttribute('aria-describedby', `${tagline.id} ${players.id}`);

    const footer = el('span', 'hub-card__footer');
    footer.append(players, el('span', 'hub-card__play', 'Play →'));

    const body = el('span', 'hub-card__body');
    body.append(el('span', 'hub-card__title', game.title), tagline, footer);

    card.append(gameCover(game), body);
    card.addEventListener('click', () => launchGame(game, card));
    grid.append(card);
  }

  main.append(gameList.length ? grid : el('p', 'hub-empty', 'No games available right now.'));
  hubRoot.append(header, main);
}

async function boot() {
  activityCtx = await initDiscordBridge();

  let config = { games: [] };
  try {
    const res = await fetch(httpUrl('../api/config', import.meta.url));
    if (res.ok) config = await res.json();
  } catch (err) {
    console.error('[hub] failed to fetch config:', err);
  }
  games = Array.isArray(config.games) ? config.games : [];

  let activeInstance = null;
  try {
    const instancePath = `../api/instances/${encodeURIComponent(activityCtx.instanceId)}`;
    const launchQuery = activityCtx.mode === 'discord' ? '?launch=1' : '';
    const res = await fetch(httpUrl(instancePath + launchQuery, import.meta.url));
    if (res.ok) activeInstance = await res.json();
  } catch {
    // non-fatal
  }

  renderHub(activityCtx, games, activeInstance);

  // Keep the existing room or deep link ahead of a fresh Discord shortcut.
  const hashId = location.hash.replace(/^#/, '');
  const requestedGame = activityCtx.mode === 'discord' ? activeInstance?.requestedGame : null;
  const autoId = activeInstance?.activeGame || hashId || requestedGame;
  if (autoId) {
    const match = games.find((g) => g.id === autoId);
    if (match) {
      await launchGame(match);
    }
  }
}

boot();
