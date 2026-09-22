#!/usr/bin/env node

const allowed = String(process.env.TELEGRAM_ALLOWED_USER_IDS || "")
  .split(/[\s,]+/u)
  .map((value) => Number(value))
  .filter((value) => Number.isSafeInteger(value) && value > 0);
const userId = allowed[0];
const secret = process.env.TELEGRAM_WEBHOOK_SECRET_TOKEN;
const requestedThreadId = Number(process.env.TELEGRAM_SELF_TEST_THREAD_ID || "");
const messageThreadId = Number.isSafeInteger(requestedThreadId) && requestedThreadId > 0 ? requestedThreadId : undefined;

if (!userId) throw new Error("TELEGRAM_ALLOWED_USER_IDS is missing");
if (!secret) throw new Error("TELEGRAM_WEBHOOK_SECRET_TOKEN is missing");

const now = Date.now();
const response = await fetch("http://127.0.0.1:8723/eve/v1/telegram", {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "x-telegram-bot-api-secret-token": secret,
  },
  body: JSON.stringify({
    update_id: Math.max(1, now % 2147483647),
    message: {
      message_id: Math.max(1, (now + 17) % 2147483647),
      date: Math.floor(now / 1000),
      chat: { id: userId, type: "private", first_name: "Alexey" },
      from: { id: userId, is_bot: false, first_name: "Alexey" },
      text: "Reply exactly: Iva is working",
      ...(messageThreadId ? { message_thread_id: messageThreadId, is_topic_message: true } : {}),
    },
  }),
  signal: AbortSignal.timeout(15000),
});

console.log(JSON.stringify({ ok: response.ok, status: response.status }));
if (!response.ok) process.exitCode = 1;
