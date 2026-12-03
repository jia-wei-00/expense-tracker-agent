import { RETRY_RERUN_WINDOW_MS } from "@/constants/ai";
import { HTTP_STATUS } from "@/constants/error";
import {
  pendingApprovals,
  unexecutedApprovals,
} from "@/services/ai/chat/approval.service";
import { ChatError } from "@/services/ai/chat/chat.error";
import {
  claimRunLease,
  withRunLease,
} from "@/services/ai/chat/lease.service";
import { loadMessages } from "@/services/ai/chat/message.service";
import { sessionExists } from "@/services/ai/chat/session.service";
import type {
  TChatMessage,
  TChatMessagePart,
  TChatRunInput,
  TChatTools,
  TRetryPlan,
  TRetryRun,
} from "@/types/ai";
import type { TSupabaseAdminClient, TSupabaseClient } from "@/types/common";
import { isToolUIPart } from "ai";

/** A tool call that has its result: it ran (or failed), or was denied. */
function isToolResult(part: TChatMessagePart): boolean {
  return (
    isToolUIPart(part) &&
    (part.state === "output-available" ||
      part.state === "output-error" ||
      part.state === "output-denied")
  );
}

/** A tool call still without a result (streaming, waiting, or approved but not run). */
function isUnresolvedTool(part: TChatMessagePart): boolean {
  return isToolUIPart(part) && !isToolResult(part);
}

/**
 * `reply` up to and including its last tool result before any tool call that
 * has none, or `undefined` when there is no such result. Continuing from there
 * keeps the outputs of the writes that already ran, so a retry never runs them
 * again, and never keeps a tool call without a result (which the model
 * provider rejects on every later turn).
 */
export function cutBackToLastToolResult(
  reply: TChatMessage,
): TChatMessage | undefined {
  const unresolved = reply.parts.findIndex(isUnresolvedTool);
  const resolvedParts =
    unresolved === -1 ? reply.parts : reply.parts.slice(0, unresolved);
  const last = resolvedParts.findLastIndex(isToolResult);
  return last === -1
    ? undefined
    : { ...reply, parts: resolvedParts.slice(0, last + 1) };
}

/**
 * True when user message `message` was stored at most `RETRY_RERUN_WINDOW_MS`
 * before `now`. A missing or unreadable `savedAt` fails closed.
 */
function withinRerunWindow(message: TChatMessage, now: Date): boolean {
  const savedAt = Date.parse(message.metadata?.savedAt ?? "");
  return (
    !Number.isNaN(savedAt) && now.getTime() - savedAt <= RETRY_RERUN_WINDOW_MS
  );
}

/**
 * What a retry does at `now` with the stored history, or `null` when there is
 * nothing to retry. A user message left without a reply is rerun only within
 * `RETRY_RERUN_WINDOW_MS` of being stored. Approved calls that never ran come
 * first: even on a reply marked `metadata.error`, they must run (once) before
 * anything else. Pending approvals wait for the user's answer, not a retry.
 */
export function classifyRetry(
  messages: TChatMessage[],
  now: Date,
): TRetryPlan | null {
  const last = messages.at(-1);
  if (!last) return null;
  if (last.role === "user") {
    return withinRerunWindow(last, now)
      ? { kind: "rerun", leaseMessage: last }
      : null;
  }
  if (unexecutedApprovals(last).length > 0) {
    return { kind: "continue", leaseMessage: last };
  }
  if (last.metadata?.error === true && pendingApprovals(last).length === 0) {
    return { kind: "replace", reply: last, base: cutBackToLastToolResult(last) };
  }
  return null;
}

/**
 * The run a retry `plan` starts. A failed reply is replaced in place: the run
 * continues its cut-back `base` (same id), or, with no tool result to keep,
 * starts again from the message before it and reuses the reply's id. Its
 * lease is taken on the stored reply, the row the new run overwrites.
 */
export function retryRun(
  messages: TChatMessage[],
  plan: TRetryPlan,
): TRetryRun {
  switch (plan.kind) {
    case "rerun":
    case "continue":
      return { messages, leaseMessage: plan.leaseMessage };
    case "replace": {
      const { reply, base } = plan;
      const before = messages.filter(({ id }) => id !== reply.id);
      return base
        ? { messages: [...before, base], leaseMessage: reply }
        : { messages: before, leaseMessage: reply, replyId: reply.id };
    }
  }
  return plan satisfies never;
}

/**
 * Prepares `POST /ai/chat {sessionId, retry: true}`: reruns the last turn
 * that failed. Never metered. The run lease
 * makes it single-run: a retry while the first run is still going, or a
 * double tap, is a 409.
 */
export async function prepareRetry(
  supabase: TSupabaseClient,
  admin: TSupabaseAdminClient,
  sessionId: string,
  tools: TChatTools,
): Promise<TChatRunInput> {
  if (!(await sessionExists(supabase, sessionId))) {
    throw new ChatError(HTTP_STATUS.NOT_FOUND, "Chat session not found");
  }
  const history = await loadMessages(supabase, sessionId, tools);
  const now = new Date();
  const plan = classifyRetry(history, now);
  if (!plan) throw new ChatError(HTTP_STATUS.CONFLICT, "Nothing to retry");

  const { messages, leaseMessage, replyId } = retryRun(history, plan);
  if (!(await claimRunLease(admin, sessionId, leaseMessage, now))) {
    throw new ChatError(HTTP_STATUS.CONFLICT, "Reply still running");
  }
  return {
    // The run carries the lease it took, so its saves keep it while it runs.
    messages: messages.map((message) =>
      message.id === leaseMessage.id ? withRunLease(message, now) : message,
    ),
    leaseMessageId: leaseMessage.id,
    replyId,
  };
}
