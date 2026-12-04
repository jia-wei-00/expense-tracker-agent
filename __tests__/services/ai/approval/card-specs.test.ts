import { withContext } from "../../../helpers/context";
import {
  TABLES,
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

describe("APPROVAL_CARD_SPECS: skipList", () => {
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
      icon: "add",
      subtitle: "2 records",
    });
    expect(cards[0]?.items).toEqual([
      {
        name: "nasi lemak",
        amount: 12,
        isExpense: true,
        category: "Makanan",
        date: expense.spend_date,
        index: 0,
      },
      {
        name: "rent",
        amount: 12,
        isExpense: false,
        category: "Rent",
        date: expense.spend_date,
        index: 1,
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
      subtitle: "1 record · can't be undone",
      icon: "delete",
      skippable: true,
      items: [
        {
          name: "coffee",
          amount: 5,
          isExpense: true,
          category: "Makanan",
          date: "2026-12-01T09:00:00",
          index: 0,
        },
      ],
      rows: [{ kind: "text", label: "Not found", value: "#2" }],
    });
    expect(everyQueryScoped(queries)).toBe(true);
  });
});

describe("deleteExpense card: duplicates", () => {
  it("delete items follow ids order, one per distinct found id", async () => {
    const { cards } = await buildCards(
      [pendingCall("deleteExpense", { ids: [5, 9, 5, 7] })],
      "en",
      {
        ...TABLES,
        expense: [5, 9].map((id) => ({
          id,
          name: `e${id}`,
          amount: id,
          is_expense: true,
          spend_date: "2026-12-01T09:00:00",
          expense_category: null,
        })),
      },
    );
    expect(cards[0]?.items.map(({ name, index }) => [name, index])).toEqual([
      ["e5", 0],
      ["e9", 1],
    ]);
    expect(cards[0]?.rows).toEqual([
      { kind: "text", label: "Not found", value: "#7" },
    ]);
    expect(cards[0]?.subtitle).toBe("2 records · can't be undone");
  });
});
