import type { TChatMessage } from "@/types/ai";
import { toMalaysiaIsoString } from "@/utils/date";

/**
 * The stored history as the model sees it; the client and `chat_message` keep
 * the original.
 *
 * - Each user message starts with the time it was sent (its own `savedAt`),
 *   so the system prompt stays fixed and "today" resolves correctly.
 * - Leading non-user messages are dropped: the `CHAT_HISTORY_LIMIT` window can
 *   start at an assistant reply, and a history must start with a user message.
 */
export function toModelHistory(messages: TChatMessage[]): TChatMessage[] {
  const history = messages.map((message) =>
    message.role === "user" ? withSentAt(message) : message,
  );
  const firstUser = history.findIndex(({ role }) => role === "user");
  return firstUser === -1 ? history : history.slice(firstUser);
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
