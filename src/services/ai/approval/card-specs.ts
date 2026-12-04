import {
  CARD_LABELS,
  CARD_SUBTITLES,
  CARD_SUBTITLE_TEXTS,
  CARD_TITLES,
} from "@/constants/approval-card";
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
  TWriteToolName,
} from "@/types/approval-card";
import { countText, localize } from "@/utils/card-field";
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
    items: expenses.map((expense, index) => ({
      index,
      name: expense.name,
      amount: expense.amount,
      isExpense: expense.is_expense,
      category: refName(ctx, "category", expense.category),
      date: expense.spend_date,
    })),
  });

/**
 * `deleteExpense`: one item per distinct record found, in `ids` order, its
 * `index` the position of the id's first occurrence; a row lists the ids not
 * found (they get no item).
 */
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
  const items = ids.flatMap((id, index) => {
    const row = found.get(id);
    if (!row || ids.indexOf(id) !== index) return [];
    return [
      {
        index,
        name: row.name ?? "",
        amount: row.amount ?? 0,
        isExpense: row.is_expense ?? true,
        category: row.expense_category?.name ?? null,
        date: row.spend_date,
      },
    ];
  });
  return {
    items,
    subtitle: countText(CARD_SUBTITLES.deleteRecords, items.length, lang),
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
    icon: "add",
    skipList: "expenses",
    subtitle: ({ expenses }, { lang }) =>
      countText(CARD_SUBTITLES.records, expenses.length, lang),
    refs: ({ expenses }) => ({ category: expenses.map((e) => e.category) }),
    build: addExpenseBody,
  }),
  updateExpense: cardSpec({
    schema: updateExpenseSchema,
    title: CARD_TITLES.updateExpense,
    destructive: false,
    icon: "edit",
    subtitle: ({ id }, ctx) => refName(ctx, "expense", id),
  }),
  deleteExpense: cardSpec({
    schema: deleteExpenseSchema,
    title: CARD_TITLES.deleteExpense,
    destructive: true,
    icon: "delete",
    skipList: "ids",
    build: deleteExpenseBody,
  }),
  addRecurring: cardSpec({
    schema: addRecurringSchema,
    title: CARD_TITLES.addRecurring,
    destructive: false,
    icon: "recurring",
    subtitle: ({ name }) => name,
  }),
  updateRecurring: cardSpec({
    schema: updateRecurringSchema,
    title: CARD_TITLES.updateRecurring,
    destructive: false,
    icon: "recurring",
    subtitle: ({ id }, ctx) => refName(ctx, "recurring", id),
  }),
  setRecurringActive: cardSpec({
    schema: setRecurringActiveSchema,
    title: CARD_TITLES.setRecurringActive,
    destructive: false,
    icon: "recurring",
    subtitle: ({ id }, ctx) => refName(ctx, "recurring", id),
  }),
  deleteRecurring: cardSpec({
    schema: deleteRecurringSchema,
    title: CARD_TITLES.deleteRecurring,
    destructive: true,
    icon: "delete",
    subtitle: ({ id }, ctx) => refName(ctx, "recurring", id),
  }),
  setBudget: cardSpec({
    schema: setBudgetSchema,
    title: CARD_TITLES.setBudget,
    destructive: false,
    icon: "budget",
    subtitle: (_input, { lang }) => localize(CARD_SUBTITLE_TEXTS.monthly, lang),
  }),
  deleteBudget: cardSpec({
    schema: deleteBudgetSchema,
    title: CARD_TITLES.deleteBudget,
    destructive: true,
    icon: "delete",
    subtitle: ({ id }, ctx) => refName(ctx, "budget", id),
  }),
};

/** True when `name` is a write tool's key (one with a card spec). */
export const isWriteTool = (name: string): name is TWriteToolName =>
  Object.hasOwn(APPROVAL_CARD_SPECS, name);
