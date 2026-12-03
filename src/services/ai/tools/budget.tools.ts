import {
  deleteBudgetOutputSchema,
  deleteBudgetSchema,
  listBudgetsOutputSchema,
  listBudgetsSchema,
  setBudgetOutputSchema,
  setBudgetSchema,
} from "@/schemas/budget.schema";
import { getCategories } from "@/services/ai/tools/expense.tools";
import type { TContext } from "@/types/common";
import type { TToolDeps } from "@/types/tool-deps";
import { budgetProgress } from "@/utils/budget";
import { malaysiaMonthRange } from "@/utils/date";
import { toModelOutput, withEnvelope } from "@/utils/tool-output";
import { tool } from "ai";

const listBudgets = (c: TContext, { supabase }: TToolDeps) =>
  tool({
    metadata: { name: "list_budgets" },
    description:
      "List the user's monthly budgets with this month's spending and what is left. A budget with a null category is the overall budget.",
    inputSchema: listBudgetsSchema,
    outputSchema: listBudgetsOutputSchema,
    toModelOutput,
    execute: () =>
      withEnvelope(async () => {
        const { month, from, to } = malaysiaMonthRange(new Date());
        const [budgets, spending, categories] = await Promise.all([
          supabase.from("budget").select("id, category, amount").order("id"),
          supabase
            .from("expense")
            .select("category, amount")
            .eq("is_expense", true)
            .gte("spend_date", from)
            .lt("spend_date", to),
          getCategories(c),
        ]);

        if (budgets.error) return { ok: false, error: budgets.error.message };
        if (spending.error) return { ok: false, error: spending.error.message };

        const names = new Map(categories.map((cat) => [cat.id, cat.name]));
        const progress = budgetProgress(
          budgets.data,
          spending.data.map((e) => ({
            category: e.category,
            amount: e.amount ?? 0,
          })),
        ).map((b) => ({
          ...b,
          category_name:
            b.category === null ? null : (names.get(b.category) ?? null),
        }));

        return { ok: true, data: { month, budgets: progress } };
      }),
  });

const setBudget = ({ supabase, userId }: TToolDeps) =>
  tool({
    metadata: { name: "set_budget" },
    description:
      "Set the monthly budget for a category, or the overall budget with a null category. Replaces the existing one. Requires human approval before it is written.",
    inputSchema: setBudgetSchema,
    outputSchema: setBudgetOutputSchema,
    toModelOutput,
    needsApproval: true,
    execute: ({ category, amount }) =>
      withEnvelope(async () => {
        if (!userId) return { ok: false, error: "Not authenticated" };

        const base = supabase.from("budget").update({ amount });
        const { data: updated, error: updateError } = await (
          category === null
            ? base.is("category", null)
            : base.eq("category", category)
        )
          .select("id, category, amount")
          .maybeSingle();

        if (updateError) return { ok: false, error: updateError.message };
        if (updated) return { ok: true, data: updated };

        const { data, error } = await supabase
          .from("budget")
          .insert({ category, amount, user_id: userId })
          .select("id, category, amount")
          .single();

        if (error) return { ok: false, error: error.message };
        return { ok: true, data };
      }),
  });

const deleteBudget = ({ supabase }: TToolDeps) =>
  tool({
    metadata: { name: "delete_budget" },
    description:
      "Delete a budget by id. Requires human approval before it is written.",
    inputSchema: deleteBudgetSchema,
    outputSchema: deleteBudgetOutputSchema,
    toModelOutput,
    needsApproval: true,
    execute: ({ id }) =>
      withEnvelope(async () => {
        const { data, error } = await supabase
          .from("budget")
          .delete()
          .eq("id", id)
          .select("id");

        if (error) return { ok: false, error: error.message };
        if (data.length === 0)
          return { ok: false, error: `No budget found with id ${id}` };
        return { ok: true, data };
      }),
  });

/**
 * Budget tools scoped to the authenticated user. Queries run through the
 * user-scoped client so RLS applies; `user_id` comes from the verified claims.
 */
export const budgetTools = (c: TContext) => {
  const deps: TToolDeps = {
    supabase: c.var.supabaseContext.supabase,
    userId: c.var.supabaseContext.userClaims?.id,
  };
  return {
    listBudgets: listBudgets(c, deps),
    setBudget: setBudget(deps),
    deleteBudget: deleteBudget(deps),
  };
};
