import { z } from "zod";
import { PG_ERROR_CODE } from "@/constants/error";
import { REVENUECAT_EVENT_FLAGS } from "@/constants/subscription";
import {
  lifecycleEventSchema,
  lifecycleEventTypeSchema,
  rpcOutcomeSchema,
  transferEventSchema,
} from "@/schemas/revenuecat.schema";
import { isPromoBlocked } from "@/services/subscription/promo-guard.service";
import type { TSupabaseAdminClient } from "@/types/common";
import type { Json } from "@/types/database";
import type {
  TLifecycleEvent,
  TRevenuecatEnvironment,
  TRevenuecatEvent,
  TSubscriptionPatch,
  TTier,
  TTransferEvent,
  TWebhookOutcome,
} from "@/types/subscription";
import { toJson } from "@/utils/json";

const uuidSchema = z.uuid();

const isUuid = (id: string) => uuidSchema.safeParse(id).success;

const toIso = (ms: number) => new Date(ms).toISOString();

/** `pro` wins over `plus`; no known entitlement keeps the stored tier. */
function tierFromEntitlements(
  ids: string[] | null | undefined,
): TTier | undefined {
  if (ids?.includes("pro")) return "pro";
  if (ids?.includes("plus")) return "plus";
  return undefined;
}

/** The Supabase user id RevenueCat was given at login; anonymous ids never match. */
function resolveUserId(event: TLifecycleEvent): string | undefined {
  return [
    event.app_user_id,
    event.original_app_user_id,
    ...(event.aliases ?? []),
  ]
    .filter((id) => typeof id === "string")
    .find(isUuid);
}

/**
 * Only promotional grants (store PROMOTIONAL) reach `user_profile`; any other
 * non-renewing purchase is acked and ignored.
 */
export function isIgnoredPurchase(event: TRevenuecatEvent): boolean {
  return (
    event.type === "NON_RENEWING_PURCHASE" &&
    !("store" in event && event.store === "PROMOTIONAL")
  );
}

/**
 * A promotional grant whose product has no known entitlement (e.g. legacy
 * `spendwise_pro`) is acked and ignored: applying it would rewrite
 * `expires_at` while keeping the stored tier.
 */
export function isUntieredGrant(event: TLifecycleEvent): boolean {
  return (
    event.type === "NON_RENEWING_PURCHASE" &&
    event.store === "PROMOTIONAL" &&
    tierFromEntitlements(event.entitlement_ids) === undefined
  );
}

/**
 * A promotional CANCELLATION is a revoke (grants never cancel at period end),
 * so the plan ends at the event time.
 */
function expiresAtFromEvent(event: TLifecycleEvent): string | undefined {
  if (event.type === "CANCELLATION" && event.store === "PROMOTIONAL") {
    return toIso(event.event_timestamp_ms);
  }
  return event.expiration_at_ms == null
    ? undefined
    : toIso(event.expiration_at_ms);
}

/** Subscription columns implied by one lifecycle event (see docs/subscription-api.md). */
export function patchFromEvent(event: TLifecycleEvent): TSubscriptionPatch {
  const flags = REVENUECAT_EVENT_FLAGS[event.type];
  if (
    event.type === "NON_RENEWING_PURCHASE" &&
    event.expiration_at_ms == null
  ) {
    console.warn(
      JSON.stringify({ log: "rc_webhook_promo_no_expiry", id: event.id }),
    );
  }
  const tier = tierFromEntitlements(event.entitlement_ids);
  if (!tier) {
    // The product is not attached to a known entitlement: the stored tier is
    // kept, which on a first purchase means a paying user stays `free`.
    console.warn(
      JSON.stringify({
        log: "rc_webhook_no_tier",
        id: event.id,
        productId: event.product_id,
        entitlementIds: event.entitlement_ids,
      }),
    );
  }
  return {
    p_tier: tier,
    p_expires_at: expiresAtFromEvent(event),
    p_grace_expires_at:
      flags.billingIssue && event.grace_period_expiration_at_ms != null
        ? toIso(event.grace_period_expiration_at_ms)
        : undefined,
    p_period_type: event.period_type ?? undefined,
    p_store: event.store ?? undefined,
    p_product_id: event.new_product_id ?? event.product_id ?? undefined,
    p_will_renew: flags.willRenew,
    p_billing_issue: flags.billingIssue,
    p_is_trial: event.period_type === "TRIAL",
  };
}

