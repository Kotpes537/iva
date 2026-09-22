import { readFileSync } from 'node:fs';
import { generateText } from '/root/iva/current/node_modules/ai/dist/index.js';
import { makeCodexModel } from '/root/iva/current/agent/provider.ts';

const token = process.env.TELEGRAM_MCP_TOKEN?.trim() || readFileSync('/root/iva/data/telegram-userbot.token', 'utf8').trim();
const health = await fetch('http://127.0.0.1:8724/healthz', {
  headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000),
});
console.log('USERBOT_HEALTH', health.status, await health.text());
try {
  const result = await generateText({
    model: makeCodexModel(), prompt: 'Reply with exactly OK.',
    abortSignal: AbortSignal.timeout(60000),
  });
  console.log('MODEL_SMOKE', result.text.trim() === 'OK' ? 'OK' : 'nonempty=' + Boolean(result.text.trim()));
} catch (error) {
  console.error('MODEL_SMOKE_FAILED', error.name, error.statusCode ?? '', error.message.slice(0, 400), error.cause?.message?.slice(0, 400));
  process.exitCode = 1;
}
