import { describe, expect, it } from "vitest";
import { setBudgetSchema } from "@/schemas/budget.schema";

describe("setBudgetSchema", () => {
  it("set budget accepts null category", () => {
    expect(setBudgetSchema.safeParse({ category: null, amount: 500 }).success).toBe(true);
  });

  it("set budget rejects zero amount", () => {
    expect(setBudgetSchema.safeParse({ category: 1, amount: 0 }).success).toBe(false);
  });
});
