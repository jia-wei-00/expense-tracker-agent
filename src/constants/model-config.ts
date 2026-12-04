import type { TAppBindings } from "@/types/common";

// GEMINI
export const getGeminiConfig = (env: TAppBindings) => ({
  apiKey: env.GEMINI_API_KEY,
  baseURL:
    env.GOOGLE_GENERATIVE_BASE_URL ||
    "https://generativelanguage.googleapis.com/v1beta/openai/",
  model: env.GOOGLE_GENERATIVE_AI_MODEL || "gemini-3.5-flash-lite",
});

// MERCURY
export const getMercuryConfig = (env: TAppBindings) => ({
  apiKey: env.MERCURY_API_KEY,
  baseURL: env.MERCURY_BASE_URL || "https://api.inceptionlabs.ai/v1",
  model: env.MERCURY_MODEL || "mercury-2",
});

// NVIDIA
export const getNvidiaConfig = (env: TAppBindings) => ({
  apiKey: env.NVIDIA_API_KEY,
  baseURL: env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1",
  model: env.NVIDIA_MODEL || "nvidia/nemotron-3-ultra-550b-a55b",
});

// EMBEDDING
export const getEmbeddingConfig = (env: TAppBindings) => ({
  apiKey: env.GEMINI_API_KEY,
  baseURL:
    env.GOOGLE_GENERATIVE_BASE_URL ||
    "https://generativelanguage.googleapis.com/v1beta/openai/",
  model: env.EMBEDDING_MODEL || "gemini-embedding-2",
});

// GROQ
export const getGroqConfig = (env: TAppBindings) => ({
  apiKey: env.GROQ_API_KEY,
  baseURL:
    env.GOOGLE_GENERATIVE_BASE_URL ||
    "https://generativelanguage.googleapis.com/v1beta/openai/",
  model: env.GROQ_MODEL || "qwen/qwen3.8-27b",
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
