import { Clock, Command, type Query, type System } from "@typeonce/ritmo";
import { emptyStats, resolveField, type GameEvent, type GameState, type PlayerState } from "./rules.ts";
import { Control, Correction, Cpu, Field, Game, Level, Match, Out, Player, Slot, Time } from "./schema.ts";

export const players = Game.Query({ selection: { slot: Game.Query.read(Slot), player: Game.Query.write(Player) } });
export const readPlayers = Game.Query({ selection: { slot: Game.Query.read(Slot), player: Game.Query.read(Player) } });
export const machines = { match: Game.System.machine(Match) };
export const nextMachines = { match: Game.System.nextState(Match) };
export const readField = { field: Game.System.readResource(Field), time: Game.System.readResource(Time) };
export const resources = { field: Game.System.writeResource(Field), time: readField.time };
export const commands = Command.allow(Command.spawns(Player, Slot, Cpu), Command.despawns(Player, Slot, Cpu));

type Board = Omit<GameState, "players" | "tick" | "match">;
export function board({ players: _players, tick: _tick, match: _match, ...field }: Query.ReadonlyValue<GameState>) {
  return field;
}

// Gli urti e i calci simultanei si risolvono nell'ordine degli slot, anche se
// una sostituzione ha cambiato l'ordine delle entità nel mondo.
export function lineup(query: Pick<System.QueryIteration<typeof readPlayers>, "each">) {
  const result: PlayerState[] = [];
  for (const { count, player, slot } of query.each()) {
    for (let i = 0; i < count; i++) result[slot[i]] = { ...player[i] };
  }
  return result;
}

// Il risolutore lavora su dischi propri. Le celle Ritmo restano immutabili
// fino alla pubblicazione del risultato, anche durante un rewind.
export function draft(field: Query.ReadonlyValue<Board>, tick: number, match: GameState["match"], players: PlayerState[]): GameState {
  const { stats, summary } = field;
  return {
    ...field, tick, match, players, ball: { ...field.ball }, score: { ...field.score },
    stats: { ...stats, goals: [...stats.goals], possession: { ...stats.possession }, players: { ...stats.players } },
    summary: summary && { ...summary, score: [...summary.score], goals: [...summary.goals], players: [...summary.players] },
  };
}

export function publish(query: System.QueryIteration<typeof players>, next: PlayerState[]) {
  for (const { count, player, slot } of query.each()) {
    for (let i = 0; i < count; i++) player[i] = next[slot[i]];
  }
}

export const View = Game.Inspector("Balon/View", {
  queries: { players: readPlayers, bots: Game.Query({ selection: { player: Game.Query.read(Player) }, with: [Cpu] }) }, machines,
  resources: { ...readField, level: Game.System.readResource(Level) },
}, ({ queries, resources, machines }) => {
  const bots: string[] = [];
  for (const { count, player } of queries.bots.each()) {
    for (let i = 0; i < count; i++) bots.push(player[i].id);
  }
  return {
    state: { ...resources.field.get(), players: lineup(queries.players), tick: resources.time.get().step, match: machines.match.get()._tag },
    level: resources.level.get(),
    bots,
  };
});

export const ApplyInput = Game.System("Balon/ApplyInput", {
  queries: { players }, events: { input: Game.System.readEvent(Control) },
}, ({ queries, events }) => {
  const inputs = events.input.all();
  if (!inputs.length) return;
  for (const { count, player } of queries.players.each()) {
    for (let i = 0; i < count; i++) {
      const p = player[i];
      const cmd = inputs.findLast(c => c.id === p.id);
      if (cmd && !p.away) player[i] = { ...p, input: cmd.input };
    }
  }
});

export const Advance = Clock.system(Game, { name: "Balon/Advance", resource: Time });
export const Play = Game.System("Balon/Play", {
  queries: { players }, resources, machines, nextMachines, events: { out: Game.System.writeEvent(Out) },
}, ({ queries, resources, machines, nextMachines, events }) => {
  const match = machines.match.get()._tag;
  const state = draft(resources.field.get(), resources.time.get().step, match, lineup(queries.players));
  const produced: GameEvent[] = [];
  resolveField(state, produced);
  if (match === "running" && state.match === "ended") nextMachines.match.transition({ from: "running", to: "ended" });
  publish(queries.players, state.players);
  resources.field.set(board(state));
  for (const event of produced) events.out.emit(event);
});

// La correzione di rete è una vista parziale del mondo. La CPU resta sul
// server e il client riparte dai suoi ultimi comandi confermati.
const Correct = Game.System("Balon/Correct", {
  queries: { players }, commands,
  resources: { ...resources, time: Game.System.writeResource(Time) },
  events: { correction: Game.System.readEvent(Correction) },
}, ({ queries, resources, events, commands }) => {
  const next = events.correction.all()[0];
  if (!next) return;
  const size = queries.players.count();
  for (const { count, player, slot, entities } of queries.players.each()) {
    for (let i = 0; i < count; i++) {
      const p = next.players[slot[i]];
      if (p) player[i] = p;
      else commands.despawn(entities[i]);
    }
  }
  for (let i = size; i < next.players.length; i++) {
    commands.spawn(Game.Command.spawn([Player, next.players[i]], [Slot, i]));
  }
  resources.time.update(t => ({ ...t, step: next.tick }));
  // Nessuna statistica speculativa sopravvive a una correzione.
  resources.field.set(board({ ...next, stats: emptyStats(), summary: null, lastTouch: null }));
});

export const correct = Game.Schedule(Correct, Game.Schedule.applyDeferred());
