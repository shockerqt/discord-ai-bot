// Activities router + WebSocket gateway composition.
// Mounts at /activities before basicAuth and exposes only allow-listed static client/engine/SDK paths.
import express from 'express';
import path from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { GAME_REGISTRY } from './registry.js';
import { createRoomRegistry } from './shared/server/roomRegistry.js';
import { createWsGateway } from './shared/server/wsGateway.js';
import { sanitizeRoomId } from './shared/server/validation.js';

const ACTIVITIES_DIR = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const LAUNCH_WAIT_MS = 2200;
const LAUNCH_INTENT_TTL_MS = 30000;

function resolveDiscordSdkDir() {
  const entry = require.resolve('@discord/embedded-app-sdk');
  return path.dirname(entry);
}

export function createActivities({
  games = [],
  registry = GAME_REGISTRY,
  clientId,
  gatewayOptions = {},
  registryOptions = {},
  launchIntentTtlMs = LAUNCH_INTENT_TTL_MS,
} = {}) {
  const roomRegistry = createRoomRegistry(registryOptions);
  const gateway = createWsGateway({
    games,
    registry: roomRegistry,
    ...gatewayOptions,
  });

  const router = express.Router();
  const gameIds = new Set(registry.map(({ id }) => id));
  const launchIntents = new Map();
  const pendingLaunches = new Set();

  function activeRoom(instanceId) {
    const matches = roomRegistry.findByInstance(instanceId);
    matches.sort((a, b) => b.players - a.players);
    return matches[0] ?? null;
  }

  function clearLaunchIntent(instanceId) {
    const intent = launchIntents.get(instanceId);
    if (intent) {
      clearTimeout(intent.expiry);
      launchIntents.delete(instanceId);
    }
  }

  function trackLaunch(gameId, requestInstanceId) {
    if (!gameIds.has(gameId)) return;
    // Register the pending launch before starting the Discord request. The iframe can load
    // before the callback response gives us its ID, so lookup waits on this bounded snapshot.
    const launch = Promise.race([
      Promise.resolve().then(requestInstanceId),
      delay(LAUNCH_WAIT_MS, null, { ref: false }),
    ]).then((value) => {
      const instanceId = sanitizeRoomId(value);
      if (!pendingLaunches.has(launch) || !instanceId || launchIntents.has(instanceId) || activeRoom(instanceId)) {
        return;
      }
      const expiry = setTimeout(() => clearLaunchIntent(instanceId), launchIntentTtlMs);
      expiry.unref();
      launchIntents.set(instanceId, { gameId, expiry });
    }).finally(() => pendingLaunches.delete(launch));
    pendingLaunches.add(launch);
    return launch;
  }

  const staticOptions = {
    index: false,
    redirect: false,
    dotfiles: 'ignore',
    fallthrough: true,
    setHeaders(res) {
      res.setHeader('Cache-Control', 'no-cache');
    },
  };

  // Hub root: redirect slashless direct URL (/activities -> /activities/) preserving query.
  router.get('/', (req, res) => {
    const [origPath, qs] = (req.originalUrl || '/').split('?');
    if (!origPath.endsWith('/')) {
      return res.redirect(302, `${origPath}/${qs ? `?${qs}` : ''}`);
    }
    res.setHeader('Cache-Control', 'no-cache');
    return res.sendFile(path.join(ACTIVITIES_DIR, 'hub', 'index.html'));
  });

  // Standalone Pool root: redirect slashless direct URL (/activities/pool -> /activities/pool/) preserving query.
  router.get('/pool', (req, res) => {
    const [origPath, qs] = (req.originalUrl || '/pool').split('?');
    if (!origPath.endsWith('/')) {
      return res.redirect(302, `${origPath}/${qs ? `?${qs}` : ''}`);
    }
    res.setHeader('Cache-Control', 'no-cache');
    return res.sendFile(path.join(ACTIVITIES_DIR, 'pool', 'index.html'));
  });

  // Public non-secret config for the browser client.
  router.get('/api/config', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const resolvedClientId = clientId !== undefined ? clientId : (process.env.APP_ID ?? null);
    res.json({
      clientId: resolvedClientId,
      games: registry,
    });
  });

  // Active rooms take precedence over a Discord shortcut's temporary launch intent.
  router.get('/api/instances/:instanceId', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const instanceId = sanitizeRoomId(req.params.instanceId);
    if (!instanceId) {
      return res.status(400).json({ error: 'INVALID_INSTANCE_ID' });
    }
    const resolveLaunch = req.query.launch === '1';
    let active = activeRoom(instanceId);
    if (resolveLaunch && !active && !launchIntents.has(instanceId) && pendingLaunches.size) {
      await Promise.allSettled(pendingLaunches);
      active = activeRoom(instanceId);
    }
    if (active) clearLaunchIntent(instanceId);
    const requestedGame = resolveLaunch && !active ? launchIntents.get(instanceId)?.gameId : undefined;
    return res.json({
      instanceId,
      activeGame: active ? active.gameId : null,
      players: active ? active.players : 0,
      requestedGame,
    });
  });

  // Strictly allow-listed static subtrees (never serve */server/** or registry.js).
  router.use('/hub', express.static(path.join(ACTIVITIES_DIR, 'hub'), staticOptions));
  router.use('/shared/client', express.static(path.join(ACTIVITIES_DIR, 'shared', 'client'), staticOptions));
  router.use('/pool/client', express.static(path.join(ACTIVITIES_DIR, 'pool', 'client'), staticOptions));
  router.use('/pool/engine', express.static(path.join(ACTIVITIES_DIR, 'pool', 'engine'), staticOptions));

  const sdkDir = resolveDiscordSdkDir();
  router.use('/vendor/discord-sdk', express.static(sdkDir, staticOptions));

  // Terminate unmatched paths under /activities with 404 so they never fall through to basicAuth.
  router.use((_req, res) => {
    res.status(404).json({ error: 'NOT_FOUND' });
  });

  return {
    router,
    registry,
    roomRegistry,
    trackLaunch,
    attach(httpServer) {
      return gateway.attach(httpServer);
    },
    close() {
      pendingLaunches.clear();
      for (const instanceId of launchIntents.keys()) clearLaunchIntent(instanceId);
      gateway.close();
      roomRegistry.disposeAll();
    },
  };
}
