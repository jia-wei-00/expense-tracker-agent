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

    // 2,028 tokens per turn: the 10th turn in a window passes 20,000 and the
    // window is cut back to 5 turns (<= 12,000), so 5 turns + "last" remain.
    expect(sent).toEqual(history.slice(-11));
    expect(sent[0]?.id).toBe("u25");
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

describe("toModelHistory trim stability and estimate", () => {
  it("keeps the same first message for the turns after a trim", () => {
    const history = [...turns(30), text("last", "user")];
    const small = [...history, text("r1", "assistant"), text("n1", "user")];
    // Three more ~2,000-token turns still fit under the budget: no new cut.
    const later = [
      ...small,
      ...["r2", "r3", "r4"].flatMap((id) => [
        text(id, "assistant", 2_000),
        text(`n-${id}`, "user"),
      ]),
    ];

    expect(toModelHistory(history)[0]?.id).toBe("u25");
    expect(toModelHistory(small)[0]?.id).toBe("u25");
    expect(toModelHistory(later)[0]?.id).toBe("u25");
  });

  it("counts a CJK character as one token", () => {
    // 25,000 Han characters: ~25,000 tokens (over budget), not ~8,300 at 3 chars per token.
    const chinese: TChatMessage = {
      id: "u1",
      role: "user",
      parts: [{ type: "text", text: "花".repeat(25_000) }],
    };
    const history = [chinese, text("a1", "assistant"), text("u2", "user")];
    expect(toModelHistory(history)).toEqual(history.slice(-1));
  });
});
