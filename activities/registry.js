// Game manifest registry for the Lumi Arcade hub.
// Future games plug in by adding an entry here, their activities/<id>/ folder,
// and passing their server adapter into createActivities({ games }).

export const GAME_REGISTRY = Object.freeze([
  Object.freeze({
    id: 'pool',
    title: '8-Ball Pool',
    tagline: '2D multiplayer billiards with live cue aim, deterministic physics & winner-stays queue',
    players: '2 + queue',
    accent: '#2dd4bf',
    entry: 'pool/client/game.js',
    standalonePath: 'pool/',
  }),
]);
