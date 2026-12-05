// Pool game mount/unmount module shared by the Lumi Arcade Hub and standalone /activities/pool/.
import { createMatch } from '../engine/index.js';
import { setDisplayName } from '../../shared/client/identity.js';
import { createRenderer } from './renderer.js';
import { createAnimator } from './animator.js';
import { createInput } from './input.js';
import { createHud } from './hud.js';
import { createPoolNet } from './net.js';

const POOL_CSS_ATTR = 'data-lumi-pool-css';

/**
 * Ensures pool.css (resolved relative to import.meta.url) is linked in document.head
 * so mounting the game inside the Hub gets the complete Pool styles without duplication.
 */
function ensurePoolStylesheet() {
  if (typeof document === 'undefined' || !document.head) return;
  const href = new URL('./pool.css', import.meta.url).href;
  const existing = document.head.querySelector(
    `link[${POOL_CSS_ATTR}="1"], link[rel="stylesheet"][href$="/pool.css"], link[rel="stylesheet"][href="./client/pool.css"]`,
  );
  if (existing) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.setAttribute(POOL_CSS_ATTR, '1');
  document.head.appendChild(link);
}

let activeInstance = null;

export function unmount() {
  if (activeInstance) {
    const inst = activeInstance;
    activeInstance = null;
    inst.unmount();
  }
}

export function mount(rootEl, ctx) {
  unmount();
  ensurePoolStylesheet();

  const myPlayerId = ctx.identity.playerId;
  let myName = ctx.identity.name;

  // Preview rack shown while waiting for second player.
  const idleBalls = createMatch({ seed: 1 }).balls;

  let roomState = null;
  let remoteAim = null;
  let lastNoticeSeq = -1;
  let rafId = null;

  const hud = createHud({
    rootEl,
    mode: ctx.mode,
    initialName: myName,
    onExit: ctx.onExit ?? null,
    onRename(rawName) {
      myName = setDisplayName(rawName);
      ctx.identity.name = myName;
      hud.setDisplayNameValue(myName);
      net.sendRename(myName);
    },
    onToggleQueue() {
      if (!roomState) return;
      const inQueue = roomState.queue.some((q) => q.playerId === myPlayerId);
      if (inQueue) net.sendLeaveQueue();
      else net.sendJoinQueue();
    },
    onRematch() {
      net.sendRematch();
    },
    onPowerInput(p) {
      input.setPower(p);
    },
    onShootClick(p) {
      input.fire(p);
    },
  });

  const renderer = createRenderer(hud.canvas);
  renderer.resize();

  const ro = new ResizeObserver(() => renderer.resize());
  ro.observe(hud.canvas);

  const animator = createAnimator({
    onComplete(finalBalls) {
      if (roomState?.game) {
        roomState.game.balls = finalBalls;
      }
    },
  });

  function isMyTurn() {
    if (!roomState || roomState.phase !== 'aiming' || !roomState.game) return false;
    const seat = roomState.seats.findIndex((s) => s && s.playerId === myPlayerId);
    return seat !== -1 && seat === roomState.game.turn;
  }

  const input = createInput({
    canvas: hud.canvas,
    renderer,
    getState: () => ({
      canAct: isMyTurn() && !animator.isPlaying,
      ballInHand: roomState?.game?.ballInHand ?? null,
      balls: roomState?.game?.balls ?? idleBalls,
    }),
    onAimChange(aim) {
      net.sendAim(aim);
    },
    onShoot(shot) {
      net.sendShoot(shot);
    },
  });

  function applyState(st) {
    const prevPhase = roomState?.phase;
    roomState = st;
    if (st.phase !== 'simulating' && animator.isPlaying) {
      animator.snap();
    }
    if (st.phase === 'aiming' && prevPhase !== 'aiming') {
      remoteAim = null;
    }
    if (st.notice && st.seq !== lastNoticeSeq) {
      lastNoticeSeq = st.seq;
      hud.showNotice(st.notice);
    }
    input.syncWithState();
    hud.update(roomState, myPlayerId);
  }

  const net = createPoolNet({
    instanceId: ctx.instanceId,
    playerId: myPlayerId,
    getName: () => myName,
    mode: ctx.mode,
    onStatus(status) {
      hud.setStatus(status);
    },
    onWelcome(msg) {
      applyState(msg.state);
      if (ctx.fallbackReason) {
        hud.toast(`Local fallback mode (${ctx.fallbackReason})`, 'info');
      }
    },
    onState(msg) {
      applyState(msg);
    },
    onAim(msg) {
      remoteAim = {
        playerId: msg.playerId,
        angle: msg.angle,
        power: msg.power,
        cuePos: msg.cuePos ?? null,
      };
    },
    onShot(msg) {
      remoteAim = null;
      if (roomState) {
        roomState.phase = 'simulating';
        if (roomState.game) {
          roomState.game.balls = msg.start.balls;
          roomState.game.ballInHand = null;
        }
        hud.update(roomState, myPlayerId);
      }
      animator.startShot(msg, performance.now());
    },
    onMatchEnd(msg) {
      if (roomState) {
        roomState.phase = 'finished';
        roomState.winner = msg.winner;
        roomState.rematchEndsAt = msg.rematchEndsAt ?? null;
        hud.update(roomState, myPlayerId);
      }
    },
    onError(msg) {
      if (msg.message) hud.toast(msg.message, 'foul');
    },
  });

  function loop(nowMs) {
    const sample = animator.sample(nowMs);
    const balls = sample.balls || roomState?.game?.balls || idleBalls;
    const myTurnNow = isMyTurn() && !sample.playing;

    let aimView = null;
    let placementPreview = null;

    if (myTurnNow) {
      const snap = input.getSnapshot();
      aimView = { angle: snap.angle, power: snap.power, isOpponent: false };
      if (snap.cuePos) {
        placementPreview = snap.cuePos;
      }
    } else if (roomState?.phase === 'aiming' && remoteAim && !sample.playing) {
      aimView = { angle: remoteAim.angle, power: remoteAim.power, isOpponent: true };
      if (remoteAim.cuePos) {
        placementPreview = { x: remoteAim.cuePos.x, y: remoteAim.cuePos.y, valid: true };
      }
    }

    renderer.render(
      {
        balls,
        spinAngles: sample.spinAngles,
        pocketFx: sample.pocketFx,
        impactFx: sample.impactFx,
        aim: aimView,
        placementPreview,
        canAct: myTurnNow,
        ballInHand: roomState?.game?.ballInHand ?? null,
        isSimulating: sample.playing || roomState?.phase === 'simulating',
      },
      nowMs,
    );

    hud.updateClock(roomState?.game?.shotClockEndsAt ?? null, roomState?.phase === 'aiming');
    if (roomState?.phase === 'finished' && roomState?.rematchEndsAt) {
      hud.update(roomState, myPlayerId);
    }

    rafId = requestAnimationFrame(loop);
  }

  rafId = requestAnimationFrame(loop);

  const handle = {
    unmount() {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      ro.disconnect();
      input.destroy();
      net.close();
      animator.reset();
      rootEl.textContent = '';
    },
  };

  activeInstance = handle;
  return handle;
}
