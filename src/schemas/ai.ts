import {
  MAX_APPROVAL_DROPS,
  MAX_DATA_URL_BYTES,
  MAX_FILE_PARTS,
} from "@/constants/ai";
import { addExpenseSchema } from "@/schemas/expense";
import { dataUrlByteLength } from "@/utils/file-url";
import { z } from "zod";

/**
 * True unless `url` is a `data:` URL over `MAX_DATA_URL_BYTES`. Fails closed:
 * only base64 data URLs have a measurable size, so other ones are refused.
 */
function withinDataUrlLimit(url: string): boolean {
  if (!url.startsWith("data:")) return true;
  const bytes = dataUrlByteLength(url);
  return bytes !== null && bytes <= MAX_DATA_URL_BYTES;
}

const textPartSchema = z.object({
  type: z.literal("text"),
  text: z.string().min(1).max(4000),
});

const filePartSchema = z.object({
  type: z.literal("file"),
  mediaType: z.string().regex(/^(image|audio)\//),
  url: z.url({ protocol: /^(https|data)$/ }),
  filename: z.string().max(255).optional(),
});

/**
 * The only message a client may submit: a user turn with text/file parts.
 * Assistant and tool parts always come from the stored history, never the
 * client, so it cannot forge tool calls or results.
 */
const userMessageSchema = z.object({
  id: z.string().min(1).max(64),
  role: z.literal("user"),
  parts: z
    .array(z.discriminatedUnion("type", [textPartSchema, filePartSchema]))
    .min(1)
    .refine(
      (parts) =>
        parts.filter((part) => part.type === "file").length <= MAX_FILE_PARTS,
      { message: `At most ${String(MAX_FILE_PARTS)} files per message` },
    )
    .refine(
      (parts) =>
        parts.every((part) => part.type !== "file" || withinDataUrlLimit(part.url)),
      { message: "File too large" },
    ),
});

/** Positions in a stored call's list (`expenses` / `ids`). */
const recordIndexesSchema = z.array(z.number().int().nonnegative());

const approvalsSchema = z
  .array(
    z.object({
      callId: z.string().min(1),
      approve: z.boolean(),
      /**
       * Records left out of an approved call, by index into its stored list.
       * The rules that need the stored call are in `approvalDropsFor`.
       */
      drop: recordIndexesSchema.max(MAX_APPROVAL_DROPS).optional(),
    }),
  )
  .min(1);

/**
 * `POST /ai/chat`: a new user message, answers to pending approvals, or a
 * retry of the last turn that failed.
 */
export const chatSchema = z.union([
  z.object({ sessionId: z.uuid(), message: userMessageSchema }),
  z.object({ sessionId: z.uuid(), approvals: approvalsSchema }),
  z.object({ sessionId: z.uuid(), retry: z.literal(true) }),
]);

/** `UIMessage.metadata` on stored chat messages. */
export const chatMetadataSchema = z.object({
  /** Set by the backend on every write; used for approval expiry. */
  savedAt: z.iso.datetime().optional(),
  /** Set on a reply whose run failed; the client offers a retry. */
  error: z.boolean().optional(),
  /** When the run on this message started; the run lease (`RUN_LEASE_MS`). */
  runStartedAt: z.iso.datetime().optional(),
  /**
   * Records the user left out of approved calls: list indexes by tool call
   * id, stored with the approval (`applyApprovals`), read by `approvalDropsOf`.
   */
  approvalDrops: z.record(z.string(), recordIndexesSchema).optional(),
  /** Token usage of the assistant turn, attached on `finish`. */
  usage: z
    .object({
      inputTokens: z.number().optional(),
      outputTokens: z.number().optional(),
      totalTokens: z.number().optional(),
    })
    .optional(),
});

/**
 * Just enough of a stored `chat_message.data` to edit its run lease; every
 * other field is kept as stored (a full message needs the agent's tools to
 * validate).
 */
export const leaseHolderSchema = z.looseObject({
  metadata: z
    .looseObject({
      runStartedAt: z.string().optional(),
      savedAt: z.string().optional(),
    })
    .optional(),
});

/**
 * Just the lists of a stored write call's input that records can be dropped
 * from, one per card spec `skipList` value.
 */
export const skipListHolderSchema = z.looseObject({
  expenses: z.array(z.unknown()).optional(),
  ids: z.array(z.unknown()).optional(),
});

/**
 * `POST /ai/scan`: a receipt image to extract expenses from. Same file rules
 * as a chat file part; the host policy is `assertScanUrlAllowed`.
 */
export const scanSchema = z.object({
  url: z
    .url({ protocol: /^(https|data)$/ })
    .refine(withinDataUrlLimit, { message: "File too large" }),
  mediaType: z.string().regex(/^image\//),
});

/** What the model reads off a receipt: one expense per category, plus the paid total. */
export const scanResultSchema = z.object({
  total: z
    .number()
    .positive()
    .describe(
      "Amount actually paid, after tax, service charge, discounts and rounding.",
    ),
  expenses: z
    .array(addExpenseSchema)
    .min(1)
    .describe("One record per category on the receipt."),
});
