import { withContext } from "../../../helpers/context";
import { addExpensesSchema, deleteExpenseSchema } from "@/schemas/expense";
import { approvalDropsOf } from "@/services/ai/chat/approval.service";
import { classifyRetry, retryRun } from "@/services/ai/chat/retry.service";
import { continuedMessage } from "@/services/ai/chat/run.service";
import { expenseWriteTools } from "@/services/ai/tools/expense-write.tools";
import type { TChatMessage } from "@/types/ai";
import type { TContext } from "@/types/common";
import { describe, expect, it } from "vitest";
import { z } from "zod";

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

/** Runs `use` on the write tools of a context holding `drops`. */
const withDrops = <T>(
  supabase: unknown,
  drops: Record<string, number[]> | undefined,
  use: (tools: ReturnType<typeof expenseWriteTools>, c: TContext) => Promise<T>,
) =>
  withContext(supabase, (c) => {
    if (drops) c.set("approvalDrops", new Map(Object.entries(drops)));
    return use(expenseWriteTools(c), c);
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
  it("no drops runs everything unchanged", async () => {
    const db = fakeWrites([5, 9]);
    const [added, deleted] =
      (await withDrops(db.supabase, { "call-other": [0] }, async (tools) => [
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
  });

  it("a context without drops runs everything", async () => {
    const db = fakeWrites();
    const result = await withDrops(db.supabase, undefined, (tools) =>
      resultOf(
        tools.addExpense.execute(
          { expenses: [expense("lunch")] },
          options("call-add"),
        ),
      ),
    );

    expect(db.inserts).toEqual([[expense("lunch")]]);
    expect(result).not.toHaveProperty("skipped");
  });
});

describe("deleteExpense with drops", () => {
  it("deleteExpense skips dropped ids", async () => {
    const { deletes, result } = await runDelete([5, 9], [5, 9], [0]);

    expect(deletes).toEqual([[9]]);
    expect(result).toEqual({ ok: true, data: [{ id: 9 }], skipped: [5] });
  });

  it("dropping a duplicated id skips every copy", async () => {
    const { deletes, result } = await runDelete([5, 9], [5, 9, 5], [0]);

    expect(deletes).toEqual([[9]]);
    expect(result).toEqual({ ok: true, data: [{ id: 9 }], skipped: [5] });
  });

  it("dropping the later copy of an id skips it too", async () => {
    const { deletes, result } = await runDelete([5], [5, 9, 5], [2]);

    expect(deletes).toEqual([[9]]);
    expect(result).toEqual({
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

describe("drops at run time", () => {
  it("retry continue applies stored drops", async () => {
    const history: TChatMessage[] = [
      {
        id: "u-1",
        role: "user",
        parts: [{ type: "text", text: "delete both" }],
      },
      {
        id: "msg-a",
        role: "assistant",
        metadata: { approvalDrops: { "call-delete": [1] } },
        parts: [
          {
            type: "tool-deleteExpense",
            toolCallId: "call-delete",
            state: "approval-responded",
            input: { ids: [5, 9] },
            approval: { id: "approval-1", approved: true },
          },
        ],
      },
    ];
    const plan = classifyRetry(history, new Date());
    if (plan?.kind !== "continue") throw new Error("expected a continue plan");
    const { messages } = retryRun(history, plan);

    const db = fakeWrites([5, 9]);
    const result = await withContext(db.supabase, (c) => {
      // What `aiChat` does once the run's messages are prepared.
      c.set("approvalDrops", approvalDropsOf(continuedMessage(messages)));
      return resultOf(
        expenseWriteTools(c).deleteExpense.execute(
          { ids: [5, 9] },
          options("call-delete"),
        ),
      );
    });

    expect(db.deletes).toEqual([[5]]);
    expect(result).toEqual({ ok: true, data: [{ id: 5 }], skipped: [9] });
  });
});

describe("write tool inputs", () => {
  it("input JSON schemas unchanged", () => {
    const add = z.toJSONSchema(addExpensesSchema);
    const remove = z.toJSONSchema(deleteExpenseSchema);

    expect(Object.keys(add.properties ?? {})).toEqual(["expenses"]);
    expect(add.required).toEqual(["expenses"]);
    expect(
      Object.keys(
        z.toJSONSchema(addExpensesSchema.shape.expenses.element).properties ??
          {},
      ),
    ).toEqual(["name", "amount", "category", "is_expense", "spend_date"]);
    expect(JSON.stringify(add)).not.toMatch(/skip|drop|index/);
    expect(Object.keys(remove.properties ?? {})).toEqual(["ids"]);
    expect(remove.required).toEqual(["ids"]);
    expect(JSON.stringify(remove)).not.toMatch(/skip|drop|index/);
  });
});
