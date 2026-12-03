import {
  INTERRUPTED_REASON,
  REJECTED_REASON,
  SUPERSEDED_REASON,
  UNEXECUTED_REASON,
} from "@/constants/ai";
import {
  approvalInProgress,
  isOpenCall,
  openToolCalls,
  runnableCalls,
  updateIfUnchanged,
} from "@/services/ai/chat/approval.service";
import {
  claimRunLease,
  withRunLease,
} from "@/services/ai/chat/lease.service";
import type {
  TChatMessage,
  TChatMessagePart,
  TSettleableToolPart,
  TToolPart,
} from "@/types/ai";
import type { TSupabaseAdminClient } from "@/types/common";

/** Why an open call is denied when the user moves on. */
function supersededReason(part: TSettleableToolPart): string {
  switch (part.state) {
    case "input-available":
      return INTERRUPTED_REASON;
    case "approval-requested":
      return SUPERSEDED_REASON;
    case "approval-responded":
      return part.approval.approved
        ? UNEXECUTED_REASON
        : (part.approval.reason ?? REJECTED_REASON);
  }
  return part satisfies never;
}

/**
 * `part` closed as `output-denied`. A call that never asked for approval gets
 * an approval id derived from its call id, as `output-denied` requires one.
 */
function deniedPart(part: TSettleableToolPart): TToolPart {
  return {
    ...part,
    state: "output-denied",
    approval: {
      ...part.approval,
      id: part.approval?.id ?? `interrupted-${part.toolCallId}`,
      approved: false,
      reason: supersededReason(part),
    },
  };
}

/**
 * `message` with every tool call that has no result closed as `output-denied`:
 * pending ones (the user moved on instead of answering), decided ones that
 * never ran (their run failed) and calls stored mid-run (an errored reply).
 * Any of them would leave a tool call without a result, which the model
 * provider rejects on every later turn. A call whose input was still streaming
 * is dropped: it never reached the model, and its partial input would fail
 * validation on load.
 */
export function supersededMessage(message: TChatMessage): TChatMessage {
  return {
    ...message,
    parts: message.parts.flatMap((part): TChatMessagePart[] => {
      if (!isOpenCall(part)) return [part];
      return part.state === "input-streaming" ? [] : [deniedPart(part)];
    }),
  };
}

/**
 * What a new message writes over `message`: its open calls closed. With
 * runnable calls among them (`runnableCalls`) it also keeps the lease
 * `supersedeApprovals` took at `now`, so a retry that read the message before
 * that claim no longer matches it and cannot run the calls after they were
 * denied.
 */
export function supersedeUpdate(
  message: TChatMessage,
  now: Date,
): TChatMessage {
  const superseded = supersededMessage(message);
  return runnableCalls(message).length > 0
    ? withRunLease(superseded, now)
    : superseded;
}

/**
 * A new user message closes the open calls of the last message
 * (`supersededMessage`), so the history stays valid and a stale action can't
 * run. An approved call without output would never run once a user message
 * follows (the SDK only executes approvals at the end of the history).
 *
 * Runnable calls are settled only while no run holds the message's lease:
 * taking it first means a continuation (or its retry) is not running them
 * right now, and the stored result keeps that lease (`supersedeUpdate`).
 */
export async function supersedeApprovals(
  admin: TSupabaseAdminClient,
  sessionId: string,
  messages: TChatMessage[],
): Promise<TChatMessage[]> {
  const last = messages.at(-1);
  const open = openToolCalls(last);
  if (!last || open.length === 0) return messages;

  const now = new Date();
  if (
    runnableCalls(last).length > 0 &&
    !(await claimRunLease(admin, sessionId, last, now))
  ) {
    throw approvalInProgress();
  }
  const updated = await updateIfUnchanged(
    admin,
    sessionId,
    supersedeUpdate(last, now),
    open,
  );
  // A concurrent request decided these calls first.
  if (!updated) throw approvalInProgress();
  return [...messages.slice(0, -1), updated];
}
