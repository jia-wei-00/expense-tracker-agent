import { CARD_LABELS, CARD_VALUES } from "@/constants/approval-card";
import { cardField } from "@/schemas/approval-card.schema";
import {
  cardLangOf,
  fieldMeta,
  localize,
  unwrapField,
} from "@/utils/card-field";
import { describe, expect, it } from "vitest";
import { z } from "zod";

describe("unwrapField", () => {
  it("peels optional, nullable and default", () => {
    const inner = z.number();
    expect(unwrapField(inner.nullable().optional())).toBe(inner);
    expect(unwrapField(inner.default(1))).toBe(inner);
    expect(unwrapField(inner)).toBe(inner);
  });
});

describe("fieldMeta", () => {
  it("finds the meta under optional", () => {
    const meta = { label: CARD_LABELS.name };
    const field = z.string().register(cardField, meta).optional();
    expect(fieldMeta(field)).toEqual(meta);
  });

  it("finds the meta registered on a nullable wrapper", () => {
    const meta = {
      label: CARD_LABELS.category,
      nullLabel: CARD_VALUES.overall,
    };
    const field = z.number().nullable().register(cardField, meta);
    expect(fieldMeta(field)).toEqual(meta);
  });

  it("is undefined for an unregistered field", () => {
    expect(fieldMeta(z.string().optional())).toBeUndefined();
  });
});

describe("cardLangOf", () => {
  it.each([
    ["ms", "ms"],
    ["ms-MY", "ms"],
    ["zh-CN,zh;q=0.9,en;q=0.8", "zh"],
    ["ZH-hans", "zh"],
    ["zh_TW", "zh"],
    ["en-US", "en"],
    ["fr-FR", "en"],
    ["en,ms;q=0.5", "en"],
    ["", "en"],
    ["*", "en"],
  ])("%s -> %s", (header, lang) => {
    expect(cardLangOf(header)).toBe(lang);
  });

  it("falls back to English without a header", () => {
    expect(cardLangOf(undefined)).toBe("en");
    expect(cardLangOf(3)).toBe("en");
  });
});

describe("localize", () => {
  it("picks the text of the language", () => {
    expect(localize(CARD_VALUES.pause, "zh")).toBe("暂停");
    expect(localize(CARD_VALUES.pause, "en")).toBe("Pause");
  });
});