/** Keeps an audit row for events that could not be applied to a user. */
async function recordUnappliedEvent(
  admin: TSupabaseAdminClient,
  event: TLifecycleEvent | TTransferEvent,
  payload: Json,
) {
  const appUserId =
    "app_user_id" in event
      ? event.app_user_id
      : (event.transferred_to[0] ?? event.transferred_from[0] ?? null);
  const { error } = await admin.from("revenuecat_event").upsert(
    {
      id: event.id,
      type: event.type,
      app_user_id: appUserId,
      environment: event.environment,
      event_at: toIso(event.event_timestamp_ms),
      payload,
    },
    { onConflict: "id", ignoreDuplicates: true },
  );
  if (error) throw new Error(error.message);
}

async function applyLifecycle(
  admin: TSupabaseAdminClient,
  event: TLifecycleEvent,
  environments: readonly TRevenuecatEnvironment[],
  payload: Json,
): Promise<TWebhookOutcome> {
  if (!environments.includes(event.environment)) return "ignored_environment";
  const userId = resolveUserId(event);
  if (!userId) {
    await recordUnappliedEvent(admin, event, payload);
    return "unknown_user";
  }
  if (
    event.store === "PROMOTIONAL" &&
    (await isPromoBlocked(admin, userId, Date.now()))
  ) {
    await recordUnappliedEvent(admin, event, payload);
    return "ignored_promotional";
  }

  const { data, error } = await admin.rpc("apply_subscription_event", {
    p_event_id: event.id,
    p_event_type: event.type,
    p_event_at: toIso(event.event_timestamp_ms),
    p_user_id: userId,
    p_app_user_id: event.app_user_id,
    p_environment: event.environment,
    p_payload: payload,
    ...patchFromEvent(event),
  });
  // A well-formed uuid that is not in auth.users (deleted account).
  if (error?.code === PG_ERROR_CODE.FOREIGN_KEY_VIOLATION) {
    await recordUnappliedEvent(admin, event, payload);
    return "unknown_user";
  }
  if (error) throw new Error(error.message);
  return rpcOutcomeSchema.parse(data);
}

async function applyTransfer(
  admin: TSupabaseAdminClient,
  event: TTransferEvent,
  environments: readonly TRevenuecatEnvironment[],
  payload: Json,
): Promise<TWebhookOutcome> {
  if (!environments.includes(event.environment)) return "ignored_environment";
  const from = event.transferred_from.filter(isUuid);
  const to = event.transferred_to.filter(isUuid);
  if (from.length === 0 && to.length === 0) {
    await recordUnappliedEvent(admin, event, payload);
    return "unknown_user";
  }

  const { data, error } = await admin.rpc("transfer_subscription", {
    p_event_id: event.id,
    p_event_at: toIso(event.event_timestamp_ms),
    p_from: from,
    p_to: to,
    p_payload: payload,
  });
  if (error?.code === PG_ERROR_CODE.FOREIGN_KEY_VIOLATION) {
    await recordUnappliedEvent(admin, event, payload);
    return "unknown_user";
  }
  if (error) throw new Error(error.message);
  return rpcOutcomeSchema.parse(data);
}

const isKnownEventType = (type: string) =>
  type === "TRANSFER" || lifecycleEventTypeSchema.safeParse(type).success;

/**
 * Applies one webhook event to `user_profile`. Every outcome is an
 * acknowledgement; only unexpected errors throw (RevenueCat then retries).
 * A known event type whose payload fails validation also throws: acking it
 * would lose a real purchase, and the retry makes the mismatch visible.
 */
export async function handleRevenuecatEvent(
  admin: TSupabaseAdminClient,
  event: TRevenuecatEvent,
  environments: readonly TRevenuecatEnvironment[],
): Promise<TWebhookOutcome> {
  const payload = toJson(event);
  console.log(payload);

  // Before validation, so a store purchase never hits the "known type failed
  // validation" throw below.
  if (isIgnoredPurchase(event)) return "ignored_type";

  const lifecycle = lifecycleEventSchema.safeParse(event);
  if (lifecycle.success) {
    if (isUntieredGrant(lifecycle.data)) return "ignored_type";
    return applyLifecycle(admin, lifecycle.data, environments, payload);
  }
  const transfer = transferEventSchema.safeParse(event);
  if (transfer.success) {
    return applyTransfer(admin, transfer.data, environments, payload);
  }
  if (isKnownEventType(event.type)) {
    const issues = event.type === "TRANSFER" ? transfer.error : lifecycle.error;
    throw new Error(
      `RevenueCat ${event.type} ${event.id} failed validation: ${z.prettifyError(issues)}`,
    );
  }
  return "ignored_type";
}
