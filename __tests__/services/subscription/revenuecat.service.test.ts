import { createAdminClient } from "@supabase/server/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { lifecycleEventSchema, revenuecatEnvironmentsSchema } from "@/schemas/revenuecat.schema";
import {
  handleRevenuecatEvent,
  isIgnoredPurchase,
  isUntieredGrant,
  patchFromEvent,
} from "@/services/subscription/revenuecat.service";
import type { Database } from "@/types/database";
import type { TRevenuecatEvent, TStoredPlan } from "@/types/subscription";

const userId = "7b0f5a2e-3c1d-4a8e-9f6b-2d4c8e1a5b70";

function looseEvent(fields: Record<string, unknown>): TRevenuecatEvent {
  return {
    id: "e1",
    event_timestamp_ms: 1,
    ...fields,
    type: String(fields.type),
  };
}

/** A parsed lifecycle event for the test user in PRODUCTION. */
function lifecycleEvent(fields: Record<string, unknown>) {
  return lifecycleEventSchema.parse({
    id: "e1",
    event_timestamp_ms: 1,
    app_user_id: userId,
    environment: "PRODUCTION",
    ...fields,
  });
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
    const event = lifecycleEvent({
      type: "NON_RENEWING_PURCHASE",
      entitlement_ids: ["pro"],
      period_type: "PROMOTIONAL",
      store: "PROMOTIONAL",
      expiration_at_ms: Date.UTC(2027, 0, 5),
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
    const event = lifecycleEvent({
      type: "EXPIRATION",
      entitlement_ids: ["plus"],
      store: "PROMOTIONAL",
    });
    expect(patchFromEvent(event)).toMatchObject({
      p_tier: "plus",
      p_will_renew: false,
    });
  });
});

describe("patchFromEvent on CANCELLATION", () => {
  const cancellation = (store: string) =>
    lifecycleEvent({
      type: "CANCELLATION",
      event_timestamp_ms: Date.UTC(2026, 11, 5),
      entitlement_ids: ["pro"],
      store,
      expiration_at_ms: Date.UTC(2027, 0, 5),
    });

  it("ends a promotional plan (revoke) at the event time", () => {
    expect(patchFromEvent(cancellation("PROMOTIONAL"))).toMatchObject({
      p_expires_at: "2026-12-05T00:00:00.000Z",
      p_will_renew: false,
    });
  });

  it("keeps the period end on a store cancellation", () => {
    expect(patchFromEvent(cancellation("PLAY_STORE"))).toMatchObject({
      p_expires_at: "2027-01-05T00:00:00.000Z",
    });
  });
});

describe("isUntieredGrant", () => {
  const grant = (entitlementIds: string[] | null) =>
    lifecycleEvent({
      type: "NON_RENEWING_PURCHASE",
      entitlement_ids: entitlementIds,
      store: "PROMOTIONAL",
      product_id: "spendwise_pro",
    });

  it("flags a grant with no known entitlement", () => {
    expect(isUntieredGrant(grant(null))).toBe(true);
    expect(isUntieredGrant(grant(["spendwise_pro"]))).toBe(true);
  });

  it("keeps a grant with a known entitlement", () => {
    expect(isUntieredGrant(grant(["plus"]))).toBe(false);
  });
});

const future = "2999-01-01T00:00:00.000Z";
const past = "2000-01-01T00:00:00.000Z";
let requests: string[] = [];

/** An admin client whose PostgREST calls hit a stub instead of Supabase. */
function adminWithProfile(profile: TStoredPlan | null) {
  const stubFetch: typeof fetch = (input) => {
    const url = input instanceof Request ? input.url : String(input);
    const path = new URL(url).pathname;
    requests.push(path);
    if (path.endsWith("/user_profile")) {
      return Promise.resolve(Response.json(profile ? [profile] : []));
    }
    if (path.endsWith("/rpc/apply_subscription_event")) {
      return Promise.resolve(Response.json("applied"));
    }
    return Promise.resolve(new Response(null, { status: 201 }));
  };
  return createAdminClient<Database>({
    env: { url: "https://stub.supabase.co", secretKeys: { default: "k" } },
    supabaseOptions: { global: { fetch: stubFetch } },
  });
}

