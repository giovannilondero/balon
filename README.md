<img src="client/public/favicon.svg" alt="" width="96" align="right">

# Balón

Multiplayer disc football in the browser, with a tilted 3D view.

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

- **Local network**: listed for, and joinable only by, people on the same network as whoever created it
  (same public IP as seen by the server; if the server runs on a LAN, every private IP counts as the same network).
- **Online with code**: not listed; you join with the 4-letter code or the invite link (`?p=CODE`).

Whoever creates the match is the host: they pick the length, start it, and can add CPU players
to either team (Easy, Medium, Hard). "Play against the CPU" on the home screen creates a private match against a bot;
if a room is full, a person who joins takes a bot's place. A draw at full time goes to golden goal.
When the match ends, play stops and a summary appears (scorers, possession, stats, MVP);
the host chooses between a rematch and warm-up. If nobody takes the kick-off within 5 seconds, play starts anyway.
A name is required to join. Once the match has started you can only switch teams to rebalance them (see Controls).
If you drop out (reload, app in the background, network) you have 20 seconds to get your spot back.

The home screen can install the game as an app (PWA): an "Install" button where the browser supports it
(it needs HTTPS or localhost), and Share-menu instructions on iOS.

The UI is available in Italian and English: it follows the browser language (English by default),
and there is a switcher at the bottom of the home screen. Strings live in `client/i18n.ts`.

Behind a reverse proxy, set `TRUST_PROXY=1` so the server reads the real IP from `X-Forwarded-For`.

Single build served by the game server:

```sh
pnpm build && pnpm start   # http://localhost:3001
```

## Controls

- **WASD / arrows**: move
- **Space / X**: kick (hold it and the kick fires on contact)
- **T**: switch team (once the match has started, only if your team has at least 2 more players than the other, not counting players who are offline)
- **Mobile**: stick on the left (it appears where you put your thumb), KICK button on the right

## Structure

- [Ritmo simulation](shared/sim/) runs at 60 Hz. Each room owns one authoritative runtime. Each client predicts from confirmed state using the same input, physics and match rules.
- [Schema](shared/sim/schema.ts) defines player entities, CPU memory, resources, events and the match state machine. The [server](shared/sim/schedule.ts) and [predictor](shared/sim/prediction.ts) share [field systems and a read-only view](shared/sim/field.ts).
- [Rules](shared/sim/rules.ts) handle disc collisions, goals, possession and the final report. [CPU players](shared/sim/bot.ts) produce stick and kick input on the server.
- [Protocol](shared/protocol.ts), [Effect schemas](shared/messages.ts) and [binary snapshots](shared/snapshot.ts) define the WebSocket contract.
- [Hub](server/hub.ts) runs the Ritmo fixed loop and manages sessions. [Rooms](server/rooms.ts) own input queues, acknowledgements and roster versions. [Bun](server/index.ts) and [Cloudflare](server/worker.ts) serve the same hub.
- [Playback](client/playback.ts) draws the ball and contact effects from server snapshots. Local controls use prediction even at contact. Nearby opponents follow the ball timeline. See [multiplayer measurements](docs/multiplayer.md).
- [Client](client/) handles Three.js rendering, controls, lobby, HUD, audio and translations.
- `scripts/icons.ts`: generates the favicon and PWA icons in `client/public/` (`pnpm icons`)

## License

[MIT](LICENSE)
