import { withContext } from "../../../helpers/context";
import {
  buildCards,
  createFakeDb,
  everyQueryScoped,
  pendingCall,
} from "../../../helpers/fake-db";
import { cardLangSchema } from "@/schemas/approval-card.schema";
import { cardSpec } from "@/services/ai/approval/card-specs";
import {
  buildApprovalCards,
  prepareCard,
} from "@/services/ai/approval/card.service";
import { describe, expect, it } from "vitest";
import { z } from "zod";

describe("buildApprovalCards: rows", () => {
  it("setBudget card", async () => {
    const { cards } = await buildCards([
      pendingCall("setBudget", { category: 3, amount: 500, lang: "ms" }),
    ]);
    expect(cards).toEqual([
      {
        toolCallId: "call_1",
        title: "Tetapkan bajet",
        destructive: false,
        rows: [
          { kind: "text", label: "Kategori", value: "Makanan" },
          { kind: "money", label: "Jumlah", value: 500 },
        ],
        items: [],
      },
    ]);
  });

  it("overall budget", async () => {
    const { cards, queries } = await buildCards([
      pendingCall("setBudget", { category: null, amount: 500 }),
    ]);
    expect(cards[0]?.rows[0]).toEqual({
      kind: "text",
      label: "Category",
      value: "Overall",
    });
    expect(queries).toEqual([]);
  });

  it("missing id shows #id", async () => {
    const { cards } = await buildCards([
      pendingCall("setBudget", { category: 99, amount: 5 }),
    ]);
    expect(cards[0]?.rows[0]?.value).toBe("#99");
  });
});

describe("buildApprovalCards: values", () => {
  it("budget ref with a null category reads Overall", async () => {
    const { cards } = await buildCards(
      [pendingCall("deleteBudget", { id: 2, lang: "zh" })],
      {
        budget: [{ id: 2, category: null, expense_category: null }],
      },
    );
    expect(cards[0]).toMatchObject({
      title: "删除预算",
      destructive: true,
      rows: [{ kind: "text", label: "预算", value: "总体" }],
    });
  });

  it("setRecurringActive false reads Pause", async () => {
    const { cards } = await buildCards([
      pendingCall("setRecurringActive", { id: 7, is_active: false }),
    ]);
    expect(cards[0]?.rows).toEqual([
      { kind: "text", label: "Recurring", value: "Netflix" },
      { kind: "text", label: "Status", value: "Pause" },
    ]);
  });
});

describe("buildApprovalCards: language", () => {
  it("unknown lang falls back to English", async () => {
    const { cards } = await buildCards([
      pendingCall("setBudget", { category: 3, amount: 5, lang: "fr" }),
    ]);
    expect(cards[0]?.title).toBe("Set budget");
  });

  it("lang is case-insensitive", async () => {
    const { cards } = await buildCards([
      pendingCall("setBudget", { category: 3, amount: 5, lang: "ZH" }),
    ]);
    expect(cards[0]?.title).toBe("设置预算");
  });
});

describe("prepareCard", () => {
  it("unlabelled field shows raw key", async () => {
    const spec = cardSpec({
      schema: z.object({ note: z.string(), lang: cardLangSchema }),
      title: { en: "Test", ms: "Test", zh: "Test" },
      destructive: false,
    });
    const prepared = prepareCard(
      spec,
      pendingCall("test", { note: "x", lang: "ms" }),
    );
    const card = await withContext(createFakeDb({}).supabase, async (c) =>
      prepared?.build({
        names: {
          category: new Map(),
          recurring: new Map(),
          budget: new Map(),
          expense: new Map(),
        },
        supabase: c.var.supabaseContext.supabase,
        userId: "user-1",
      }),
    );
    expect(card?.rows).toEqual([{ kind: "text", label: "note", value: "x" }]);
  });
});

describe("prepareCard: failures", () => {
  it("a throwing refs override skips the call", () => {
    const spec = cardSpec({
      schema: z.object({ note: z.string() }),
      title: { en: "Test", ms: "Test", zh: "Test" },
      destructive: false,
      refs: () => {
        throw new Error("boom");
      },
    });
    expect(
      prepareCard(spec, pendingCall("test", { note: "x" })),
    ).toBeUndefined();
  });
});

