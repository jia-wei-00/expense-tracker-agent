import type { TAppEnv, TContext } from "@/types/common";
import { Hono } from "hono";

/**
 * Runs `use` with a real Hono context whose Supabase client is `supabase`
 * (a test fake) and whose verified user is `userId`.
 */
export const withContext = async <T>(
  supabase: unknown,
  use: (c: TContext) => Promise<T>,
  userId = "user-1",
) => {
  const app = new Hono<TAppEnv>();
  let result: T | undefined;
  app.get("/", async (c) => {
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- cast-reason: the fake stands in for the Supabase client, which cannot be built in a unit test
    const stub = { supabase, userClaims: { id: userId } } as never;
    c.set("supabaseContext", stub);
    result = await use(c);
    return c.text("ok");
  });
  await app.request("/");
  return result;
};
