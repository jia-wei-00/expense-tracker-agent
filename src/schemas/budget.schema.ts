import { CARD_LABELS, CARD_VALUES } from "@/constants/approval-card";
import { cardField, cardLangSchema } from "@/schemas/approval-card.schema";
import { toolResult } from "@/schemas/tool-result.schema";
import { z } from "zod";

export const listBudgetsSchema = z.object({});

export const setBudgetSchema = z.object({
  category: z
    .number()
    .int()
    .positive()
    .nullable()
    .describe(
      "Category id from list_expense_categories, or null for the overall monthly budget.",
    )
    .register(cardField, {
      label: CARD_LABELS.category,
      ref: "category",
      nullLabel: CARD_VALUES.overall,
    }),
  amount: z
    .number()
    .positive()
    .describe("Monthly budget in MYR as a positive number.")
    .register(cardField, { label: CARD_LABELS.amount, kind: "money" }),
  lang: cardLangSchema,
});

export const deleteBudgetSchema = z.object({
  id: z
    .number()
    .int()
    .positive()
    .describe("The budget id to delete.")
    .register(cardField, { label: CARD_LABELS.budget, ref: "budget" }),
  lang: cardLangSchema,
});

const budgetProgressSchema = z.object({
  id: z.number().int(),
  category: z.number().int().nullable(),
  category_name: z.string().nullable(),
  amount: z.number(),
  spent: z.number(),
  remaining: z.number(),
});

const budgetRecordSchema = z.object({
  id: z.number().int(),
  category: z.number().int().nullable(),
  amount: z.number(),
});

export const listBudgetsOutputSchema = toolResult(
  z.object({ month: z.string(), budgets: z.array(budgetProgressSchema) }),
);

export const setBudgetOutputSchema = toolResult(budgetRecordSchema);

export const deleteBudgetOutputSchema = toolResult(
  z.array(z.object({ id: z.number().int() })),
);
