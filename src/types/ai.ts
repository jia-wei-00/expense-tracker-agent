import type {
  chatMetadataSchema,
  chatSchema,
  scanResultSchema,
  scanSchema,
} from "@/schemas/ai";
import type { chatAgent } from "@/services/ai/agents/chat.agent";
import type { InferAgentUIMessage } from "ai";
import type { z } from "zod";

export type TAiChat = z.infer<typeof chatSchema>;
export type TAiScan = z.infer<typeof scanSchema>;
export type TScanResult = z.infer<typeof scanResultSchema>;
export type TScanExpense = TScanResult["expenses"][number];
export type TApproval = Extract<TAiChat, { approvals: unknown }>["approvals"][number];

export type TChatMessageMetadata = z.infer<typeof chatMetadataSchema>;

/** Tools of the chat agent; stored tool parts are validated against these. */
export type TChatTools = ReturnType<typeof chatAgent>["tools"];

/** A stored chat message, typed by the chat agent's tools. */
export type TChatMessage = InferAgentUIMessage<
  ReturnType<typeof chatAgent>,
  TChatMessageMetadata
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

/** The chat agent, as built for one request. */
export type TChatAgent = ReturnType<typeof chatAgent>;
