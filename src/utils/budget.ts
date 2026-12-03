import type {
  TBudgetLimit,
  TBudgetProgress,
  TBudgetSpend,
} from "@/types/budget";

/**
 * Adds `spent` and `remaining` to each budget. A category budget counts only
 * that category; the overall budget (`category: null`) counts every expense.
 * Pass `is_expense = true` rows only.
 */
export const budgetProgress = (
  budgets: TBudgetLimit[],
  expenses: TBudgetSpend[],
): TBudgetProgress[] =>
  budgets.map((budget) => {
    const spent = expenses
      .filter((e) => budget.category === null || e.category === budget.category)
      .reduce((sum, e) => sum + e.amount, 0);
    return { ...budget, spent, remaining: budget.amount - spent };
  });
