import { describe, expect, it } from "vitest";
import { dataUrlByteLength, isAllowedFileUrl } from "@/utils/file-url";
import { MAX_DATA_URL_BYTES } from "@/constants/ai";

const SUPABASE = "https://proj.supabase.co";
const PUBLIC = "/storage/v1/object/public/bucket/a.jpg";

describe("isAllowedFileUrl", () => {
  it("storage public url is allowed", () => {
    expect(isAllowedFileUrl(SUPABASE + PUBLIC, SUPABASE)).toBe(true);
  });
  it("other host is rejected", () => {
    expect(isAllowedFileUrl("https://evil.com" + PUBLIC, SUPABASE)).toBe(false);
  });
  it("look-alike host is rejected", () => {
    expect(isAllowedFileUrl("https://proj.supabase.co.evil.com" + PUBLIC, SUPABASE)).toBe(false);
  });
  it("userinfo trick is rejected", () => {
    expect(isAllowedFileUrl("https://proj.supabase.co@evil.com" + PUBLIC, SUPABASE)).toBe(false);
  });
  it("signed storage path is rejected", () => {
    expect(isAllowedFileUrl(SUPABASE + "/storage/v1/object/sign/bucket/a.jpg?token=x", SUPABASE)).toBe(false);
  });
  it("dot-dot path is rejected", () => {
    expect(isAllowedFileUrl(SUPABASE + "/storage/v1/object/public/../../sign/a.jpg", SUPABASE)).toBe(false);
  });
  it("data url is allowed here", () => {
    expect(isAllowedFileUrl("data:image/png;base64,AAAA", SUPABASE)).toBe(true);
  });
});

describe("dataUrlByteLength", () => {
  const make = (bytes: number) => `data:image/png;base64,${btoa("a".repeat(bytes))}`;
  it("data url of exactly 5 MB passes, one byte more fails", () => {
    expect(dataUrlByteLength(make(MAX_DATA_URL_BYTES))).toBe(MAX_DATA_URL_BYTES);
    expect(dataUrlByteLength(make(MAX_DATA_URL_BYTES + 1))).toBe(MAX_DATA_URL_BYTES + 1);
  });
  it("is null for non-base64 urls", () => {
    expect(dataUrlByteLength("https://x.com/a.png")).toBeNull();
  });
});
