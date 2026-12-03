import { CLIENT_FEATURES_HEADER } from "@/constants/ai";
import { HTTP_STATUS } from "@/constants/error";
import { errorResponse, successResponse } from "@/libs/response";
import { chatAgent } from "@/services/ai/agents/chat.agent";
import { ChatError } from "@/services/ai/chat/chat.error";
import { assertFileUrlsAllowed } from "@/services/ai/chat/file-policy.service";
import { saveMessage } from "@/services/ai/chat/message.service";
import { toModelHistory } from "@/services/ai/chat/model-input.service";
import { prepareTurn } from "@/services/ai/chat/turn.service";
import { assertChatInputAllowed } from "@/services/feature-flags/feature-flags.service";
import { scanReceipt } from "@/services/ai/scan/scan.service";
import { consumeAiUsage } from "@/services/subscription/usage.service";
import { parseClientFeatures } from "@/utils/client-features";
import type { TAiChat, TAiScan, TChatMessageMetadata } from "@/types/ai";
import type { TValidContext } from "@/types/common";
import {
  consumeStream,
  createAgentUIStreamResponse,
  createIdGenerator,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
} from "ai";
import type { TextStreamPart, ToolSet } from "ai";

const generateMessageId = createIdGenerator({ prefix: "msg", size: 16 });

/** Attaches token usage to the assistant message once the stream finishes. */
function usageMetadata({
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

/** File host policy first, then the feature flags. */
async function assertInputAllowed(c: TValidContext<TAiChat>, body: TAiChat) {
  assertFileUrlsAllowed(body, c.env.SUPABASE_URL);
  await assertChatInputAllowed(c, body);
}

/** The agent, offering only the tools this client can render. */
const chatAgentFor = (c: TValidContext<TAiChat>) =>
  chatAgent(c, {
    features: parseClientFeatures(c.req.header(CLIENT_FEATURES_HEADER)),
  });

/**
 * `POST /ai/chat`. The backend owns the conversation: the client sends only
 * the new user message (or approval decisions) and the history is loaded from
 * `chat_message`. The assistant reply is persisted when the stream ends, even
 * if the client disconnects mid-stream.
 */
export async function aiChat(c: TValidContext<TAiChat>) {
  const body = c.req.valid("json");
  const { supabase, supabaseAdmin, userClaims } = c.var.supabaseContext;

  try {
    if (!userClaims)
      throw new ChatError(HTTP_STATUS.UNAUTHORIZED, "Not authenticated");
    await assertInputAllowed(c, body);
    const agent = chatAgentFor(c);
    const messages = await prepareTurn(
      supabase,
      supabaseAdmin,
      userClaims.id,
      body,
      agent.tools,
    );

    return await createAgentUIStreamResponse({
      agent,
      uiMessages: toModelHistory(messages),
      originalMessages: messages,
      generateMessageId,
      messageMetadata: usageMetadata,
      // Drain a copy of the stream so the run (and `onEnd`) completes even if
      // the client goes away.
      consumeSseStream: ({ stream }) =>
        c.executionCtx.waitUntil(consumeStream({ stream })),
      onEnd: ({ responseMessage }) => {
        if (responseMessage.parts.length === 0) return;
        c.executionCtx.waitUntil(
          saveMessage(supabaseAdmin, body.sessionId, responseMessage).catch(
            (error: unknown) =>
              console.error("aiChat: saving reply failed:", error),
          ),
        );
      },
    });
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
    await consumeAiUsage(supabaseAdmin, userClaims.id, "scan");
    const expenses = await scanReceipt(c, c.req.valid("json"));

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
