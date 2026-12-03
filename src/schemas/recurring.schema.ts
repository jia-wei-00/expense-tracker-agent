import { toolResult } from "@/schemas/tool-result.schema";
import { z } from "zod";

export const listRecurringSchema = z.object({});

const dayOfMonth = z
  .number()
  .int()
  .min(1)
  .max(31)
  .describe("Day of the month 1-31 the record is created on.");

export const addRecurringSchema = z.object({
  name: z.string().min(1).max(80).describe("Short label, e.g. rent."),
  amount: z.number().positive().describe("Amount in MYR, e.g. 900."),
  category: z
    .number()
    .int()
    .positive()
    .describe("Category id from list_expense_categories."),
  is_expense: z
    .boolean()
    .describe("true for expense, false for income. Must match the category."),
  day_of_month: dayOfMonth,
});

export const updateRecurringSchema = z.object({
  id: z.number().int().positive().describe("The recurring record id."),
  name: z.string().min(1).max(80).optional(),
  amount: z.number().positive().optional(),
  category: z.number().int().positive().optional(),
  is_expense: z.boolean().optional(),
  day_of_month: dayOfMonth.optional(),
});

export const setRecurringActiveSchema = z.object({
  id: z.number().int().positive().describe("The recurring record id."),
  is_active: z.boolean().describe("true to resume, false to pause."),
});

export const deleteRecurringSchema = z.object({
  id: z.number().int().positive().describe("The recurring record id."),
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
