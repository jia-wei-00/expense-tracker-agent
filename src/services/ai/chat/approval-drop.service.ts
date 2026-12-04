import { HTTP_STATUS } from "@/constants/error";
import { skipListHolderSchema } from "@/schemas/ai";
import {
  APPROVAL_CARD_SPECS,
  isWriteTool,
} from "@/services/ai/approval/card-specs";
import { ChatError } from "@/services/ai/chat/chat.error";
import type {
  TApproval,
  TApprovalDrops,
  TChatMessage,
  TPendingToolPart,
} from "@/types/ai";
import { getToolName } from "ai";

const unprocessable = (title: string, callId: string) =>
  new ChatError(
    HTTP_STATUS.UNPROCESSABLE_ENTITY,
    title,
    `Tool call: ${callId}`,
  );

/**
 * How many records `part` holds that could be dropped: the length of the
 * stored list its card spec's `skipList` names. `undefined` for a tool
 * without one.
 */
function skipListLength(part: TPendingToolPart): number | undefined {
  const name = getToolName(part);
  const field = isWriteTool(name)
    ? APPROVAL_CARD_SPECS[name].skipList
    : undefined;
  if (field === undefined) return undefined;
  return skipListHolderSchema.safeParse(part.input).data?.[field]?.length ?? 0;
}

/**
 * `drop` checked against the stored call `part`, sorted. 422 unless the call
 * is approved, its tool has a skippable list, and the indexes are unique,
 * inside that list and leave at least one record (to skip them all, the
 * client rejects the call).
 */
function checkedDrop(
  part: TPendingToolPart,
  approve: boolean,
  drop: number[],
): number[] {
  const callId = part.toolCallId;
  if (!approve) {
    throw unprocessable("Only an approved call can drop records", callId);
  }
  const length = skipListLength(part);
  if (length === undefined) {
    throw unprocessable("This tool call cannot drop records", callId);
  }
  if (new Set(drop).size !== drop.length) {
    throw unprocessable("Duplicate drop index", callId);
  }
  if (drop.some((index) => index >= length)) {
    throw unprocessable("Drop index out of range", callId);
  }
  if (drop.length === length) {
    throw unprocessable("Drop covers every record; reject the call", callId);
  }
  return drop.toSorted((a, b) => a - b);
}

/**
 * The records the user's answers leave out, by call id, checked against the
 * stored calls `pending` (each approval targets one: `assertDecisions` runs
 * first). `undefined` when no answer drops any, so the stored message keeps
 * its old shape. An empty `drop` counts as none.
 */
export function approvalDropsFor(
  pending: TPendingToolPart[],
  approvals: TApproval[],
): TApprovalDrops | undefined {
  // The last answer to a call wins, as for its decision.
  const answers = new Map(approvals.map((answer) => [answer.callId, answer]));
  const drops: TApprovalDrops = {};
  for (const part of pending) {
    const answer = answers.get(part.toolCallId);
    if (answer?.drop === undefined || answer.drop.length === 0) continue;
    drops[part.toolCallId] = checkedDrop(part, answer.approve, answer.drop);
  }
  return Object.keys(drops).length > 0 ? drops : undefined;
}

/**
 * `message` with `drops` added to its `metadata.approvalDrops` (the drops of
 * earlier approvals on the same message are kept); unchanged without drops.
 */
export const withApprovalDrops = (
  message: TChatMessage,
  drops: TApprovalDrops | undefined,
): TChatMessage =>
  drops === undefined
    ? message
    : {
        ...message,
        metadata: {
          ...message.metadata,
          approvalDrops: { ...message.metadata?.approvalDrops, ...drops },
        },
      };
