// Lumi Arcade Hub SPA: boots discordBridge once, renders game cards from api/config,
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

async function launchGame(game) {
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

  const entryUrl = httpUrl(`../${game.entry}`, import.meta.url);
  try {
    const mod = await import(entryUrl);
    if (typeof mod.mount !== 'function') {
      throw new Error(`Game entry ${game.entry} missing mount() export`);
    }
    location.hash = `#${game.id}`;
    const handle = await mod.mount(gameStage, {
      ...activityCtx,
      onExit: showHub,
    });
    activeUnmount = typeof handle === 'function' ? handle : handle?.unmount ?? null;
  } catch (err) {
    console.error('[hub] failed to launch game:', err);
    showHub();
  }
}

function renderHub(ctx, gameList, activeInstance) {
  hubRoot.textContent = '';

  const header = el('header', 'hub-header');
  const brand = el('div', 'hub-brand');
  brand.append(el('div', 'hub-logo', 'LA'));
  const titleWrap = el('div');
  titleWrap.append(el('h1', 'hub-title', 'Lumi Arcade'));
  titleWrap.append(el('p', 'hub-subtitle', 'Pick a game to play together in voice or local tabs'));
  brand.append(titleWrap);

  const meta = el('div', 'hub-meta');
  const pill = el('span', `la-pill la-pill--${ctx.mode === 'discord' ? 'discord' : 'local'}`);
  pill.append(el('span', 'la-pill__dot'));
  pill.append(el('span', '', ctx.mode === 'discord' ? 'Discord Activity' : `Local · ${ctx.instanceId}`));

  const nameBox = el('label', 'hub-name-box');
  nameBox.append(el('span', 'hub-name-label', 'Name'));
  const nameInput = el('input', 'hub-name-input');
  nameInput.type = 'text';
  nameInput.maxLength = 20;
  nameInput.value = ctx.identity.name;
  nameInput.setAttribute('aria-label', 'Display name');
  nameInput.addEventListener('change', () => {
    const clean = setDisplayName(nameInput.value);
    nameInput.value = clean;
    ctx.identity.name = clean;
  });
  nameBox.append(nameInput);

  meta.append(pill, nameBox);
  header.append(brand, meta);

  const main = el('main', 'hub-main');
  const grid = el('div', 'hub-grid');

  for (const game of gameList) {
    const card = el('button', 'hub-card');
    card.type = 'button';
    if (game.accent) card.style.setProperty('--card-accent', game.accent);

    const top = el('div', 'hub-card__top');
    const icon = el('div', 'hub-card__icon', game.id === 'pool' ? '8' : game.title.slice(0, 2));
    const badge = el('span', 'hub-card__badge', game.players || 'Multiplayer');
    top.append(icon, badge);

    const title = el('h2', 'hub-card__title', game.title);
    const tagline = el('p', 'hub-card__tagline', game.tagline || '');

    const footer = el('div', 'hub-card__footer');
    const liveCount =
      activeInstance && activeInstance.activeGame === game.id && activeInstance.players > 0
        ? `${activeInstance.players} online in room`
        : 'Ready to play';
    footer.append(el('span', '', liveCount));
    footer.append(el('span', 'hub-card__cta', 'Play →'));

    card.append(top, title, tagline, footer);
    card.addEventListener('click', () => launchGame(game));
    grid.append(card);
  }

  main.append(grid);

  const note = el(
    'p',
    'hub-status-note',
    ctx.fallbackReason
      ? `Running in local fallback mode (${ctx.fallbackReason}).`
      : ctx.mode === 'local'
        ? 'Local dev tip: open this URL in a second browser tab to test 2-player multiplayer.'
        : 'Connected to Discord Embedded App SDK.',
  );

  hubRoot.append(header, main, note);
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
    const res = await fetch(
      httpUrl(`../api/instances/${encodeURIComponent(activityCtx.instanceId)}`, import.meta.url),
    );
    if (res.ok) activeInstance = await res.json();
  } catch {
    // non-fatal
  }

  renderHub(activityCtx, games, activeInstance);

  // Auto-open if this instance already has an active game, or if URL hash requests one.
  const hashId = location.hash.replace(/^#/, '');
  const autoId = activeInstance?.activeGame || hashId;
  if (autoId) {
    const match = games.find((g) => g.id === autoId);
    if (match) {
      await launchGame(match);
    }
  }
}

boot();
