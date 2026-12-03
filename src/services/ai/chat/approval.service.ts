import {
  PENDING_TTL_MS,
  REJECTED_REASON,
  SUPERSEDED_REASON,
  UNEXECUTED_REASON,
} from "@/constants/ai";
import { HTTP_STATUS } from "@/constants/error";
import { ChatError } from "@/services/ai/chat/chat.error";
import {
  claimRunLease,
  leaseClaimable,
  withRunLease,
} from "@/services/ai/chat/lease.service";
import type {
  TApproval,
  TApprovalRespondedToolPart,
  TChatMessage,
  TChatMessagePart,
  TPendingToolPart,
  TToolPart,
} from "@/types/ai";
import type { TSupabaseAdminClient } from "@/types/common";
import { toJson } from "@/utils/json";
import { isToolUIPart } from "ai";

function isPending(part: TChatMessagePart): part is TPendingToolPart {
  return isToolUIPart(part) && part.state === "approval-requested";
}

function isApprovedUnexecuted(
  part: TChatMessagePart,
): part is TApprovalRespondedToolPart {
  return (
    isToolUIPart(part) &&
    part.state === "approval-responded" &&
    part.approval.approved
  );
}

/** The tool calls of `message` still waiting for a decision; none unless it is an assistant message. */
export function pendingApprovals(message: TChatMessage | undefined) {
  return message?.role === "assistant" ? message.parts.filter(isPending) : [];
}

/**
 * The calls of `message` approved but without an output yet: their run is
 * still going, or failed before running them. None unless it is an assistant message.
 */
export function unexecutedApprovals(message: TChatMessage | undefined) {
  return message?.role === "assistant"
    ? message.parts.filter(isApprovedUnexecuted)
    : [];
}

/** `message` with each pending tool part replaced by `resolve(part)`. */
function resolvedMessage(
  message: TChatMessage,
  resolve: (part: TPendingToolPart) => TToolPart,
): TChatMessage {
  return {
    ...message,
    parts: message.parts.map((part) =>
      isPending(part) ? resolve(part) : part,
    ),
  };
}

/**
 * Stores `updated` over the message of the same id, but only while the tool
 * calls `open` are still in the state they were read in: the conditional
 * update makes each decision single-use even under concurrent requests.
 * Returns `null` when another request got there first.
 */
async function updateIfUnchanged(
  admin: TSupabaseAdminClient,
  sessionId: string,
  updated: TChatMessage,
  open: TToolPart[],
): Promise<TChatMessage | null> {
  const { data, error } = await admin
    .from("chat_message")
    .update({ data: toJson(updated) })
    .eq("session_id", sessionId)
    .eq("ui_id", updated.id)
    .contains("data", {
      parts: open.map(({ toolCallId, state }) => ({ toolCallId, state })),
    })
    .select("id");

  if (error) throw new Error(error.message);
  return data.length > 0 ? updated : null;
}

/** Every approval targets a pending call, and every pending call is answered. */
function assertDecisions(
  pending: TPendingToolPart[],
  approvals: TApproval[],
  decisions: Map<string, boolean>,
) {
  const isPendingCall = (callId: string) =>
    pending.some(({ toolCallId }) => toolCallId === callId);

  if (approvals.some(({ callId }) => !isPendingCall(callId))) {
    throw new ChatError(
      HTTP_STATUS.CONFLICT,
      "Unknown or already answered tool call",
    );
  }
  if (pending.some(({ toolCallId }) => !decisions.has(toolCallId))) {
    throw new ChatError(
      HTTP_STATUS.UNPROCESSABLE_ENTITY,
      "Every pending tool call needs a decision",
      `Pending: ${pending.map(({ toolCallId }) => toolCallId).join(", ")}`,
    );
  }
}

/**
 * A pending call after the user's decision. A rejection is stored as
 * `output-denied` right away: the SDK then renders it the same way during this
 * run as on every replay from `chat_message` (an `approval-responded` denial
 * renders differently once reloaded, which invalidates Anthropic's thinking
 * blocks that follow it).
 */
function decidedPart(part: TPendingToolPart, approved: boolean): TToolPart {
  return approved
    ? {
        ...part,
        state: "approval-responded",
        approval: { ...part.approval, approved: true },
      }
    : {
        ...part,
        state: "output-denied",
        approval: {
          ...part.approval,
          approved: false,
          reason: REJECTED_REASON,
        },
      };
}

/**
 * Applies the user's approve/reject decisions to the pending tool calls of the
 * last assistant message. Tool inputs come from the stored message; the client
 * only supplies call ids and booleans. Every pending call must be answered.
 */
