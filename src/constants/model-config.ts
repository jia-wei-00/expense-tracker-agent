import type { TAppBindings } from "@/types/common";

// GEMINI
export const getGeminiConfig = (env: TAppBindings) => ({
  apiKey: env.GEMINI_API_KEY,
  baseURL:
    env.GOOGLE_GENERATIVE_BASE_URL ||
    "https://generativelanguage.googleapis.com/v1beta/openai/",
  model: env.GOOGLE_GENERATIVE_AI_MODEL || "gemini-3.5-flash-lite",
});

// DEEPSEEK: the model always comes from the wrangler.jsonc vars.
export const getDeepSeekConfig = (env: TAppBindings) => ({
  apiKey: env.DEEPSEEK_API_KEY,
  model: env.DEEPSEEK_MODEL,
});

// QWEN: base URL and model always come from the wrangler.jsonc vars.
export const getQwenConfig = (env: TAppBindings) => ({
  apiKey: env.QWEN_API_KEY,
  baseURL: env.QWEN_BASE_URL,
  model: env.QWEN_MODEL,
});
