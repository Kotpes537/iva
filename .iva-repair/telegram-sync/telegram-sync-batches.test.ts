import assert from "node:assert/strict";
import test from "node:test";
import { messageBatches } from "./telegram-sync-batches.ts";

await test("splits without dropping messages or truncating text", () => {
  const messages = [3, 1, 2].map((id) => ({ id, text: "x".repeat(5000) }));
  const batches = messageBatches(messages, 0, 6000);
  assert.equal(batches.length, 3);
  assert.deepEqual(batches.flat().map((item) => item.id), [1, 2, 3]);
  assert.ok(batches.flat().every((item) => item.text.length === 5000));
  // Only the completed first batch is committed before a later failure.
  const cursor = batches[0].at(-1)!.id;
  assert.deepEqual(messageBatches(messages, cursor, 6000).flat().map((item) => item.id), [2, 3]);
});

await test("empty and already processed input require no analysis", () => {
  assert.deepEqual(messageBatches([], 0), []);
  assert.deepEqual(messageBatches([{ id: 1 }], 1), []);
});

await test("rejects oversized records and counts UTF-8 bytes", () => {
  assert.throws(() => messageBatches([{ id: 1, text: "\u044f".repeat(100) }], 0, 150), /cursor preserved/);
});
