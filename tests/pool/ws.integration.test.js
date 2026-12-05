import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import WebSocket from 'ws';
import { createActivities } from '../../activities/index.js';
import { createPoolGame } from '../../activities/pool/server/index.js';

function openClient(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const inbox = [];
    const waiters = [];

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      for (let i = 0; i < waiters.length; i++) {
        if (waiters[i].pred(msg)) {
          const w = waiters.splice(i, 1)[0];
          clearTimeout(w.timer);
          w.resolve(msg);
          return;
        }
      }
      inbox.push(msg);
    });

    ws.on('open', () => {
      resolve({
        ws,
        send(obj) {
          ws.send(JSON.stringify(obj));
        },
        waitFor(pred, timeoutMs = 2000) {
          const idx = inbox.findIndex(pred);
          if (idx !== -1) return Promise.resolve(inbox.splice(idx, 1)[0]);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const wi = waiters.findIndex((x) => x.resolve === res);
              if (wi !== -1) waiters.splice(wi, 1);
              rej(new Error('Timed out waiting for WS message'));
            }, timeoutMs);
            waiters.push({ pred, resolve: res, timer });
          });
        },
        close() {
          return new Promise((res) => {
            if (ws.readyState === WebSocket.CLOSED) return res();
            ws.once('close', () => res());
            ws.close();
          });
        },
      });
    });

    ws.on('error', reject);
  });
}

describe('Pool WebSocket integration', () => {
  let server;
  let port;
  let activities;
  const clients = [];

  before(async () => {
    const app = express();
    activities = createActivities({
      games: [createPoolGame({ nextSeed: () => 42, simBufferMs: 50 })],
    });
    app.use('/activities', activities.router);
    server = http.createServer(app);
    activities.attach(server);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });

  after(async () => {
    for (const c of clients) {
      await c.close().catch(() => {});
    }
    activities.close();
    await new Promise((resolve) => server.close(resolve));
  });

  it('seats two players, queues a spectator, relays aim, broadcasts authoritative shot, and isolates instances', async () => {
    const wsUrl = `ws://127.0.0.1:${port}/activities/pool/ws`;

    const p1 = await openClient(wsUrl);
    const p2 = await openClient(wsUrl);
    const p3 = await openClient(wsUrl);
    const otherRoom = await openClient(wsUrl);
    clients.push(p1, p2, p3, otherRoom);

    p1.send({ t: 'hello', instanceId: 'inst-alpha', playerId: 'p1', name: 'Alice', mode: 'discord' });
    const w1 = await p1.waitFor((m) => m.t === 'welcome');
    assert.equal(w1.you.seat, 0);
    assert.equal(w1.state.phase, 'waiting');

    p2.send({ t: 'hello', instanceId: 'inst-alpha', playerId: 'p2', name: 'Bob', mode: 'discord' });
    const w2 = await p2.waitFor((m) => m.t === 'welcome');
    assert.equal(w2.you.seat, 1);
    assert.equal(w2.state.phase, 'aiming');
    await p1.waitFor((m) => m.t === 'state' && m.phase === 'aiming');

    p3.send({ t: 'hello', instanceId: 'inst-alpha', playerId: 'p3', name: 'Cara', mode: 'discord' });
    const w3 = await p3.waitFor((m) => m.t === 'welcome');
    assert.equal(w3.you.role, 'queued');

    // Different Discord instance is completely isolated
    otherRoom.send({ t: 'hello', instanceId: 'inst-beta', playerId: 'p9', name: 'Zed', mode: 'discord' });
    const w9 = await otherRoom.waitFor((m) => m.t === 'welcome');
    assert.equal(w9.you.seat, 0);
    assert.equal(w9.state.phase, 'waiting');

    // /api/instances reports active game & player count
    const instRes = await fetch(`http://127.0.0.1:${port}/activities/api/instances/inst-alpha`);
    const instJson = await instRes.json();
    assert.equal(instJson.activeGame, 'pool');
    assert.equal(instJson.players, 3);

    // Live aim relayed to opponent and spectator
    p1.send({ t: 'aim', angle: 0.05, power: 0.7 });
    const [aim2, aim3] = await Promise.all([
      p2.waitFor((m) => m.t === 'aim'),
      p3.waitFor((m) => m.t === 'aim'),
    ]);
    assert.equal(aim2.playerId, 'p1');
    assert.equal(aim3.power, 0.7);

    // Out-of-turn shot rejected
    p2.send({ t: 'shoot', angle: 0, power: 0.5 });
    const err2 = await p2.waitFor((m) => m.t === 'error');
    assert.equal(err2.code, 'NOT_YOUR_TURN');

    // Valid shot from p1 broadcasts authoritative outcome to all 3 in inst-alpha
    p1.send({ t: 'shoot', angle: 0.01, power: 0.9 });
    const [s1, s2, s3] = await Promise.all([
      p1.waitFor((m) => m.t === 'shot'),
      p2.waitFor((m) => m.t === 'shot'),
      p3.waitFor((m) => m.t === 'shot'),
    ]);
    assert.equal(s1.seq, s2.seq);
    assert.equal(s2.seq, s3.seq);
    assert.ok(Array.isArray(s1.outcome.balls));
  });

  it('rejects upgrades to unknown WS paths with HTTP 404', async () => {
    const err = await new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/activities/unknown-game/ws`);
      ws.on('unexpected-response', (_req, res) => resolve({ statusCode: res.statusCode }));
      ws.on('error', (e) => resolve({ error: e.message }));
    });
    assert.equal(err.statusCode, 404);
  });
});
