// Pool game server adapter registered with createActivities({ games }).
import { createPoolRoom } from './poolRoom.js';

export function createPoolGame(options = {}) {
  return {
    id: 'pool',
    createRoom(key, { instanceId } = {}) {
      return createPoolRoom({ key, instanceId, ...options });
    },
    activeInfo(room) {
      return room.activeInfo();
    },
  };
}
