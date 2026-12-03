import { HTTP_STATUS } from "@/constants/error";
import { ChatError } from "@/services/ai/chat/chat.error";
import {
  assertFileUrlsAllowed,
  assertFileUrlAllowed,
} from "@/services/ai/chat/file-policy.service";
import { describe, expect, it } from "vitest";

const SUPABASE = "https://proj.supabase.co";
const STORAGE = `${SUPABASE}/storage/v1/object/public/receipts/a.jpg`;

/** The error `run` throws, or `undefined` when it does not throw. */
function thrown(run: () => void): unknown {
  try {
    run();
    return undefined;
  } catch (error) {
    return error;
  }
}

describe("assertFileUrlAllowed", () => {
  it("storage object and data url pass", () => {
    expect(thrown(() => { assertFileUrlAllowed(STORAGE, SUPABASE); })).toBeUndefined();
    expect(
      thrown(() => { assertFileUrlAllowed("data:image/png;base64,AAAA", SUPABASE); }),
    ).toBeUndefined();
  });

  it("another host is a 422", () => {
    const error = thrown(() => {
      assertFileUrlAllowed("https://evil.com/storage/v1/object/public/a.jpg", SUPABASE);
    });
    expect(error).toBeInstanceOf(ChatError);
    expect(error).toMatchObject({
      status: HTTP_STATUS.UNPROCESSABLE_ENTITY,
      title: "File URL not allowed",
    });
  });
});

describe("assertFileUrlsAllowed", () => {
  const body = (url: string) => ({
    sessionId: crypto.randomUUID(),
    message: {
      id: "m1",
      role: "user" as const,
      parts: [{ type: "file" as const, mediaType: "image/jpeg", url }],
    },
  });

  it("checks every file part of a message", () => {
    expect(thrown(() => { assertFileUrlsAllowed(body(STORAGE), SUPABASE); })).toBeUndefined();
    expect(
      thrown(() => { assertFileUrlsAllowed(body("https://evil.com/a.jpg"), SUPABASE); }),
    ).toBeInstanceOf(ChatError);
  });
});
