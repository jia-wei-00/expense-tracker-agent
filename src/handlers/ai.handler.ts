import { HTTP_STATUS } from "@/constants/error";
import { errorResponse, successResponse } from "@/libs/response";
import { chatAgent } from "@/services/ai/agents/chat.agent";
import { approvalDropsOf } from "@/services/ai/chat/approval.service";
import { ChatError } from "@/services/ai/chat/chat.error";
import {
  assertFileUrlAllowed,
  assertFileUrlsAllowed,
} from "@/services/ai/chat/file-policy.service";
import { prepareRetry } from "@/services/ai/chat/retry.service";
import {
  continuedMessage,
  startChatRun,
} from "@/services/ai/chat/run.service";
import { prepareTurn } from "@/services/ai/chat/turn.service";
import { assertChatInputAllowed } from "@/services/feature-flags/feature-flags.service";
import { scanReceipt } from "@/services/ai/scan/scan.service";
import { consumeAiUsage } from "@/services/subscription/usage.service";
import type {
  TAiChat,
  TAiChatTurn,
  TAiScan,
  TChatAgent,
  TChatMessage,
  TChatRunInput,
} from "@/types/ai";
import type { TValidContext } from "@/types/common";
import {
  createUIMessageStreamResponse,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
} from "ai";

/** File host policy first, then the feature flags. */
async function assertInputAllowed(c: TValidContext<TAiChat>, body: TAiChat) {
  assertFileUrlsAllowed(body, c.env.SUPABASE_URL);
  await assertChatInputAllowed(c, body);
}

/**
 * The message whose run lease this turn took: the new user message, or the
 * assistant message whose approvals it continues (`prepareTurn` always ends
 * the list with it).
 */
function leaseHolder(messages: TChatMessage[]): TChatMessage {
  const last = messages.at(-1);
  if (!last) throw new Error("aiChat: a turn has at least one message");
  return last;
}

/** Prepares a new message or approval answers; the run lease is on the last message. */
async function prepareTurnRun(
  c: TValidContext<TAiChat>,
  userId: string,
  body: TAiChatTurn,
  agent: TChatAgent,
): Promise<TChatRunInput> {
  const { supabase, supabaseAdmin } = c.var.supabaseContext;
  const messages = await prepareTurn(
    supabase,
    supabaseAdmin,
    userId,
    body,
    agent.tools,
  );
  return { messages, leaseMessageId: leaseHolder(messages).id };
}

/**
 * `POST /ai/chat`. The backend owns the conversation: the client sends only
 * the new user message (or approval decisions, or a retry of a failed turn)
 * and the history is loaded from `chat_message`. The assistant reply is
 * persisted as it streams (`startChatRun`), even if the client disconnects
 * mid-stream.
 */
export async function aiChat(c: TValidContext<TAiChat>) {
  const body = c.req.valid("json");
  const { supabase, supabaseAdmin, userClaims } = c.var.supabaseContext;

  try {
    if (!userClaims)
      throw new ChatError(HTTP_STATUS.UNAUTHORIZED, "Not authenticated");
    await assertInputAllowed(c, body);
    const agent = chatAgent(c);
    // A retry is never metered; a new message is (inside `prepareTurn`).
    const run =
      "retry" in body
        ? await prepareRetry(
            supabase,
            supabaseAdmin,
            body.sessionId,
            agent.tools,
          )
        : await prepareTurnRun(c, userClaims.id, body, agent);
    // The approved calls this run executes leave out the records the user
    // dropped; the tools read them from here (`expense-write.tools.ts`).
    c.set("approvalDrops", approvalDropsOf(continuedMessage(run.messages)));

    const stream = await startChatRun({
      c,
      agent,
      sessionId: body.sessionId,
      ...run,
    });
    return createUIMessageStreamResponse({ stream });
  } catch (error) {
    if (error instanceof ChatError) {
      return errorResponse(c, {
        status: error.status,
        title: error.title,
        detail: error.detail,
        extensions: error.extensions,
      });
    }
    console.error("aiChat failed:", error);
    return errorResponse(c);
  }
}

/**
 * `POST /ai/scan`. Stateless receipt extraction: returns proposed expense rows,
 * one per category, for the client to review. Nothing is written.
 */
export async function aiScan(c: TValidContext<TAiScan>) {
  const { supabaseAdmin, userClaims } = c.var.supabaseContext;

  try {
    if (!userClaims)
      throw new ChatError(HTTP_STATUS.UNAUTHORIZED, "Not authenticated");
    const body = c.req.valid("json");
    // Before the charge: a refused URL costs no scan.
    assertFileUrlAllowed(body.url, c.env.SUPABASE_URL);
    await consumeAiUsage(supabaseAdmin, userClaims.id, "scan");
    const expenses = await scanReceipt(c, body);

    return successResponse(c, { data: expenses });
  } catch (error) {
    if (error instanceof ChatError) {
      return errorResponse(c, {
        status: error.status,
        title: error.title,
        detail: error.detail,
        extensions: error.extensions,
      });
    }
    if (
      NoObjectGeneratedError.isInstance(error) ||
      NoOutputGeneratedError.isInstance(error)
    ) {
      return errorResponse(c, {
        status: HTTP_STATUS.UNPROCESSABLE_ENTITY,
        title: "Could not read receipt",
      });
    }
    console.error("aiScan failed:", error);
    return errorResponse(c);
  }
}
