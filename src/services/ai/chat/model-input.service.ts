import { CHAT_HISTORY_TOKEN_BUDGET, FILE_PART_TOKENS } from "@/constants/ai";
import type { TChatMessage, TChatMessagePart } from "@/types/ai";
import { toMalaysiaIsoString } from "@/utils/date";

/**
 * The stored history as the model sees it; the client and `chat_message` keep
 * the original. The result must be identical on every request for the same
 * history, so a replayed conversation keeps hitting the prompt cache.
 *
 * - Each user message starts with the time it was sent (its own `savedAt`),
 *   so the system prompt stays fixed and "today" resolves correctly.
 * - Only the newest messages that fit `CHAT_HISTORY_TOKEN_BUDGET` are sent
 *   (`withinTokenBudget`).
 */
export function toModelHistory(messages: TChatMessage[]): TChatMessage[] {
  return withinTokenBudget(
    messages.map((message) =>
      message.role === "user" ? withSentAt(message) : message,
    ),
  );
}

/**
 * The newest messages whose estimated size fits `CHAT_HISTORY_TOKEN_BUDGET`,
 * walking back from the end. The window starts at a user message, and the
 * current turn (the last user message and anything after it) is always kept,
 * even when it alone is over the budget.
 */
function withinTokenBudget(messages: TChatMessage[]): TChatMessage[] {
  const turnStart = Math.max(
    messages.findLastIndex(({ role }) => role === "user"),
    0,
  );
  let tokens = messages.slice(turnStart).reduce(addTokens, 0);
  let start = turnStart;

  for (let index = turnStart - 1; index >= 0; index--) {
    const message = messages[index];
    if (!message) break;
    tokens = addTokens(tokens, message);
    if (tokens > CHAT_HISTORY_TOKEN_BUDGET) break;
    if (message.role === "user") start = index;
  }
  return messages.slice(start);
}

function addTokens(total: number, message: TChatMessage): number {
  return message.parts.reduce((sum, part) => sum + partTokens(part), total);
}

/** About 3 characters per token; a file counts flat, not by its (data:) URL. */
function partTokens(part: TChatMessagePart): number {
  return part.type === "file"
    ? FILE_PART_TOKENS
    : Math.ceil(JSON.stringify(part).length / 3);
}

function withSentAt(message: TChatMessage): TChatMessage {
  const savedAt = message.metadata?.savedAt;
  if (!savedAt) return message;

  const sentAt = toMalaysiaIsoString(new Date(savedAt));
  return {
    ...message,
    parts: [{ type: "text", text: `[Sent ${sentAt}]` }, ...message.parts],
  };
}
