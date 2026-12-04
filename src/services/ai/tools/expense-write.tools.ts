import {
  addExpenseOutputSchema,
  addExpensesSchema,
  deleteExpenseOutputSchema,
  deleteExpenseSchema,
  updateExpenseOutputSchema,
  updateExpenseSchema,
} from "@/schemas/expense";
import type { TContext } from "@/types/common";
import type { TablesUpdate } from "@/types/database";
import { splitDropped, splitDroppedIds } from "@/utils/approval-drop";
import { toModelOutput } from "@/utils/tool-output";
import { tool } from "ai";

/**
 * The list positions the user left out of approved call `toolCallId`
 * (`c.var.approvalDrops`, set from the stored message before the run).
 */
const droppedOf = (c: TContext, toolCallId: string) =>
  c.var.approvalDrops?.get(toolCallId) ?? [];

/**
 * `{ skipped }` when the user left records out; nothing otherwise, so the
 * output of a call approved whole is unchanged.
 */
const skippedField = <T>(skipped: T[]) =>
  skipped.length > 0 ? { skipped } : {};

/** `addExpense`: inserts the approved expenses the user kept, in one batch. */
const addExpense = (c: TContext) =>
  tool({
    metadata: { name: "add_expense" },
    description:
      "Create one or more expense/income records in a single call (one approval for all). Returns the created records. Requires human approval before it is written.",
    inputSchema: addExpensesSchema,
    outputSchema: addExpenseOutputSchema,
    toModelOutput,
    needsApproval: true,
    execute: async ({ expenses }, { toolCallId }) => {
      const { kept, skipped } = splitDropped(
        expenses,
        droppedOf(c, toolCallId),
      );
      const skippedNames = skippedField(skipped.map(({ name }) => name));
      if (kept.length === 0) return { ok: true, data: [], ...skippedNames };

      // One bulk insert: PostgREST writes the whole batch or none of it.
      const { data, error } = await c.var.supabaseContext.supabase
        .from("expense")
        .insert(kept)
        .select("id, name, amount, spend_date, is_expense, category");

      if (error) return { ok: false, error: error.message };
      return { ok: true, data, ...skippedNames };
    },
  });

/** `updateExpense`: patches one record with the fields the call sets. */
const updateExpense = (c: TContext) =>
  tool({
    metadata: { name: "update_expense" },
    description:
      "Update an existing expense/income record. Requires human approval before it is written.",
    inputSchema: updateExpenseSchema,
    outputSchema: updateExpenseOutputSchema,
    toModelOutput,
    needsApproval: true,
    execute: async ({ id, name, amount, category, is_expense, spend_date }) => {
      const patch: TablesUpdate<"expense"> = {};

      if (name !== undefined) patch.name = name;
      if (amount !== undefined) patch.amount = amount;
      if (category !== undefined) patch.category = category;
      if (is_expense !== undefined) patch.is_expense = is_expense;
      if (spend_date !== undefined) patch.spend_date = spend_date;

      if (Object.keys(patch).length === 0) {
        return { ok: false, error: "No fields to update" };
      }

      const { data, error } = await c.var.supabaseContext.supabase
        .from("expense")
        .update(patch)
        .eq("id", id)
        .select("id, name, amount, spend_date, is_expense, category")
        .maybeSingle();

      if (error) return { ok: false, error: error.message };
      if (!data) return { ok: false, error: `No expense found with id ${id}` };
      return { ok: true, data };
    },
  });

/** The envelope of a delete of `kept` that removed the rows `deleted`. */
function deletedEnvelope(kept: number[], deleted: { id: number }[]) {
  if (deleted.length === 0) {
    return {
      ok: false,
      error: `No expenses found with ids ${kept.join(", ")}`,
    };
  }
  const missing = kept.filter((id) => !deleted.some((row) => row.id === id));
  return {
    ok: true,
    data: deleted,
    ...(missing.length > 0 && { error: `Not found: ${missing.join(", ")}` }),
  };
}

/**
 * `deleteExpense`: deletes the approved ids the user kept. Ids that were not
 * found are listed in `error`.
 */
const deleteExpense = (c: TContext) =>
  tool({
    metadata: { name: "delete_expense" },
    description:
      "Delete one or more expense/income records by id in a single call (one approval for all). Returns the deleted ids; ids that were not found are listed in `error`. Requires human approval before it is written.",
    inputSchema: deleteExpenseSchema,
    outputSchema: deleteExpenseOutputSchema,
    toModelOutput,
    needsApproval: true,
    execute: async ({ ids }, { toolCallId }) => {
      const { kept, skipped } = splitDroppedIds(ids, droppedOf(c, toolCallId));
      const skippedIds = skippedField(skipped);
      if (kept.length === 0) return { ok: true, data: [], ...skippedIds };

      const { data, error } = await c.var.supabaseContext.supabase
        .from("expense")
        .delete()
        .in("id", kept)
        .select("id");

      if (error) return { ok: false, error: error.message };
      return { ...deletedEnvelope(kept, data), ...skippedIds };
    },
  });

/**
 * The expense write tools, scoped to the authenticated user through the
 * user-scoped client. Each needs approval; `addExpense` / `deleteExpense`
 * leave out the records the user dropped from the approved call (the stored
 * input itself never changes).
 */
export const expenseWriteTools = (c: TContext) => ({
  addExpense: addExpense(c),
  updateExpense: updateExpense(c),
  deleteExpense: deleteExpense(c),
});
