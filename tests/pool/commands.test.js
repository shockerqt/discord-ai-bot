import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { InteractionResponseType } from 'discord-interactions';
import { arcadeCommandData, createArcadeCommands } from '../../commands/pool.js';
import { GAME_REGISTRY } from '../../activities/registry.js';
import { mergeEntryPointCommand } from '../../utils.js';

function interactionResponse() {
  return {
    sentStatus: null,
    ended: false,
    status(code) {
      this.sentStatus = code;
      return this;
    },
    end() {
      this.ended = true;
    },
  };
}

describe('Arcade slash commands & command registration', () => {
  it('generates shortcuts from the current game manifest', () => {
    const pool = GAME_REGISTRY.find(({ id }) => id === 'pool');
    assert.ok(pool);
    assert.equal(arcadeCommandData().find(({ name }) => name === 'pool')?.type, 1);
    assert.deepEqual(arcadeCommandData([pool]).map(({ name }) => name), ['pool']);
    const registry = [
      pool,
      { id: 'puyo', title: 'Puyo' },
      { id: 'mania', title: 'osu!mania' },
    ];
    const commands = createArcadeCommands(() => {}, { registry });
    const definitions = arcadeCommandData(registry);
    assert.deepEqual(definitions.map(({ name }) => name), ['pool', 'puyo', 'mania']);
    assert.deepEqual(Object.values(commands).map(({ data }) => data), definitions);
  });

  it('posts a type 12 callback and forwards the exact Activity instance before acknowledging the webhook', async () => {
    let request;
    const tracked = [];
    const response = interactionResponse();
    const commands = createArcadeCommands(async (gameId, callback) => {
      tracked.push([gameId, await callback(), response.ended]);
    }, {
      fetchImpl: async (url, options) => {
        request = { url, ...options };
        return Response.json({
          interaction: { activity_instance_id: 'interaction-instance' },
          resource: { type: 12, activity_instance: { id: 'resource-instance' } },
        });
      },
    });

    await commands.pool.execute({ body: { id: '123', token: 'test-token' } }, response);
    assert.equal(request.url, 'https://discord.com/api/v10/interactions/123/test-token/callback?with_response=true');
    assert.equal(request.method, 'POST');
    assert.deepEqual(request.headers, { 'Content-Type': 'application/json' });
    assert.deepEqual(JSON.parse(request.body), { type: InteractionResponseType.LAUNCH_ACTIVITY });
    assert.equal(request.redirect, 'error');
    assert.ok(request.signal instanceof AbortSignal);
    assert.deepEqual(tracked, [['pool', 'resource-instance', false]]);
    assert.equal(response.sentStatus, 202);
    assert.equal(response.ended, true);
  });

  it('accepts an instance ID from interaction metadata', async () => {
    let instanceId;
    const commands = createArcadeCommands(async (_gameId, callback) => {
      instanceId = await callback();
    }, {
      fetchImpl: async () => Response.json({ interaction: { activity_instance_id: 'instance-id' } }),
    });
    await commands.pool.execute({ body: { id: '123', token: 'test-token' } }, interactionResponse());
    assert.equal(instanceId, 'instance-id');
  });

  it('does not retry an uncertain callback or log the interaction token', async ({ mock }) => {
    const warn = mock.method(console, 'warn', () => {});
    let count = 0;
    let instanceId;
    const commands = createArcadeCommands(async (_gameId, callback) => {
      instanceId = await callback();
    }, {
      fetchImpl: async (url) => {
        count++;
        throw new Error(url);
      },
    });

    const response = interactionResponse();
    await commands.pool.execute({ body: { id: '123', token: 'test-token' } }, response);
    assert.equal(count, 1);
    assert.equal(instanceId, null);
    assert.equal(response.sentStatus, 202);
    assert.equal(response.ended, true);
    assert.equal(warn.mock.callCount(), 1);
    assert.doesNotMatch(warn.mock.calls[0].arguments.join(' '), /test-token/);
  });

  it('mergeEntryPointCommand preserves an existing type 4 PRIMARY_ENTRY_POINT command', () => {
    const desired = [
      { name: 'ping', type: 1 },
      { name: 'pool', type: 1 },
    ];
    const existing = [
      { id: '1', name: 'ping', type: 1 },
      { id: '99', name: 'launch', description: 'Launch Lumi Arcade', type: 4, handler: 2 },
    ];

    const merged = mergeEntryPointCommand(desired, existing);
    assert.equal(merged.length, 3);
    assert.equal(merged[2].type, 4);
    assert.equal(merged[2].name, 'launch');

    // Does not mutate desired array
    assert.equal(desired.length, 2);

    // Does not duplicate if desired already contains a type 4 command
    const alreadyHas = [...desired, { name: 'launch', type: 4 }];
    assert.equal(mergeEntryPointCommand(alreadyHas, existing).length, 3);

    // No-op when existing has no type 4 command
    assert.deepEqual(mergeEntryPointCommand(desired, [{ id: '1', name: 'ping', type: 1 }]), desired);
  });
});
