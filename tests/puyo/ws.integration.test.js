import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import WebSocket from 'ws';
import { createActivities } from '../../activities/index.js';
import { createPuyoGame } from '../../activities/puyo/server/index.js';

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

describe('Puyo WebSocket integration', () => {
  let server;
  let port;
  let activities;
  const clients = [];

  before(async () => {
    const app = express();
    activities = createActivities({
      games: [createPuyoGame({ nextSeed: () => 2026 })],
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

  it('seats 2 players with shared seed, queues 3rd player, relays piece_state, resolves locks, handles mode switch, and isolates instances', async () => {
    const wsUrl = `ws://127.0.0.1:${port}/activities/puyo/ws`;

    const p1 = await openClient(wsUrl);
    const p2 = await openClient(wsUrl);
    const p3 = await openClient(wsUrl);
    const otherRoom = await openClient(wsUrl);
    clients.push(p1, p2, p3, otherRoom);

    p1.send({ t: 'hello', instanceId: 'puyo-alpha', playerId: 'p1', name: 'Alice', mode: 'discord' });
    const w1 = await p1.waitFor((m) => m.t === 'welcome');
    assert.equal(w1.you.seat, 0);
    assert.equal(w1.state.phase, 'waiting');

    p2.send({ t: 'hello', instanceId: 'puyo-alpha', playerId: 'p2', name: 'Bob', mode: 'discord' });
    const w2 = await p2.waitFor((m) => m.t === 'welcome');
    assert.equal(w2.you.seat, 1);
    assert.equal(w2.state.phase, 'playing');
    assert.equal(w2.state.game.seed, 2026);
    const s1Playing = await p1.waitFor((m) => m.t === 'state' && m.phase === 'playing');
    assert.equal(s1Playing.game.seed, 2026);

    p3.send({ t: 'hello', instanceId: 'puyo-alpha', playerId: 'p3', name: 'Cara', mode: 'discord' });
    const w3 = await p3.waitFor((m) => m.t === 'welcome');
    assert.equal(w3.you.role, 'queued');

    // Separate Discord instance is completely isolated
    otherRoom.send({ t: 'hello', instanceId: 'puyo-beta', playerId: 'p9', name: 'Zed', mode: 'discord' });
    const w9 = await otherRoom.waitFor((m) => m.t === 'welcome');
    assert.equal(w9.you.seat, 0);
    assert.equal(w9.state.phase, 'waiting');

    // /api/instances reports active game & player count
    const instRes = await fetch(`http://127.0.0.1:${port}/activities/api/instances/puyo-alpha`);
    const instJson = await instRes.json();
    assert.equal(instJson.activeGame, 'puyo');
    assert.equal(instJson.players, 3);

    // Live piece_state relay
    p1.send({ t: 'piece_state', pairIndex: 0, col: 3, row: 10, rot: 1 });
    const [ps2, ps3] = await Promise.all([
      p2.waitFor((m) => m.t === 'piece_state'),
      p3.waitFor((m) => m.t === 'piece_state'),
    ]);
    assert.equal(ps2.seat, 0);
    assert.equal(ps2.col, 3);
    assert.equal(ps3.rot, 1);

    // Authoritative lock_piece broadcast to all in puyo-alpha
    p1.send({ t: 'lock_piece', pairIndex: 0, col: 2, rot: 0, dropBonus: 4 });
    const [tr1, tr2, tr3] = await Promise.all([
      p1.waitFor((m) => m.t === 'turn_resolved'),
      p2.waitFor((m) => m.t === 'turn_resolved'),
      p3.waitFor((m) => m.t === 'turn_resolved'),
    ]);
    assert.equal(tr1.seq, tr2.seq);
    assert.equal(tr2.seq, tr3.seq);
    assert.equal(tr1.seat, 0);
    assert.equal(tr1.pairIndices[0], 1);
    assert.equal(tr1.pairIndices[1], 0);

    // Mode switch mid-match forfeits cleanly
    p2.send({ t: 'set_mode', mode: 'endless' });
    const end1 = await p1.waitFor((m) => m.t === 'match_end');
    assert.equal(end1.winner.playerId, 'p1');
    assert.equal(end1.reason, 'MODE_SWITCH');
  });
});
