import { RUN_LEASE_MS } from "@/constants/ai";
import { leaseClaimable, leaseExpired } from "@/services/ai/chat/lease.service";
import type { TChatMessage } from "@/types/ai";
import { describe, expect, it } from "vitest";

const now = Date.parse("2026-12-03T10:00:00.000Z");
const ago = (ms: number) => new Date(now - ms).toISOString();

describe("leaseExpired", () => {
  it("absent lease is expired", () => {
    expect(leaseExpired(undefined, now)).toBe(true);
  });

  it("lease younger than three minutes is held", () => {
    expect(RUN_LEASE_MS).toBe(3 * 60 * 1000);
    expect(leaseExpired(ago(60 * 1000), now)).toBe(false);
    expect(leaseExpired(ago(RUN_LEASE_MS - 1), now)).toBe(false);
    expect(leaseExpired(ago(RUN_LEASE_MS), now)).toBe(true);
  });
});

describe("leaseClaimable", () => {
  const message = (runStartedAt?: string): TChatMessage => ({
    id: "u-1",
    role: "user",
    parts: [{ type: "text", text: "hi" }],
    metadata: { runStartedAt },
  });

  it("held lease is not claimable", () => {
    expect(leaseClaimable(message(ago(30 * 1000)), new Date(now))).toBe(false);
    expect(leaseClaimable(message(ago(RUN_LEASE_MS + 1)), new Date(now))).toBe(
      true,
    );
    expect(leaseClaimable(message(), new Date(now))).toBe(true);
  });
});
