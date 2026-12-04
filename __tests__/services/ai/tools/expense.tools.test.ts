import { withContext } from "../../../helpers/context";
import { expenseTools } from "@/services/ai/tools/expense.tools";
import type { TApprovalDrops } from "@/types/ai";
import { describe, expect, it } from "vitest";

type TRow = Record<string, unknown>;

/**
 * A Supabase stand-in for the write tools: records every insert and every
 * `delete().in("id", ...)`, and answers with the written / deleted rows.
 * `existing` are the ids a delete can find.
 */
function fakeWrites(existing: number[] = []) {
  const inserts: TRow[][] = [];
  const deletes: unknown[][] = [];
  const from = () => ({
    insert: (rows: TRow[]) => {
      inserts.push(rows);
      const data = rows.map((row, index) => ({ id: index + 1, ...row }));
      return { select: () => Promise.resolve({ data, error: null }) };
    },
    delete: () => ({
      in: (_column: string, ids: number[]) => {
        deletes.push(ids);
        const data = existing
          .filter((id) => ids.includes(id))
          .map((id) => ({ id }));
        return { select: () => Promise.resolve({ data, error: null }) };
      },
    }),
  });
  return { inserts, deletes, supabase: { from } };
}

const expense = (name: string) => ({
  name,
  amount: 5,
  category: 3,
  is_expense: true,
  spend_date: "2026-12-04T12:00:00",
});

const options = (toolCallId: string) => ({
  toolCallId,
  messages: [],
  context: {},
});

/** The tool's result; the write tools never stream. */
async function resultOf<T>(result: AsyncIterable<T> | PromiseLike<T> | T) {
  const value = await result;
  if (
    typeof value === "object" &&
    value !== null &&
    Symbol.asyncIterator in value
  ) {
    throw new Error("unexpected streaming tool result");
  }
  return value;
}

/** Runs `use` on the expense tools of a context holding `drops`. */
const withDrops = <T>(
  supabase: unknown,
  drops: TApprovalDrops | undefined,
  use: (tools: ReturnType<typeof expenseTools>) => Promise<T>,
) =>
  withContext(supabase, (c) => {
    c.set("approvalDrops", drops);
    return use(expenseTools(c));
  });

/** Runs `deleteExpense` on `ids` against rows `existing`, with `drops`. */
async function runDelete(existing: number[], ids: number[], drops: number[]) {
  const db = fakeWrites(existing);
  const result = await withDrops(
    db.supabase,
    { "call-delete": drops },
    (tools) =>
      resultOf(tools.deleteExpense.execute({ ids }, options("call-delete"))),
  );
  return { deletes: db.deletes, result };
}

describe("addExpense with drops", () => {
  it("addExpense returns skipped names and writes only kept rows", async () => {
    const db = fakeWrites();
    const result = await withDrops(db.supabase, { "call-add": [1] }, (tools) =>
      resultOf(
        tools.addExpense.execute(
          {
            expenses: [expense("lunch"), expense("coffee"), expense("parking")],
          },
          options("call-add"),
        ),
      ),
    );

    expect(db.inserts).toEqual([[expense("lunch"), expense("parking")]]);
    expect(result).toMatchObject({ ok: true, skipped: ["coffee"] });
    expect(result?.data?.map((row) => row.name)).toEqual(["lunch", "parking"]);
  });
});

describe("calls approved whole", () => {
  it.each([undefined, { "call-other": [0] }])(
    "no drops for the call runs everything unchanged (%o)",
    async (drops) => {
      const db = fakeWrites([5, 9]);
      const [added, deleted] =
        (await withDrops(db.supabase, drops, async (tools) => [
          await resultOf(
            tools.addExpense.execute(
              { expenses: [expense("lunch"), expense("coffee")] },
              options("call-add"),
            ),
          ),
          await resultOf(
            tools.deleteExpense.execute({ ids: [5, 9] }, options("call-delete")),
          ),
        ])) ?? [];

      expect(db.inserts).toEqual([[expense("lunch"), expense("coffee")]]);
      expect(db.deletes).toEqual([[5, 9]]);
      expect(added).not.toHaveProperty("skipped");
      expect(deleted).toEqual({ ok: true, data: [{ id: 5 }, { id: 9 }] });
    },
  );
});

describe("deleteExpense with drops", () => {
  it("deleteExpense skips dropped ids", async () => {
    const { deletes, result } = await runDelete([5, 9], [5, 9], [0]);

    expect(deletes).toEqual([[9]]);
    expect(result).toEqual({ ok: true, data: [{ id: 9 }], skipped: [5] });
  });

  it("dropping either copy of a duplicated id skips every copy", async () => {
    const first = await runDelete([5, 9], [5, 9, 5], [0]);
    expect(first.deletes).toEqual([[9]]);
    expect(first.result).toEqual({ ok: true, data: [{ id: 9 }], skipped: [5] });

    const later = await runDelete([5], [5, 9, 5], [2]);
    expect(later.deletes).toEqual([[9]]);
    expect(later.result).toEqual({
      ok: false,
      error: "No expenses found with ids 9",
      skipped: [5],
    });
  });

  it("nothing left to delete never reaches the database", async () => {
    const { deletes, result } = await runDelete([5], [5, 5], [0]);

    expect(deletes).toEqual([]);
    expect(result).toEqual({ ok: true, data: [], skipped: [5] });
  });
});
