import type { TSupabaseAdminClient } from "@/types/common";
import type { TStoredPlan } from "@/types/subscription";

const PROMOTIONAL_STORE = "PROMOTIONAL";

const toMs = (iso: string | null) =>
  iso == null ? Number.NEGATIVE_INFINITY : Date.parse(iso);

/**
 * True when `plan` is an active store subscription, which a promotional event
 * (store PROMOTIONAL) must never overwrite: a dashboard grant's expiry or
 * revoke would otherwise lapse a paying user until their next renewal.
 * Active matches `user_entitlement`: a paid tier and
 * greatest(expires_at, grace_expires_at) > now. A stored lowercase
 * `promotional` (the 2026-10-26 one-off grant) is promotional, and a row
 * without a store is not a store subscription, so neither blocks.
 */
export function promoBlockedByStore(
  plan: TStoredPlan | null,
  now: number,
): boolean {
  if (plan?.store == null || plan.tier === "free") return false;
  if (plan.store.toUpperCase() === PROMOTIONAL_STORE) return false;
  return Math.max(toMs(plan.expires_at), toMs(plan.grace_expires_at)) > now;
}

/** Reads the user's stored plan; missing row = free, so nothing blocks. */
export async function isPromoBlocked(
  admin: TSupabaseAdminClient,
  userId: string,
  now: number,
): Promise<boolean> {
  const { data, error } = await admin
    .from("user_profile")
    .select("tier, store, expires_at, grace_expires_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return promoBlockedByStore(data, now);
}
