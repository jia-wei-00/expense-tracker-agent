/** How long a pending approval stays resumable. */
export const PENDING_TTL_MS = 10 * 60 * 1000;

/**
 * How long a started run blocks another run on the same message
 * (`metadata.runStartedAt`). Longer than a run can last, so a lease that is
 * still held means the first run may still be writing.
 */
export const RUN_LEASE_MS = 3 * 60 * 1000;

/**
 * How long after a user message was stored a free retry may rerun it. Users
 * may delete their own messages, so without a window deleting the reply would
 * turn one metered message into unlimited free reruns.
 */
export const RETRY_RERUN_WINDOW_MS = 15 * 60 * 1000;

/** Most recent stored messages replayed to the model per turn. */
export const CHAT_HISTORY_LIMIT = 40;

/**
 * Cap on the estimated tokens of replayed history per model request. With the
 * system prompt and tool definitions (~6-7k) it aims to keep requests in Qwen's
 * <=32k input price tier; the current turn (always sent whole) and the tool
 * steps of a run can still push a request over.
 */
export const CHAT_HISTORY_TOKEN_BUDGET = 20_000;

/**
 * Size a history over `CHAT_HISTORY_TOKEN_BUDGET` is cut back to. Well below
 * the budget, so the window start stays put (and the prompt cache keeps
 * hitting) for several turns before the next cut.
 */
export const CHAT_HISTORY_TRIM_TARGET = 12_000;

/** Estimated tokens of one file part (an image), whatever its URL length. */
export const FILE_PART_TOKENS = 1_500;

/** Max model steps (LLM calls) per agent run before it is stopped. */
export const AGENT_MAX_STEPS = 10;

/** Max length of a session title derived from the first user message. */
export const TITLE_MAX_LENGTH = 60;

/** Denial reason for a rejected tool call; without one some models read the denial as success. */
export const REJECTED_REASON = "The user rejected this action. Nothing was saved.";

/** Denial reason for pending tool calls cancelled by a new user message. */
export const SUPERSEDED_REASON = "The user sent a new message instead of answering.";

/** Denial reason for an approved call that never ran (its run failed) when the user moves on. */
export const UNEXECUTED_REASON =
  "The user approved this action, but it was interrupted before it finished. Treat it as not done.";

/** Denial reason for a call left without a result (its run failed mid-call) when the user moves on. */
export const INTERRUPTED_REASON =
  "This action was interrupted before it returned a result. Treat it as not done.";

/** `chat_message.type` for each `UIMessage` role (column has a check constraint). */
export const MESSAGE_TYPE_BY_ROLE = {
  user: "human",
  assistant: "ai",
  system: "system",
} as const;

/** Max file parts in one user message. */
export const MAX_FILE_PARTS = 4;

/** Max decoded size of one `data:` file part. */
export const MAX_DATA_URL_BYTES = 5 * 1024 * 1024;

/** Max request body for `POST /ai/chat` and `POST /ai/scan` (a few base64 images plus overhead). */
export const MAX_AI_BODY_BYTES = 8 * 1024 * 1024;

/** Path prefix of public Supabase Storage objects; the only remote file URLs accepted. */
export const STORAGE_PUBLIC_PATH = "/storage/v1/object/public/";
