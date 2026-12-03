import { chatInstructions } from "@/services/ai/prompts/chat.prompt";
import { describe, expect, it } from "vitest";

describe("chatInstructions", () => {
  it("prompt is identical on every call", () => {
    expect(chatInstructions()).toBe(chatInstructions());
  });

  it("prompt mentions budgets and recurring", () => {
    const prompt = chatInstructions();
    expect(prompt).toContain("listBudgets");
    expect(prompt).toContain("recurring");
  });

  it("prompt does not mention updating the app", () => {
    expect(chatInstructions()).not.toContain("update the app");
  });

  it("prompt does not mention a lang input", () => {
    expect(chatInstructions()).not.toContain('"lang"');
  });

  it("prompt limits replies to three languages", () => {
    expect(chatInstructions()).toContain(
      "English, Malay or Simplified Chinese",
    );
  });
});
