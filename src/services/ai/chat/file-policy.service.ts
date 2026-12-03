import { HTTP_STATUS } from "@/constants/error";
import { ChatError } from "@/services/ai/chat/chat.error";
import type { TAiChat } from "@/types/ai";
import { isAllowedFileUrl } from "@/utils/file-url";

/** Rejects file parts whose URL is not a data URL or a public Storage object. */
export function assertFileUrlsAllowed(
  body: TAiChat,
  supabaseUrl: string,
): void {
  if (!("message" in body)) return;
  for (const part of body.message.parts) {
    if (part.type === "file" && !isAllowedFileUrl(part.url, supabaseUrl))
      throw new ChatError(
        HTTP_STATUS.UNPROCESSABLE_ENTITY,
        "File URL not allowed",
      );
  }
}
