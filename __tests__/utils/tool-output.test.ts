import { describe, expect, it } from "vitest";
import { withEnvelope } from "@/utils/tool-output";

describe("withEnvelope", () => {
  it("returns the body result when it does not throw", async () => {
    const result = await withEnvelope(() =>
      Promise.resolve({ ok: true, data: 1 }),
    );
    expect(result).toEqual({ ok: true, data: 1 });
  });

  it("throwing body returns ok false with the message", async () => {
    const result = await withEnvelope(() =>
      Promise.reject(new Error("network down")),
    );
    expect(result).toEqual({ ok: false, error: "network down" });
  });
});
