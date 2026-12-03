import { GATED_WRITE_TOOLS } from "@/constants/ai";
import { offeredToolNames, parseClientFeatures } from "@/utils/client-features";
import { describe, expect, it } from "vitest";

const ALL = ["listExpenses", "listBudgets", "addExpense", ...GATED_WRITE_TOOLS];

describe("client features", () => {
  it("missing header offers no gated write tool", () => {
    const names = offeredToolNames(ALL, parseClientFeatures(undefined));
    for (const gated of GATED_WRITE_TOOLS) expect(names).not.toContain(gated);
  });

  it("approval-card offers all tools", () => {
    expect(offeredToolNames(ALL, parseClientFeatures("approval-card"))).toEqual(
      ALL,
    );
  });

  it("tokens are trimmed and case-insensitive", () => {
    const features = parseClientFeatures(" Foo , APPROVAL-Card ");
    expect(features.has("approval-card")).toBe(true);
    expect(features.has("foo")).toBe(true);
  });

  it("read tools are always offered", () => {
    const names = offeredToolNames(ALL, parseClientFeatures(""));
    expect(names).toEqual(["listExpenses", "listBudgets", "addExpense"]);
  });
});
