import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
const data = mkdtempSync(join(tmpdir(), "night-giga-"));
Object.assign(process.env, {
  ASSISTANT_DATA_DIR: data,
  ASSISTANT_VAULT_DIR: data,
  MODEL_PROVIDER: "gigachat",
  GIGACHAT_API_KEY: "mock",
  IVA_GIGACHAT_NIGHT_DIAGNOSTICS: "1",
});
const { callBySchema, NightOutputError, ceiling } =
  await import("./night-call.ts");
const orig = globalThis.fetch;
after(() => {
  globalThis.fetch = orig;
  rmSync(data, { recursive: true, force: true });
});
const good = '{"gist":"test"}';
const ask = () =>
  callBySchema({
    skill: "Return JSON",
    input: {},
    signal: AbortSignal.timeout(3000),
    schema: z.object({ gist: z.string() }),
  });
function mock(reason: string, content: string) {
  let n = 0;
  globalThis.fetch = async (_, init) => {
    assert.equal(
      JSON.parse(String(init?.body)).response_format.type,
      "json_object",
    );
    n++;
    const frame = {
      id: "sim",
      created: 1,
      model: "test",
      object: "chat.completion.chunk",
      choices: [
        {
          index: 0,
          delta: { role: "assistant", content: n === 1 ? content : good },
          finish_reason: n === 1 ? reason : "stop",
        },
      ],
      usage: { prompt_tokens: 22, completion_tokens: 1, total_tokens: 23 },
    };
    return new Response(
      "data: " + JSON.stringify(frame) + "\n\ndata: [DONE]\n\n",
      { headers: { "Content-Type": "text/event-stream" } },
    );
  };
  return () => n;
}
for (const [reason, body, marker] of [
  ["content_filter", "", "content_filter"],
  ["content_filter", good, "content_filter"],
  ["length", good, "length"],
  ["stop", " ", "empty_output"],
]) {
  void test("GigaChat " + marker + " " + body.length, async () => {
    const count = mock(reason, body);
    const before = ceiling.calls;
    await assert.rejects(
      ask(),
      (e) => e instanceof NightOutputError && e.message.includes(marker),
    );
    assert.equal(count(), 1);
    assert.equal(ceiling.calls, before + 1);
  });
}
void test("GigaChat repairs a schema mismatch", async () => {
  const n = mock("stop", '{"gist":3}');
  assert.equal((await ask()).gist, "test");
  assert.equal(n(), 2);
});
void test("GigaChat diagnostics can be disabled", async () => {
  process.env.IVA_GIGACHAT_NIGHT_DIAGNOSTICS = "0";
  const n = mock("stop", "");
  assert.equal((await ask()).gist, "test");
  assert.equal(n(), 2);
});
