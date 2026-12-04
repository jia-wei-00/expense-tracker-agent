import { refreshCategories } from "@/handlers/categories.handler";
import { categoriesCacheKey } from "@/libs/cache";
import type { TAppEnv } from "@/types/common";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";

const appFor = (userId: string | undefined) => {
  const app = new Hono<TAppEnv>();
  app.use("*", async (c, next) => {
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- cast-reason: stands in for the withSupabase context, which cannot be built in a unit test
    const stub = { userClaims: userId ? { id: userId } : null } as never;
    c.set("supabaseContext", stub);
    await next();
  });
  app.post("/categories/refresh", refreshCategories);
  return app;
};

const fakeKv = (failing = false) => {
  const deleted: string[] = [];
  const kv = {
    delete: (key: string) => {
      if (failing) return Promise.reject(new Error("kv down"));
      deleted.push(key);
      return Promise.resolve();
    },
  };
  return { kv, deleted };
};

const call = (userId: string | undefined, kv: object) =>
  appFor(userId).request("/categories/refresh", { method: "POST" }, { CACHE: kv });

describe("POST /categories/refresh", () => {
  it("deletes only the caller's category key", async () => {
    const { kv, deleted } = fakeKv();
    await call("user-1", kv);
    expect(deleted).toEqual([categoriesCacheKey("user-1")]);
  });

  it("returns 204", async () => {
    const res = await call("user-1", fakeKv().kv);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
  });

  it("still returns 204 when KV delete fails", async () => {
    const res = await call("user-1", fakeKv(true).kv);
    expect(res.status).toBe(204);
  });

  it("unauthenticated is 401", async () => {
    const { kv, deleted } = fakeKv();
    const res = await call(undefined, kv);
    expect(res.status).toBe(401);
    expect(deleted).toEqual([]);
  });

  it("getCategories and refresh use the same key", async () => {
    const { getCategories } = await import("@/services/ai/tools/expense.tools");
    const reads: string[] = [];
    const kv = {
      get: (key: string) => {
        reads.push(key);
        return Promise.resolve([]);
      },
    };
    const app = new Hono<TAppEnv>();
    app.get("/", async (c) => {
      // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- cast-reason: stands in for the withSupabase context
      c.set("supabaseContext", { userClaims: { id: "user-1" } } as never);
      await getCategories(c);
      return c.text("ok");
    });
    await app.request("/", {}, { CACHE: kv });
    const { kv: delKv, deleted } = fakeKv();
    await call("user-1", delKv);
    expect(reads).toEqual(deleted);
  });
});
