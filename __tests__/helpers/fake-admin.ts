import type { TSupabaseAdminClient } from "@/types/common";

type TUpdate = {
  table: string;
  values: unknown;
  eq: [string, unknown][];
  contains: [string, unknown][];
};

/**
 * A service-role Supabase stand-in for conditional updates: records each
 * `update(...).eq(...).contains(...).select(...)` chain and reports `matched`
 * rows updated (0 when another request got there first).
 */
export const createFakeAdmin = (matched = 1) => {
  const updates: TUpdate[] = [];
  const from = (table: string) => ({
    update: (values: unknown) => {
      const update: TUpdate = { table, values, eq: [], contains: [] };
      updates.push(update);
      const builder = {
        eq: (column: string, value: unknown) => {
          update.eq.push([column, value]);
          return builder;
        },
        contains: (column: string, value: unknown) => {
          update.contains.push([column, value]);
          return builder;
        },
        select: () =>
          Promise.resolve({
            data: Array.from({ length: matched }, (_, id) => ({ id })),
            error: null,
          }),
      };
      return builder;
    },
  });
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- cast-reason: the fake stands in for the Supabase admin client, which cannot be built in a unit test
  const admin: TSupabaseAdminClient = { from } as never;
  return { updates, admin };
};
