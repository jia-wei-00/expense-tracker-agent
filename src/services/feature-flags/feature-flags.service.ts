import { CACHE_TTL } from "@/constants/cache";
import { HTTP_STATUS } from "@/constants/error";
import { cacheKey, getOrSet } from "@/libs/cache";
import { featureFlagValueSchema } from "@/schemas/feature-flags";
import { ChatError } from "@/services/ai/chat/chat.error";
import type { TAiChat } from "@/types/ai";
import type { TContext } from "@/types/common";
import type {
  TChatAssistantFlags,
  TFeatureFlagValue,
} from "@/types/feature-flags";

/**
 * Remote on / off switches from the `feature_flags` table (one row per
 * feature, `value` a JSON object). The Kotlin app reads the same rows to hide
 * its buttons; the Worker enforces them.
 *
 * A missing row, missing flag or unreadable value means **on**; only `false`
 * (or the text "false") turns a flag off. Rows are global, not per user, so
 * the KV key carries no user id.
 */
export async function getChatAssistantFlags(
  c: TContext,
): Promise<TChatAssistantFlags> {
  const value = await getFlagValue(c, "chat_assistant");
  return {
    gallery: isOn(value, "gallery"),
    camera: isOn(value, "camera"),
    mic: isOn(value, "mic"),
  };
}

/**
 * Throws a 403 `ChatError` when a new chat message carries an input the
 * `chat_assistant` flags turn off. Call it before `prepareTurn`, so a refused
 * message spends no quota and saves nothing. Approval answers always pass.
 */
export async function assertChatInputAllowed(
  c: TContext,
  body: TAiChat,
): Promise<void> {
  if (!("message" in body)) return;
  const blocked = blockedChatInput(
    body.message.parts,
    await getChatAssistantFlags(c),
  );
  if (blocked)
    throw new ChatError(HTTP_STATUS.FORBIDDEN, "Input turned off", blocked);
}

/**
 * The reason a user message may not be sent, or null when it may.
 *
 * Images can't be told apart by source (gallery or receipt camera), so they
 * are refused only when both inputs are off; voice follows `mic`.
 */
export function blockedChatInput(
  parts: readonly { type: string; mediaType?: string }[],
  flags: TChatAssistantFlags,
): string | null {
  for (const part of parts) {
    if (part.type !== "file" || part.mediaType === undefined) continue;
    if (part.mediaType.startsWith("image/") && !flags.gallery && !flags.camera)
      return "Sending images to the assistant is turned off.";
    if (part.mediaType.startsWith("audio/") && !flags.mic)
      return "Voice messages to the assistant are turned off.";
  }
  return null;
}

/** Whether `name` in a flag row is on (anything but `false` / "false"). */
export function isOn(value: TFeatureFlagValue | null, name: string): boolean {
  const flag = value?.[name];
  if (flag === false) return false;
  return !(typeof flag === "string" && flag.toLowerCase() === "false");
}

async function getFlagValue(
  c: TContext,
  key: string,
): Promise<TFeatureFlagValue | null> {
  const supabase = c.var.supabaseContext.supabase;
  const raw = await getOrSet<unknown>(
    c.env.CACHE,
    cacheKey("feature_flags", key),
    CACHE_TTL.FEATURE_FLAGS,
    async () => {
      const { data, error } = await supabase
        .from("feature_flags")
        .select("value")
        .eq("key", key)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data?.value ?? null;
    },
  );
  const parsed = featureFlagValueSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}
