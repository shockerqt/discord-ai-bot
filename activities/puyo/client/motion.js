import { cloneBoard, EMPTY, ROT_OFFSETS } from '../engine/index.js';

export function landingTracks(piece, placed) {
  const [, satelliteOffset] = ROT_OFFSETS[piece.rot];
  // lockPairToBoard writes the lower piece first for vertical orientations.
  const offsets = piece.rot === 2 ? [satelliteOffset, 0] : [0, satelliteOffset];
  return placed.map(({ col, row, color }, index) => ({
    col,
    color,
    from: Math.max(row, piece.row + offsets[index]),
    to: row,
  }));
}

export function gravityTracks(board) {
  const stationary = cloneBoard(board);
  const tracks = [];
  for (let col = 0; col < board[0].length; col++) {
    let to = 0;
    for (let from = 0; from < board.length; from++) {
      const color = board[from][col];
      if (color === EMPTY) continue;
      if (from !== to) {
        tracks.push({ col, color, from, to });
        stationary[from][col] = EMPTY;
      }
      to++;
    }
  }
  return { board: stationary, tracks };
}

export function fallTime({ from, to }) {
  return Math.sqrt(Math.max(0, from - to)) * 76;
}

export function motionDuration(tracks) {
  return Math.max(0, ...tracks.map(fallTime)) + 85;
}

export function sampleTracks(tracks, elapsed) {
  return tracks.map((track) => {
    const time = fallTime(track);
    const progress = time > 0 ? Math.min(1, elapsed / time) : 1;
    const squashTime = Math.max(0, Math.min(1, (elapsed - time) / 85));
    return {
      col: track.col,
      color: track.color,
      row: track.from + (track.to - track.from) * progress ** 2,
      squash: Math.sin(squashTime * Math.PI) * 0.13,
    };
  });
}

export function displayRow(row, tween, now) {
  if (!tween || tween.to !== row) return row;
  const progress = Math.min(1, Math.max(0, (now - tween.startedAt) / 92));
  return tween.from + (tween.to - tween.from) * progress;
}
