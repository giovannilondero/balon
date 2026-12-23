import assert from "node:assert/strict";
import { test } from "node:test";
import { roomCode } from "../client/room-code.ts";

const sites = ["https://balon.example", "http://127.0.0.1:3190", "http://192.168.1.25:3190"];

test("roomCode accetta codice nudo o link della stessa origine", () => {
  for (const origin of sites) {
    assert.equal(roomCode(" a4Bz ", origin), "A4BZ");
    assert.equal(roomCode(origin + "/?p=a4Bz", origin), "A4BZ");
    assert.equal(roomCode(origin + "/?p=A4BZ&server=here", origin), "A4BZ");
    assert.equal(roomCode(origin + "/play?p=ABCD", origin), "ABCD");
  }
});

test("roomCode rifiuta origini altrui, codici malformati e testo qualsiasi", () => {
  for (const origin of sites) {
    for (const from of [...sites, "https://example.invalid"]) {
      if (from !== origin) assert.equal(roomCode(from + "/?p=ABCD", origin), undefined);
    }
    for (const suffix of ["/?p=AB", "/?p=ABCD2", "/?p=ABC", "/?q=ABCD"]) {
      assert.equal(roomCode(origin + suffix, origin), undefined);
    }
  }
  for (const raw of ["", "   ", "ABCDE", "not a url"]) {
    assert.equal(roomCode(raw, sites[0]), undefined);
  }
});
