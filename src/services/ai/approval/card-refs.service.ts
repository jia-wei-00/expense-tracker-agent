import type { TCardRef, TRefNames } from "@/types/approval-card";
import type { TSupabaseClient } from "@/types/common";

/** Rows with a name become map entries; a nameless row shows as `#<id>`. */
const toNames = (rows: { id: number; name: string | null }[]) => {
  const names = new Map<number, string | null>();
  for (const row of rows) if (row.name !== null) names.set(row.id, row.name);
  return names;
};

/** Runs one lookup; a failure is logged and leaves every id unresolved. */
const lookup = async (
  ref: TCardRef,
  ids: number[],
  query: () => PromiseLike<Map<number, string | null>>,
) => {
  if (ids.length === 0) return new Map<number, string | null>();
  try {
    return await query();
  } catch (error) {
    console.error(`approval card: ${ref} lookup failed`, error);
    return new Map<number, string | null>();
  }
};

const categoryNames = async (
  supabase: TSupabaseClient,
  userId: string,
  ids: number[],
) => {
  const { data, error } = await supabase
    .from("expense_category")
    .select("id, name")
    .in("id", ids)
    .eq("user_id", userId);
  if (error) throw new Error(error.message);
  return toNames(data);
};

const recurringNames = async (
  supabase: TSupabaseClient,
  userId: string,
  ids: number[],
) => {
  const { data, error } = await supabase
    .from("recurring_expense")
    .select("id, name")
    .in("id", ids)
    .eq("user_id", userId);
  if (error) throw new Error(error.message);
  return toNames(data);
};

const expenseNames = async (
  supabase: TSupabaseClient,
  userId: string,
  ids: number[],
) => {
  const { data, error } = await supabase
    .from("expense")
    .select("id, name")
    .in("id", ids)
    .eq("user_id", userId);
  if (error) throw new Error(error.message);
  return toNames(data);
};

/** A budget is named by its category; the overall budget maps to `null`. */
const budgetNames = async (
  supabase: TSupabaseClient,
  userId: string,
  ids: number[],
) => {
  const { data, error } = await supabase
    .from("budget")
    .select("id, category, expense_category(name)")
    .in("id", ids)
    .eq("user_id", userId);
  if (error) throw new Error(error.message);

  const names = new Map<number, string | null>();
  for (const budget of data) {
    if (budget.category === null) names.set(budget.id, null);
    else if (budget.expense_category?.name)
      names.set(budget.id, budget.expense_category.name);
  }
  return names;
};

/**
 * Resolves the ids of a step's cards to names with one query per ref type,
 * on the user-scoped client and filtered by the user's id (RLS applies too).
 * Never throws: a failed lookup leaves its ids unresolved.
 */
export const resolveRefs = async (
  supabase: TSupabaseClient,
  userId: string,
  ids: Record<TCardRef, number[]>,
): Promise<TRefNames> => {
  const [category, recurring, budget, expense] = await Promise.all([
    lookup("category", ids.category, () =>
      categoryNames(supabase, userId, ids.category),
    ),
    lookup("recurring", ids.recurring, () =>
      recurringNames(supabase, userId, ids.recurring),
    ),
    lookup("budget", ids.budget, () =>
      budgetNames(supabase, userId, ids.budget),
    ),
    lookup("expense", ids.expense, () =>
      expenseNames(supabase, userId, ids.expense),
    ),
  ]);
  return { category, recurring, budget, expense };
};
