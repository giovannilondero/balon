import { test } from "node:test";
import assert from "node:assert/strict";
import { stadium } from "../client/paint/pitch.ts";
import { labels, record } from "./recorder.ts";

test("stadium dipinge sui livelli 1, 2 e torna a 0", () => {
  const ops = record(() => stadium());
  assert.deepEqual(ops[0], ["layer", 1]);
  assert.deepEqual(ops.at(-1), ["layer", 0]);
  assert.deepEqual(
    ops.filter((op) => op[0] === "layer").map((op) => op[1]),
    [1, 2, 0],
  );
});

test("stadium disegna i due tabelloni BALÓN", () => {
  const ops = record(() => stadium());
  assert.deepEqual(labels(ops), ["BALÓN", "BALÓN"]);
});

test("stadium è deterministico", () => {
  const first = record(() => stadium());
  const second = record(() => stadium());
  assert.equal(second.length, first.length);
  assert.equal(first.length, 113161);
});
