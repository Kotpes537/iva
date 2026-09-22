import { createParser } from "eventsource-parser";

// Codex only accepts SSE; SDK generate calls still need a Responses JSON body.
export async function collectCodexResponse(response: Response): Promise<Response> {
  if (!response.ok) return response;
  if (response.headers.get("content-type")?.toLowerCase().includes("application/json")) return response;
  if (!response.body) throw new Error("Codex response stream has no body");
  // Some endpoints and test transports omit or mislabel the content type.
  const probe = response.clone().body!.getReader();
  const probeDecoder = new TextDecoder();
  let leading = "";
  try {
    while (!leading.trimStart() && leading.length < 4096) {
      const next = await probe.read();
      if (next.done) break;
      leading += probeDecoder.decode(next.value, { stream: true });
    }
  } finally {
    void probe.cancel().catch(() => {});
    probe.releaseLock();
  }
  if (/^[\[{]/u.test(leading.trimStart())) return response;
  let result: Record<string, unknown> | undefined;
  let failed = false;
  const output = new Map<number, unknown>();
  const parser = createParser({
    maxBufferSize: 16 * 1024 * 1024,
    onEvent(event) {
      if (event.data === "[DONE]") return;
      const data = JSON.parse(event.data);
      if (data.type === "response.output_item.done") output.set(data.output_index, data.item);
      if (["response.completed", "response.incomplete"].includes(data.type)) {
        result = data.response;
        if (result && (!Array.isArray(result.output) || result.output.length === 0) && output.size) {
          result.output = [...output.entries()].sort(([a], [b]) => a - b).map(([, item]) => item);
        }
      } else if (data.type === "response.failed" || data.type === "error") {
        failed = true;
        result = { error: { message: "Codex stream reported a provider failure", type: "upstream_error" } };
      }
    },
  });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  try {
    while (!result) {
      const { done, value } = await reader.read();
      if (done) {
        parser.feed(decoder.decode());
        break;
      }
      parser.feed(decoder.decode(value, { stream: true }));
    }
    if (!result) throw new Error("Codex stream ended without a terminal response");
    return Response.json(result, { status: failed ? 502 : 200 });
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
