import { CARD_LANG_HEADER } from "@/constants/approval-card";
import { withApprovalCards } from "@/services/ai/approval/card-stream.service";
import { buildApprovalCards } from "@/services/ai/approval/card.service";
import { unexecutedApprovals } from "@/services/ai/chat/approval.service";
import { releaseRunLease } from "@/services/ai/chat/lease.service";
import { saveMessage } from "@/services/ai/chat/message.service";
import { toModelHistory } from "@/services/ai/chat/model-input.service";
import type {
  TChatAgent,
  TChatMessage,
  TChatMessageMetadata,
  TChatMessagePart,
  TReadReplyResult,
  TReplySnapshotHandler,
} from "@/types/ai";
import type { TContext, TSupabaseAdminClient } from "@/types/common";
import { cardLangOf } from "@/utils/card-field";
import {
  createAgentUIStream,
  createIdGenerator,
  isToolUIPart,
  readUIMessageStream,
} from "ai";
import type { TextStreamPart, ToolSet, UIMessageChunk } from "ai";

export const generateMessageId = createIdGenerator({ prefix: "msg", size: 16 });

/** Attaches token usage to the assistant message once the stream finishes. */
export function usageMetadata({
  part,
}: {
  part: TextStreamPart<ToolSet>;
}): TChatMessageMetadata | undefined {
  return part.type === "finish"
    ? {
        usage: {
          inputTokens: part.totalUsage.inputTokens,
          outputTokens: part.totalUsage.outputTokens,
          totalTokens: part.totalUsage.totalTokens,
        },
      }
    : undefined;
}

/** True when call `toolCallId` of `message` has a result from running (not a denial). */
function hasRun(message: TChatMessage, toolCallId: string): boolean {
  return message.parts.some(
    (part: TChatMessagePart) =>
      isToolUIPart(part) &&
      part.toolCallId === toolCallId &&
      (part.state === "output-available" || part.state === "output-error"),
  );
}

/**
 * A snapshot handler that calls `save` once, with the first snapshot in which
 * every call approved in `before` has run. The write is then on record before
 * the model answers, so a failure while it answers is retried as a resend,
 * never as a second write.
 *
 * A failed save is logged, never thrown: the reply must still be read to its
 * end so the final save records the outputs and the lease is released.
 */
export function saveOnceRun(
  before: TChatMessage,
  save: TReplySnapshotHandler,
): TReplySnapshotHandler {
  const callIds = unexecutedApprovals(before).map(
    ({ toolCallId }) => toolCallId,
  );
  let saved = false;
  return async (snapshot) => {
    if (saved || callIds.length === 0) return;
    if (!callIds.every((toolCallId) => hasRun(snapshot, toolCallId))) return;
    saved = true;
    try {
      await save(snapshot);
    } catch (error) {
      console.error("chat run: checkpoint save failed:", error);
    }
  };
}

/**
 * The assistant message a run on `messages` continues: the last message when
 * it is an assistant message (its approved calls run first), else `undefined`.
 */
export function continuedMessage(
  messages: TChatMessage[],
): TChatMessage | undefined {
  const last = messages.at(-1);
  return last?.role === "assistant" ? last : undefined;
}

/**
 * Reads a UI message stream into the reply, calling `onSnapshot` with every
 * snapshot as it arrives. A continuation passes the assistant `message` it
 * extends; it is copied, because the SDK grows the message it is given in place.
 *
 * A stream error does not throw: the stream is read to its end, so the reply
 * is the last snapshot either way, and `failed` says whether an error came.
 */
export async function readReply({
  stream,
  message,
  onSnapshot,
}: {
  stream: ReadableStream<UIMessageChunk>;
  message?: TChatMessage;
  onSnapshot?: TReplySnapshotHandler;
}): Promise<TReadReplyResult> {
  let failed = false;
  let reply: TChatMessage | undefined;
  for await (const snapshot of readUIMessageStream<TChatMessage>({
    message: message && structuredClone(message),
    stream,
    onError: (error) => {
      failed = true;
      console.error("chat run: stream error:", error);
    },
  })) {
    reply = snapshot;
    await onSnapshot?.(snapshot);
  }
  return { reply, failed };
}

