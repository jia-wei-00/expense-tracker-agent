import {
  TABLES,
  buildCards,
  everyQueryScoped,
  pendingCall,
} from "../../../helpers/fake-db";
import { describe, expect, it } from "vitest";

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

describe("addExpense card: index", () => {
  it("add items carry their index and the card is skippable", async () => {
    const expense = {
      amount: 1,
      is_expense: true,
      spend_date: "2026-12-04T12:00:00",
      category: 3,
    };
    const { cards } = await buildCards([
      pendingCall("addExpense", {
        expenses: [
          { ...expense, name: "a" },
          { ...expense, name: "b" },
        ],
      }),
    ]);
    expect(cards[0]?.items.map((item) => item.index)).toEqual([0, 1]);
    expect(cards[0]).toMatchObject({
      skippable: true,
      icon: "add",
      subtitle: "2 records",
    });
  });

  it("one record reads singular", async () => {
    const { cards } = await buildCards([
      pendingCall("addExpense", {
        expenses: [
          {
            name: "a",
            amount: 1,
            is_expense: true,
            spend_date: "2026-12-04T12:00:00",
            category: 3,
          },
        ],
      }),
    ]);
    expect(cards[0]?.subtitle).toBe("1 record");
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
      subtitle: "1 record \u00b7 can't be undone",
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
    expect(cards[0]?.subtitle).toBe("2 records \u00b7 can't be undone");
  });
});
