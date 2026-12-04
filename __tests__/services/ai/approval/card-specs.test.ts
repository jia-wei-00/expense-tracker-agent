import { withContext } from "../../../helpers/context";
import { APPROVAL_CARD_SPECS } from "@/services/ai/approval/card-specs";
import { budgetTools } from "@/services/ai/tools/budget.tools";
import { expenseTools } from "@/services/ai/tools/expense.tools";
import { recurringTools } from "@/services/ai/tools/recurring.tools";
import { fieldMeta } from "@/utils/card-field";
import { describe, expect, it } from "vitest";
import { z } from "zod";

/** The tool map, spread the way `chatAgent` builds it. */
const chatTools = async () => {
  const tools = await withContext({ from: () => ({}) }, (c) =>
    Promise.resolve({
      ...expenseTools(c),
      ...recurringTools(c),
      ...budgetTools(c),
    }),
  );
  if (!tools) throw new Error("the stub request did not run");
  return tools;
};

/** Write tools are the ones that stop for approval. */
const needsApproval = (tool: object) =>
  "needsApproval" in tool && Boolean(tool.needsApproval);

describe("APPROVAL_CARD_SPECS", () => {
  it("every write tool has a spec and every field a label", async () => {
    const tools = await chatTools();
    const writeTools = Object.entries(tools)
      .filter(([, tool]) => needsApproval(tool))
      .map(([name]) => name);

    expect(writeTools.length).toBeGreaterThan(0);
    expect(Object.keys(APPROVAL_CARD_SPECS).sort()).toEqual(
      [...writeTools].sort(),
    );

    for (const [name, spec] of Object.entries(APPROVAL_CARD_SPECS)) {
      const tool: unknown = new Map(Object.entries(tools)).get(name);
      expect(
        tool &&
          typeof tool === "object" &&
          "inputSchema" in tool &&
          tool.inputSchema === spec.schema,
        `${name} schema is the tool inputSchema`,
      ).toBe(true);
      if ("build" in spec) continue;
      for (const [key, field] of Object.entries(spec.schema.shape)) {
        expect(field, `${name}.${key}`).toBeInstanceOf(z.ZodType);
        if (!(field instanceof z.ZodType)) continue;
        const label = fieldMeta(field)?.label;
        expect(label, `${name}.${key}`).toBeDefined();
        expect(
          label?.en && label.ms && label.zh,
          `${name}.${key}`,
        ).toBeTruthy();
      }
    }
  });
});

describe("APPROVAL_CARD_SPECS: card meta", () => {
  it("every spec has an icon", () => {
    for (const [name, spec] of Object.entries(APPROVAL_CARD_SPECS)) {
      expect(spec.icon, name).toBeDefined();
    }
  });

  it("only the list tools declare a skipList", () => {
    const lists = Object.entries(APPROVAL_CARD_SPECS)
      .filter(([, spec]) => spec.skipList)
      .map(([name, spec]) => [name, spec.skipList]);
    expect(lists).toEqual([
      ["addExpense", "expenses"],
      ["deleteExpense", "ids"],
    ]);
  });
});

describe("APPROVAL_CARD_SPECS: destructive", () => {
  it("only the delete tools are destructive", () => {
    const destructive = Object.entries(APPROVAL_CARD_SPECS)
      .filter(([, spec]) => spec.destructive)
      .map(([name]) => name)
      .sort();
    expect(destructive).toEqual([
      "deleteBudget",
      "deleteExpense",
      "deleteRecurring",
    ]);
  });
});