describe("buildApprovalCards: lookups", () => {
  it("two calls in one step share one query per ref type", async () => {
    const { cards, queries } = await buildCards([
      pendingCall("setBudget", { category: 3, amount: 500 }, "call_1"),
      pendingCall(
        "addRecurring",
        {
          name: "rent",
          amount: 900,
          category: 4,
          is_expense: true,
          day_of_month: 1,
          lang: "ms",
        },
        "call_2",
      ),
    ]);
    expect(queries.filter((q) => q.table === "expense_category")).toHaveLength(
      1,
    );
    expect(everyQueryScoped(queries)).toBe(true);
    expect(cards.map((card) => card.title)).toEqual([
      "Set budget",
      "Tambah berulang",
    ]);
    expect(cards[1]?.rows).toEqual([
      { kind: "text", label: "Nama", value: "rent" },
      { kind: "money", label: "Jumlah", value: 900 },
      { kind: "text", label: "Kategori", value: "Rent" },
      { kind: "text", label: "Jenis", value: "Perbelanjaan" },
      { kind: "text", label: "Hari dalam bulan", value: "1" },
    ]);
  });
});

describe("buildApprovalCards: partial lookups", () => {
  it("a missing category id shows #id and still shares one query", async () => {
    const { cards, queries } = await buildCards([
      pendingCall("setBudget", { category: 3, amount: 500 }, "call_1"),
      pendingCall("setBudget", { category: 99, amount: 5 }, "call_2"),
    ]);
    expect(cards.map((card) => card.rows[0]?.value)).toEqual([
      "Makanan",
      "#99",
    ]);
    expect(queries.filter((q) => q.table === "expense_category")).toHaveLength(
      1,
    );
  });
});

describe("buildApprovalCards: updateExpense", () => {
  it("shows the record, amount and wall-clock date", async () => {
    const { cards } = await buildCards([
      pendingCall("updateExpense", {
        id: 1,
        spend_date: "2026-12-04T12:30:00",
        amount: 20,
        lang: "en",
      }),
    ]);
    expect(cards[0]?.title).toBe("Update record");
    expect(cards[0]?.rows).toContainEqual({
      kind: "text",
      label: "Record",
      value: "coffee",
    });
    expect(cards[0]?.rows).toContainEqual(
      expect.objectContaining({ kind: "money", value: 20 }),
    );
    expect(cards[0]?.rows).toContainEqual({
      kind: "date",
      label: "Date",
      value: "2026-12-04T12:30:00",
    });
  });

  it("an unknown expense id shows #id", async () => {
    const { cards } = await buildCards([
      pendingCall("updateExpense", { id: 42, amount: 20 }),
    ]);
    expect(cards[0]?.rows[0]).toEqual({
      kind: "text",
      label: "Record",
      value: "#42",
    });
  });
});

describe("buildApprovalCards: failures", () => {
  it("skips a call with no spec or a bad input", async () => {
    const { cards } = await buildCards([
      pendingCall("listExpenses", {}, "call_1"),
      pendingCall("setBudget", { category: "food" }, "call_2"),
      pendingCall("deleteRecurring", { id: 7 }, "call_3"),
    ]);
    expect(cards.map((card) => card.toolCallId)).toEqual(["call_3"]);
  });

  it("a failed ref query still builds with #id", async () => {
    const failing = {
      from: () => ({
        select: () => failing.from(),
        in: () => failing.from(),
        eq: () => failing.from(),
        then: (_: unknown, reject: (error: Error) => void) => {
          reject(new Error("network down"));
        },
      }),
    };
    const cards = await withContext(failing, (c) =>
      buildApprovalCards(c, [pendingCall("deleteRecurring", { id: 7 })]),
    );
    expect(cards?.[0]?.rows).toEqual([
      { kind: "text", label: "Recurring", value: "#7" },
    ]);
  });
});
