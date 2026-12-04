import { describe, expect, it } from "vitest";
import { chatMetadataSchema, chatSchema, scanSchema } from "@/schemas/ai";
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

  it("approval without drop parses", () => {
    expect(chatSchema.safeParse(approve()).success).toBe(true);
  });
  it("drop of up to 50 indexes parses", () => {
    expect(chatSchema.safeParse(approve([0, 3])).success).toBe(true);
    expect(chatSchema.safeParse(approve(Array.from({ length: 50 }, (_, i) => i))).success).toBe(true);
  });
  it("drop of 51 indexes fails", () => {
    expect(chatSchema.safeParse(approve(Array.from({ length: 51 }, (_, i) => i))).success).toBe(false);
  });
  it("negative or fractional index fails", () => {
    expect(chatSchema.safeParse(approve([-1])).success).toBe(false);
    expect(chatSchema.safeParse(approve([1.5])).success).toBe(false);
  });
  it("drop is kept by the parse", () => {
    const body = approve([1]);
    expect(chatSchema.parse(body)).toEqual(body);
  });
});

describe("chatMetadataSchema approvalDrops", () => {
  it("is optional and holds indexes by call id", () => {
    expect(chatMetadataSchema.safeParse({}).success).toBe(true);
    expect(chatMetadataSchema.parse({ approvalDrops: { "call-1": [0, 2] } })).toEqual({ approvalDrops: { "call-1": [0, 2] } });
    expect(chatMetadataSchema.safeParse({ approvalDrops: { "call-1": [-1] } }).success).toBe(false);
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
