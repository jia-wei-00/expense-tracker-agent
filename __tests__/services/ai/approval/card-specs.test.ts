import { withContext } from "../../../helpers/context";
import {
  buildCards,
  everyQueryScoped,
  pendingCall,
} from "../../../helpers/fake-db";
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
        if (key === "lang") continue;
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

describe("addExpense card", () => {
  it("addExpense items", async () => {
    const expense = {
      amount: 12,
      is_expense: true,
      spend_date: "2026-12-04T12:00:00",
    };
    const { cards } = await buildCards([
      pendingCall("addExpense", {
        expenses: [
          { ...expense, name: "nasi lemak", category: 3 },
          { ...expense, name: "rent", category: 4, is_expense: false },
        ],
      }),
    ]);
    expect(cards[0]).toMatchObject({
      title: "Add records",
      destructive: false,
      rows: [],
    });
    expect(cards[0]?.items).toEqual([
      {
        name: "nasi lemak",
        amount: 12,
        isExpense: true,
        category: "Makanan",
        date: expense.spend_date,
      },
      {
        name: "rent",
        amount: 12,
        isExpense: false,
        category: "Rent",
        date: expense.spend_date,
      },
    ]);
  });
});

describe("deleteExpense card", () => {
  it("deleteExpense items and not found", async () => {
    const { cards, queries } = await buildCards([
      pendingCall("deleteExpense", { ids: [1, 2] }),
    ]);
    expect(cards[0]).toEqual({
      toolCallId: "call_1",
      title: "Delete records",
      destructive: true,
      items: [
        {
          name: "coffee",
          amount: 5,
          isExpense: true,
          category: "Makanan",
          date: "2026-12-01T09:00:00",
        },
      ],
      rows: [{ kind: "text", label: "Not found", value: "#2" }],
    });
    expect(everyQueryScoped(queries)).toBe(true);
  });
});
