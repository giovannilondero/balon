import { test } from "node:test";
import assert from "node:assert/strict";
import { isClientMessage, parseClientMessage } from "../shared/messages.ts";

// L'insieme accettato è un contratto con i client già distribuiti: questa tabella non cambia.
const ACCEPTED = [
  '{"t":"hello","token":"a","v":2}',
  '{"t":"ping","c":1,"r":5}',
  '{"t":"input","i":[0.5,-1e300,1]}',
  '{"t":"input","i":[0,0,0],"k":-3}',
  '{"t":"input","i":[0,0,0],"k":1.5}',
  '{"t":"start","minutes":-2}',
  '{"t":"create","name":"","kind":"local","minutes":-1}',
  '{"t":"input","i":[0,0,1],"seq":4294967295}',
  '{"t":"input","i":[0,0,1],"asap":true}',
  '{"t":"create","name":"A","kind":"local","minutes":2,"teamSize":5}',
];
const REJECTED = [
  '{"t":"hello","token":"a","binary":2}',
  '{"t":"hello","token":"a","binary":null}',
  '{"t":"input","i":[0,0]}',
  '{"t":"input","i":[0,0,1,1]}',
  '{"t":"input","i":[0,0,true]}',
  '{"t":"create","name":"A","kind":"local","minutes":2,"teamSize":2.5}',
  '{"t":"create","name":"A","kind":"local","minutes":2,"teamSize":6}',
  '{"t":"create","name":"A","kind":"local","minutes":2,"teamSize":0}',
  '{"t":"create","name":"A","kind":"local","minutes":2,"cpu":null}',
  '{"t":"input","i":[0,0,1],"seq":0}',
  '{"t":"input","i":[0,0,1],"seq":1.5}',
  '{"t":"input","i":[0,0,1],"seq":4294967296}',
  '{"t":"input","i":[0,0,1],"asap":false}',
  '{"t":"ping","c":1e999}',
  '{"t":"input","i":[1e999,0,0]}',
  '{"t":"constructor"}',
  '{"t":"__proto__"}',
  '{"t":["list"]}',
];

test("i messaggi del client accettati restano accettati, chiavi in più comprese", () => {
  for (const raw of ACCEPTED) assert.deepEqual(parseClientMessage(raw), JSON.parse(raw), raw);
});

test("i messaggi del client rifiutati restano rifiutati", () => {
  for (const raw of REJECTED) assert.equal(parseClientMessage(raw), null, raw);
  // Una chiave facoltativa può mancare, non valere undefined.
  assert.equal(isClientMessage({ t: "start", minutes: undefined }), false);
  assert.equal(isClientMessage({ t: "hello", token: "a", binary: undefined }), false);
  assert.equal(isClientMessage({ t: "input", i: [0, 0, 0], seq: undefined }), false);
});
