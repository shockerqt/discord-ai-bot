// Game manifest registry for the Lumi Arcade hub.
// Future games plug in by adding an entry here, their activities/<id>/ folder,
// and passing their server adapter into createActivities({ games }).

export const GAME_REGISTRY = Object.freeze([
  Object.freeze({
    id: 'pool',
    title: '8-Ball Pool',
    tagline: 'Clear your group, then sink the 8-ball. Winner stays on.',
    players: '2 players + queue',
    accent: '#2dd4bf',
    entry: 'pool/client/game.js',
    standalonePath: 'pool/',
  }),
]);
