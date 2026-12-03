/** How long a pending approval stays resumable. */
export const PENDING_TTL_MS = 10 * 60 * 1000;

/**
 * How long a started run blocks another run on the same message
 * (`metadata.runStartedAt`). Longer than a run can last, so a lease that is
 * still held means the first run may still be writing.
 */
export const RUN_LEASE_MS = 3 * 60 * 1000;

/** Most recent stored messages replayed to the model per turn. */
export const CHAT_HISTORY_LIMIT = 40;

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

/** Max request body for `POST /ai/chat` (a few base64 images plus overhead). */
export const MAX_CHAT_BODY_BYTES = 8 * 1024 * 1024;

/** Path prefix of public Supabase Storage objects; the only remote file URLs accepted. */
export const STORAGE_PUBLIC_PATH = "/storage/v1/object/public/";

/** Request header the app uses to declare what it can render. */
export const CLIENT_FEATURES_HEADER = "X-Client-Features";

/** The client shows approval cards for the newer write tools. */
export const APPROVAL_CARD_FEATURE = "approval-card";

/** Write tools offered only to clients with `APPROVAL_CARD_FEATURE`. */
export const GATED_WRITE_TOOLS = [
  "addRecurring",
  "updateRecurring",
  "setRecurringActive",
  "deleteRecurring",
  "setBudget",
  "deleteBudget",
] as const;
