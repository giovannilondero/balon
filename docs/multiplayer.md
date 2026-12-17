# Multiplayer measurements

## Why a tap could disappear

The original client used the last rendered frame to choose an input tick. A press and a release
between frames could overwrite each other. The server could independently do the same thing when
a delayed WebSocket delivered both commands together. A third problem was visual. Corrections could
leave the ball up to 60 field units from its simulated position. A kick only reaches 5 units beyond
the two discs' combined radii.

- Both sides now use [the same queue](../shared/inputs.ts). A change in the kick button takes at
  least one physics step. Direction changes at the same tick can replace each other. Inputs can be
  scheduled up to 18 ticks ahead, plus two slots for button transitions. At saturation the final
  button state wins. When a batch arrives over 12 ticks late, stale commands can be collapsed.
- Each player has a cumulative acknowledgement of commands **applied** by the server.
  [The predictor](../client/predict.ts) reschedules unacknowledged commands after the latest
  snapshot. It simulates every disc on one timeline and limits visual corrections near contact to
  one unit each for the ball and the local player. The local kick ring can appear immediately.
  The server confirms sounds, goals and the final result.
- [The clock](../client/clock.ts) uses the server tick at ping arrival and a rolling estimate
  of delay. It takes input timestamps between frames. After a gap of over 300 ms, the client
  pauses prediction while continuing to send timestamped input changes over the open socket.
  It resends the current input when snapshots resume. The server can still collapse stale taps
  if the outgoing connection also stalls.
- The server simulates at 60 Hz. It normally sends state every other tick, with extra updates
  for large input changes and events. After catching up it sends one state with all accumulated
  events. Where the socket exposes backpressure, it can skip intermediate states without events.
- [Binary snapshots](../shared/snapshot.ts) use a versioned roster, float32 coordinates and a
  maximum of four ticks of queued remote inputs. This lets clients predict a changing direction
  but also lets a modified client read those inputs up to about 67 ms early. Clients opt in
  during the handshake. Three consecutive invalid binary frames cause a reconnect in JSON mode
  for the rest of the page lifetime.

## Design choice

Keep the shared fixed-step simulation. The server already owns scoring, bots, late joins and
reconnection. Predicting interactions on a single timeline matters when both players can
touch the same moving ball, as discussed in [SnapNet's prediction guide](https://www.snapnet.dev/docs/core-concepts/interpolation-vs-prediction/).
Visual smoothing stays separate from physics, following the [state synchronization guide](https://gafferongames.com/post/state_synchronization/).

[Ritmo rollback](https://ritmo.typeonce.dev/features/rollback/) is worth revisiting if the game
needs rollback of server history. Adopting it now would require porting match state, bot decisions,
joining and event replay. The existing step function, a seeded random source for bots and controlled
clocks already let the tests replay those cases. [Effect Schema](../shared/messages.ts) validates
JSON in both directions and checks event payloads in binary snapshots. Physics and prediction
remain synchronous TypeScript.

## Reproduce the comparison

Run from the root with dependencies installed. The baseline uses the original game, room and client
code from commit `baadb04`. Bun compiles the older TypeScript syntax for the Node test driver.

```sh
base=$(mktemp -d)
git archive baadb04 client server shared package.json | tar -x -C "$base"
bun build "$base/client/net.ts" "$base/server/rooms.ts" --target=node \
  --outdir="$base/compiled" --entry-naming='[name].js'
node scripts/network.ts "$base/compiled"
pnpm bench:network
NO_SPIKE=1 node scripts/network.ts "$base/compiled"
NO_SPIKE=1 node scripts/network.ts
node scripts/benchmark.ts --head "$base/shared/game.ts"
```

[The network drill](../scripts/network.ts) simulates two ordered connections using the real
NetClient and Room classes. For each of 12 combinations of RTT, jitter and frame rate (30, 60 or
120 FPS), one player attempts 60 kicks with presses of 10, 15, 25 and 50 ms. The ball resets to a
stationary position 34 units away before each attempt. The other player reverses direction every
397 ms away from the ball. One upstream link adds 120 ms of delay for a 200 ms window every ten
seconds. Set `NO_SPIKE=1` to remove those spikes and retain jitter.

With spikes the server recorded **536 of 720** in-range kicks on the baseline and **720 of 720**
after the change. Without spikes it recorded **544 of 720** and **720 of 720** respectively.
CI checks each attempt separately. At 60 ms RTT it also checks a player difference of at most
5 units and a ball difference of at most 36 units at p95 across all three frame rates.

The table shows absolute differences between the two displayed positions at 60 FPS with spikes.
The player metric uses the movement axis (Y) throughout the drill. The ball metric uses the shot
axis (X) during the first 300 ms after each press. At p95, 95% of samples fall at or below the
reported value. The ball diameter is 22 units.

| RTT | Jitter per direction | Player p95 before | After | Ball p95 before | After |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 20 ms | ±0 ms | 13.56 | 0.44 | 49.27 | 8.88 |
| 60 ms | ±10 ms | 16.99 | 2.20 | 63.02 | 22.41 |
| 120 ms | ±30 ms | 24.89 | 7.86 | 78.79 | 43.91 |
| 200 ms | ±30 ms | 36.87 | 18.59 | 86.21 | 65.41 |

At 200 ms RTT clients can still disagree by about three ball diameters after a kick.
The drill isolates input delivery and position differences. It cannot establish the fraction
of successful contested shots in a live match. The [prediction tests](../tests/prediction.test.ts)
also cover a moving interception and simultaneous contact.

## CPU and payload

[The local benchmark](../scripts/benchmark.ts) uses 31 rounds of 20,000 ticks after five warm-up
rounds. The net simulation time subtracts the median cost of generating inputs. Example on Node
26.15.0 with a seeded chase in warm-up mode, in microseconds per tick and bytes per snapshot.

| Players | Physics before (µs) | After (µs) | Original JSON (B) | Binary (B) |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 0.279 | 0.098 | 504 | 93 |
| 6 | 0.745 | 0.326 | 1,130 | 203 |
| 10 | 1.276 | 0.645 | 1,755 | 314 |

The byte estimate averages 10,000 snapshots and includes one queued command per player in binary.
It excludes WebSocket framing, pings and extra sends. The network drill separately counts snapshot
bytes including extra sends. Neither benchmark measures browser frame rate or production throughput.

For a real transport check, run `pnpm test:e2e` or start the Bun server and run
`node scripts/smoke.ts ws://127.0.0.1:3001/ws`. The latter accepts only local addresses.
It checks JSON and binary agreement, host transfer and reconnect, then drives ten clients
through 2,510 commands and compares their common server snapshots tick by tick.