const storePlan = (fields: Partial<TStoredPlan>): TStoredPlan => ({
  tier: "plus",
  store: "PLAY_STORE",
  expires_at: future,
  grace_expires_at: null,
  ...fields,
});

beforeEach(() => {
  requests = [];
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

describe("handleRevenuecatEvent with a promotional event", () => {
  const promoExpiration = looseEvent({
    type: "EXPIRATION",
    app_user_id: userId,
    entitlement_ids: ["pro"],
    store: "PROMOTIONAL",
    environment: "PRODUCTION",
  });

  it("ignores it over an active store subscription, keeping the audit row", async () => {
    const admin = adminWithProfile(storePlan({}));
    await expect(
      handleRevenuecatEvent(admin, promoExpiration, ["PRODUCTION"]),
    ).resolves.toBe("ignored_promotional");
    expect(requests).toEqual([
      "/rest/v1/user_profile",
      "/rest/v1/revenuecat_event",
    ]);
  });

  it("applies it over a lapsed store subscription", async () => {
    const admin = adminWithProfile(storePlan({ expires_at: past }));
    await expect(
      handleRevenuecatEvent(admin, promoExpiration, ["PRODUCTION"]),
    ).resolves.toBe("applied");
    expect(requests).toContain("/rest/v1/rpc/apply_subscription_event");
  });

  it("applies it over the one-off lowercase promotional row", async () => {
    const admin = adminWithProfile(
      storePlan({ tier: "pro", store: "promotional" }),
    );
    await expect(
      handleRevenuecatEvent(admin, promoExpiration, ["PRODUCTION"]),
    ).resolves.toBe("applied");
  });
});

describe("handleRevenuecatEvent with an untiered grant", () => {
  it("acks it as ignored_type without touching the database", async () => {
    const admin = adminWithProfile(null);
    const grant = looseEvent({
      type: "NON_RENEWING_PURCHASE",
      app_user_id: userId,
      entitlement_ids: [],
      store: "PROMOTIONAL",
      environment: "PRODUCTION",
      product_id: "spendwise_pro",
    });
    await expect(
      handleRevenuecatEvent(admin, grant, ["PRODUCTION"]),
    ).resolves.toBe("ignored_type");
    expect(requests).toEqual([]);
  });
});

describe("handleRevenuecatEvent environments", () => {
  const sandboxPurchase = looseEvent({
    type: "INITIAL_PURCHASE",
    app_user_id: userId,
    entitlement_ids: ["plus"],
    store: "PLAY_STORE",
    environment: "SANDBOX",
    expiration_at_ms: 4_102_444_800_000,
  });

  it("applies a sandbox purchase when SANDBOX is accepted", async () => {
    const admin = adminWithProfile(null);
    await expect(
      handleRevenuecatEvent(admin, sandboxPurchase, ["PRODUCTION", "SANDBOX"]),
    ).resolves.toBe("applied");
    expect(requests).toContain("/rest/v1/rpc/apply_subscription_event");
  });

  it("ignores a sandbox purchase when only PRODUCTION is accepted", async () => {
    const admin = adminWithProfile(null);
    await expect(
      handleRevenuecatEvent(admin, sandboxPurchase, ["PRODUCTION"]),
    ).resolves.toBe("ignored_environment");
    expect(requests).toEqual([]);
  });
});

describe("revenuecatEnvironmentsSchema", () => {
  it("reads a comma-separated list", () => {
    expect(revenuecatEnvironmentsSchema.parse("PRODUCTION, SANDBOX")).toEqual([
      "PRODUCTION",
      "SANDBOX",
    ]);
  });

  it("rejects an unknown or empty value", () => {
    expect(revenuecatEnvironmentsSchema.safeParse("PROD").success).toBe(false);
    expect(revenuecatEnvironmentsSchema.safeParse("").success).toBe(false);
  });
});
