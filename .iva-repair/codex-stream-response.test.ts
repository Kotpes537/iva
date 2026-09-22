import test from "node:test";
import assert from "node:assert/strict";
import { collectCodexResponse } from "./codex-stream-response.ts";

test("collects split UTF-8 SSE into the full Responses object", async () => {
  const expected = { id: "r1", output: [{ text: "Привет" }], usage: { total_tokens: 5 } };
  const bytes = new TextEncoder().encode(`data: ${JSON.stringify({ type: "response.completed", response: expected })}\n\n`);
  const stream = new ReadableStream({ start(c) { for (const byte of bytes) c.enqueue(new Uint8Array([byte])); c.close(); } });
  assert.deepEqual(await (await collectCodexResponse(new Response(stream))).json(), expected);
});
test("does not silently accept a truncated stream", async () => {
  await assert.rejects(collectCodexResponse(new Response('data: {"type":"response.created"}\n\n')), /without a terminal/);
});
test("HTTP failures pass through unchanged", async () => {
  const response = new Response("denied", { status: 401 });
  assert.equal(await collectCodexResponse(response), response);
});
test("stream provider failures remain failures", async () => {
  const response = await collectCodexResponse(new Response('data: {"type":"response.failed"}\n\n'));
  assert.equal(response.status, 502);
});
test("restores output items when terminal response omits them", async () => {
  const item = { type: "message", content: [{ type: "output_text", text: "OK" }] };
  const events = [{ type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { output: [], usage: {} } }];
  const response = await collectCodexResponse(new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('')));
  assert.deepEqual((await response.json()).output, [item]);
});
