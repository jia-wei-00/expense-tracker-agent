import { describe, expect, it } from "vitest";
import { toModelHistory } from "@/services/ai/chat/model-input.service";
import type { TChatMessage } from "@/types/ai";

/** A text message of about `tokens` estimated tokens (3 chars per token). */
const text = (
  id: string,
  role: "user" | "assistant",
  tokens = 10,
): TChatMessage => ({
  id,
  role,
  parts: [{ type: "text", text: "x".repeat(tokens * 3) }],
});

/** `count` earlier turns: a short user message, then a ~2,000-token reply. */
const turns = (count: number) =>
  Array.from({ length: count }, (_, turn) => [
    text(`u${turn}`, "user"),
    text(`a${turn}`, "assistant", 2_000),
  ]).flat();

describe("toModelHistory token budget", () => {
  it("leaves a short history unchanged", () => {
    const history = [
      text("u1", "user"),
      text("a1", "assistant"),
      text("u2", "user"),
    ];
    expect(toModelHistory(history)).toEqual(history);
  });

  it("trims a long history to the newest turns, starting at a user message", () => {
    const history = [...turns(30), text("last", "user")];
    const sent = toModelHistory(history);

    // ~2,010 tokens per turn: 9 earlier turns fit in 20,000, a 10th reply does not.
    expect(sent).toEqual(history.slice(-19));
    expect(sent[0]?.role).toBe("user");
  });

  it("counts a file part as 1,500 tokens, not its URL length", () => {
    const image = `data:image/png;base64,${"A".repeat(600_000)}`;
    const history: TChatMessage[] = [
      {
        id: "u1",
        role: "user",
        parts: [{ type: "file", mediaType: "image/png", url: image }],
      },
      text("a1", "assistant"),
      text("u2", "user"),
    ];
    expect(toModelHistory(history)).toEqual(history);
  });
});

describe("toModelHistory current turn", () => {
  it("keeps the last user message even when it alone is over the budget", () => {
    const history = [
      text("u1", "user"),
      text("a1", "assistant"),
      text("u2", "user", 30_000),
    ];
    expect(toModelHistory(history)).toEqual(history.slice(-1));
  });

  it("keeps the turn of an oversized reply being continued", () => {
    const history = [
      text("u1", "user"),
      text("a1", "assistant"),
      text("u2", "user"),
      text("a2", "assistant", 30_000),
    ];
    expect(toModelHistory(history)).toEqual(history.slice(-2));
  });

  it("gives the same output for the same history", () => {
    const history = [...turns(30), text("last", "user")];
    expect(JSON.stringify(toModelHistory(history))).toBe(
      JSON.stringify(toModelHistory(history)),
    );
  });
});
