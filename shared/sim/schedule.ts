import { Random } from "@typeonce/ritmo";
import { BotBrain, idleBrain, type BotView } from "./bot.ts";
import {
  Advance, ApplyInput, Play, board, commands, draft, lineup, machines, nextMachines,
  players, publish, readField, readPlayers, resources,
} from "./field.ts";
import { addPlayer, backToWarmup, MAX_PLAYERS, NO_INPUT, startMatch, switchTeam } from "./rules.ts";
import { Cpu, Game, Level, Out, Player, Request, Rng, Slot } from "./schema.ts";

// Un intento alla volta, visibile subito alla lobby senza consumare un tick.
const Lobby = Game.System("Balon/Lobby", {
  queries: { players, roster: Game.Query({ selection: { slot: Game.Query.write(Slot), player: Game.Query.read(Player) } }) },
  machines, nextMachines, commands,
  resources: { ...resources, rng: Game.System.writeResource(Rng), level: Game.System.writeResource(Level) },
  events: { request: Game.System.readEvent(Request), out: Game.System.writeEvent(Out) },
}, ({ queries, resources, events, machines, nextMachines, commands }) => {
  const intent = events.request.all()[0];
  if (!intent) return;
  const match = machines.match.get()._tag;
  const state = draft(resources.field.get(), resources.time.get().step, match, lineup(queries.players));
  switch (intent.type) {
    case "level":
      resources.level.set(intent.level);
      return;
    case "join": {
      if (state.players.some(p => p.id === intent.id)) return;
      if (intent.replace !== undefined) {
        const index = state.players.findIndex(p => p.id === intent.replace);
        if (index < 0) return;
        const out = state.players[index];
        const player = {
          ...out, id: intent.id, name: intent.name, input: NO_INPUT, prevKick: false, kickArmed: false, away: false,
        };
        for (const { count, entities, slot } of queries.roster.each()) {
          for (let i = 0; i < count; i++) {
            if (slot[i] === index) commands.despawn(entities[i]);
          }
        }
        if (intent.cpuTeam) commands.spawn(Game.Command.spawn([Player, player], [Slot, index], [Cpu, idleBrain()]));
        else commands.spawn(Game.Command.spawn([Player, player], [Slot, index]));
        state.players[index] = player;
        return;
      }
      const slot = state.players.length;
      if (slot >= MAX_PLAYERS) return;
      const player = addPlayer(state, intent.id, intent.name, intent.cpuTeam);
      if (intent.cpuTeam) commands.spawn(Game.Command.spawn([Player, player], [Slot, slot], [Cpu, idleBrain()]));
      else commands.spawn(Game.Command.spawn([Player, player], [Slot, slot]));
      return;
    }
    case "leave": {
      const index = state.players.findIndex(p => p.id === intent.id);
      if (index < 0) return;
      for (const { count, entities, slot } of queries.roster.each()) {
        for (let i = 0; i < count; i++) {
          if (slot[i] === index) commands.despawn(entities[i]);
          else if (slot[i] > index) slot[i]--;
        }
      }
      return;
    }
    case "team":
      if (!switchTeam(state, intent.id)) return;
      break;
    case "presence": {
      const player = state.players.find(p => p.id === intent.id);
      if (!player) return;
      player.away = intent.away;
      player.input = NO_INPUT;
      break;
    }
    case "start":
      if (match === "running") return;
      startMatch(state, intent.minutes, Random.draw(resources.rng).next() < 0.5 ? "red" : "blue");
      nextMachines.match.transition({ from: match, to: "running" });
      events.out.emit({ type: "start", tick: state.tick + 1 });
      break;
    case "warmup":
      if (match !== "ended") return;
      backToWarmup(state);
      nextMachines.match.transition({ from: "ended", to: "warmup" });
      break;
  }
  publish(queries.players, state.players);
  resources.field.set(board(state));
});

const Think = Game.System("Balon/Think", {
  queries: {
    lineup: readPlayers,
    players: Game.Query({ selection: {
      player: Game.Query.write(Player), cpu: Game.Query.write(Cpu), slot: Game.Query.read(Slot),
    } }),
  },
  resources: { ...readField, rng: Game.System.writeResource(Rng), level: Game.System.readResource(Level) },
}, ({ queries, resources }) => {
  if (!queries.players.count()) return;
  const rng = Random.draw(resources.rng);
  const { ball, phase, kickoffTeam } = resources.field.get();
  const state: BotView = { ball, phase, kickoffTeam, tick: resources.time.get().step, players: lineup(queries.lineup) };
  queries.players.eachById(({ cpu, player, slot }, i) => {
    const me = state.players[slot[i]];
    const brain = new BotBrain(me.id, resources.level.get(), () => rng.next(), { ...cpu[i] });
    brain.update(state, me);
    cpu[i] = brain.memory;
    player[i] = me;
  });
});

export const lobby = Game.Schedule(Lobby, Game.Schedule.applyStateTransitions());
export const simulate = Game.Schedule(ApplyInput, Think, Advance, Play, Game.Schedule.applyStateTransitions());
