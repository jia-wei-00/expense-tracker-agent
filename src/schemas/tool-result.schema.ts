import { z } from "zod";

/**
 * Tool outputs share a uniform envelope so the SDK's `outputSchema` validates
 * both the success and error paths at runtime. The SDK only runs Zod *object*
 * schemas as validators, so this stays a plain object rather than a union.
 */
export const toolResult = <T extends z.ZodType>(data: T) =>
  z.object({
    ok: z.boolean(),
    data: data.optional(),
    error: z.string().optional(),
  });
