import {
  CHAT_HISTORY_TOKEN_BUDGET,
  CHAT_HISTORY_TRIM_TARGET,
  FILE_PART_TOKENS,
} from "@/constants/ai";
import type { TChatMessage, TChatMessagePart } from "@/types/ai";
import { toMalaysiaIsoString } from "@/utils/date";

/** Han, kana and Hangul characters: roughly one token each. */
const CJK_CHARACTER =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

/**
 * The stored history as the model sees it; the client and `chat_message` keep
 * the original. The result must be identical on every request for the same
 * history, so a replayed conversation keeps hitting the prompt cache.
 *
 * - Each user message starts with the time it was sent (its own `savedAt`),
 *   so the system prompt stays fixed and "today" resolves correctly.
 * - A long history is trimmed to fit `CHAT_HISTORY_TOKEN_BUDGET`
 *   (`windowStart`).
 */
export function toModelHistory(messages: TChatMessage[]): TChatMessage[] {
  const history = messages.map((message) =>
    message.role === "user" ? withSentAt(message) : message,
  );
  return history.slice(windowStart(history));
}

/**
 * Where the history sent to the model starts. Replays the conversation from
 * the first message: whenever the window grows past `CHAT_HISTORY_TOKEN_BUDGET`
 * it is cut back, at user messages, to `CHAT_HISTORY_TRIM_TARGET`. Cutting
 * below the budget keeps the start (and the cached prompt prefix) unchanged for
 * the next several turns, and since the cut depends only on the messages, the
 * same history always gives the same window. A turn larger than the target is
 * kept whole, so the last user message and everything after it is always sent.
 */
function windowStart(messages: TChatMessage[]): number {
  const tokens = messages.map(messageTokens);
  let start = 0;
  let size = 0;

  for (const [end, added] of tokens.entries()) {
    size += added;
    if (size <= CHAT_HISTORY_TOKEN_BUDGET) continue;

    while (size > CHAT_HISTORY_TRIM_TARGET) {
      const next = messages.findIndex(
        ({ role }, index) => index > start && index <= end && role === "user",
      );
      if (next === -1) break;
      size -= sum(tokens.slice(start, next));
      start = next;
    }
  }
  return start;
}

function messageTokens(message: TChatMessage): number {
  return sum(message.parts.map(partTokens));
}

/**
 * A file counts flat, not by its (data:) URL. Otherwise a CJK character is
 * about one token and anything else about 3 characters per token.
 */
function partTokens(part: TChatMessagePart): number {
  if (part.type === "file") return FILE_PART_TOKENS;

  const json = JSON.stringify(part);
  const cjk = json.match(CJK_CHARACTER)?.length ?? 0;
  return cjk + Math.ceil((json.length - cjk) / 3);
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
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
