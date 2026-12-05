// Puyo Puyo game server adapter registered with createActivities({ games }).
import { createPuyoRoom } from './puyoRoom.js';

export function createPuyoGame(options = {}) {
  return {
    id: 'puyo',
    createRoom(key, { instanceId } = {}) {
      return createPuyoRoom({ key, instanceId, ...options });
    },
    activeInfo(room) {
      return room.activeInfo();
    },
  };
}
