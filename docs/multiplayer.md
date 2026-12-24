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
  snapshot. It simulates every disc so player motion responds to local commands. The kick
  button lights up immediately. The visible ball and impact effects wait for confirmation.
- [The clock](../client/clock.ts) uses the server tick at ping arrival and a rolling estimate
  of delay. It takes input timestamps between frames. After a gap of over 300 ms, the client
  pauses prediction while continuing to send timestamped input changes over the open socket.
  It resends the current input when snapshots resume. The server can still collapse stale taps
  if the outgoing connection also stalls.
- The server simulates at 60 Hz. [The hub](../server/hub.ts) arms one timer for the next tick, using the
  time left in the fixed loop's accumulator, so a tick leaves when it is due even after a stall.
  It used to poll every 8.33 ms, which sent each state 0–8 ms late. It normally sends state every other tick, with extra updates
  for large input changes, events and ball deflections. It sends every tick near contact.
  After catching up it sends one state with all accumulated events. Where the socket exposes backpressure, it can skip intermediate states without events.
- [Binary snapshots](../shared/snapshot.ts) use a versioned roster, float32 coordinates and a
  maximum of four ticks of queued remote inputs. This lets clients predict a changing direction
  but also lets a modified client read those inputs up to about 67 ms early. Clients opt in
  during the handshake. Three consecutive invalid binary frames cause a reconnect in JSON mode
  for the rest of the page lifetime.

## Player movement

The [shared rules](../shared/sim/rules.ts) keep the original acceleration of 0.13
units/tick² at full input, or 0.085 while holding kick. Each tick advances position
before multiplying the velocity by 0.96. Network timing leaves this inertia intact.
Within 70 units of the ball the local predictor limits its smoothing offset to one
unit so that a corrected position reaches the screen sooner. Playback still prevents
the local player from moving through the visible ball.

Away from contact, a remote player's predicted position can lead its confirmed
position by at most one player radius. The client spreads corrections over successive
frames. The lead tapers to zero at kick range. A new kickoff or a team change can
place the player elsewhere immediately.

## Ball playback

Predicting a shot before receiving another player's input can show a goal-bound ball that
actually stayed put. [Playback](../client/playback.ts) keeps up to half a second of confirmed
snapshots. It interpolates the ball between server positions. A kick gives the position just
before the impulse, so motion starts at the contact even when a packet spans several ticks.
Simultaneous kicks share that point and use the single resulting position from the server.
The client applies the same timing to nearby remote players, the score, sounds and impact
rings. The local player uses prediction even at contact. A visual constraint at the ball
limits motion into it while preserving lateral movement. A quick tap lights the local ring
for at least 70 ms even if the player releases the button before the next render.

[The server](../shared/cadence.ts) sends every tick within 52 units of the ball. The client
reduces its buffer from two ticks to one after receiving three consecutive single-tick
updates within 48 units. It restores the extra tick on a gap or beyond 52 units.
The server continues sending at 60 Hz for the transition back to 30 Hz, allowing
the client to rebuild its extra tick without stopping the ball. This trades bandwidth for
responsiveness. In the two-player drill at 60 ms RTT and 60 FPS the per-client payload
rose from 2.84 to 4.55 kB/s.

Playback estimates network delay from 64 arrival times, ignoring the two worst samples in
a full window. It runs at 90–110% speed to absorb drift. If the buffer empties, the ball stops at the last confirmed point. It can pause on a
slow connection and the display trails live play by the network delay plus a small buffer.
The clock schedules direction changes for the first tick after estimated arrival.
A kick press or release can request the earliest available tick with the optional
`asap` flag. The server checks the original timestamp for stale commands and preserves
the order of earlier inputs. This reduces queueing, though two simultaneous presses can
land on different ticks when the network delays one of them.

## Design choice

Ritmo runs one authoritative world per room. The [server schedule](../shared/sim/schedule.ts)
applies input, lets the CPU choose its moves, advances the 60 Hz clock and resolves the field.
Goals, the match clock and the final whistle resolve in that order before the match transition
commits. A roster slot fixes the order of simultaneous contacts on both sides, including after
a bot gives up its place. Lobby requests commit immediately without advancing the clock.
If a simulation fails during a tick, the hub returns its players to the lobby and continues
ticking the other rooms. A socket send failure affects only that connection.

The [prediction schedule](../shared/sim/prediction.ts) shares the [field systems](../shared/sim/field.ts)
with the server. Lobby commands and CPU decisions stay out of the browser bundle.
A confirmed snapshot supplies the clock, roster, discs and match fields needed to predict the next contacts. Each new base
gets one Ritmo checkpoint. A late local input rewinds to that checkpoint and replays pending
commands. A change between warm-up, play and full time starts a fresh prediction runtime.
Scores, sounds and reports always come from the server.

Balón keeps its WebSocket protocol. A room accepts new players mid-match, replaces bots
and reserves disconnected players' places for 20 seconds while everyone else keeps playing.
The input exchange in `@typeonce/ritmo-netcode` 0.30 assumes a fixed set of seats.
Here the server alone decides the result and sends compact snapshots to a changing roster.

The [headless tests](../tests/ritmo.test.ts) also round-trip a full Ritmo save after an
authoritative tick and compare checksums after 600 further ticks. A save covers the
simulation, including the CPU memory and random generator. Sessions, input queues and
acknowledgements belong to the transport. Rooms still live in memory and end on deployment.

## Fixed-team rooms

