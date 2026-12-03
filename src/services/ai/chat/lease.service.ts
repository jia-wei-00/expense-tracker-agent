import { RUN_LEASE_MS } from "@/constants/ai";
import { leaseHolderSchema } from "@/schemas/ai";
import type { TChatMessage } from "@/types/ai";
import type { TSupabaseAdminClient } from "@/types/common";
import { toJson } from "@/utils/json";

/**
 * The run lease is `metadata.runStartedAt` on the message a run answers (the
 * user message of a new turn, the assistant message of a continuation). While
 * it is held, a second run on that message (a retry, a double tap) is refused,
 * so an approved write cannot run twice in parallel.
 */
const RUN_STARTED_AT = "data->metadata->>runStartedAt";

/**
 * `metadata.savedAt`, stamped on every message write. Lease updates write the
 * whole message back, so they also match the `savedAt` they read: a write in
 * between (one that keeps `runStartedAt`) is never overwritten.
 */
const SAVED_AT = "data->metadata->>savedAt";

/** True when no run holds the lease: never taken, unreadable or older than `RUN_LEASE_MS`. */
export function leaseExpired(
  runStartedAt: string | undefined,
  now: number,
): boolean {
  if (runStartedAt === undefined) return true;
  const startedAt = Date.parse(runStartedAt);
  return Number.isNaN(startedAt) || now - startedAt >= RUN_LEASE_MS;
}

/** The precondition of `claimRunLease`: a new run may start on `message`. */
export const leaseClaimable = (message: TChatMessage, now: Date): boolean =>
  leaseExpired(message.metadata?.runStartedAt, now.getTime());

/** `message` with the lease taken at `now`. */
export const withRunLease = (
  message: TChatMessage,
  now: Date,
): TChatMessage => ({
  ...message,
  metadata: { ...message.metadata, runStartedAt: now.toISOString() },
});

/**
 * Takes the lease on the stored `message` (as read by the caller). The update
 * matches the `runStartedAt` and `savedAt` that were read (or their absence),
 * so of two concurrent claims only one succeeds, and a message changed since
 * it was read is not claimed. Returns `false` when the lease is held or the
 * stored message changed.
 */
export async function claimRunLease(
  admin: TSupabaseAdminClient,
  sessionId: string,
  message: TChatMessage,
  now: Date,
): Promise<boolean> {
  if (!leaseClaimable(message, now)) return false;

  const { runStartedAt, savedAt } = message.metadata ?? {};
  const update = admin
    .from("chat_message")
    .update({ data: toJson(withRunLease(message, now)) })
    .eq("session_id", sessionId)
    .eq("ui_id", message.id);
  const leaseUnchanged =
    runStartedAt === undefined
      ? update.is(RUN_STARTED_AT, null)
      : update.eq(RUN_STARTED_AT, runStartedAt);
  const { data, error } = await (
    savedAt === undefined
      ? leaseUnchanged.is(SAVED_AT, null)
      : leaseUnchanged.eq(SAVED_AT, savedAt)
  ).select("id");

  if (error) throw new Error(error.message);
  return data.length > 0;
}

/**
 * Drops the lease of message `uiId` after its run failed, so a retry can start
 * right away instead of waiting `RUN_LEASE_MS`. Only the lease is removed; the
 * update matches the lease and `savedAt` that were read, so a newer claim or a
 * write in between is kept (the lease then simply expires).
 */
export async function releaseRunLease(
  admin: TSupabaseAdminClient,
  sessionId: string,
  uiId: string,
): Promise<void> {
  const { data: row, error: readError } = await admin
    .from("chat_message")
    .select("data")
    .eq("session_id", sessionId)
    .eq("ui_id", uiId)
    .maybeSingle();

  if (readError) throw new Error(readError.message);
  if (!row) return;
  const stored = leaseHolderSchema.parse(row.data);
  const { runStartedAt, savedAt } = stored.metadata ?? {};
  if (runStartedAt === undefined) return;

  // `toJson` drops `undefined`, so the key is removed from the stored row.
  const released = {
    ...stored,
    metadata: { ...stored.metadata, runStartedAt: undefined },
  };
  const update = admin
    .from("chat_message")
    .update({ data: toJson(released) })
    .eq("session_id", sessionId)
    .eq("ui_id", uiId)
    .eq(RUN_STARTED_AT, runStartedAt);
  const { error } = await (savedAt === undefined
    ? update.is(SAVED_AT, null)
    : update.eq(SAVED_AT, savedAt));

  if (error) throw new Error(error.message);
}
