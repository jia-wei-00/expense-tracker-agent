import { describe, expect, it } from "vitest";
import { budgetProgress } from "@/utils/budget";

const expenses = [
  { category: 1, amount: 10 },
  { category: 2, amount: 30 },
  { category: null, amount: 5 },
];

describe("budgetProgress", () => {
  it("overall budget counts every expense", () => {
    const [row] = budgetProgress([{ id: 1, category: null, amount: 100 }], expenses);
    expect(row).toMatchObject({ spent: 45, remaining: 55 });
  });

  it("category budget counts only its category", () => {
    const [row] = budgetProgress([{ id: 2, category: 2, amount: 100 }], expenses);
    expect(row).toMatchObject({ spent: 30, remaining: 70 });
  });

  it("remaining goes negative when overspent", () => {
    const [row] = budgetProgress([{ id: 3, category: 2, amount: 20 }], expenses);
    expect(row?.remaining).toBe(-10);
  });
});
