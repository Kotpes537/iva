import { defineMcpClientConnection } from "eve/connections";

// Telegram account access is intentionally read-only. The service itself is
// bound to 127.0.0.1, so it cannot be reached from the public internet.
export default defineMcpClientConnection({
  url: process.env.TELEGRAM_MCP_URL ?? "http://127.0.0.1:8765/mcp",
  description:
    "Read-only access to the owner's Telegram account. Use only when the owner explicitly asks to inspect a chat or its history. Never send, edit, delete, or manage Telegram content.",
  tools: {
    allow: [
      "list_chats",
      "get_chat",
      "get_full_chat",
      "list_topics",
      "get_messages",
      "list_messages",
      "search_messages",
      "get_history",
      "get_message_read_by",
    ],
  },
});
