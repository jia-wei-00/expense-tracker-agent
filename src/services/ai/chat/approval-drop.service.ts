import { HTTP_STATUS } from "@/constants/error";
import { ChatError } from "@/services/ai/chat/chat.error";
import type {
  TApproval,
  TApprovalDrops,
  TChatMessage,
  TPendingToolPart,
} from "@/types/ai";

/** The length of the stored list records can be dropped from, if the tool has one. */
function skippableLength(part: TPendingToolPart): number | undefined {
  if (part.type === "tool-addExpense") return part.input.expenses.length;
  if (part.type === "tool-deleteExpense") return part.input.ids.length;
  return undefined;
}

/**
 * `drop` checked against the stored call `part`, sorted. Dropping every
 * record is refused: the client rejects the call instead.
 */
function checkedDrop(
  part: TPendingToolPart,
  approve: boolean,
  drop: number[],
): number[] {
  const invalid = (reason: string) =>
    new ChatError(
      HTTP_STATUS.UNPROCESSABLE_ENTITY,
      "Invalid drop",
      `${reason}. Tool call: ${part.toolCallId}`,
    );
  const length = skippableLength(part);
  if (!approve) throw invalid("Only an approved call can drop records");
  if (length === undefined) throw invalid("This tool call cannot drop records");
  if (new Set(drop).size !== drop.length) throw invalid("Duplicate index");
  if (drop.some((index) => index >= length)) throw invalid("Index out of range");
  if (drop.length === length) throw invalid("Drop covers every record");
  return drop.toSorted((a, b) => a - b);
}

/**
 * The records the answers leave out, by call id (`assertDecisions` runs
 * first). `undefined` when none drop any, so the stored message keeps its old
 * shape; an empty `drop` counts as none.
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

/** `message` with `drops` added to the `metadata.approvalDrops` it already has. */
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
