import type {
  chatMetadataSchema,
  chatSchema,
  scanResultSchema,
  scanSchema,
} from "@/schemas/ai";
import type { chatAgent } from "@/services/ai/agents/chat.agent";
import type { TApprovalCard } from "@/types/approval-card";
import type { InferUITools, UIMessage } from "ai";
import type { z } from "zod";

export type TAiChat = z.infer<typeof chatSchema>;
/** A `POST /ai/chat` body that starts a turn: a new message or approval answers. */
export type TAiChatTurn = Exclude<TAiChat, { retry: true }>;
export type TAiScan = z.infer<typeof scanSchema>;
export type TScanResult = z.infer<typeof scanResultSchema>;
export type TScanExpense = TScanResult["expenses"][number];
export type TApproval = Extract<TAiChat, { approvals: unknown }>["approvals"][number];

export type TChatMessageMetadata = z.infer<typeof chatMetadataSchema>;
/** `metadata.approvalDrops`: dropped list indexes by tool call id. */
export type TApprovalDrops = NonNullable<TChatMessageMetadata["approvalDrops"]>;

/** Tools of the chat agent; stored tool parts are validated against these. */
export type TChatTools = ReturnType<typeof chatAgent>["tools"];

/**
 * A stored chat message, typed by the chat agent's tools. Written out rather
 * than `InferAgentUIMessage`, which allows no data parts.
 */
export type TChatMessage = UIMessage<
  TChatMessageMetadata,
  { "approval-card": TApprovalCard },
  InferUITools<TChatTools>
>;

export type TChatMessagePart = TChatMessage["parts"][number];
export type TToolPart = Extract<TChatMessagePart, { toolCallId: string }>;
export type TPendingToolPart = Extract<TToolPart, { state: "approval-requested" }>;

/** Called with every snapshot of a reply as it streams in. */
export type TReplySnapshotHandler = (snapshot: TChatMessage) => Promise<void>;

/** The last snapshot of a reply, and whether its stream reported an error. */
export type TReadReplyResult = {
  reply: TChatMessage | undefined;
  failed: boolean;
};
export type TApprovalRespondedToolPart = Extract<TToolPart, { state: "approval-responded" }>;

/**
 * A tool call still without a result: input streaming, running, waiting for a
 * decision, or decided but not run.
 */
export type TOpenToolPart = Extract<
  TToolPart,
  {
    state:
      | "input-streaming"
      | "input-available"
      | "approval-requested"
      | "approval-responded";
  }
>;

/** An open call that reached the model with its full input (all but `input-streaming`). */
export type TSettleableToolPart = Exclude<TOpenToolPart, { state: "input-streaming" }>;

/**
 * What a retry does with the last stored turn: run the agent again on a user
 * message left without a reply, replace a failed reply (continuing `base`,
 * its cut-back to the last tool result, when it has one), or run approved
 * calls that never ran.
 */
export type TRetryPlan =
  | { kind: "rerun"; leaseMessage: TChatMessage }
  | { kind: "replace"; reply: TChatMessage; base: TChatMessage | undefined }
  | { kind: "continue"; leaseMessage: TChatMessage };

/**
 * The messages a retry runs the agent on, the stored message whose run lease
 * it takes, and the id the new reply reuses (a failed reply started over).
 */
export type TRetryRun = {
  messages: TChatMessage[];
  leaseMessage: TChatMessage;
  replyId?: string;
};

/** What `startChatRun` needs from a prepared turn or retry. */
export type TChatRunInput = {
  messages: TChatMessage[];
  leaseMessageId: string;
  replyId?: string;
};

/** The chat agent, as built for one request. */
export type TChatAgent = ReturnType<typeof chatAgent>;