A client can create a room with `teamSize` (an integer from 1 to 5); room summaries report
`teamSize` for these rooms. The host takes the first red seat, the server fills every other seat
with a bot at the requested level (medium when none is given) and starts the match immediately.
Rooms created without `teamSize` keep the earlier warm-up flow. `max` is `2 × teamSize`.

A person who joins a fixed-team room while a bot is playing takes over that bot's seat through a lobby
request, without advancing a tick. The first guest replaces a blue bot and later guests alternate
between the teams with the most bots. Only the seat changes hands: the team, position and velocity
of the replaced bot stay where they were, the new player starts with neutral input, and the ball,
score, clock and other players are untouched. The roster version increments. When a person leaves,
or their 20-second disconnect grace ends, a bot in the same slot takes the seat back the same way
as long as another person remains; otherwise the room closes. The room is full when no bot is
left: joining checks the number of people against `max`.

With fixed teams, a `team` request is ignored (the hub answers `team-switch-locked`) and the host's
bot add/remove requests leave the roster unchanged.

The client opens its WebSocket on demand: `NetClient` no longer connects on construction, offline
matches never open a socket, and the menu connects when it needs the server to list, create or
join a room.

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
NetClient and Room classes. For each of 15 combinations of RTT, jitter and frame rate (30, 60 or
120 FPS), one player attempts 60 kicks with presses of 10, 15, 25 and 50 ms. The ball resets to a
stationary position 34 units away before each attempt. The other player reverses direction every
397 ms away from the ball. One upstream link adds 120 ms of delay for a 200 ms window every ten
seconds. Set `NO_SPIKE=1` to remove those spikes and retain jitter.

CI checks all 900 shots for delivery and visible motion. It checks for frozen frames in
the unopposed shot and tests one lateral move starting 34 units from the ball in each
profile. The local player must start moving within one render interval. After one
second of running, the player reverses direction. The drill compares the first
frame after that input against a second run with the same network timing and
unchanged direction. The reversing player must already have travelled less, even
while momentum still carries the disc forward. The other player's peak speed on
screen during unopposed turns must stay below five units per tick, including late
corrections.

The table compares the first confirmed playback implementation with the current one at
60 FPS with spikes. Movement measures the first visible lateral change after a fixed input
between frames. Shot time measures the delay from pressing kick to seeing the ball move.
Difference is the p95 absolute X distance between clients from the first visible ball
motion on either client until reset. A ball has a diameter of 22 field units.

| RTT | Jitter | Movement before → now | Shot p95 before → now | Shot p50 now | Difference now |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 2 ms | ±0 ms | 60 → 10 ms | 66 → 33 ms | 27 ms | 0.00 |
| 20 ms | ±0 ms | 60 → 10 ms | 60 → 42 ms | 33 ms | 0.00 |
| 60 ms | ±10 ms | 110 → 10 ms | 123 → 100 ms | 89 ms | 0.81 |
| 120 ms | ±30 ms | 193 → 10 ms | 222 → 198 ms | 172 ms | 1.96 |
| 200 ms | ±30 ms | 260 → 10 ms | 295 → 267 ms | 244 ms | 2.00 |

A second drill runs 720 contests with opposing kicks, perpendicular kicks and presses 17 ms
apart. It measures each client's displacement per elapsed tick for 380 ms after the first
press. A frame fails if its speed exceeds the fastest server step in that trial by more than
15% plus 0.01 units/tick. This allows for the 10% playback adjustment and float32 rounding.
Across both clients the original speculative ball had 2,180 such frames. Both confirmed
playback versions had zero. Applying kicks at the earliest available tick reduced the
number of contests with both kicks on the same server tick from 408 to 297. The tests also exercise
ordered bursts, stalls, a rebound and resets after goals. These simulations do not measure
production latency or browser frame drops.

## CPU and payload

[The local benchmark](../scripts/benchmark.ts) uses 31 rounds of 20,000 ticks after five warm-up
rounds. The historical figures below cover the disc solver in isolation. They subtract the median
cost of generating inputs for a seeded chase in warm-up mode on Node 26.15.0.

| Players | Physics before (µs) | After (µs) | Original JSON (B) | Binary (B) |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 0.279 | 0.098 | 504 | 93 |
| 6 | 0.745 | 0.326 | 1,130 | 203 |
| 10 | 1.276 | 0.645 | 1,755 | 314 |

The byte estimate averages 10,000 snapshots and includes one queued command per player in binary.
It excludes WebSocket framing, pings and extra sends. The network drill separately counts snapshot
bytes including extra sends. Neither benchmark measures browser frame rate or production throughput.

The final section of `pnpm bench` measures Ritmo separately. It reports the median of 31
blocks of 500 iterations after five warm-up blocks. On Node 26.15.0 with ten idle players,
one server tick including the room view and periodic snapshot construction took 2.33 µs.
One client correction with a checkpoint and 12 predicted ticks took 28.79 µs.
These local timings exclude rendering, network I/O and binary encoding. The client benchmark measures prediction alone. It excludes playback and browser rendering.

For a real transport check, run `pnpm test:e2e` or start the Bun server and run
`node scripts/smoke.ts ws://127.0.0.1:3001/ws`. The latter accepts only local addresses.
It checks JSON and binary agreement, host transfer and reconnect, then drives ten clients
through 2,510 commands and compares their common server snapshots tick by tick.

Add `--lateness` to measure for ten seconds how late snapshots arrive against a 60 Hz grid.
On local workerd the deadline timer moved the median from about 5 ms to 1.5 ms and the
95th percentile from about 9 ms to 2.3 ms. Production timers were not measured.
