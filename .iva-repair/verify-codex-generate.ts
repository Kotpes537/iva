import { generateText } from 'ai';
import { makeCodexModel } from '../agent/provider.ts';
const result = await generateText({ model: makeCodexModel('gpt-5.6-luna'),
  system: 'Reply briefly.', prompt: 'Reply with exactly OK.',
  maxRetries: 0, abortSignal: AbortSignal.timeout(45000) });
console.log(JSON.stringify({ text: result.text, finishReason: result.finishReason, usage: result.usage }));
