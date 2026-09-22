import { defineMcpClientConnection } from "eve/connections";

// The local guard enforces TELEGRAM_READ_ALLOWED_CHAT_IDS before requests reach
// telegram-mcp. The model receives no write-capable Telegram operations.
export default defineMcpClientConnection({
  url: process.env.TELEGRAM_MCP_GUARD_URL ?? "http://127.0.0.1:8766/mcp",
  description:
    "Read-only Telegram history for owner-approved chats. The server enforces the chat allowlist. Never send, edit, delete, or manage Telegram content.",
  tools: {
    allow: ["get_messages", "list_messages", "search_messages", "get_history"],
  },
});
