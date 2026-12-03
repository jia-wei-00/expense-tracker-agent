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
    expect(prompt).toContain("update the app");
  });
});
