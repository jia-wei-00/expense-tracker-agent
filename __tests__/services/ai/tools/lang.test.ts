import { budgetTools } from "@/services/ai/tools/budget.tools";
import { expenseTools } from "@/services/ai/tools/expense.tools";
import { recurringTools } from "@/services/ai/tools/recurring.tools";
import type { TAppEnv, TContext } from "@/types/common";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";

/**
 * A Supabase stand-in that records what each write sends. Every builder
 * method returns the builder; `await` resolves to an empty list and
 * `.single()` / `.maybeSingle()` to a row / nothing.
 */
const createRecorder = () => {
  const writes: unknown[] = [];
  const builder = {
    insert: (row: unknown) => {
      writes.push(row);
      return builder;
    },
    update: (row: unknown) => {
      writes.push(row);
      return builder;
    },
    select: () => builder,
    delete: () => builder,
    eq: () => builder,
    is: () => builder,
    in: () => builder,
    single: () => Promise.resolve({ data: {}, error: null }),
    maybeSingle: () => Promise.resolve({ data: null, error: null }),
    then: (resolve: (value: { data: never[]; error: null }) => void) => {
      resolve({ data: [], error: null });
    },
  };
  return { writes, supabase: { from: () => builder } };
};

/** Runs `use` with a real Hono context whose Supabase client is the recorder. */
const withContext = async <T>(
  supabase: unknown,
  use: (c: TContext) => Promise<T>,
) => {
  const app = new Hono<TAppEnv>();
  let result: T | undefined;
  app.get("/", async (c) => {
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- cast-reason: the recorder stands in for the Supabase client, which cannot be built in a unit test
    const stub = { supabase, userClaims: { id: "user-1" } } as never;
    c.set("supabaseContext", stub);
    result = await use(c);
    return c.text("ok");
  });
  await app.request("/");
  return result;
};

const options = { toolCallId: "call_1", messages: [], context: {} };

const hasLang = (write: unknown) =>
  typeof write === "object" && write !== null && "lang" in write;

describe("lang on write tools", () => {
  it("lang never reaches the database", async () => {
    const { writes, supabase } = createRecorder();
    const expense = {
      name: "coffee",
      amount: 5,
      category: 1,
      is_expense: true,
      spend_date: "2026-12-04T10:00:00",
    };

    await withContext(supabase, async (c) => {
      const expenses = expenseTools(c);
      const recurring = recurringTools(c);
      const budgets = budgetTools(c);
      const lang = "ms";
      await expenses.addExpense.execute({ expenses: [expense], lang }, options);
      await expenses.updateExpense.execute({ id: 1, name: "tea", lang }, options);
      await expenses.deleteExpense.execute({ ids: [1], lang }, options);
      await recurring.addRecurring.execute(
        { name: "rent", amount: 900, category: 1, is_expense: true, day_of_month: 1, lang },
        options,
      );
      await recurring.updateRecurring.execute({ id: 1, name: "rent2", lang }, options);
      await recurring.setRecurringActive.execute({ id: 1, is_active: false, lang }, options);
      await recurring.deleteRecurring.execute({ id: 1, lang }, options);
      await budgets.setBudget.execute({ category: null, amount: 5, lang }, options);
      await budgets.deleteBudget.execute({ id: 1, lang }, options);
    });

    expect(writes).toHaveLength(7);
    expect(writes.some(hasLang)).toBe(false);
    expect(JSON.stringify(writes)).not.toContain('"ms"');
  });
});
