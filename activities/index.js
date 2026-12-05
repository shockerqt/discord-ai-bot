// Activities router + WebSocket gateway composition.
// Mounts at /activities before basicAuth and exposes only allow-listed static client/engine/SDK paths.
import express from 'express';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { GAME_REGISTRY } from './registry.js';
import { createRoomRegistry } from './shared/server/roomRegistry.js';
import { createWsGateway } from './shared/server/wsGateway.js';
import { sanitizeRoomId } from './shared/server/validation.js';

const ACTIVITIES_DIR = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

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
} = {}) {
  const roomRegistry = createRoomRegistry(registryOptions);
  const gateway = createWsGateway({
    games,
    registry: roomRegistry,
    ...gatewayOptions,
  });

  const router = express.Router();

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

  // Standalone Puyo root: redirect slashless direct URL (/activities/puyo -> /activities/puyo/) preserving query.
  router.get('/puyo', (req, res) => {
    const [origPath, qs] = (req.originalUrl || '/puyo').split('?');
    if (!origPath.endsWith('/')) {
      return res.redirect(302, `${origPath}/${qs ? `?${qs}` : ''}`);
    }
    res.setHeader('Cache-Control', 'no-cache');
    return res.sendFile(path.join(ACTIVITIES_DIR, 'puyo', 'index.html'));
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

  // Active game discovery for an instance so participants auto-open the running game.
  router.get('/api/instances/:instanceId', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const instanceId = sanitizeRoomId(req.params.instanceId);
    if (!instanceId) {
      return res.status(400).json({ error: 'INVALID_INSTANCE_ID' });
    }
    const matches = roomRegistry.findByInstance(instanceId);
    matches.sort((a, b) => b.players - a.players);
    const active = matches[0] ?? null;
    return res.json({
      instanceId,
      activeGame: active ? active.gameId : null,
      players: active ? active.players : 0,
    });
  });

  // Strictly allow-listed static subtrees (never serve */server/** or registry.js).
  router.use('/hub', express.static(path.join(ACTIVITIES_DIR, 'hub'), staticOptions));
  router.use('/shared/client', express.static(path.join(ACTIVITIES_DIR, 'shared', 'client'), staticOptions));
  router.use('/pool/client', express.static(path.join(ACTIVITIES_DIR, 'pool', 'client'), staticOptions));
  router.use('/pool/engine', express.static(path.join(ACTIVITIES_DIR, 'pool', 'engine'), staticOptions));
  router.use('/puyo/client', express.static(path.join(ACTIVITIES_DIR, 'puyo', 'client'), staticOptions));
  router.use('/puyo/engine', express.static(path.join(ACTIVITIES_DIR, 'puyo', 'engine'), staticOptions));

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
    attach(httpServer) {
      return gateway.attach(httpServer);
    },
    close() {
      gateway.close();
      roomRegistry.disposeAll();
    },
  };
}
