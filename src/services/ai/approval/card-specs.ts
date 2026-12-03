import { CARD_LABELS, CARD_TITLES } from "@/constants/approval-card";
import { deleteBudgetSchema, setBudgetSchema } from "@/schemas/budget.schema";
import {
  addExpensesSchema,
  deleteExpenseSchema,
  updateExpenseSchema,
} from "@/schemas/expense";
import {
  addRecurringSchema,
  deleteRecurringSchema,
  setRecurringActiveSchema,
  updateRecurringSchema,
} from "@/schemas/recurring.schema";
import { refName } from "@/services/ai/approval/card-generic.service";
import type {
  TCardBody,
  TCardContext,
  TCardSpec,
  TCardSpecs,
} from "@/types/approval-card";
import { localize } from "@/utils/card-field";
import type { z } from "zod";

/** Types a spec against its schema, so `refs` and `build` get the parsed input. */
export const cardSpec = <S extends z.ZodObject>(
  spec: TCardSpec<S>,
): TCardSpec<S> => spec;

/** `addExpense`: one item per new record, its category named. */
const addExpenseBody = (
  { expenses }: z.output<typeof addExpensesSchema>,
  ctx: TCardContext,
): Promise<TCardBody> =>
  Promise.resolve({
    rows: [],
    items: expenses.map((expense) => ({
      name: expense.name,
      amount: expense.amount,
      isExpense: expense.is_expense,
      category: refName(ctx, "category", expense.category),
      date: expense.spend_date,
    })),
  });

/** `deleteExpense`: one item per record found, and a row listing the ids not found. */
const deleteExpenseBody = async (
  { ids }: z.output<typeof deleteExpenseSchema>,
  { supabase, userId, lang }: TCardContext,
): Promise<TCardBody> => {
  const { data, error } = await supabase
    .from("expense")
    .select("id, name, amount, is_expense, spend_date, expense_category(name)")
    .in("id", ids)
    .eq("user_id", userId);
  if (error) throw new Error(error.message);

  const found = new Map(data.map((row) => [row.id, row]));
  const missing = ids.filter((id) => !found.has(id));
  return {
    items: ids.flatMap((id) => {
      const row = found.get(id);
      if (!row) return [];
      return [
        {
          name: row.name ?? "",
          amount: row.amount ?? 0,
          isExpense: row.is_expense ?? true,
          category: row.expense_category?.name ?? null,
          date: row.spend_date,
        },
      ];
    }),
    rows:
      missing.length === 0
        ? []
        : [
            {
              kind: "text",
              label: localize(CARD_LABELS.notFound, lang),
              value: missing.map((id) => `#${id}`).join(", "),
            },
          ],
  };
};

/** How each write tool's pending call is shown for approval. */
export const APPROVAL_CARD_SPECS: TCardSpecs = {
  addExpense: cardSpec({
    schema: addExpensesSchema,
    title: CARD_TITLES.addExpense,
    destructive: false,
    refs: ({ expenses }) => ({ category: expenses.map((e) => e.category) }),
    build: addExpenseBody,
  }),
  updateExpense: cardSpec({
    schema: updateExpenseSchema,
    title: CARD_TITLES.updateExpense,
    destructive: false,
  }),
  deleteExpense: cardSpec({
    schema: deleteExpenseSchema,
    title: CARD_TITLES.deleteExpense,
    destructive: true,
    build: deleteExpenseBody,
  }),
  addRecurring: cardSpec({
    schema: addRecurringSchema,
    title: CARD_TITLES.addRecurring,
    destructive: false,
  }),
  updateRecurring: cardSpec({
    schema: updateRecurringSchema,
    title: CARD_TITLES.updateRecurring,
    destructive: false,
  }),
  setRecurringActive: cardSpec({
    schema: setRecurringActiveSchema,
    title: CARD_TITLES.setRecurringActive,
    destructive: false,
  }),
  deleteRecurring: cardSpec({
    schema: deleteRecurringSchema,
    title: CARD_TITLES.deleteRecurring,
    destructive: true,
  }),
  setBudget: cardSpec({
    schema: setBudgetSchema,
    title: CARD_TITLES.setBudget,
    destructive: false,
  }),
  deleteBudget: cardSpec({
    schema: deleteBudgetSchema,
    title: CARD_TITLES.deleteBudget,
    destructive: true,
  }),
};
