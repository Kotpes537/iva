import { defineAgent } from "eve";
import { z } from "zod";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  compatibleThinkingEffort,
  makeCodexModel,
  makeGeminiModel,
  providerConfig,
  providerName,
  withReasoningStripped,
} from "../../provider.js";

// Planner must use the same provider as the parent agent. Keeping it pinned to
// Ollama makes a Codex/Gemini main session fail halfway through delegation.
const textModel =
  providerName === "codex"
    ? makeCodexModel()
    : providerName === "gemini"
      ? makeGeminiModel()
      : createOpenAICompatible({
          name: `iva-planner-${providerName}`,
          baseURL: providerConfig.baseURL,
          apiKey: providerConfig.apiKey,
          includeUsage: true,
        })(providerConfig.textModel);

export default defineAgent({
  description:
    "Разбивает крупную цель пользователя на конкретные выполнимые шаги. " +
    "Делегируй сюда, когда задача большая и её нужно декомпозировать на план.",
  model: withReasoningStripped(textModel),
  reasoning: compatibleThinkingEffort,
  modelContextWindowTokens: providerConfig.contextWindow,
  // Task-mode: при делегировании возвращает структурированный план.
  outputSchema: z.object({
    goal: z.string(),
    steps: z.array(
      z.object({
        title: z.string(),
        detail: z.string(),
        priority: z.enum(["low", "med", "high"]),
      }),
    ),
  }),
});