/**
 * Stores the reply of a run as it streams: a continuation as soon as its
 * approved calls have run (`saveOnceRun`), then the final reply, marked
 * `metadata.error` when the stream failed. A failed run gives its lease back
 * so the client can retry at once.
 */
async function saveRun({
  admin,
  sessionId,
  messages,
  leaseMessageId,
  stream,
}: {
  admin: TSupabaseAdminClient;
  sessionId: string;
  messages: TChatMessage[];
  leaseMessageId: string;
  stream: ReadableStream<UIMessageChunk>;
}): Promise<void> {
  const save: TReplySnapshotHandler = (message) =>
    saveMessage(admin, sessionId, message);
  // A continuation extends the last assistant message, as the client does.
  const continued = continuedMessage(messages);

  const { reply, failed } = await readReply({
    stream,
    message: continued,
    onSnapshot: continued && saveOnceRun(continued, save),
  });

  if (reply && reply.parts.length > 0) {
    // `undefined` is dropped on save: a reply that succeeds carries no marker.
    await save({
      ...reply,
      metadata: { ...reply.metadata, error: failed ? true : undefined },
    });
  }
  if (failed) await releaseRunLease(admin, sessionId, leaseMessageId);
}

/**
 * The agent's UI message stream for a run on `messages`. The model sees the
 * history as `toModelHistory` makes it; the reply extends the stored one.
 */
function agentStream(
  agent: TChatAgent,
  messages: TChatMessage[],
  replyId: string | undefined,
): Promise<ReadableStream<UIMessageChunk>> {
  return createAgentUIStream({
    agent,
    uiMessages: toModelHistory(messages),
    originalMessages: messages,
    generateMessageId:
      replyId === undefined ? generateMessageId : () => replyId,
    messageMetadata: usageMetadata,
  });
}

/**
 * Starts the agent on `messages` and returns the UI message stream for the
 * client, with an approval card added for each write call awaiting approval
 * (`withApprovalCards`). The stream is teed: the client reads one branch, the
 * other is read inside `waitUntil` and stored (`saveRun`), so the reply is
 * saved even if the client disconnects, and both see the same chunks.
 *
 * `leaseMessageId` is the message whose run lease this run holds; `replyId`
 * fixes the id of a new reply (a retry replaces the failed one).
 */
export async function startChatRun({
  c,
  agent,
  sessionId,
  messages,
  leaseMessageId,
  replyId,
}: {
  c: TContext;
  agent: TChatAgent;
  sessionId: string;
  messages: TChatMessage[];
  leaseMessageId: string;
  replyId?: string;
}): Promise<ReadableStream<UIMessageChunk>> {
  const admin = c.var.supabaseContext.supabaseAdmin;
  let stream: ReadableStream<UIMessageChunk>;
  try {
    stream = await agentStream(agent, messages, replyId);
  } catch (error) {
    // Nothing ran: give the lease back so a retry need not wait for it. A
    // failure here only delays the retry; the agent's error is what matters.
    await releaseRunLease(admin, sessionId, leaseMessageId).catch(
      (releaseError: unknown) =>
        console.error("chat run: releasing lease failed:", releaseError),
    );
    throw error;
  }

  const lang = cardLangOf(c.req.header(CARD_LANG_HEADER));
  const [toClient, toSave] = withApprovalCards(stream, (calls) =>
    buildApprovalCards(c, calls, lang),
  ).tee();
  c.executionCtx.waitUntil(
    saveRun({
      admin,
      sessionId,
      messages,
      leaseMessageId,
      stream: toSave,
    }).catch((error: unknown) =>
      console.error("chat run: saving reply failed:", error),
    ),
  );
  return toClient;
}
