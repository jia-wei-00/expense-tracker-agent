import {
  addRecurringSchema,
  deleteRecurringSchema,
  setRecurringActiveSchema,
  updateRecurringSchema,
} from "@/schemas/recurring.schema";
import { deleteBudgetSchema, setBudgetSchema } from "@/schemas/budget.schema";
import {
  addExpensesSchema,
  deleteExpenseSchema,
  updateExpenseSchema,
} from "@/schemas/expense";
import {
  approvalCardSchema,
  cardField,
} from "@/schemas/approval-card.schema";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const writeSchemas = [
  addExpensesSchema,
  updateExpenseSchema,
  deleteExpenseSchema,
  addRecurringSchema,
  updateRecurringSchema,
  setRecurringActiveSchema,
  deleteRecurringSchema,
  setBudgetSchema,
  deleteBudgetSchema,
];

/** Strips optional/nullable wrappers down to the registered field. */
const unwrapField = (schema: z.core.$ZodType) => {
  let current = schema;
  while (
    (current instanceof z.ZodOptional || current instanceof z.ZodNullable) &&
    !cardField.has(current)
  ) {
    current = current.unwrap();
  }
  return current;
};

describe("approvalCardSchema", () => {
  const card = {
    toolCallId: "call_1",
    title: "Add records",
    destructive: false,
    rows: [{ kind: "money", label: "Amount", value: 5 }],
    items: [
      {
        name: "coffee",
        amount: 5,
        isExpense: true,
        category: "Food",
        date: null,
      },
    ],
  };

  it("approval card schema accepts the spec shape and rejects a row without label", () => {
    expect(approvalCardSchema.safeParse(card).success).toBe(true);
    const noLabel = { ...card, rows: [{ kind: "text", value: "x" }] };
    expect(approvalCardSchema.safeParse(noLabel).success).toBe(false);
  });
});

describe("card field labels", () => {
  it("card labels never appear in the tool JSON schema", () => {
    for (const schema of writeSchemas) {
      const json = JSON.stringify(z.toJSONSchema(schema));
      expect(json).not.toContain("Jumlah");
      expect(json).not.toContain("金额");
      expect(json).not.toContain('"label"');
    }
  });

  it("every labelled field is readable through its wrappers", () => {
    const amount = unwrapField(updateRecurringSchema.shape.amount);
    expect(cardField.get(amount)?.kind).toBe("money");
    const category = unwrapField(setBudgetSchema.shape.category);
    expect(cardField.get(category)?.nullLabel?.en).toBe("Overall");
    const day = unwrapField(updateRecurringSchema.shape.day_of_month);
    expect(cardField.get(day)?.label.en).toBe("Day of month");
  });

  it("any lang string passes the input schema", () => {
    expect(
      setBudgetSchema.safeParse({ category: null, amount: 5, lang: "fr" })
        .success,
    ).toBe(true);
  });

  it("lang is capped at 8 characters", () => {
    expect(
      setBudgetSchema.safeParse({ category: null, amount: 5, lang: "x".repeat(9) })
        .success,
    ).toBe(false);
  });
});
