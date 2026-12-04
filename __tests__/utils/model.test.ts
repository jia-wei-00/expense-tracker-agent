import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { TAppEnv } from "@/types/common";
import type { TProvider } from "@/types/utils/model";
import { getModel } from "@/utils/model";

const COMPLETION = {
  id: "chatcmpl-1",
  created: 0,
  model: "qwen3.7-flash",
  choices: [
    { message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
  ],
};

/** Sends one generate call through `provider` and returns the request seen. */
const captureRequest = async (provider: TProvider) => {
  const fetchMock = vi.fn(() => Promise.resolve(Response.json(COMPLETION)));
  vi.stubGlobal("fetch", fetchMock);

  const app = new Hono<TAppEnv>();
  app.get("/", async (c) => {
    await getModel({ c, provider }).doGenerate({
      prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    });
    return c.text("ok");
  });
  await app.request("/", {}, {
    QWEN_API_KEY: "test-key",
    QWEN_BASE_URL: "https://qwen.test/compatible-mode/v1",
    QWEN_MODEL: "qwen3.7-flash",
  });

  const [url, init]: unknown[] = fetchMock.mock.calls[0] ?? [];
  const body: unknown =
    init instanceof Object && "body" in init && typeof init.body === "string"
      ? JSON.parse(init.body)
      : undefined;
  return { url, body };
};

afterEach(() => {
  vi.unstubAllGlobals();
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

  it("other OpenAI-compatible providers get no enable_thinking", async () => {
    const { body } = await captureRequest("mercury");
    expect(body).not.toHaveProperty("enable_thinking");
  });
});
