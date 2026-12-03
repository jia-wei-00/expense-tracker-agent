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
 * matches the `runStartedAt` that was read, or its absence, so of two
 * concurrent claims only one succeeds. Returns `false` when the lease is held
 * or another request claimed it first.
 */
export async function claimRunLease(
  admin: TSupabaseAdminClient,
  sessionId: string,
  message: TChatMessage,
  now: Date,
): Promise<boolean> {
  if (!leaseClaimable(message, now)) return false;

  const held = message.metadata?.runStartedAt;
  const update = admin
    .from("chat_message")
    .update({ data: toJson(withRunLease(message, now)) })
    .eq("session_id", sessionId)
    .eq("ui_id", message.id);
  const { data, error } = await (
    held === undefined
      ? update.is(RUN_STARTED_AT, null)
      : update.eq(RUN_STARTED_AT, held)
  ).select("id");

  if (error) throw new Error(error.message);
  return data.length > 0;
}

/**
 * Drops the lease of message `uiId` after its run failed, so a retry can start
 * right away instead of waiting `RUN_LEASE_MS`. Only the lease is removed; the
 * update matches the lease that was read, so a newer claim is kept.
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
  const runStartedAt = stored.metadata?.runStartedAt;
  if (runStartedAt === undefined) return;

  // `toJson` drops `undefined`, so the key is removed from the stored row.
  const released = {
    ...stored,
    metadata: { ...stored.metadata, runStartedAt: undefined },
  };
  const { error } = await admin
    .from("chat_message")
    .update({ data: toJson(released) })
    .eq("session_id", sessionId)
    .eq("ui_id", uiId)
    .eq(RUN_STARTED_AT, runStartedAt);

  if (error) throw new Error(error.message);
}
