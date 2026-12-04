import { PENDING_TTL_MS, REJECTED_REASON } from "@/constants/ai";
import { HTTP_STATUS } from "@/constants/error";
import {
  approvalDropsFor,
  withApprovalDrops,
} from "@/services/ai/chat/approval-drop.service";
import { ChatError } from "@/services/ai/chat/chat.error";
import {
  leaseClaimable,
  withRunLease,
} from "@/services/ai/chat/lease.service";
import type {
  TApproval,
  TApprovalRespondedToolPart,
  TChatMessage,
  TChatMessagePart,
  TOpenToolPart,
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

/** A tool call without a result: any state but `output-*`. */
export function isOpenCall(part: TChatMessagePart): part is TOpenToolPart {
  return (
    isToolUIPart(part) &&
    (part.state === "input-streaming" ||
      part.state === "input-available" ||
      part.state === "approval-requested" ||
      part.state === "approval-responded")
  );
}

/**
 * The tool calls of `message` without a result (any state but output-*);
 * none unless it is an assistant message.
 */
export function openToolCalls(message: TChatMessage | undefined) {
  return message?.role === "assistant" ? message.parts.filter(isOpenCall) : [];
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
export async function updateIfUnchanged(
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
 * only supplies call ids, booleans and the indexes of records to leave out
 * (`drop`, stored in `metadata.approvalDrops`). Every pending call must be
 * answered.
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

  const drops = approvalDropsFor(pending, approvals);

  // Every pending call has a decision (checked above); a miss would deny.
  // The drops go into the same write, so they are recorded with the approval.
  const decided = withApprovalDrops(
    resolvedMessage(last, (part) =>
      decidedPart(part, decisions.get(part.toolCallId) === true),
    ),
    drops,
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
 * The records the user left out of the approved calls of `message`
 * (`metadata.approvalDrops`), by tool call id; empty when it has none.
 */
export function approvalDropsOf(
  message: TChatMessage | undefined,
): ReadonlyMap<string, number[]> {
  return new Map(Object.entries(message?.metadata?.approvalDrops ?? {}));
}

/**
 * The open calls of `message` that are not waiting for the user: approved but
 * not run, or stored mid-call. Only a run can give them a result.
 */
export function runnableCalls(message: TChatMessage | undefined) {
  return openToolCalls(message).filter(
    ({ state }) => state !== "approval-requested",
  );
}

/**
 * True when `message` has runnable calls (`runnableCalls`) while a run holds
 * its lease: a continuation (or its retry) may be running them right now.
 * Read-only, so a new message can be refused before it is charged.
 */
export function toolCallsRunning(
  message: TChatMessage | undefined,
  now: Date,
): boolean {
  return (
    message !== undefined &&
    runnableCalls(message).length > 0 &&
    !leaseClaimable(message, now)
  );
}

/** The 409 for a new message while tool calls may still be running. */
export const approvalInProgress = () =>
  new ChatError(HTTP_STATUS.CONFLICT, "Approval in progress, retry");
