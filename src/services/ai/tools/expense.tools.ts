import { CACHE_KEY_VERSION, CACHE_TTL } from "@/constants/cache";
import { cacheKey, getOrSet } from "@/libs/cache";
import {
  getExpenseOutputSchema,
  getExpenseSchema,
  getExpenseSummaryOutputSchema,
  getExpenseSummarySchema,
  listCategoriesOutputSchema,
  listCategoriesSchema,
  listExpensesOutputSchema,
  listExpensesSchema,
} from "@/schemas/expense";
import { expenseWriteTools } from "@/services/ai/tools/expense-write.tools";
import type { TContext } from "@/types/common";
import { toMessage, toModelOutput } from "@/utils/tool-output";
import { tool } from "ai";

/**
 * The user's expense/income categories, read through the per-user KV cache.
 * Filtered by the verified user id as well as RLS: the result is cached under
 * that user's key, so it must never depend on the read policy alone.
 * Throws when unauthenticated or on a query error.
 */
export const getCategories = (c: TContext) => {
  const supabase = c.var.supabaseContext.supabase;
  const userId = c.var.supabaseContext.userClaims?.id;
  if (!userId) throw new Error("Not authenticated");

  return getOrSet(
    c.env.CACHE,
    cacheKey("categories", CACHE_KEY_VERSION.CATEGORIES, userId),
    CACHE_TTL.CATEGORIES,
    async () => {
      const { data, error } = await supabase
        .from("expense_category")
        .select("id, name, is_expense")
        .eq("user_id", userId)
        .order("name");

      if (error) throw new Error(error.message);
      return data;
    },
  );
};

/**
 * Expense tools scoped to the authenticated user; the write tools are in
 * `expense-write.tools.ts`.
 *
 * Every query runs through the user-scoped Supabase client so RLS enforces
 * ownership; `user_id` is never taken from the model. Outputs use a uniform
 * `{ ok, data | error }` envelope validated by each tool's `outputSchema`.
 */
export const expenseTools = (c: TContext) => {
  const supabase = c.var.supabaseContext.supabase;
  const userId = c.var.supabaseContext.userClaims?.id;

  return {
    listExpensesCategory: tool({
      metadata: { name: "list_expense_categories" },
      description:
        "List the user's expense and income categories. Call this before add/update so you can pass the correct category id.",
      inputSchema: listCategoriesSchema,
      outputSchema: listCategoriesOutputSchema,
      toModelOutput,
      execute: async () => {
        try {
          return { ok: true, data: await getCategories(c) };
        } catch (error) {
          return { ok: false, error: toMessage(error) };
        }
      },
    }),

    listExpenses: tool({
      metadata: { name: "list_expenses" },
      description:
        "List the user's expense/income records, newest first, with optional filters.",
      inputSchema: listExpensesSchema,
      outputSchema: listExpensesOutputSchema,
      toModelOutput,
      execute: async ({ from, to, category, is_expense, limit }) => {
        let query = supabase
          .from("expense")
          .select(
            "id, name, amount, spend_date, is_expense, expense_category(name)",
          )
          .order("spend_date", { ascending: false })
          .limit(limit ?? 10);

        if (category !== undefined) query = query.eq("category", category);
        if (is_expense !== undefined)
          query = query.eq("is_expense", is_expense);
        if (from) query = query.gte("spend_date", from);
        if (to) query = query.lte("spend_date", to);

        const { data, error } = await query;
        if (error) return { ok: false, error: error.message };
        return { ok: true, data };
      },
    }),

    getExpense: tool({
      metadata: { name: "get_expense" },
      description: "Fetch a single expense/income record by id.",
      inputSchema: getExpenseSchema,
      outputSchema: getExpenseOutputSchema,
      toModelOutput,
      execute: async ({ id }) => {
        const { data, error } = await supabase
          .from("expense")
          .select(
            "id, name, amount, spend_date, is_expense, expense_category(name)",
          )
          .eq("id", id)
          .maybeSingle();

        if (error) return { ok: false, error: error.message };
        if (!data)
          return { ok: false, error: `No expense found with id ${id}` };
        return { ok: true, data };
      },
    }),

    getExpenseSummary: tool({
      metadata: { name: "get_expense_summary" },
      description:
        "Get the user's balance, total income and total expenses for an optional year/month.",
      inputSchema: getExpenseSummarySchema,
      outputSchema: getExpenseSummaryOutputSchema,
      toModelOutput,
      execute: async ({ year, month }) => {
        if (!userId) return { ok: false, error: "Not authenticated" };

        const { data, error } = await supabase.rpc("get_expense_stats", {
          p_user_id: userId,
          p_year: year,
          p_month: month,
        });

        if (error) return { ok: false, error: error.message };
        return {
          ok: true,
          data: data?.[0] ?? {
            balance: 0,
            total_income: 0,
            total_expenses: 0,
          },
        };
      },
    }),

    ...expenseWriteTools(c),
  };
};
