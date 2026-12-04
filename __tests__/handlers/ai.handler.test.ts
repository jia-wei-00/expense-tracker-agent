import { aiChat } from "@/handlers/ai.handler";
import zValidator from "@/middlewares/zod.validator";
import { chatSchema } from "@/schemas/ai";
import type { TChatMessage } from "@/types/ai";
import type { TAppEnv } from "@/types/common";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prepareRetry: vi.fn(),
  startChatRun: vi.fn(),
}));

vi.mock("@/services/ai/agents/chat.agent", () => ({
  chatAgent: () => ({ tools: {} }),
}));
vi.mock("@/services/feature-flags/feature-flags.service", () => ({
  assertChatInputAllowed: vi.fn(),
}));
vi.mock("@/services/ai/chat/retry.service", () => ({
  prepareRetry: mocks.prepareRetry,
}));
vi.mock("@/services/ai/chat/run.service", async () => ({
  ...(await vi.importActual("@/services/ai/chat/run.service")),
  startChatRun: mocks.startChatRun,
}));

const sessionId = "11111111-1111-4111-8111-111111111111";

function assistantMessage(approvalDrops?: Record<string, number[]>) {
  return {
    id: "a1",
    role: "assistant",
    parts: [],
    metadata: approvalDrops ? { approvalDrops } : {},
  } satisfies TChatMessage;
}

/** Posts a retry through `aiChat` and returns the drops `startChatRun` saw. */
async function dropsSeenByRun(messages: TChatMessage[]) {
  mocks.prepareRetry.mockResolvedValue({ messages, leaseMessageId: "a1" });
  let seen: ReadonlyMap<string, number[]> | undefined;
  mocks.startChatRun.mockImplementation(
    ({ c }: { c: { var: { approvalDrops?: ReadonlyMap<string, number[]> } } }) => {
      seen = c.var.approvalDrops;
      return Promise.resolve(new ReadableStream());
    },
  );

  const app = new Hono<TAppEnv>();
  app.use("*", async (c, next) => {
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- cast-reason: the user-scoped Supabase context cannot be built in a unit test; the mocked services never touch it
    c.set("supabaseContext", { userClaims: { id: "user-1" } } as never);
    await next();
  });
  app.post("/", zValidator("json", chatSchema), aiChat);
  const res = await app.request(
    "/",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId, retry: true }),
    },
    { SUPABASE_URL: "https://example.supabase.co" },
  );
  expect(res.status).toBe(200);
  return seen;
}

describe("aiChat approval drops wiring", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("hands the stored drops of the continued message to the run", async () => {
    const seen = await dropsSeenByRun([assistantMessage({ call1: [0, 2] })]);
    expect(seen?.get("call1")).toEqual([0, 2]);
  });

  it("gives the run no drops when the last message is not an assistant's", async () => {
    const user = { id: "u1", role: "user", parts: [] } satisfies TChatMessage;
    const seen = await dropsSeenByRun([user]);
    expect(seen?.size).toBe(0);
  });
});
