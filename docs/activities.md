# Lumi Arcade — Discord Activities (8-Ball Pool & Puyo Puyo)

Lumi Arcade is a modular, zero-bundler Discord Activity hub mounted inside `discord-ai-bot` under `/activities`. It ships with **2D multiplayer 8-Ball Pool** and **Puyo Puyo** (solo Endless + 1v1 Versus), and is designed so future games (e.g. osu!mania) plug in cleanly without duplicating WebSocket, lobby, or Discord SDK plumbing.

---

## Architecture Overview

Under `/activities/`, URL paths match the on-disk layout for strictly allow-listed subtrees (`hub`, `shared/client`, `pool/client`, `pool/engine`, `puyo/client`, `puyo/engine`, and `vendor/discord-sdk`). Every client asset, API call, SDK import, and WebSocket URL is resolved relative to `import.meta.url` (never hardcoded absolute `/...`), so the exact same code runs in all three modes:

| Mode | Entry URL | Game WebSocket URL |
|---|---|---|
| Discord Activity (`/` → `lumi-bot.shocker.cl/activities`) | `https://<APP_ID>.discordsays.com/?frame_id=…&instance_id=…` | `wss://<APP_ID>.discordsays.com/<game>/ws` → `/activities/<game>/ws` |
| Direct Browser | `https://lumi-bot.shocker.cl/activities/` | `wss://lumi-bot.shocker.cl/activities/<game>/ws` |
| Local Multi-Tab Dev | `http://127.0.0.1:3000/activities/` or `/activities/puyo/?room=dev` | `ws://127.0.0.1:3000/activities/<game>/ws` |

### Directory Layout

```
activities/
  index.js                    # Express router (/activities) + WS upgrade attach(server)
  registry.js                 # Game manifests rendered by the Hub
  hub/                        # Lumi Arcade Hub SPA (index.html, main.js, hub.css)
  shared/
    client/                   # Browser-only shared utilities (discordBridge, identity, urls, wsClient, theme.css)
    server/                   # Never served statically (wsGateway, roomRegistry, lobby, validation)
  pool/
    index.html                # Standalone /activities/pool/ entry
    engine/                   # Pure deterministic 8-ball physics, aim raycast, rules & protocol
    server/                   # Authoritative PoolRoom & createPoolGame adapter (never served statically)
    client/                   # Canvas2D renderer, offscreen sprites, animator, Pointer Events input, HUD, net
  puyo/
    index.html                # Standalone /activities/puyo/ entry
    engine/                   # Pure deterministic 6x12+1 board, Tsu scoring, PRNG, Endless/Versus match & protocol
    server/                   # Authoritative PuyoRoom & createPuyoGame adapter (never served statically)
    client/                   # Canvas2D single/dual-board renderer, DAS/ARR + touch input, HUD, net
```

### Static Security & Auth Isolation

