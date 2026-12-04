import { withContext } from "./context";
import { buildApprovalCards } from "@/services/ai/approval/card.service";
import type { TCardLang, TPendingCall } from "@/types/approval-card";

type TRow = Record<string, unknown>;
type TQuery = {
  table: string;
  select: string;
  in: [string, unknown][];
  eq: [string, unknown][];
};

/**
 * A Supabase stand-in that records every query and answers with the canned
 * rows of its table, filtered by `.in(...)`.
 */
export const createFakeDb = (tables: Record<string, TRow[]>) => {
  const queries: TQuery[] = [];
  const from = (table: string) => {
    const query: TQuery = { table, select: "", in: [], eq: [] };
    queries.push(query);
    let rows = tables[table] ?? [];
    const builder = {
      select: (columns: string) => {
        query.select = columns;
        return builder;
      },
      in: (column: string, values: unknown[]) => {
        query.in.push([column, values]);
        rows = rows.filter((row) => values.includes(row[column]));
        return builder;
      },
      eq: (column: string, value: unknown) => {
        query.eq.push([column, value]);
        return builder;
      },
      /** Rows come back in their canned order. */
      order: () => builder,
      /** The canned rows are already the window. */
      limit: () => builder,
      then: (resolve: (value: { data: TRow[]; error: null }) => void) => {
        resolve({ data: rows, error: null });
      },
    };
    return builder;
  };
  return { queries, supabase: { from } };
};

/** The user's rows the card tests resolve against. */
export const TABLES = {
  expense_category: [
    { id: 3, name: "Makanan" },
    { id: 4, name: "Rent" },
  ],
  recurring_expense: [{ id: 7, name: "Netflix" }],
  budget: [],
  expense: [
    {
      id: 1,
      name: "coffee",
      amount: 5,
      is_expense: true,
      spend_date: "2026-12-01T09:00:00",
      expense_category: { name: "Makanan" },
    },
  ],
};

export const pendingCall = (
  toolName: string,
  input: unknown,
  toolCallId = "call_1",
): TPendingCall => ({ toolCallId, toolName, input });

/** Builds the cards of `calls` in `lang` against `tables` as user `user-1`. */
export const buildCards = async (
  calls: TPendingCall[],
  lang: TCardLang = "en",
  tables: Record<string, TRow[]> = TABLES,
) => {
  const db = createFakeDb(tables);
  const cards = await withContext(db.supabase, (c) =>
    buildApprovalCards(c, calls, lang),
  );
  return { cards: cards ?? [], queries: db.queries };
};

/** Whether every recorded query filtered by `user_id = user-1`. */
export const everyQueryScoped = (queries: TQuery[]) =>
  queries.every((query) =>
    query.eq.some(
      ([column, value]) => column === "user_id" && value === "user-1",
    ),
  );
