/**
 * Descrizioni dei dati, senza librerie: finiscono nel bundle del client. Ognuna sa riconoscere un valore
 * (`is`, senza copie), rileggerlo ripulito dalle chiavi in più (`read`) e descriversi in JSON Schema (`json`).
 * Accettano gli stessi valori degli schemi Effect in tests/reference, con cui i test le confrontano.
 */
import { BOT_LEVELS } from "./rules.ts";

type Path = readonly PropertyKey[];
export interface Issue { readonly message: string; readonly path: Path }

export interface Type<T> {
  readonly is: (u: unknown) => u is T;
  /** Copia del valore con le sole chiavi descritte; gli errori si accumulano in `issues`. */
  readonly read: (u: unknown, path: Path, issues: Issue[]) => unknown;
  readonly json: Readonly<Record<string, unknown>>;
}
export type Of<S> = S extends Type<infer T> ? T : never;

const isRecord = (u: unknown): u is Record<string, unknown> => typeof u === "object" && u !== null && !Array.isArray(u);
const fail = (issues: Issue[], path: Path, message: string) => void issues.push({ message, path });

function scalar<T>(expected: string, json: Type<T>["json"], is: (u: unknown) => boolean): Type<T> {
  return {
    is: is as Type<T>["is"],
    read: (u, path, issues) => is(u) ? u : fail(issues, path, `Expected ${expected}`),
    json,
  };
}

