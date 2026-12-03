import { HTTP_STATUS } from "@/constants/error";
import { ChatError } from "@/services/ai/chat/chat.error";
import type { TAiChat } from "@/types/ai";
import { isAllowedFileUrl } from "@/utils/file-url";

/**
 * Rejects `url` (a chat file part or the `POST /ai/scan` image) unless it is a
 * data URL or a public Storage object: 422 `File URL not allowed`.
 */
export function assertFileUrlAllowed(url: string, supabaseUrl: string): void {
  if (!isAllowedFileUrl(url, supabaseUrl)) {
    throw new ChatError(
      HTTP_STATUS.UNPROCESSABLE_ENTITY,
      "File URL not allowed",
    );
  }
}

/** Rejects file parts whose URL is not a data URL or a public Storage object. */
export function assertFileUrlsAllowed(
  body: TAiChat,
  supabaseUrl: string,
): void {
  if (!("message" in body)) return;
  for (const part of body.message.parts) {
    if (part.type === "file") assertFileUrlAllowed(part.url, supabaseUrl);
  }
}
