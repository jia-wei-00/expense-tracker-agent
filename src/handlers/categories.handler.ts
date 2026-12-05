import { HTTP_STATUS } from "@/constants/error";
import { categoriesCacheKey, invalidate } from "@/libs/cache";
import { errorResponse, successResponse } from "@/libs/response";
import type { TContext } from "@/types/common";

/**
 * `POST /ai/categories/refresh`. Drops the caller's cached category list so the
 * AI tools see a rename or delete the app just synced. Only the caller's own
 * key is touched; a KV failure is logged and the 300 s TTL stays the backstop.
 */
export async function refreshCategories(c: TContext) {
  const userId = c.var.supabaseContext.userClaims?.id;
  if (!userId) {
    return errorResponse(c, {
      status: HTTP_STATUS.UNAUTHORIZED,
      title: "Not authenticated",
    });
  }

  await invalidate(c.env.CACHE, categoriesCacheKey(userId));
  return successResponse(c, { status: HTTP_STATUS.NO_CONTENT });
}
