import { CARD_LABELS, CARD_VALUES } from "@/constants/approval-card";
import { cardField, cardLangSchema } from "@/schemas/approval-card.schema";
import { toolResult } from "@/schemas/tool-result.schema";
import { z } from "zod";

export const listRecurringSchema = z.object({});

const typeValues = { true: CARD_VALUES.expense, false: CARD_VALUES.income };

const dayOfMonth = z
  .number()
  .int()
  .min(1)
  .max(31)
  .describe("Day of the month 1-31 the record is created on.")
  .register(cardField, { label: CARD_LABELS.dayOfMonth });

const recurringId = z
  .number()
  .int()
  .positive()
  .describe("The recurring record id.")
  .register(cardField, { label: CARD_LABELS.recurring, ref: "recurring" });

export const addRecurringSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(80)
    .describe("Short label, e.g. rent.")
    .register(cardField, { label: CARD_LABELS.name }),
  amount: z
    .number()
    .positive()
    .describe("Amount in MYR, e.g. 900.")
    .register(cardField, { label: CARD_LABELS.amount, kind: "money" }),
  category: z
    .number()
    .int()
    .positive()
    .describe("Category id from list_expense_categories.")
    .register(cardField, { label: CARD_LABELS.category, ref: "category" }),
  is_expense: z
    .boolean()
    .describe("true for expense, false for income. Must match the category.")
    .register(cardField, { label: CARD_LABELS.type, values: typeValues }),
  day_of_month: dayOfMonth,
  lang: cardLangSchema,
});

export const updateRecurringSchema = z.object({
  id: recurringId,
  name: z
    .string()
    .min(1)
    .max(80)
    .register(cardField, { label: CARD_LABELS.name })
    .optional(),
  amount: z
    .number()
    .positive()
    .register(cardField, { label: CARD_LABELS.amount, kind: "money" })
    .optional(),
  category: z
    .number()
    .int()
    .positive()
    .register(cardField, { label: CARD_LABELS.category, ref: "category" })
    .optional(),
  is_expense: z
    .boolean()
    .register(cardField, { label: CARD_LABELS.type, values: typeValues })
    .optional(),
  day_of_month: dayOfMonth.optional(),
  lang: cardLangSchema,
});

export const setRecurringActiveSchema = z.object({
  id: recurringId,
  is_active: z
    .boolean()
    .describe("true to resume, false to pause.")
    .register(cardField, {
      label: CARD_LABELS.status,
      values: { true: CARD_VALUES.resume, false: CARD_VALUES.pause },
    }),
  lang: cardLangSchema,
});

export const deleteRecurringSchema = z.object({
  id: recurringId,
  lang: cardLangSchema,
});

const recurringRecordSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  amount: z.number(),
  category: z.number().int(),
  is_expense: z.boolean(),
  day_of_month: z.number().int(),
  is_active: z.boolean(),
  last_run_date: z.string().nullable(),
});

export const listRecurringOutputSchema = toolResult(
  z.array(recurringRecordSchema),
);

export const recurringRecordOutputSchema = toolResult(recurringRecordSchema);

export const deleteRecurringOutputSchema = toolResult(
  z.array(z.object({ id: z.number().int() })),
);
