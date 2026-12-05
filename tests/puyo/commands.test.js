import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { InteractionResponseType } from 'discord-interactions';
import * as puyoCommand from '../../commands/puyo.js';

describe('/puyo slash command', () => {
  it('defines /puyo and responds with LAUNCH_ACTIVITY (type 12)', async () => {
    assert.equal(puyoCommand.data.name, 'puyo');
    assert.equal(puyoCommand.data.type, 1);

    let sent = null;
    const res = {
      send(body) {
        sent = body;
        return body;
      },
    };
    await puyoCommand.execute({}, res);
    assert.deepEqual(sent, { type: InteractionResponseType.LAUNCH_ACTIVITY });
    assert.equal(sent.type, 12);
  });
});
