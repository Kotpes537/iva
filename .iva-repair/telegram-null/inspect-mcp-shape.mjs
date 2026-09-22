import { readFileSync } from "node:fs";
import { Client } from "/root/iva/current/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import { StreamableHTTPClientTransport } from "/root/iva/current/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js";

const token = readFileSync("/root/iva/data/telegram-userbot.token", "utf8").trim();
const client = new Client({ name: "iva-repair-probe", version: "1" });
const transport = new StreamableHTTPClientTransport(new URL("http://127.0.0.1:8724/mcp"), {
  requestInit: { headers: { Authorization: `Bearer ${token}` } },
});

await client.connect(transport);
try {
  const tools = await client.listTools();
  const tool = tools.tools.find((entry) => entry.name === "list_messages");
  const result = await client.callTool({
    name: "list_messages",
    arguments: {
      chat_id: "131574050",
      limit: 1,
      search_query: null,
      from_date: null,
      to_date: null,
      account: null,
    },
  });
  const shape = (value) => {
    if (Array.isArray(value)) return value.map(shape);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, key === "text" ? { type: "string", length: String(item).length } : shape(item)]),
      );
    }
    return { type: typeof value };
  };
  const textBlock = result.content?.find((item) => item.type === "text");
  let parsedText = null;
  try {
    parsedText = textBlock ? JSON.parse(textBlock.text) : null;
  } catch {
    parsedText = { unparsable: true };
  }
  console.log(JSON.stringify({
    nullable: Object.fromEntries(
      ["search_query", "from_date", "to_date", "account"].map((name) => [
        name,
        tool?.inputSchema?.properties?.[name] ?? null,
      ]),
    ),
    isError: result.isError ?? false,
    result: shape(result),
    parsedText: shape(parsedText),
  }, null, 2));
} finally {
  await client.close();
}
