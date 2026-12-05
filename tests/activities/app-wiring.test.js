import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('app.js Activities wiring', () => {
  const appSrc = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  const commandsSrc = fs.readFileSync(path.join(ROOT, 'commands.js'), 'utf8');

  it('mounts /activities router after /healthz and before basicAuth static catch-all', () => {
    const healthzIdx = appSrc.indexOf("app.get('/healthz'");
    const activitiesIdx = appSrc.indexOf("app.use('/activities'");
    const basicAuthStaticIdx = appSrc.indexOf("app.use('/', basicAuth");

    assert.ok(healthzIdx !== -1, 'missing /healthz route');
    assert.ok(activitiesIdx !== -1, 'missing /activities mount');
    assert.ok(basicAuthStaticIdx !== -1, 'missing basicAuth static catch-all');
    assert.ok(healthzIdx < activitiesIdx, '/activities should be mounted after /healthz');
    assert.ok(activitiesIdx < basicAuthStaticIdx, '/activities MUST be mounted before basicAuth');
  });

  it('preserves deployment contract literals and attaches WS gateway to HTTP server', () => {
    assert.ok(appSrc.includes("const HOST = process.env.HOST || '127.0.0.1';"));
    assert.ok(appSrc.includes('app.listen(PORT, HOST'));
    assert.ok(appSrc.includes('activities.attach(server)'));
  });

  it('registers /pool and /puyo in both app.js command registry and commands.js, and wires both games', () => {
    assert.ok(appSrc.includes('[poolCommand.data.name]: poolCommand'));
    assert.ok(appSrc.includes('[puyoCommand.data.name]: puyoCommand'));
    assert.ok(appSrc.includes('createPoolGame()'));
    assert.ok(appSrc.includes('createPuyoGame()'));
    assert.ok(commandsSrc.includes('poolCommand.data'));
    assert.ok(commandsSrc.includes('puyoCommand.data'));
  });
});
