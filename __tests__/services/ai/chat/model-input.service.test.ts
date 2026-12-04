import { describe, expect, it } from "vitest";
import { toModelHistory } from "@/services/ai/chat/model-input.service";
import type { TChatMessage } from "@/types/ai";

const text = (id: string, role: "user" | "assistant"): TChatMessage => ({
  id,
  role,
  parts: [{ type: "text", text: id }],
});

describe("toModelHistory", () => {
  it("drops leading non-user messages", () => {
    const history = [
      text("a1", "assistant"),
      text("a2", "assistant"),
      text("u1", "user"),
      text("a3", "assistant"),
    ];
    expect(toModelHistory(history)).toEqual(history.slice(2));
  });

  it("history starting with a user message is unchanged", () => {
    const history = [
      text("u1", "user"),
      text("a1", "assistant"),
      text("u2", "user"),
    ];
    expect(toModelHistory(history)).toEqual(history);
  });
});
