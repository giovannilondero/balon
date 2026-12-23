import assert from "node:assert/strict";
import { test } from "node:test";
import { formation, seats } from "../client/formation.ts";

test("seats dice persone e bot al singolare e al plurale", () => {
  assert.equal(seats(0, 2, true), "0 persone · 2 bot");
  assert.equal(seats(1, 1, true), "1 persona · 1 bot");
  assert.equal(seats(2, 4, true), "2 persone · 4 bot");
  assert.equal(seats(0, 2, false), "0 people · 2 bots");
  assert.equal(seats(1, 1, false), "1 person · 1 bot");
  assert.equal(seats(2, 4, false), "2 people · 4 bots");
});

test("formation segna come persone solo i primi posti umani", () => {
  for (let size = 1; size <= 5; size++) {
    for (const humans of [0, 1, 2]) {
      for (const it of [true, false]) {
        const html = formation(size, humans, it);
        const pieces = [...html.matchAll(/class="piece([^"]*)"/g)];
        assert.equal(pieces.length, size * 2, `size ${size}`);
        pieces.forEach(([, classes], i) => {
          assert.equal(/\bperson\b/.test(classes), i < humans, `size ${size}, humans ${humans}, posto ${i}`);
        });
        assert.ok(html.includes(seats(humans, size * 2 - humans, it)));
      }
    }
  }
});
