import { describe, expect, it } from "vitest";
import { addRecurringSchema } from "@/schemas/recurring.schema";

const valid = {
  name: "rent",
  amount: 900,
  category: 3,
  is_expense: true,
  day_of_month: 1,
};

describe("addRecurringSchema", () => {
  it("day of month 0 and 32 are rejected", () => {
    expect(addRecurringSchema.safeParse({ ...valid, day_of_month: 0 }).success).toBe(false);
    expect(addRecurringSchema.safeParse({ ...valid, day_of_month: 32 }).success).toBe(false);
    expect(addRecurringSchema.safeParse(valid).success).toBe(true);
  });

  it("recurring category is required", () => {
    const rest = { name: "rent", amount: 900, is_expense: true, day_of_month: 1 };
    expect(addRecurringSchema.safeParse(rest).success).toBe(false);
  });
});
