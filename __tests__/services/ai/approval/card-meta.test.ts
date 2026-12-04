import { TABLES, buildCards, pendingCall } from "../../../helpers/fake-db";
import { describe, expect, it } from "vitest";

describe("buildApprovalCards: icon and subtitle", () => {
  it("card has icon and subtitle per spec table", async () => {
    const { cards } = await buildCards(
      [
        pendingCall("addRecurring", {
          name: "rent",
          amount: 900,
          category: 4,
          is_expense: true,
          day_of_month: 1,
        }),
        pendingCall("deleteBudget", { id: 2 }, "call_2"),
        pendingCall("deleteRecurring", { id: 7 }, "call_3"),
        pendingCall("updateExpense", { id: 1, amount: 9 }, "call_4"),
        pendingCall("deleteBudget", { id: 5 }, "call_5"),
      ],
      "en",
      {
        ...TABLES,
        budget: [
          { id: 2, category: null, expense_category: null },
          { id: 5, category: 3, expense_category: { name: "Makanan" } },
        ],
      },
    );
    expect(cards.map(({ icon, subtitle }) => ({ icon, subtitle }))).toEqual([
      { icon: "recurring", subtitle: "rent" },
      { icon: "delete", subtitle: "Overall" },
      { icon: "delete", subtitle: "Netflix" },
      { icon: "edit", subtitle: "coffee" },
      { icon: "delete", subtitle: "Makanan" },
    ]);
  });

  it("a missing name falls back to #id", async () => {
    const { cards } = await buildCards([
      pendingCall("deleteRecurring", { id: 99 }),
    ]);
    expect(cards[0]?.subtitle).toBe("#99");
  });

  it("non-list tools are not skippable", async () => {
    const { cards } = await buildCards([
      pendingCall("setBudget", { category: 3, amount: 5 }, "a"),
      pendingCall("deleteRecurring", { id: 7 }, "b"),
      pendingCall("updateExpense", { id: 1, amount: 9 }, "c"),
    ]);
    expect(cards.map((card) => card.skippable)).toEqual([false, false, false]);
  });
});
