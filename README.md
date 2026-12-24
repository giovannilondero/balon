<img src="client/public/favicon.svg" alt="" width="96" align="right">

# Balón

Multiplayer disc football in the browser, on a tilted pitch painted in 2D.

![A goal in a 3v3 match against the CPU](docs/gameplay.gif)

| Home | Match | Full time |
| --- | --- | --- |
| ![Home screen](docs/home.png) | ![Match in progress](docs/match.png) | ![End-of-match summary](docs/summary.png) |

## Getting started

Use Node.js 26 or newer, pnpm 12.29.0 and Bun for the local game server.

```sh
pnpm install
pnpm dev      # game server on :3001 + Vite on :5173
```

Open http://localhost:5173 (more tabs = more players; on the same network it also works with the machine's IP).

## Verification

```sh
pnpm check       # typecheck, oxlint, Ritmo schedule checks and headless tests
pnpm bench
pnpm bench:network
pnpm exec playwright install --with-deps chromium --only-shell
pnpm test:e2e
```

The browser tests build the client and run a local Cloudflare Worker. They cover keyboard and touch input,
two players seeing the same kick, reconnection, lobby accessibility and a full ten-player WebSocket room.
See [Multiplayer measurements](docs/multiplayer.md) for the network simulation, CPU measurements and baseline.

## Matches

The home screen asks "Who are you playing with?" and offers:

- **Solo** (Da solo): you play for red, with the CPU controlling everyone else.
- **Two players** (In due): both on one keyboard, P1 on red and P2 on blue.
- **With friends** (Con amici): asks for a name and creates a room that starts immediately, filled with bots (3v3, Medium bots and 2 minutes by default).
- **Watch CPU vs CPU**: both teams are controlled by the CPU.

These modes let you pick 1–5 players per side, a match length of 1, 2, 3, 5 or 10 minutes,
and the bot difficulty (Easy, Medium, Hard) when bots are playing. Solo and Two players run in the
browser without the game server; "Free practice" on the Solo page has no bots or timer.

With friends rooms are either **Online with code** (Invite only, the default) or **Local network** (Visible on LAN):

- **Local network**: listed for, and joinable only by, people on the same network as whoever created it
  (same public IP as seen by the server; if the server runs on a LAN, every private IP counts as the same network).
- **Online with code**: not listed; you join with the 4-letter code or the invite link (`?p=CODE`).
- **I have a code** (Ho un codice) joins with a 4-character code or a pasted invite link; **Search LAN** (Cerca in LAN) lists rooms created as Visible on LAN.

Whoever joins a With friends room while a bot is playing takes over its seat without interrupting the match
(first guest blue, then alternating teams); when someone leaves while others remain, the bot takes the seat back.
A room is full when every seat is held by a person. Teams are fixed: team switching and adding or removing bots
do not apply in these rooms. The HUD shows how many people and bots are playing.
A draw at full time goes to golden goal.
When the match ends, play stops and a summary appears (scorers, possession, stats, MVP);
the host chooses between a rematch and warm-up. If nobody takes the kick-off within 5 seconds, play starts anyway.
A name is required to join. If you drop out (reload, app in the background, network) you have 20 seconds to get your spot back.

The home screen can install the game as an app (PWA): an "Install" button where the browser supports it
(it needs HTTPS or localhost), and Share-menu instructions on iOS.

The UI is available in Italian and English: it follows the browser language (English by default),
and there is a language button at the top of the home screen, next to the sound and fullscreen buttons.
Strings live in `client/i18n.ts`; the start menu keeps its own texts in `client/chooser.ts`.

Behind a reverse proxy, set `TRUST_PROXY=1` so the server reads the real IP from `X-Forwarded-For`.

Single build served by the game server:

```sh
pnpm build && pnpm start   # http://localhost:3001
```

## Controls

- **Solo / practice**: WASD or arrows move; Space or X kick
- **Two players on one keyboard**: P1 uses WASD + Space; P2 uses arrows + Enter
- **Offline pause**: Esc or P pauses; R restarts from the pause screen or the result
- **Online rooms**: WASD / arrows move; Space / X kick (hold it and the kick fires on contact); T switches team where teams are not fixed (once the match has started, only if your team has at least 2 more players than the other, not counting players who are offline); team switching and adding or removing bots do not apply in With friends rooms
- **In a room**: I copies or shares the invite link (a dialog shows it to copy when the clipboard is unavailable); M toggles sound; F toggles fullscreen
- **Mobile**: stick on the left (it appears where you put your thumb), KICK button on the right

## Structure

- [Ritmo simulation](shared/sim/) runs at 60 Hz. Each room owns one authoritative runtime. Each client predicts from confirmed state using the same input, physics and match rules.
- [Schema](shared/sim/schema.ts) defines player entities, CPU memory, resources, events and the match state machine. The [server](shared/sim/schedule.ts) and [predictor](shared/sim/prediction.ts) share [field systems and a read-only view](shared/sim/field.ts).
- [Rules](shared/sim/rules.ts) handle disc collisions, goals, possession and the final report. [CPU players](shared/sim/bot.ts) produce stick and kick input on the server.
- [Protocol](shared/protocol.ts), [message validators](shared/messages.ts) and [binary snapshots](shared/snapshot.ts) define the WebSocket contract.
- [Hub](server/hub.ts) runs the Ritmo fixed loop and manages sessions. [Rooms](server/rooms.ts) own input queues, acknowledgements and roster versions. [Bun](server/index.ts) and [Cloudflare](server/worker.ts) serve the same hub.
- [Playback](client/playback.ts) draws the ball and contact effects from server snapshots. Local controls use prediction even at contact. Nearby opponents follow the ball timeline. See [multiplayer measurements](docs/multiplayer.md).
- [Client](client/) handles the Canvas 2D painter ([client/paint](client/paint/)), controls, start menu, HUD, audio and translations.
- `scripts/icons.ts`: generates the favicon and PWA icons in `client/public/` (`pnpm icons`)

## License

[MIT](LICENSE)