- `app.use('/activities', activities.router)` is mounted directly after `/healthz` and **before** `basicAuth`, so Discord's embedded iframe never receives an HTTP 401 prompt when `DASHBOARD_PASSWORD` is configured.
- Only the allow-listed client/engine/SDK paths are served statically; unmatched paths under `/activities/*` terminate with `404` and never leak `*/server/**`, `activities/index.js`, or `activities/registry.js`.
- `@discord/embedded-app-sdk` is served directly from `node_modules/@discord/embedded-app-sdk/output/` at `/activities/vendor/discord-sdk/` (no bundler, no external CDN requests, fully compliant with Discord's CSP).
- No Discord OAuth flow is required in this release: players get a per-tab `playerId` (`sessionStorage`) and an editable display name (`localStorage`).

---

## Discord Developer Portal Setup (Post-Merge)

1. Open the Discord Developer Portal → your Application → **Activities** → enable Activities.
   - Discord automatically creates a `PRIMARY_ENTRY_POINT` (type `4`) command. `InstallGlobalCommands` in `utils.js` fetches existing global commands before bulk PUT and preserves any type-4 entry-point command via `mergeEntryPointCommand`, preventing error `50240`.
2. In **Activities → URL Mappings**, add:
   - Prefix: `/`
   - Target: `lumi-bot.shocker.cl/activities`
3. Run `npm run register` (runs automatically during deploy) so `/pool` and `/puyo` (`InteractionResponseType.LAUNCH_ACTIVITY`, type `12`) are registered globally.
4. Join a Discord voice channel and launch Lumi Arcade via the App Launcher, `/pool`, or `/puyo`. When a game is already running in that `instanceId`, `/activities/api/instances/:instanceId` tells the Hub to auto-mount the active game for incoming participants.

---

## Local 2-Tab Development

1. Start the server locally (no Discord credentials are needed for local Activity testing; Discord Gateway login failures are logged and non-fatal):
   ```bash
   npm run dev
   ```
2. Open one or two browser tabs to:
   - Hub: `http://127.0.0.1:3000/activities/?room=dev`
   - Standalone Pool: `http://127.0.0.1:3000/activities/pool/?room=dev`
   - Standalone Puyo Puyo: `http://127.0.0.1:3000/activities/puyo/?room=dev`
3. Because `frame_id` and `instance_id` are absent, `discordBridge.js` skips importing the Discord SDK and enters **local mode** using `?room=` (default `local-dev`). Each tab generates its own `sessionStorage` `playerId`, so Tab 1 and Tab 2 are seated as Player 1 and Player 2; a third tab automatically enters the winner-stays queue.

---

## 8-Ball Pool Rules & Protocol

### Rules Summary (Bar Rules)

- **No called pockets** (standard casual bar rules).
- **Break:** Legal if at least one object ball is pocketed or at least 4 object balls contact a cushion.
- **8-Ball on Break:** Clean 8-ball on the break is re-spotted at (or behind) the foot spot and the breaker continues; pocketing the 8-ball while scratching on the break is a loss.
- **Scratch on Break:** Opponent receives ball in hand **in the kitchen** (behind the head string).
- **Open Table:** First legally pocketed object ball on a non-foul shot assigns Solids (1–7) and Stripes (9–15). Hitting the 8-ball first on an open table is a foul.
- **Fouls:** `SCRATCH`, `NO_CONTACT`, `WRONG_FIRST_CONTACT`, `NO_RAIL`, `SHOT_CLOCK` (60 s), `ILLEGAL_BREAK`. Fouls pass the turn with ball in hand anywhere (except kitchen after break scratch).
- **Winning / Losing:** Legally pocket the 8-ball after clearing your group to win. Early 8-ball or 8-ball pocketed on a foul loses.
- **Lobby:** 2 seats + FIFO spectator queue. Winner stays when challengers are queued; otherwise rematch requires both votes or auto-starts after 10 s. Disconnected seated players get a 20 s reconnect grace window before forfeiting.

### WebSocket Protocol (`/activities/pool/ws`)

| Direction | `t` | Payload |
|---|---|---|
| C→S | `hello` | `{ instanceId, playerId, name, mode }` (must arrive within 5 s) |
| C→S | `aim` | `{ angle, power, cuePos? }` (relayed live, server-throttled ≤ 20/s) |
| C→S | `shoot` | `{ angle, power, cuePos? }` |
| C→S | `rename` | `{ name }` |
| C→S | `join_queue` / `leave_queue` / `rematch` / `ping` | `{}` |
| S→C | `welcome` | `{ you: { playerId, role, seat, reconnected }, state }` |
| S→C | `state` | `{ seq, phase, seats, queue, spectators, rematchVotes, rematchEndsAt, game, winner, notice }` |
| S→C | `aim` | `{ playerId, angle, power, cuePos? }` |
| S→C | `shot` | `{ seq, shooter, start: { balls }, cue: { vx, vy }, outcome, durationMs }` |
| S→C | `match_end` | `{ seq, winner, reason, nextSeats, rotated, rematchEndsAt }` |
| S→C | `error` | `{ code, message }` |
| S→C | `pong` | `{}` |

---

## Puyo Puyo Modes, Rules & Protocol

### Dual Modes & Seamless Switching

- **Endless (Solo):** Immediately playable on load (including solo/offline) on a classic `6×12` visible grid (`rows 0..11`, bottom-up) plus hidden row 13 (`row 12`). Includes progressive level/speed ramp (`Lv 1–20`), live Score, Level, Max Chain, Clears, local Best Score (`localStorage`), Pause/Resume (`P`/`Esc`), and Restart (`R`).
- **Versus (1v1 + Queue):** Seats two players via `activities/shared/server/lobby.js` with FIFO spectator queue, winner-stays rotation, rematch voting + 10 s auto-countdown, and 20 s disconnect grace/forfeit. Both seats share a deterministic match `seed` (with a 3-color opening rule on the first 2 pairs).
- **Mode Switcher (`[Endless | Versus]`):** Idle solo sessions start playable Endless locally and auto-enter Versus if a 2nd player joins before pieces are locked; active Endless runs (`set_mode: 'endless'`) are never interrupted and instead show a 1-click switch prompt when an opponent is ready. Switching back to Endless mid-Versus forfeits the current round cleanly.

### Rules Summary (Puyo Puyo Tsu)

- **Board & Top-Out:** 6 columns × 12 visible rows (`0..11`) + 1 hidden row 13 (`row 12`). 4-connected orthogonal colored groups (`4+`) pop strictly inside visible rows `0..11` (row 12 never pops until dropped into visible rows) and clear orthogonally adjacent visible nuisance (`ojama`) puyos. Top-out triggers when spawn cell `(col 2, row 12)` is occupied after lock/cascade/nuisance drop.
- **Scoring & Nuisance:** Step score is `(10 * poppedColored) * clamp(chainPower + colorBonus + groupBonus, 1, 999)` (cleared adjacent nuisance puyos are not counted in `poppedColored`). Only chain score generates nuisance at `70` points per nuisance puyo (with remainder carryover; soft/hard drop bonus is clamped to `0..24` and excluded from nuisance). Generated nuisance offsets your own pending nuisance first before sending surplus to the opponent; pending nuisance drops on lock capped at `30` per drop (5 rows), displayed in the warning tray as `720/360/180/30/6/1` icons.

### WebSocket Protocol (`/activities/puyo/ws`)

| Direction | `t` | Payload |
|---|---|---|
| C→S | `hello` | `{ instanceId, playerId, name, mode }` (must arrive within 5 s) |
| C→S | `set_mode` | `{ mode: 'endless' \| 'versus' }` |
| C→S | `piece_state` | `{ pairIndex, col, row, rot }` (relayed live, server-throttled ≤ 20/s) |
| C→S | `lock_piece` | `{ pairIndex, col, rot, dropBonus? }` (`dropBonus` clamped `0..24`) |
| C→S | `rename` | `{ name }` |
| C→S | `join_queue` / `leave_queue` / `rematch` / `ping` | `{}` |
| S→C | `welcome` | `{ you: { playerId, role, seat, reconnected, playerMode }, state }` |
| S→C | `state` | `{ seq, phase, seats, queue, spectators, rematchVotes, rematchEndsAt, game, winner, notice }` |
| S→C | `piece_state` | `{ seat, playerId, pairIndex, col, row, rot }` |
| S→C | `turn_resolved` | `{ seq, seat, pairIndex, col, rot, placed, steps, chainCount, scoreDelta, nuisanceGenerated, nuisanceOffset, nuisanceSent, nuisanceDropped, nuisanceCols, boards, pendingNuisance, scores, maxChains, pairIndices, toppedOut, winner }` |
| S→C | `match_end` | `{ seq, winner, reason, nextSeats, rotated, rematchEndsAt }` |
| S→C | `error` | `{ code, message }` |
| S→C | `pong` | `{}` |

---

## Adding a New Game to Lumi Arcade

1. Create `activities/<id>/` with:
   - `client/game.js` exporting `mount(rootEl, ctx)` (returning `{ unmount }`)
   - `server/index.js` exporting `create<Name>Game()` returning `{ id, createRoom(key, { instanceId }), activeInfo(room) }`
   - Optional standalone `index.html` and pure `engine/` folder
2. Add the game's static client/engine subtrees to the allow-list in `activities/index.js` (never expose `server/`).
3. Add a manifest entry to `GAME_REGISTRY` in `activities/registry.js`.
4. Pass the new game factory into `createActivities({ games: [...] })` in `app.js`.
