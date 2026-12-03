import {
  addRecurringSchema,
  deleteRecurringOutputSchema,
  deleteRecurringSchema,
  listRecurringOutputSchema,
  listRecurringSchema,
  recurringRecordOutputSchema,
  setRecurringActiveSchema,
  updateRecurringSchema,
} from "@/schemas/recurring.schema";
import type { TContext } from "@/types/common";
import type { TablesUpdate } from "@/types/database";
import type { TToolDeps } from "@/types/tool-deps";
import { toModelOutput, withEnvelope } from "@/utils/tool-output";
import { tool } from "ai";

const RECURRING_COLUMNS =
  "id, name, amount, category, is_expense, day_of_month, is_active, last_run_date";

const listRecurring = ({ supabase }: TToolDeps) =>
  tool({
    metadata: { name: "list_recurring" },
    description:
      "List the user's recurring expense/income records (rent, subscriptions, salary), with the day of month each is created.",
    inputSchema: listRecurringSchema,
    outputSchema: listRecurringOutputSchema,
    toModelOutput,
    execute: () =>
      withEnvelope(async () => {
        const { data, error } = await supabase
          .from("recurring_expense")
          .select(RECURRING_COLUMNS)
          .order("day_of_month");

        if (error) return { ok: false, error: error.message };
        return { ok: true, data };
      }),
  });

const addRecurring = ({ supabase, userId }: TToolDeps) =>
  tool({
    metadata: { name: "add_recurring" },
    description:
      "Create a recurring expense/income record that repeats monthly on a day. Requires human approval before it is written.",
    inputSchema: addRecurringSchema,
    outputSchema: recurringRecordOutputSchema,
    toModelOutput,
    needsApproval: true,
    // `lang` only picks the approval card language; it is not a column.
    execute: ({ name, amount, category, is_expense, day_of_month }) =>
      withEnvelope(async () => {
        if (!userId) return { ok: false, error: "Not authenticated" };

        const { data, error } = await supabase
          .from("recurring_expense")
          .insert({
            name,
            amount,
            category,
            is_expense,
            day_of_month,
            user_id: userId,
          })
          .select(RECURRING_COLUMNS)
          .single();

        if (error) return { ok: false, error: error.message };
        return { ok: true, data };
      }),
  });

const updateRecurring = ({ supabase }: TToolDeps) =>
  tool({
    metadata: { name: "update_recurring" },
    description:
      "Update a recurring record's name, amount, category, type or day of month. Requires human approval before it is written.",
    inputSchema: updateRecurringSchema,
    outputSchema: recurringRecordOutputSchema,
    toModelOutput,
    needsApproval: true,
    execute: ({ id, ...fields }) =>
      withEnvelope(async () => {
        const patch: TablesUpdate<"recurring_expense"> = {};
        if (fields.name !== undefined) patch.name = fields.name;
        if (fields.amount !== undefined) patch.amount = fields.amount;
        if (fields.category !== undefined) patch.category = fields.category;
        if (fields.is_expense !== undefined)
          patch.is_expense = fields.is_expense;
        if (fields.day_of_month !== undefined)
          patch.day_of_month = fields.day_of_month;

        if (Object.keys(patch).length === 0) {
          return { ok: false, error: "No fields to update" };
        }

        const { data, error } = await supabase
          .from("recurring_expense")
          .update(patch)
          .eq("id", id)
          .select(RECURRING_COLUMNS)
          .maybeSingle();

        if (error) return { ok: false, error: error.message };
        if (!data)
          return {
            ok: false,
            error: `No recurring record found with id ${id}`,
          };
        return { ok: true, data };
      }),
  });

const setRecurringActive = ({ supabase }: TToolDeps) =>
  tool({
    metadata: { name: "set_recurring_active" },
    description:
      "Pause or resume a recurring record. Requires human approval before it is written.",
    inputSchema: setRecurringActiveSchema,
    outputSchema: recurringRecordOutputSchema,
    toModelOutput,
    needsApproval: true,
    execute: ({ id, is_active }) =>
      withEnvelope(async () => {
        const { data, error } = await supabase
          .from("recurring_expense")
          .update({ is_active })
          .eq("id", id)
          .select(RECURRING_COLUMNS)
          .maybeSingle();

        if (error) return { ok: false, error: error.message };
        if (!data)
          return {
            ok: false,
            error: `No recurring record found with id ${id}`,
          };
        return { ok: true, data };
      }),
  });

const deleteRecurring = ({ supabase }: TToolDeps) =>
  tool({
    metadata: { name: "delete_recurring" },
    description:
      "Delete a recurring record by id. Requires human approval before it is written.",
    inputSchema: deleteRecurringSchema,
    outputSchema: deleteRecurringOutputSchema,
    toModelOutput,
    needsApproval: true,
    execute: ({ id }) =>
      withEnvelope(async () => {
        const { data, error } = await supabase
          .from("recurring_expense")
          .delete()
          .eq("id", id)
          .select("id");

        if (error) return { ok: false, error: error.message };
        if (data.length === 0)
          return {
            ok: false,
            error: `No recurring record found with id ${id}`,
          };
        return { ok: true, data };
      }),
  });

/**
 * Recurring-expense tools scoped to the authenticated user. Queries run
 * through the user-scoped client so RLS applies (writes need an active plan);
 * `user_id` comes from the verified claims, never from the model.
 */
export const recurringTools = (c: TContext) => {
  const deps: TToolDeps = {
    supabase: c.var.supabaseContext.supabase,
    userId: c.var.supabaseContext.userClaims?.id,
  };
  return {
    listRecurring: listRecurring(deps),
    addRecurring: addRecurring(deps),
    updateRecurring: updateRecurring(deps),
    setRecurringActive: setRecurringActive(deps),
    deleteRecurring: deleteRecurring(deps),
  };
};