export async function applyApprovals(
  admin: TSupabaseAdminClient,
  sessionId: string,
  messages: TChatMessage[],
  approvals: TApproval[],
): Promise<TChatMessage[]> {
  const last = messages.at(-1);
  const pending = pendingApprovals(last);
  const decisions = new Map(
    approvals.map(({ callId, approve }) => [callId, approve]),
  );

  if (!last || pending.length === 0) {
    throw new ChatError(HTTP_STATUS.CONFLICT, "No pending approval");
  }
  assertDecisions(pending, approvals, decisions);

  const savedAt = Date.parse(last.metadata?.savedAt ?? "");
  if (!Number.isNaN(savedAt) && Date.now() - savedAt > PENDING_TTL_MS) {
    throw new ChatError(HTTP_STATUS.GONE, "Approval expired");
  }

  // Every pending call has a decision (checked above); a miss would deny.
  const decided = resolvedMessage(last, (part) =>
    decidedPart(part, decisions.get(part.toolCallId) === true),
  );
  // The same write takes the run lease, so the continuation that runs the
  // approved calls is the only run on this message until it ends.
  const updated = await updateIfUnchanged(
    admin,
    sessionId,
    withRunLease(decided, new Date()),
    pending,
  );

  if (!updated) {
    throw new ChatError(HTTP_STATUS.CONFLICT, "Approval already answered");
  }
  return [...messages.slice(0, -1), updated];
}

/**
 * `message` with every open call closed as `output-denied`: pending ones (the
 * user moved on instead of answering) and approved ones that never ran (their
 * run failed). Either would leave a tool call without a result, which the
 * model provider rejects on every later turn.
 */
export function supersededMessage(message: TChatMessage): TChatMessage {
  return {
    ...message,
    parts: message.parts.map((part) =>
      isPending(part) || isApprovedUnexecuted(part)
        ? {
            ...part,
            state: "output-denied",
            approval: {
              ...part.approval,
              approved: false,
              reason: isPending(part) ? SUPERSEDED_REASON : UNEXECUTED_REASON,
            },
          }
        : part,
    ),
  };
}

/**
 * True when `message` has approved calls without output while a run holds its
 * lease: a continuation (or its retry) may be running them right now.
 * Read-only, so a new message can be refused before it is charged.
 */
export function approvalsRunning(
  message: TChatMessage | undefined,
  now: Date,
): boolean {
  return (
    message !== undefined &&
    unexecutedApprovals(message).length > 0 &&
    !leaseClaimable(message, now)
  );
}

/** The 409 for a new message while approved calls may still be running. */
export const approvalInProgress = () =>
  new ChatError(HTTP_STATUS.CONFLICT, "Approval in progress, retry");

/**
 * What a new message writes over `message`: its open calls closed. With
 * approved calls among them it also keeps the lease `supersedeApprovals` took
 * at `now`, so a retry that read the message before that claim no longer
 * matches it and cannot run the calls after they were denied.
 */
export function supersedeUpdate(
  message: TChatMessage,
  now: Date,
): TChatMessage {
  const superseded = supersededMessage(message);
  return unexecutedApprovals(message).length > 0
    ? withRunLease(superseded, now)
    : superseded;
}

/**
 * A new user message closes the open calls of the last message
 * (`supersededMessage`), so the history stays valid and a stale action can't
 * run. An approved call without output would never run once a user message
 * follows (the SDK only executes approvals at the end of the history).
 *
 * Approved calls are settled only while no run holds the message's lease:
 * taking it first means a continuation (or its retry) is not running them
 * right now, and the stored result keeps that lease (`supersedeUpdate`).
 */
export async function supersedeApprovals(
  admin: TSupabaseAdminClient,
  sessionId: string,
  messages: TChatMessage[],
): Promise<TChatMessage[]> {
  const last = messages.at(-1);
  const pending = pendingApprovals(last);
  const unexecuted = unexecutedApprovals(last);
  if (!last || pending.length + unexecuted.length === 0) return messages;

  const now = new Date();
  if (
    unexecuted.length > 0 &&
    !(await claimRunLease(admin, sessionId, last, now))
  ) {
    throw approvalInProgress();
  }
  const updated = await updateIfUnchanged(
    admin,
    sessionId,
    supersedeUpdate(last, now),
    [...pending, ...unexecuted],
  );
  // A concurrent request decided these calls first.
  if (!updated) throw approvalInProgress();
  return [...messages.slice(0, -1), updated];
}
