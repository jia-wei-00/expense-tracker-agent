import {
  getDeepSeekConfig,
  getGeminiConfig,
  getGroqConfig,
  getMercuryConfig,
  getNvidiaConfig,
  getQwenConfig,
} from "@/constants/model-config";
import type { TAppBindings } from "@/types/common";
import type {
  TBuildModel,
  TBuildOpenAICompatible,
  TLanguageModel,
  TProvider,
  TSwitchProvider,
  TWithFallback,
} from "@/types/utils/model";
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createGoogle } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { defaultSettingsMiddleware, wrapLanguageModel } from "ai";

const PROVIDERS = [
  "gemini",
  "mercury",
  "nvidia",
  "groq",
  "qwen",
  "deepseek",
] as const satisfies readonly TProvider[];

const isProvider = (value: string): value is TProvider =>
  PROVIDERS.some((provider) => provider === value);

/**
 * Returns the language model for `provider`, retried on each fallback in
 * order when every call before it fails. Without an explicit `provider`, they
 * come from the `AI_PROVIDER` var and the comma-separated
 * `AI_FALLBACK_PROVIDER` list (unknown names are ignored; default: Gemini, no
 * fallback).
 */
export const getModel = (props: TSwitchProvider) => {
  const {
    c: { env },
    provider,
    fallback,
  } = props;

  const primary =
    provider ?? (isProvider(env.AI_PROVIDER) ? env.AI_PROVIDER : "gemini");
  const listed = provider
    ? fallback
      ? [fallback]
      : []
    : env.AI_FALLBACK_PROVIDER.split(",")
        .map((name) => name.trim())
        .filter(isProvider);

  let model = buildModel({ provider: primary, env });
  let from = primary;
  for (const to of listed.filter((name) => name !== primary)) {
    model = withFallback({
      model,
      fallback: buildModel({ provider: to, env }),
      from,
      to,
    });
    from = to;
  }
  return model;
};

const buildModel = ({ provider, env }: TBuildModel): TLanguageModel => {
  switch (provider) {
    case "mercury":
      return buildOpenAICompatible({ name: "mercury", env });
    case "nvidia":
      return buildOpenAICompatible({ name: "nvidia", env });
    case "groq":
      const { apiKey: groqKey, model: groqModel } = getGroqConfig(env);
      return createGroq({ apiKey: groqKey })(groqModel);
    case "qwen":
      return buildOpenAICompatible({ name: "qwen", env });
    case "deepseek":
      return buildDeepSeek(env);
    case "gemini":
    default:
      const { apiKey, model } = getGeminiConfig(env);
      return createGoogle({ apiKey })(model);
  }
};

const OPENAI_COMPATIBLE_CONFIGS = {
  mercury: getMercuryConfig,
  nvidia: getNvidiaConfig,
  qwen: getQwenConfig,
};

const buildOpenAICompatible = ({ name, env }: TBuildOpenAICompatible) => {
  const { apiKey, baseURL, model } = OPENAI_COMPATIBLE_CONFIGS[name](env);
  return createOpenAICompatible({
    name,
    baseURL,
    headers: { Authorization: `Bearer ${apiKey}` },
    // Ask for the final usage chunk when streaming, so `metadata.usage` is set.
    includeUsage: true,
    // Qwen 3.x thinks by default; turn it off on every request.
    transformRequestBody:
      name === "qwen"
        ? (body) => ({ ...body, enable_thinking: false })
        : undefined,
  }).chatModel(model);
};

/** DeepSeek V4 thinks by default; turn it off on every call. */
const buildDeepSeek = (env: TAppBindings) => {
  const { apiKey, model } = getDeepSeekConfig(env);
  return wrapLanguageModel({
    model: createDeepSeek({ apiKey })(model),
    middleware: defaultSettingsMiddleware({
      settings: {
        providerOptions: { deepseek: { thinking: { type: "disabled" } } },
      },
    }),
  });
};

/**
 * Sends the same call to `fallback` when `model` fails before responding
 * (rate limit, 5xx, auth, network). A stream that errors after it has started
 * is not retried: its partial output has already reached the client.
 */
const withFallback = ({ model, fallback, from, to }: TWithFallback) => {
  const shouldFallback = (error: unknown, abortSignal?: AbortSignal) => {
    if (abortSignal?.aborted) return false;
    console.warn(
      JSON.stringify({
        message: "model fallback",
        from,
        to,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return true;
  };

  return wrapLanguageModel({
    model,
    middleware: {
      wrapGenerate: async ({ doGenerate, params }) => {
        try {
          return await doGenerate();
        } catch (error) {
          if (!shouldFallback(error, params.abortSignal)) throw error;
          return fallback.doGenerate(params);
        }
      },
      wrapStream: async ({ doStream, params }) => {
        try {
          return await doStream();
        } catch (error) {
          if (!shouldFallback(error, params.abortSignal)) throw error;
          return fallback.doStream(params);
        }
      },
    },
  });
};
