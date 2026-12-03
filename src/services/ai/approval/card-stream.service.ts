import { CARD_BUILD_TIMEOUT_MS } from "@/constants/approval-card";
import { approvalCardSchema } from "@/schemas/approval-card.schema";
import type { TApprovalCard, TPendingCall } from "@/types/approval-card";
import type { UIMessageChunk } from "ai";

/**
 * `build(calls)`, or no cards when it fails or takes longer than `timeoutMs`.
 * The timer is cleared either way; a build that settles after the timeout is
 * ignored.
 */
async function buildWithin(
  build: (calls: TPendingCall[]) => Promise<TApprovalCard[]>,
  calls: TPendingCall[],
  timeoutMs: number,
): Promise<TApprovalCard[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<TApprovalCard[]>((resolve) => {
    timer = setTimeout(() => {
      console.error(`approval card: build timed out after ${timeoutMs} ms`);
      resolve([]);
    }, timeoutMs);
  });
  // An async wrapper, so even a `build` that throws synchronously yields [].
  const built = (async () => {
    try {
      return await build(calls);
    } catch (error) {
      console.error("approval card: build failed", error);
      return [];
    }
  })();
  try {
    return await Promise.race([built, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Whether `card` passes the schema stored history is validated with. A card
 * that fails it would make its whole session fail to load, so it is dropped.
 */
function isStorable(card: TApprovalCard): boolean {
  const { success, error } = approvalCardSchema.safeParse(card);
  if (!success) console.error("approval card: invalid card", error.message);
  return success;
}

/**
 * Adds one `data-approval-card` chunk per write call awaiting approval, so
 * the client and the stored reply both get the card. Every chunk passes
 * through as it comes; a step's cards are built in one `build` call and sent
 * right before its `finish-step` (or at the end, if the stream has none).
 *
 * Cards are a nicety: a failed or slow build sends none, and the stream goes on.
 */
export function withApprovalCards(
  stream: ReadableStream<UIMessageChunk>,
  build: (calls: TPendingCall[]) => Promise<TApprovalCard[]>,
  timeoutMs = CARD_BUILD_TIMEOUT_MS,
): ReadableStream<UIMessageChunk> {
  const calls = new Map<string, TPendingCall>();
  let pending: TPendingCall[] = [];

  const sendCards = async (
    controller: TransformStreamDefaultController<UIMessageChunk>,
  ) => {
    if (pending.length === 0) return;
    const step = pending;
    pending = [];
    const cards = await buildWithin(build, step, timeoutMs);
    for (const card of cards.filter(isStorable)) {
      controller.enqueue({
        type: "data-approval-card",
        id: card.toolCallId,
        data: card,
      });
    }
  };

  return stream.pipeThrough(
    new TransformStream<UIMessageChunk, UIMessageChunk>({
      async transform(chunk, controller) {
        if (chunk.type === "tool-input-available") {
          const { toolCallId, toolName, input } = chunk;
          calls.set(toolCallId, { toolCallId, toolName, input });
        } else if (chunk.type === "tool-approval-request") {
          const call = calls.get(chunk.toolCallId);
          if (call) pending.push(call);
          else {
            console.error(
              "approval request without tool input, no card",
              chunk.toolCallId,
            );
          }
        } else if (chunk.type === "finish-step") {
          await sendCards(controller);
        }
        controller.enqueue(chunk);
      },
      flush: sendCards,
    }),
  );
}
