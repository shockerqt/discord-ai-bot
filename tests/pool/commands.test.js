import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { InteractionResponseType } from 'discord-interactions';
import * as poolCommand from '../../commands/pool.js';
import { mergeEntryPointCommand } from '../../utils.js';

describe('/pool slash command & command registration', () => {
  it('defines /pool and responds with LAUNCH_ACTIVITY (type 12)', async () => {
    assert.equal(poolCommand.data.name, 'pool');
    assert.equal(poolCommand.data.type, 1);

    let sent = null;
    const res = {
      send(body) {
        sent = body;
        return body;
      },
    };
    await poolCommand.execute({}, res);
    assert.deepEqual(sent, { type: InteractionResponseType.LAUNCH_ACTIVITY });
    assert.equal(sent.type, 12);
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
