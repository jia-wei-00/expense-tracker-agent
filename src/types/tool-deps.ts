import type { TSupabaseClient } from "@/types/common";

/** What a tool needs from the request: the user-scoped client and the verified user id. */
export type TToolDeps = {
  supabase: TSupabaseClient;
  userId: string | undefined;
};
