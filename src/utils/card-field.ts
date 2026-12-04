import { cardField } from "@/schemas/approval-card.schema";
import type {
  TCardFieldMeta,
  TCardLang,
  TCountPhrase,
  TLocalized,
} from "@/types/approval-card";
import { z } from "zod";

/** One wrapper layer of a field, or `undefined` when it is not wrapped. */
const innerOf = (schema: z.ZodType): z.ZodType | undefined => {
  if (
    schema instanceof z.ZodOptional ||
    schema instanceof z.ZodNullable ||
    schema instanceof z.ZodDefault
  ) {
    const inner: unknown = schema.unwrap();
    return inner instanceof z.ZodType ? inner : undefined;
  }
  return undefined;
};

/** Peels `ZodOptional`, `ZodNullable` and `ZodDefault` off a field. */
export const unwrapField = (schema: z.ZodType): z.ZodType => {
  const inner = innerOf(schema);
  return inner ? unwrapField(inner) : schema;
};

/**
 * The card meta of a field. `.register` may sit under the wrappers (the usual
 * case) or on one of them (e.g. a nullable registered last), so every layer
 * is checked from the outside in.
 */
export const fieldMeta = (schema: z.ZodType): TCardFieldMeta | undefined => {
  const own = cardField.get(schema);
  if (own) return own;
  const inner = innerOf(schema);
  return inner ? fieldMeta(inner) : undefined;
};

/**
 * The card language of an `Accept-Language` value: the primary subtag of its
 * first language range (`ms-MY`, `zh-CN,zh;q=0.9`) when it is `ms` or `zh`,
 * else English.
 */
export const cardLangOf = (value: unknown): TCardLang => {
  if (typeof value !== "string") return "en";
  const range = value.split(",")[0]?.split(";")[0] ?? "";
  const primary = range.trim().toLowerCase().split(/[-_]/)[0];
  if (primary === "ms" || primary === "zh") return primary;
  return "en";
};

export const localize = (text: TLocalized, lang: TCardLang): string =>
  text[lang];

/** A count phrase in `lang`, e.g. "1 record" / "2 records". */
export const countText = (
  phrase: TCountPhrase,
  count: number,
  lang: TCardLang,
): string =>
  localize(count === 1 ? phrase.one : phrase.other, lang).replace(
    "{n}",
    String(count),
  );
