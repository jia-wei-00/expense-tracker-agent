import type { Database } from "@/types/database";

type TBudgetRow = Database["public"]["Tables"]["budget"]["Row"];

/** A budget as `budgetProgress` reads it. */
export type TBudgetLimit = Pick<TBudgetRow, "id" | "category" | "amount">;

/** One expense row counted against budgets. */
export type TBudgetSpend = { category: number | null; amount: number };

/** A budget with what was spent this month and what is left. */
export type TBudgetProgress = TBudgetLimit & {
  spent: number;
  remaining: number;
};
