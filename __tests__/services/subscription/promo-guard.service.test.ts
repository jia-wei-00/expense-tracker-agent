import { describe, expect, it } from "vitest";
import { promoBlockedByStore } from "@/services/subscription/promo-guard.service";
import type { TStoredPlan } from "@/types/subscription";

const now = Date.parse("2026-12-05T00:00:00.000Z");
const future = "2027-12-05T00:00:00.000Z";
const past = "2026-11-05T00:00:00.000Z";

const plan = (fields: Partial<TStoredPlan>): TStoredPlan => ({
  tier: "plus",
  store: "PLAY_STORE",
  expires_at: future,
  grace_expires_at: null,
  ...fields,
});

describe("promoBlockedByStore", () => {
  it("blocks on an active store subscription", () => {
    expect(promoBlockedByStore(plan({}), now)).toBe(true);
  });

  it("blocks while only the billing grace is active", () => {
    expect(
      promoBlockedByStore(
        plan({ expires_at: past, grace_expires_at: future }),
        now,
      ),
    ).toBe(true);
  });

  it("does not block a lapsed store subscription", () => {
    expect(promoBlockedByStore(plan({ expires_at: past }), now)).toBe(false);
    expect(promoBlockedByStore(plan({ expires_at: null }), now)).toBe(false);
  });

  it("does not block a promotional row, in either case", () => {
    expect(promoBlockedByStore(plan({ store: "PROMOTIONAL" }), now)).toBe(
      false,
    );
    expect(promoBlockedByStore(plan({ store: "promotional" }), now)).toBe(
      false,
    );
  });

  it("does not block a free, storeless or missing row", () => {
    expect(promoBlockedByStore(plan({ tier: "free" }), now)).toBe(false);
    expect(promoBlockedByStore(plan({ store: null }), now)).toBe(false);
    expect(promoBlockedByStore(null, now)).toBe(false);
  });
});
