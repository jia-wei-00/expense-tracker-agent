import { STORAGE_PUBLIC_PATH } from "@/constants/ai";

const BASE64_DATA_URL =
  /^data:[^,;]*(?:;[^,;]*)*;base64,([A-Za-z0-9+/]*={0,2})$/;

/** Decoded size of a base64 `data:` URL, or null when it is not one. */
export function dataUrlByteLength(url: string): number | null {
  const payload = BASE64_DATA_URL.exec(url)?.[1];
  if (payload === undefined) return null;
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  return Math.floor((payload.length * 3) / 4) - padding;
}

/**
 * `data:` URLs pass (their size is the schema's job). Remote URLs must be a
 * public object of this project's Supabase Storage, so the model fetch cannot
 * be pointed at arbitrary hosts.
 */
export function isAllowedFileUrl(url: string, supabaseUrl: string): boolean {
  if (url.startsWith("data:")) return true;
  const parsed = URL.parse(url);
  const origin = URL.parse(supabaseUrl)?.origin;
  if (!parsed || !origin) return false;
  // `new URL` resolves `..` segments and rejects userinfo tricks by origin.
  return (
    parsed.protocol === "https:" &&
    parsed.origin === origin &&
    parsed.pathname.startsWith(STORAGE_PUBLIC_PATH)
  );
}