export const Text = scalar<string>("string", { type: "string" }, u => typeof u === "string");
export const Bool = scalar<boolean>("boolean", { type: "boolean" }, u => typeof u === "boolean");
export const Finite = scalar<number>("a finite number", { type: "number" }, Number.isFinite);
export const intBetween = (minimum: number, maximum: number) => scalar<number>(
  `an integer between ${minimum} and ${maximum}`, { type: "integer", minimum, maximum },
  u => Number.isInteger(u) && (u as number) >= minimum && (u as number) <= maximum,
);
export const Int = intBetween(Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
export const literals = <const L extends readonly (string | number | boolean)[]>(...values: L) =>
  scalar<L[number]>(values.join(" | "), { type: typeof values[0], enum: values }, u => values.includes(u as L[number]));

export const nullOr = <T>(type: Type<T>): Type<T | null> => ({
  is: (u): u is T | null => u === null || type.is(u),
  read: (u, path, issues) => u === null ? null : type.read(u, path, issues),
  json: { anyOf: [type.json, { type: "null" }] },
});

/** Una chiave che può mancare, ma non valere undefined. */
export const optional = <T>(type: Type<T>) => ({ ...type, optional: true as const });

type Fields = Readonly<Record<string, Type<any> & { readonly optional?: true }>>;
type OptionalKey<F> = { [K in keyof F]: F[K] extends { readonly optional: true } ? K : never }[keyof F];
type Fuse<T> = { [K in keyof T]: T[K] };
type Shape<F> = Fuse<{ readonly [K in Exclude<keyof F, OptionalKey<F>>]: Of<F[K]> } & { readonly [K in OptionalKey<F>]?: Of<F[K]> }>;

/** Le chiavi in più sono ammesse: `is` le ignora, `read` le toglie. */
export function struct<const F extends Fields>(fields: F): Type<Shape<F>> & { readonly fields: F } {
  const entries = Object.entries(fields);
  return {
    fields,
    is: (u): u is Shape<F> => {
      if (!isRecord(u)) return false;
      for (const [key, type] of entries) if (key in u ? !type.is(u[key]) : !type.optional) return false;
      return true;
    },
    read(u, path, issues) {
      if (!isRecord(u)) return fail(issues, path, "Expected object");
      const out: Record<string, unknown> = {};
      for (const [key, type] of entries) {
        if (key in u) out[key] = type.read(u[key], [...path, key], issues);
        else if (!type.optional) fail(issues, [...path, key], "Missing key");
      }
      return out;
    },
    json: {
      type: "object",
      properties: Object.fromEntries(entries.map(([key, type]) => [key, type.json])),
      required: entries.flatMap(([key, type]) => type.optional ? [] : key),
      additionalProperties: true,
    },
  };
}

// Array.from e il ciclo per indice visitano anche i buchi, che `every` salterebbe.
export const list = <T>(item: Type<T>): Type<T[]> => ({
  is(u): u is T[] {
    if (!Array.isArray(u)) return false;
    for (let i = 0; i < u.length; i++) if (!item.is(u[i])) return false;
    return true;
  },
  read: (u, path, issues) => Array.isArray(u)
    ? Array.from(u, (value, i) => item.read(value, [...path, i], issues))
    : fail(issues, path, "Expected array"),
  json: { type: "array", items: item.json },
});

export const tuple = <const T extends readonly unknown[]>(...items: { [K in keyof T]: Type<T[K]> }): Type<{ -readonly [K in keyof T]: T[K] }> => ({
  is: (u): u is { -readonly [K in keyof T]: T[K] } =>
    Array.isArray(u) && u.length === items.length && items.every((item, i) => item.is(u[i])),
  read(u, path, issues) {
    if (!Array.isArray(u)) return fail(issues, path, "Expected array");
    for (let i = items.length; i < u.length; i++) fail(issues, [...path, i], "Unexpected item");
    return items.map((item, i) => item.read(u[i], [...path, i], issues));
  },
  json: { type: "array", prefixItems: items.map(item => item.json), minItems: items.length, maxItems: items.length },
});

export const record = <T>(item: Type<T>): Type<Record<string, T>> => ({
  is: (u): u is Record<string, T> => isRecord(u) && Object.keys(u).every(key => item.is(u[key])),
  // fromEntries crea la proprietà anche per la chiave "__proto__", che un'assegnazione perderebbe.
  read: (u, path, issues) => isRecord(u)
    ? Object.fromEntries(Object.keys(u).map(key => [key, item.read(u[key], [...path, key], issues)]))
    : fail(issues, path, "Expected object"),
  json: { type: "object", additionalProperties: item.json },
});

/** Unione di struct distinte dal valore letterale di `tag`. */
export function variants<const Tag extends string, const V extends Readonly<Record<string, Fields>>>(tag: Tag, cases: V) {
  type Value = { [K in keyof V]: { readonly [P in Tag]: K } & Shape<V[K]> }[keyof V];
  const types = new Map<unknown, Type<unknown>>(
    Object.entries(cases).map(([name, fields]) => [name, struct({ [tag]: literals(name), ...fields })]),
  );
  const pick = (u: unknown) => isRecord(u) ? types.get(u[tag]) : undefined;
  const type: Type<Value> = {
    is: (u): u is Value => pick(u)?.is(u) ?? false,
    read(u, path, issues) {
      const found = pick(u);
      return found ? found.read(u, path, issues) : fail(issues, path, `Unknown ${tag}`);
    },
    json: { anyOf: [...types.values()].map(t => t.json) },
  };
  return type;
}

export const Team = literals("red", "blue");
export const BotLevel = literals(...BOT_LEVELS);
export const Match = literals("warmup", "running", "ended");
export const Phase = literals("kickoff", "play", "goal");
export const Pair = tuple(Finite, Finite);

export const GoalRecord = struct({
  time: Finite,
  team: Team,
  scorerId: nullOr(Text),
  scorerName: nullOr(Text),
  own: Bool,
});

export const PlayerStats = struct({
  id: Text,
  name: Text,
  team: Team,
  goals: Finite,
  ownGoals: Finite,
  kicks: Finite,
  touches: Finite,
});

export const MatchSummary = struct({
  winner: nullOr(Team),
  score: Pair,
  golden: Bool,
  duration: Finite,
  goals: list(GoalRecord),
  players: list(PlayerStats),
  possessionRed: Finite,
  mvpId: nullOr(Text),
});
