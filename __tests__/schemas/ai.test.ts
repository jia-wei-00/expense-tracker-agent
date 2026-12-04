import { describe, expect, it } from "vitest";
import { chatSchema, scanSchema } from "@/schemas/ai";
import { MAX_DATA_URL_BYTES } from "@/constants/ai";

const file = (url = "https://proj.supabase.co/storage/v1/object/public/a.jpg") => ({
  type: "file" as const,
  mediaType: "image/jpeg",
  url,
});
const body = (parts: unknown[]) => ({
  sessionId: crypto.randomUUID(),
  message: { id: "m1", role: "user", parts: [{ type: "text", text: "hi" }, ...parts] },
});

describe("chatSchema file limits", () => {
  it("four file parts parse", () => {
    expect(chatSchema.safeParse(body([file(), file(), file(), file()])).success).toBe(true);
  });
  it("five file parts fail", () => {
    expect(chatSchema.safeParse(body(Array.from({ length: 5 }, () => file()))).success).toBe(false);
  });
  it("oversized data url fails", () => {
    const big = `data:image/png;base64,${btoa("a".repeat(MAX_DATA_URL_BYTES + 1))}`;
    expect(chatSchema.safeParse(body([file(big)])).success).toBe(false);
  });
  it("data url of exactly 5 MB parses", () => {
    const exact = `data:image/png;base64,${btoa("a".repeat(MAX_DATA_URL_BYTES))}`;
    expect(chatSchema.safeParse(body([file(exact)])).success).toBe(true);
  });
  it("non-base64 data url fails", () => {
    expect(chatSchema.safeParse(body([file("data:image/png,%89PNG")])).success).toBe(false);
  });
  it("base64 data url with a stray character fails", () => {
    expect(chatSchema.safeParse(body([file("data:image/png;base64,AAAA%AA")])).success).toBe(false);
  });
});

describe("chatSchema retry", () => {
  it("retry body parses", () => {
    const sessionId = crypto.randomUUID();
    expect(chatSchema.parse({ sessionId, retry: true })).toEqual({ sessionId, retry: true });
  });
  it("retry false is rejected", () => {
    expect(chatSchema.safeParse({ sessionId: crypto.randomUUID(), retry: false }).success).toBe(false);
  });
});

describe("chatSchema approval drop", () => {
  const approve = (drop?: unknown) => ({
    sessionId: crypto.randomUUID(),
    approvals: [{ callId: "call-1", approve: true, drop }],
  });

  it("optional drop of up to 50 indexes parses and is kept", () => {
    expect(chatSchema.safeParse(approve()).success).toBe(true);
    const body = approve(Array.from({ length: 50 }, (_, i) => i));
    expect(chatSchema.parse(body)).toEqual(body);
  });
  it("more than 50, negative or fractional indexes fail", () => {
    expect(chatSchema.safeParse(approve(Array.from({ length: 51 }, (_, i) => i))).success).toBe(false);
    expect(chatSchema.safeParse(approve([-1])).success).toBe(false);
    expect(chatSchema.safeParse(approve([1.5])).success).toBe(false);
  });
});

describe("scanSchema file limits", () => {
  const scan = (url: string) => ({ url, mediaType: "image/jpeg" });

  it("storage url parses", () => {
    expect(scanSchema.safeParse(scan("https://proj.supabase.co/storage/v1/object/public/a.jpg")).success).toBe(true);
  });
  it("http url fails", () => {
    expect(scanSchema.safeParse(scan("http://proj.supabase.co/storage/v1/object/public/a.jpg")).success).toBe(false);
  });
  it("data url of exactly 5 MB parses", () => {
    const exact = `data:image/png;base64,${btoa("a".repeat(MAX_DATA_URL_BYTES))}`;
    expect(scanSchema.safeParse(scan(exact)).success).toBe(true);
  });
  it("oversized data url fails", () => {
    const big = `data:image/png;base64,${btoa("a".repeat(MAX_DATA_URL_BYTES + 1))}`;
    expect(scanSchema.safeParse(scan(big)).success).toBe(false);
  });
  it("non-base64 data url fails", () => {
    expect(scanSchema.safeParse(scan("data:image/png,%89PNG")).success).toBe(false);
  });
});
