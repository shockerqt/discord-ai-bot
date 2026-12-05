// Responsive Puyo Puyo keyboard input (DAS/ARR + rotation/drop/pause/restart)
// plus helper bindings for touch/pointer arcade buttons.

const DAS_MS = 145;
const ARR_MS = 42;
const SOFT_DROP_MS = 52;

function isTypingTarget(target) {
  if (!target) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable;
}

export function createInput({
  onMoveLeft = () => {},
  onMoveRight = () => {},
  onSoftDropStep = () => {},
  onHardDrop = () => {},
  onRotateCW = () => {},
  onRotateCCW = () => {},
  onPause = () => {},
  onRestart = () => {},
} = {}) {
  const held = {
    left: false,
    right: false,
    down: false,
  };

  let horizDir = 0; // -1 left, +1 right, 0 none
  let dasElapsed = 0;
  let arrElapsed = 0;
  let softElapsed = 0;

  function setHoriz(dir, down) {
    if (dir === -1) held.left = down;
    if (dir === 1) held.right = down;

    if (down) {
      if (horizDir !== dir) {
        horizDir = dir;
        dasElapsed = 0;
        arrElapsed = 0;
        if (dir === -1) onMoveLeft();
        else onMoveRight();
      }
    } else {
      if (dir === -1 && held.right) {
        horizDir = 1;
        dasElapsed = 0;
        arrElapsed = 0;
      } else if (dir === 1 && held.left) {
        horizDir = -1;
        dasElapsed = 0;
        arrElapsed = 0;
      } else if (!held.left && !held.right) {
        horizDir = 0;
        dasElapsed = 0;
        arrElapsed = 0;
      }
    }
  }

  function setSoftDrop(down) {
    if (down && !held.down) {
      held.down = true;
      softElapsed = 0;
      onSoftDropStep();
    } else if (!down) {
      held.down = false;
      softElapsed = 0;
    }
  }

  function onKeyDown(ev) {
    if (isTypingTarget(ev.target) || ev.target?.closest?.('button, a, select, [contenteditable="true"]')) return;
    if (ev.metaKey || ev.altKey) return;

    const code = ev.code;
    if (code === 'ArrowLeft' || code === 'KeyA') {
      ev.preventDefault();
      if (!ev.repeat) setHoriz(-1, true);
    } else if (code === 'ArrowRight' || code === 'KeyD') {
      ev.preventDefault();
      if (!ev.repeat) setHoriz(1, true);
    } else if (code === 'ArrowDown' || code === 'KeyS') {
      ev.preventDefault();
      if (!ev.repeat) setSoftDrop(true);
    } else if (code === 'Space') {
      ev.preventDefault();
      if (!ev.repeat) onHardDrop();
    } else if (code === 'ArrowUp' || code === 'KeyX' || code === 'KeyW') {
      ev.preventDefault();
      if (!ev.repeat) onRotateCW();
    } else if (code === 'KeyZ' || code === 'ControlLeft' || code === 'ControlRight') {
      ev.preventDefault();
      if (!ev.repeat) onRotateCCW();
    } else if (code === 'KeyP' || code === 'Escape') {
      ev.preventDefault();
      if (!ev.repeat) onPause();
    } else if (code === 'KeyR') {
      ev.preventDefault();
      if (!ev.repeat) onRestart();
    }
  }

  function onKeyUp(ev) {
    const code = ev.code;
    if (code === 'ArrowLeft' || code === 'KeyA') {
      setHoriz(-1, false);
    } else if (code === 'ArrowRight' || code === 'KeyD') {
      setHoriz(1, false);
    } else if (code === 'ArrowDown' || code === 'KeyS') {
      setSoftDrop(false);
    }
  }

  function clearHeld() {
    held.left = false;
    held.right = false;
    held.down = false;
    horizDir = 0;
    dasElapsed = 0;
    arrElapsed = 0;
    softElapsed = 0;
  }

  function tick(dtMs) {
    if (horizDir !== 0) {
      dasElapsed += dtMs;
      if (dasElapsed >= DAS_MS) {
        arrElapsed += dtMs;
        while (arrElapsed >= ARR_MS) {
          arrElapsed -= ARR_MS;
          if (horizDir === -1) onMoveLeft();
          else onMoveRight();
        }
      }
    }

    if (held.down) {
      softElapsed += dtMs;
      while (softElapsed >= SOFT_DROP_MS) {
        softElapsed -= SOFT_DROP_MS;
        onSoftDropStep();
      }
    }
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', clearHeld);

  return {
    tick,
    clearHeld,
    pressLeft: (down) => setHoriz(-1, down),
    pressRight: (down) => setHoriz(1, down),
    pressSoftDrop: (down) => setSoftDrop(down),
    tapHardDrop: () => onHardDrop(),
    tapRotateCW: () => onRotateCW(),
    tapRotateCCW: () => onRotateCCW(),
    destroy() {
      clearHeld();
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', clearHeld);
    },
  };
}
