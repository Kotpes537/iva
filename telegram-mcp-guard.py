#!/usr/bin/env python3
"""Local allowlist guard in front of the Telegram MCP endpoint."""

import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


UPSTREAM = os.environ.get("TELEGRAM_MCP_URL", "http://127.0.0.1:8765/mcp")
HOST = os.environ.get("TELEGRAM_MCP_GUARD_HOST", "127.0.0.1")
PORT = int(os.environ.get("TELEGRAM_MCP_GUARD_PORT", "8766"))
ALLOWED_CHAT_IDS = {
    item.strip()
    for item in os.environ.get("TELEGRAM_READ_ALLOWED_CHAT_IDS", "").split(",")
    if item.strip()
}
READ_TOOLS = {"get_messages", "list_messages", "search_messages", "get_history"}
MAX_LIMIT = 100


def error_response(request_id, message):
    return json.dumps(
        {"jsonrpc": "2.0", "id": request_id, "error": {"code": -32602, "message": message}}
    ).encode()


def filter_tools_list(body: bytes) -> bytes:
    """Hide every upstream tool except the four guarded read operations."""
    try:
        text = body.decode("utf-8")
        if "event: message" not in text:
            return body
        prefix, payload = text.split("data: ", 1)
        data, suffix = payload.split("\n\n", 1)
        message = json.loads(data)
        tools = message.get("result", {}).get("tools")
        if isinstance(tools, list):
            message["result"]["tools"] = [tool for tool in tools if tool.get("name") in READ_TOOLS]
            return (prefix + "data: " + json.dumps(message, ensure_ascii=False) + "\n\n" + suffix).encode()
    except (UnicodeDecodeError, ValueError, KeyError):
        pass
    return body


class Guard(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        return

    def do_GET(self):
        self.send_error(405)

    def do_POST(self):
        if self.path != "/mcp":
            self.send_error(404)
            return

        length = int(self.headers.get("Content-Length", "0"))
        raw_body = self.rfile.read(length)
        try:
            request_json = json.loads(raw_body)
        except ValueError:
            self._respond(400, b'{"error":"invalid JSON"}', "application/json")
            return

        method = request_json.get("method")
        params = request_json.get("params") or {}
        request_id = request_json.get("id")

        if method == "tools/call":
            tool_name = params.get("name")
            arguments = params.get("arguments") or {}
            chat_id = str(arguments.get("chat_id", "")).strip()
            if tool_name not in READ_TOOLS:
                self._respond(200, error_response(request_id, "Telegram tool is not permitted."), "application/json")
                return
            if not chat_id or chat_id not in ALLOWED_CHAT_IDS:
                self._respond(200, error_response(request_id, "Chat is not in the server allowlist."), "application/json")
                return
            for key in ("limit", "page_size"):
                if key in arguments:
                    try:
                        arguments[key] = min(max(1, int(arguments[key])), MAX_LIMIT)
                    except (TypeError, ValueError):
                        arguments[key] = 20
            # Eve can serialise an omitted optional string as an empty value.
            # telegram-mcp treats that as an unknown account instead of default.
            if not str(arguments.get("account", "")).strip():
                arguments.pop("account", None)
            params["arguments"] = arguments
            request_json["params"] = params
            raw_body = json.dumps(request_json, ensure_ascii=False).encode()

        headers = {
            "Content-Type": self.headers.get("Content-Type", "application/json"),
            "Accept": self.headers.get("Accept", "application/json, text/event-stream"),
            "MCP-Protocol-Version": self.headers.get("MCP-Protocol-Version", "2025-06-18"),
        }
        if self.headers.get("mcp-session-id"):
            headers["mcp-session-id"] = self.headers["mcp-session-id"]

        try:
            upstream_request = Request(UPSTREAM, data=raw_body, headers=headers, method="POST")
            with urlopen(upstream_request, timeout=60) as upstream:
                body = upstream.read()
                if method == "tools/list":
                    body = filter_tools_list(body)
                self.send_response(upstream.status)
                for name in ("Content-Type", "Mcp-Session-Id", "Cache-Control"):
                    if upstream.headers.get(name):
                        self.send_header(name, upstream.headers[name])
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
        except HTTPError as exc:
            self._respond(exc.code, exc.read(), exc.headers.get_content_type())
        except URLError:
            self._respond(502, b'{"error":"Telegram MCP unavailable"}', "application/json")

    def _respond(self, status, body, content_type):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    if not ALLOWED_CHAT_IDS:
        raise SystemExit("TELEGRAM_READ_ALLOWED_CHAT_IDS must not be empty")
    server = ThreadingHTTPServer((HOST, PORT), Guard)
    print(f"Telegram MCP guard listening on http://{HOST}:{PORT}/mcp", flush=True)
    server.serve_forever()
