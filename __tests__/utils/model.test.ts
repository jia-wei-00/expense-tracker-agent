import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { TAppEnv } from "@/types/common";
import type { TLanguageModel, TProvider } from "@/types/utils/model";
import { getModel } from "@/utils/model";

const COMPLETION = {
  id: "chatcmpl-1",
  created: 0,
  model: "qwen3.7-flash",
  choices: [
    { message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
  ],
};

const PROMPT: Parameters<TLanguageModel["doGenerate"]>[0] = {
  prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
};

/** A finished event stream: the provider only needs a valid response. */
const eventStream = () =>
  new Response("data: [DONE]\n\n", {
    headers: { "Content-Type": "text/event-stream" },
  });

const ENV = {
  QWEN_API_KEY: "test-key",
  QWEN_BASE_URL: "https://qwen.test/compatible-mode/v1",
  QWEN_MODEL: "qwen3.7-flash",
  DEEPSEEK_API_KEY: "test-key",
  DEEPSEEK_MODEL: "deepseek-v4-flash",
  GEMINI_API_KEY: "test-key",
};

/** Sends one generate (or stream) call through `provider` and returns the request seen. */
const captureRequest = async (provider: TProvider, stream = false) => {
  const fetchMock = vi.fn(() =>
    Promise.resolve(stream ? eventStream() : Response.json(COMPLETION)),
  );
  vi.stubGlobal("fetch", fetchMock);

  const app = new Hono<TAppEnv>();
  app.get("/", async (c) => {
    const model = getModel({ c, provider });
    if (stream) await model.doStream(PROMPT);
    else await model.doGenerate(PROMPT);
    return c.text("ok");
  });
  await app.request("/", {}, ENV);

  const [url, init]: unknown[] = fetchMock.mock.calls[0] ?? [];
  const body: unknown =
    init instanceof Object && "body" in init && typeof init.body === "string"
      ? JSON.parse(init.body)
      : undefined;
  return { url, body };
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("getModel qwen", () => {
  it("calls the Qwen endpoint with thinking off", async () => {
    const { url, body } = await captureRequest("qwen");
    expect(url).toBe(
      "https://qwen.test/compatible-mode/v1/chat/completions",
    );
    expect(body).toMatchObject({
      model: "qwen3.7-flash",
      enable_thinking: false,
    });
  });

  it("asks for usage on a streamed request, with thinking off", async () => {
    const { body } = await captureRequest("qwen", true);
    expect(body).toMatchObject({
      stream: true,
      stream_options: { include_usage: true },
      enable_thinking: false,
    });
  });

  it("other OpenAI-compatible providers get no enable_thinking", async () => {
    const { body } = await captureRequest("mercury");
    expect(body).not.toHaveProperty("enable_thinking");
  });
});

describe("getModel deepseek", () => {
  it("sends thinking disabled", async () => {
    const { url, body } = await captureRequest("deepseek");
    expect(url).toBe("https://api.deepseek.com/chat/completions");
    expect(body).toMatchObject({
      model: "deepseek-v4-flash",
      thinking: { type: "disabled" },
    });
  });
});

const HOST_PROVIDER: Record<string, string> = {
  "qwen.test": "qwen",
  "api.deepseek.com": "deepseek",
  "generativelanguage.googleapis.com": "gemini",
};

/** A reply whose text is the name of the provider that sent it. */
const reply = (provider: string) =>
  provider === "gemini"
    ? Response.json({
        candidates: [
          { content: { role: "model", parts: [{ text: provider }] }, finishReason: "STOP" },
        ],
      })
    : Response.json({ ...COMPLETION, choices: [{ message: { role: "assistant", content: provider }, finish_reason: "stop" }] });

/**
 * Runs the env-configured chat model (`qwen`, then `deepseek, bogus ,gemini`)
 * with `failing` providers answering 500. Returns who was called, in order,
 * the text of the answer and the fallback warnings logged.
 */
const runChain = async (failing: string[]) => {
  const called: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      const provider = HOST_PROVIDER[new URL(url).hostname] ?? "unknown";
      called.push(provider);
      return Promise.resolve(
        failing.includes(provider)
          ? Response.json({ error: { message: "down" } }, { status: 500 })
          : reply(provider),
      );
    }),
  );
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

  let content: unknown;
  const app = new Hono<TAppEnv>();
  app.get("/", async (c) => {
    ({ content } = await getModel({ c }).doGenerate(PROMPT));
    return c.text("ok");
  });
  await app.request("/", {}, {
    ...ENV,
    AI_PROVIDER: "qwen",
    AI_FALLBACK_PROVIDER: "deepseek, bogus ,gemini",
  });
  return { called, content, warnings: warn.mock.calls.map(([line]): unknown => line) };
};

describe("getModel fallback chain", () => {
  it("answers from the first fallback when the primary fails", async () => {
    const { called, content, warnings } = await runChain(["qwen"]);
    expect(called).toEqual(["qwen", "deepseek"]);
    expect(content).toContainEqual(expect.objectContaining({ text: "deepseek" }));
    expect(warnings).toEqual([expect.stringContaining('"from":"qwen","to":"deepseek"')]);
  });

  it("answers from the second fallback when the first fails too", async () => {
    const { called, content, warnings } = await runChain(["qwen", "deepseek"]);
    expect(called).toEqual(["qwen", "deepseek", "gemini"]);
    expect(content).toContainEqual(expect.objectContaining({ text: "gemini" }));
    expect(warnings).toEqual([
      expect.stringContaining('"from":"qwen","to":"deepseek"'),
      expect.stringContaining('"from":"deepseek","to":"gemini"'),
    ]);
  });

  it("does not fall back when the primary answers", async () => {
    const { called, warnings } = await runChain([]);
    expect(called).toEqual(["qwen"]);
    expect(warnings).toEqual([]);
  });
});
