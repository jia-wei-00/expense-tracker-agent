import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { MAX_AI_BODY_BYTES } from "@/constants/ai";
import { HTTP_STATUS } from "@/constants/error";
import { errorResponse } from "@/libs/response";
import { withSupabase } from "@supabase/server/adapters/hono";
import zValidator from "@/middlewares/zod.validator";
import { chatSchema, scanSchema } from "@/schemas/ai";
import { aiChat, aiScan } from "@/handlers/ai.handler";
import { refreshCategories } from "@/handlers/categories.handler";
import { braintrust } from "@/middlewares/braintrust.middleware";
import type { TAppEnv } from "@/types/common";
import { requirePlan } from "@/middlewares/require-plan.middleware";

export const ai = new Hono<TAppEnv>();

// `withSupabase` does not handle CORS, so the browser client needs Hono's.
ai.use(
  "*",
  cors({
    origin: (origin, c) => c.env.CORS_ORIGIN || origin,
    allowHeaders: ["Content-Type", "Authorization"],
    allowMethods: ["GET", "POST", "OPTIONS"],
  }),
);
// Before auth, so an oversized body is refused without being read.
const aiBodyLimit = bodyLimit({
  maxSize: MAX_AI_BODY_BYTES,
  onError: (c) =>
    errorResponse(c, {
      status: HTTP_STATUS.PAYLOAD_TOO_LARGE,
      title: "Request too large",
    }),
});
ai.use("/chat", aiBodyLimit);
ai.use("/scan", aiBodyLimit);
ai.use("*", withSupabase({ auth: "user" }));
ai.use("*", requirePlan({ plans: ["plus", "pro"] }));
ai.use("*", braintrust);
ai.post("/chat", zValidator("json", chatSchema), aiChat);
ai.post("/scan", zValidator("json", scanSchema), aiScan);
ai.post("/categories/refresh", refreshCategories);
