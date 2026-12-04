import { describe, expect, it } from "vitest";
import { lifecycleEventSchema } from "@/schemas/revenuecat.schema";
import {
  isIgnoredPurchase,
  patchFromEvent,
} from "@/services/subscription/revenuecat.service";
import type { TRevenuecatEvent } from "@/types/subscription";

const userId = "7b0f5a2e-3c1d-4a8e-9f6b-2d4c8e1a5b70";

function looseEvent(fields: Record<string, unknown>): TRevenuecatEvent {
  return {
    id: "e1",
    event_timestamp_ms: 1,
    ...fields,
    type: String(fields.type),
  };
}

describe("isIgnoredPurchase", () => {
  it("ignores a store purchase", () => {
    expect(
      isIgnoredPurchase(
        looseEvent({ type: "NON_RENEWING_PURCHASE", store: "PLAY_STORE" }),
      ),
    ).toBe(true);
  });

  it("ignores a purchase without a store", () => {
    expect(
      isIgnoredPurchase(looseEvent({ type: "NON_RENEWING_PURCHASE" })),
    ).toBe(true);
  });

  it("keeps a promotional grant", () => {
    expect(
      isIgnoredPurchase(
        looseEvent({ type: "NON_RENEWING_PURCHASE", store: "PROMOTIONAL" }),
      ),
    ).toBe(false);
  });

  it("keeps other event types", () => {
    expect(
      isIgnoredPurchase(looseEvent({ type: "RENEWAL", store: "PLAY_STORE" })),
    ).toBe(false);
  });
});

describe("patchFromEvent", () => {
  it("maps a promotional grant", () => {
    const event = lifecycleEventSchema.parse({
      id: "e1",
      event_timestamp_ms: 1,
      type: "NON_RENEWING_PURCHASE",
      app_user_id: userId,
      entitlement_ids: ["pro"],
      period_type: "PROMOTIONAL",
      store: "PROMOTIONAL",
      expiration_at_ms: Date.UTC(2027, 0, 5),
      environment: "PRODUCTION",
      product_id: "rc_promo_pro_custom",
    });
    expect(patchFromEvent(event)).toMatchObject({
      p_tier: "pro",
      p_expires_at: "2027-01-05T00:00:00.000Z",
      p_period_type: "PROMOTIONAL",
      p_store: "PROMOTIONAL",
      p_will_renew: false,
      p_billing_issue: false,
      p_is_trial: false,
    });
  });

  it("maps a promotional expiration", () => {
    const event = lifecycleEventSchema.parse({
      id: "e2",
      event_timestamp_ms: 2,
      type: "EXPIRATION",
      app_user_id: userId,
      entitlement_ids: ["plus"],
      store: "PROMOTIONAL",
      environment: "PRODUCTION",
    });
    expect(patchFromEvent(event)).toMatchObject({
      p_tier: "plus",
      p_will_renew: false,
    });
  });
});
