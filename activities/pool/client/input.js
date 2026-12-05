// Unified Pointer Events input for 8-Ball Pool:
// - Mouse / Pen: hover aims, press & pull backward sets power, release (> 4%) shoots, Esc/right-click cancels.
// - Touch / Coarse: drag anywhere rotates aim, use vertical power slider + Shoot button (or pull-back drag).
// - Ball-in-hand: drag the cue ball with live validity check (green/red).
import {
  BALL_R,
  CUE_ID,
  HEAD_SPOT,
  HEAD_STRING_X,
  BOUNDS,
  checkCuePlacement,
  clamp,
} from '../engine/index.js';

const DEAD_ZONE = 0.04;
const MAX_PULL_WORLD = 175;

export function createInput({
  canvas,
  renderer,
  getState,
  onAimChange = () => {},
  onShoot = () => {},
} = {}) {
  let angle = 0;
  let power = 0;
  let cuePos = null; // non-null when ballInHand is active
  let cuePosValid = false;

  let mode = 'idle'; // 'idle' | 'pulling' | 'placing' | 'touch-aim'
  let activePointerId = null;
  let dragStart = null;
  let pullAnchor = null;

  function findFreeCueSpot(balls, restriction) {
    const startX = restriction === 'kitchen' ? Math.min(HEAD_SPOT.x, HEAD_STRING_X - BALL_R) : HEAD_SPOT.x;
    const candidates = [
      { x: startX, y: HEAD_SPOT.y },
      { x: startX - 40, y: HEAD_SPOT.y - 60 },
      { x: startX - 40, y: HEAD_SPOT.y + 60 },
      { x: startX - 80, y: HEAD_SPOT.y },
    ];
    for (const c of candidates) {
      if (!checkCuePlacement(balls, c, restriction)) return c;
    }
    const maxX = restriction === 'kitchen' ? HEAD_STRING_X : BOUNDS.maxX;
    for (let x = BOUNDS.minX + 10; x <= maxX; x += 24) {
      for (let y = BOUNDS.minY + 10; y <= BOUNDS.maxY - 10; y += 24) {
        const pt = { x, y };
        if (!checkCuePlacement(balls, pt, restriction)) return pt;
      }
    }
    return { x: HEAD_SPOT.x, y: HEAD_SPOT.y };
  }

  function syncWithState() {
    const st = getState();
    if (!st.canAct || !st.ballInHand) {
      cuePos = null;
      cuePosValid = false;
      if (mode === 'placing') mode = 'idle';
      return;
    }
    if (!cuePos) {
      const existingCue = st.balls.find((b) => b.id === CUE_ID && !b.pocketed);
      if (existingCue && !checkCuePlacement(st.balls, existingCue, st.ballInHand)) {
        cuePos = { x: existingCue.x, y: existingCue.y };
      } else {
        cuePos = findFreeCueSpot(st.balls, st.ballInHand);
      }
    }
    cuePosValid = !checkCuePlacement(st.balls, cuePos, st.ballInHand);
  }

  function currentCueAnchor(st) {
    if (st.ballInHand && cuePos) return cuePos;
    return st.balls.find((b) => b.id === CUE_ID && !b.pocketed) || null;
  }

  function pointerWorld(ev) {
    const rect = canvas.getBoundingClientRect();
    return renderer.screenToWorld(ev.clientX - rect.left, ev.clientY - rect.top);
  }

  function emitAim() {
    const st = getState();
    if (!st.canAct) return;
    onAimChange({
      angle,
      power,
      cuePos: st.ballInHand && cuePos && cuePosValid ? { x: cuePos.x, y: cuePos.y } : undefined,
    });
  }

  function onPointerDown(ev) {
    const st = getState();
    if (!st.canAct) return;
    if (ev.button === 2) {
      cancelShot();
      return;
    }
    if (ev.button !== 0 && ev.pointerType === 'mouse') return;

    syncWithState();
    const pt = pointerWorld(ev);
    const cue = currentCueAnchor(st);
    if (!cue) return;

    activePointerId = ev.pointerId;
    canvas.setPointerCapture?.(ev.pointerId);

    // If ball-in-hand is active and user grabbed near the cue ball, drag to place it.
    const distToCue = Math.hypot(pt.x - cue.x, pt.y - cue.y);
    if (st.ballInHand && distToCue <= BALL_R * 2.6) {
      mode = 'placing';
      updatePlacement(pt, st);
      return;
    }

    if (ev.pointerType === 'touch') {
      // Touch: dragging adjusts aim angle cleanly; power is driven via slider or explicit Shoot button.
      mode = 'touch-aim';
      angle = Math.atan2(pt.y - cue.y, pt.x - cue.x);
      emitAim();
      return;
    }

    // Mouse / pen: update aim to pointer and begin pull-back stroke.
    angle = Math.atan2(pt.y - cue.y, pt.x - cue.x);
    dragStart = pt;
    pullAnchor = { cos: Math.cos(angle), sin: Math.sin(angle) };
    power = 0;
    mode = 'pulling';
    emitAim();
  }

  function updatePlacement(pt, st) {
    const maxX = st.ballInHand === 'kitchen' ? HEAD_STRING_X : BOUNDS.maxX;
    cuePos = {
      x: clamp(pt.x, BOUNDS.minX, maxX),
      y: clamp(pt.y, BOUNDS.minY, BOUNDS.maxY),
    };
    cuePosValid = !checkCuePlacement(st.balls, cuePos, st.ballInHand);
    emitAim();
  }

  function onPointerMove(ev) {
    const st = getState();
    if (!st.canAct) return;
    syncWithState();
    const pt = pointerWorld(ev);
    const cue = currentCueAnchor(st);
    if (!cue) return;

    if (mode === 'placing' && ev.pointerId === activePointerId) {
      updatePlacement(pt, st);
      return;
    }

    if (mode === 'pulling' && ev.pointerId === activePointerId && dragStart && pullAnchor) {
      // Pull backward along opposite of aim vector
      const dx = pt.x - dragStart.x;
      const dy = pt.y - dragStart.y;
      const back = -(dx * pullAnchor.cos + dy * pullAnchor.sin);
      power = clamp(back / MAX_PULL_WORLD, 0, 1);
      emitAim();
      return;
    }

    if (mode === 'touch-aim' && ev.pointerId === activePointerId) {
      angle = Math.atan2(pt.y - cue.y, pt.x - cue.x);
      emitAim();
      return;
    }

    // Idle mouse hover: aim from cue ball toward pointer
    if (mode === 'idle' && ev.pointerType !== 'touch') {
      angle = Math.atan2(pt.y - cue.y, pt.x - cue.x);
      emitAim();
    }
  }

  function onPointerUp(ev) {
    if (ev.pointerId !== activePointerId) return;
    canvas.releasePointerCapture?.(ev.pointerId);
    const prevMode = mode;
    mode = 'idle';
    activePointerId = null;

    if (prevMode === 'pulling') {
      const firedPower = power;
      power = 0;
      dragStart = null;
      pullAnchor = null;
      if (firedPower >= DEAD_ZONE) {
        fire(firedPower);
      } else {
        emitAim();
      }
    }
  }

  function cancelShot() {
    if (mode === 'pulling') {
      mode = 'idle';
      power = 0;
      dragStart = null;
      pullAnchor = null;
      emitAim();
    }
  }

  function onContextMenu(ev) {
    ev.preventDefault();
    cancelShot();
  }

  function onKeyDown(ev) {
    if (ev.key === 'Escape') {
      cancelShot();
    }
  }

  function setPower(p) {
    const st = getState();
    if (!st.canAct) return;
    power = clamp(Number(p) || 0, 0, 1);
    emitAim();
  }

  function fire(overridePower) {
    const st = getState();
    if (!st.canAct) return false;
    syncWithState();
    const p = clamp(overridePower !== undefined ? overridePower : power, 0, 1);
    if (p < DEAD_ZONE) return false;
    if (st.ballInHand && !cuePosValid) return false;

    const payload = { angle, power: p };
    if (st.ballInHand && cuePos) {
      payload.cuePos = { x: cuePos.x, y: cuePos.y };
    }
    power = 0;
    onShoot(payload);
    return true;
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('contextmenu', onContextMenu);
  window.addEventListener('keydown', onKeyDown);

  function destroy() {
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointermove', onPointerMove);
    canvas.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('pointercancel', onPointerUp);
    canvas.removeEventListener('contextmenu', onContextMenu);
    window.removeEventListener('keydown', onKeyDown);
  }

  return {
    syncWithState,
    setPower,
    fire,
    cancelShot,
    destroy,
    getSnapshot() {
      const st = getState();
      syncWithState();
      return {
        angle,
        power,
        cuePos: st.ballInHand && cuePos ? { ...cuePos, valid: cuePosValid } : null,
      };
    },
  };
}
