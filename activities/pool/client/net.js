// Pool WebSocket protocol client over shared wsClient with ~15 Hz aim throttling.
import { CLIENT_MSG } from '../engine/index.js';
import { wsUrl } from '../../shared/client/urls.js';
import { createWsClient } from '../../shared/client/wsClient.js';

const AIM_THROTTLE_MS = 66; // ~15 Hz

export function createPoolNet({
  instanceId,
  playerId,
  getName,
  mode = 'local',
  onStatus = () => {},
  onWelcome = () => {},
  onState = () => {},
  onAim = () => {},
  onShot = () => {},
  onMatchEnd = () => {},
  onError = () => {},
} = {}) {
  const url = wsUrl('../ws', import.meta.url);

  let lastAimSentAt = 0;
  let pendingAim = null;
  let aimTimer = null;

  const client = createWsClient({
    url,
    buildHello: () => ({
      t: CLIENT_MSG.HELLO,
      instanceId,
      playerId,
      name: getName(),
      mode,
    }),
    onStatus,
    onMessage(msg) {
      switch (msg.t) {
        case 'welcome':
          onWelcome(msg);
          break;
        case 'state':
          onState(msg);
          break;
        case 'aim':
          onAim(msg);
          break;
        case 'shot':
          onShot(msg);
          break;
        case 'match_end':
          onMatchEnd(msg);
          break;
        case 'error':
          onError(msg);
          break;
      }
    },
  });

  function flushAim() {
    if (!pendingAim) return;
    const payload = pendingAim;
    pendingAim = null;
    lastAimSentAt = performance.now();
    client.send({ t: CLIENT_MSG.AIM, ...payload });
  }

  function sendAim(aim) {
    pendingAim = aim;
    const now = performance.now();
    const wait = AIM_THROTTLE_MS - (now - lastAimSentAt);
    if (wait <= 0) {
      if (aimTimer !== null) {
        clearTimeout(aimTimer);
        aimTimer = null;
      }
      flushAim();
    } else if (aimTimer === null) {
      aimTimer = setTimeout(() => {
        aimTimer = null;
        flushAim();
      }, wait);
    }
  }

  function sendShoot(shot) {
    pendingAim = null;
    if (aimTimer !== null) {
      clearTimeout(aimTimer);
      aimTimer = null;
    }
    client.send({ t: CLIENT_MSG.SHOOT, ...shot });
  }

  function sendRename(name) {
    client.send({ t: CLIENT_MSG.RENAME, name });
  }

  function sendJoinQueue() {
    client.send({ t: CLIENT_MSG.JOIN_QUEUE });
  }

  function sendLeaveQueue() {
    client.send({ t: CLIENT_MSG.LEAVE_QUEUE });
  }

  function sendRematch() {
    client.send({ t: CLIENT_MSG.REMATCH });
  }

  function close() {
    if (aimTimer !== null) {
      clearTimeout(aimTimer);
      aimTimer = null;
    }
    client.close();
  }

  client.connect();

  return {
    sendAim,
    sendShoot,
    sendRename,
    sendJoinQueue,
    sendLeaveQueue,
    sendRematch,
    close,
  };
}
