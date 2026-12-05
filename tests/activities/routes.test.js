import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { createActivities } from '../../activities/index.js';
import { createPoolGame } from '../../activities/pool/server/index.js';
import { createPuyoGame } from '../../activities/puyo/server/index.js';
import { detectMode } from '../../activities/shared/client/discordBridge.js';

describe('discordBridge.detectMode', () => {
  it('returns discord mode when both frame_id and instance_id are present', () => {
    const res = detectMode('?frame_id=abc123&instance_id=inst_42&platform=desktop&guild_id=g1&channel_id=c1');
    assert.equal(res.mode, 'discord');
    assert.equal(res.instanceId, 'inst_42');
    assert.equal(res.platform, 'desktop');
    assert.equal(res.guildId, 'g1');
    assert.equal(res.channelId, 'c1');
  });

  it('returns local mode when frame_id or instance_id is missing and sanitizes room param', () => {
    const def = detectMode('');
    assert.equal(def.mode, 'local');
    assert.equal(def.instanceId, 'local-dev');
    assert.equal(def.platform, 'web');

    const withRoom = detectMode('?room=my_table-2');
    assert.equal(withRoom.mode, 'local');
    assert.equal(withRoom.instanceId, 'my_table-2');

    const badRoom = detectMode('?room=../../etc/passwd');
    assert.equal(badRoom.mode, 'local');
    assert.equal(badRoom.instanceId, 'local-dev');

    const onlyFrame = detectMode('?frame_id=only');
    assert.equal(onlyFrame.mode, 'local');
  });
});

describe('activities HTTP routes & static allow-list', () => {
  let server;
  let baseUrl;
  let activities;

  before(async () => {
    const app = express();
    activities = createActivities({
      games: [createPoolGame(), createPuyoGame()],
      clientId: '123456789012345678',
    });

    // Mirror app.js ordering: /healthz and /activities BEFORE basicAuth
    app.get('/healthz', (_req, res) => res.json({ status: 'ok' }));
    app.use('/activities', activities.router);
    app.use('/', (_req, res) => {
      res.setHeader('WWW-Authenticate', 'Basic realm="Dashboard"');
      res.status(401).send('Auth required');
    });

    server = http.createServer(app);
    activities.attach(server);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    activities.close();
    await new Promise((resolve) => server.close(resolve));
  });

  it('serves hub and pool index pages without basicAuth', async () => {
    const hubRes = await fetch(`${baseUrl}/activities/`);
    assert.equal(hubRes.status, 200);
    assert.match(hubRes.headers.get('content-type'), /text\/html/);
    const hubHtml = await hubRes.text();
    assert.match(hubHtml, /Lumi Arcade/);
    assert.match(hubHtml, /\.\/hub\/main\.js/);

    const poolRes = await fetch(`${baseUrl}/activities/pool/`);
    assert.equal(poolRes.status, 200);
    assert.match(poolRes.headers.get('content-type'), /text\/html/);
    const poolHtml = await poolRes.text();
    assert.match(poolHtml, /8-Ball Pool/);
    assert.match(poolHtml, /\.\/client\/main\.js/);

    const puyoRes = await fetch(`${baseUrl}/activities/puyo/`);
    assert.equal(puyoRes.status, 200);
    assert.match(puyoRes.headers.get('content-type'), /text\/html/);
    const puyoHtml = await puyoRes.text();
    assert.match(puyoHtml, /Puyo Puyo/);
    assert.match(puyoHtml, /\.\/client\/main\.js/);

    // Dashboard root is still protected by basicAuth
    const dashRes = await fetch(`${baseUrl}/`);
    assert.equal(dashRes.status, 401);
  });

  it('redirects slashless /activities and /activities/pool preserving query string', async () => {
    const r1 = await fetch(`${baseUrl}/activities?room=dev&foo=1`, { redirect: 'manual' });
    assert.equal(r1.status, 302);
    assert.equal(r1.headers.get('location'), '/activities/?room=dev&foo=1');

    const r2 = await fetch(`${baseUrl}/activities/pool?room=dev`, { redirect: 'manual' });
    assert.equal(r2.status, 302);
    assert.equal(r2.headers.get('location'), '/activities/pool/?room=dev');

    const r3 = await fetch(`${baseUrl}/activities/puyo?room=dev&m=1`, { redirect: 'manual' });
    assert.equal(r3.status, 302);
    assert.equal(r3.headers.get('location'), '/activities/puyo/?room=dev&m=1');
  });

  it('serves public /api/config and /api/instances/:id', async () => {
    const cfgRes = await fetch(`${baseUrl}/activities/api/config`);
    assert.equal(cfgRes.status, 200);
    const cfg = await cfgRes.json();
    assert.equal(cfg.clientId, '123456789012345678');
    assert.equal(cfg.games.length, 2);
    assert.deepEqual(
      cfg.games.map((g) => g.id),
      ['pool', 'puyo'],
    );

    const instRes = await fetch(`${baseUrl}/activities/api/instances/dev-room`);
    assert.equal(instRes.status, 200);
    const inst = await instRes.json();
    assert.deepEqual(inst, { instanceId: 'dev-room', activeGame: null, players: 0 });

    const badInst = await fetch(`${baseUrl}/activities/api/instances/bad%20room!`);
    assert.equal(badInst.status, 400);
  });

  it('serves allow-listed client, engine, and vendored Discord SDK modules with javascript content-type', async () => {
    const urls = [
      '/activities/hub/main.js',
      '/activities/shared/client/discordBridge.js',
      '/activities/pool/client/game.js',
      '/activities/pool/engine/physics.js',
      '/activities/puyo/client/game.js',
      '/activities/puyo/engine/board.js',
      '/activities/vendor/discord-sdk/index.mjs',
      '/activities/vendor/discord-sdk/Discord.mjs',
    ];
    for (const u of urls) {
      const res = await fetch(`${baseUrl}${u}`);
      assert.equal(res.status, 200, `expected 200 for ${u}, got ${res.status}`);
      assert.match(res.headers.get('content-type') || '', /javascript/, `expected JS MIME for ${u}`);
      assert.equal(res.headers.get('cache-control'), 'no-cache');
    }
  });

  it('never serves server directories, index.js, or registry.js', async () => {
    const forbidden = [
      '/activities/index.js',
      '/activities/registry.js',
      '/activities/shared/server/wsGateway.js',
      '/activities/shared/server/lobby.js',
      '/activities/pool/server/poolRoom.js',
      '/activities/pool/server/index.js',
      '/activities/puyo/server/puyoRoom.js',
      '/activities/puyo/server/index.js',
    ];
    for (const u of forbidden) {
      const res = await fetch(`${baseUrl}${u}`);
      assert.equal(res.status, 404, `expected 404 for ${u}, got ${res.status}`);
    }
  });
});
