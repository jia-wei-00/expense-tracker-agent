import { cardField } from "@/schemas/approval-card.schema";
import type {
  TCardFieldMeta,
  TCardLang,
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

/** The card language for a tool's `lang`: `ms` / `zh` in any case, else English. */
export const cardLangOf = (value: unknown): TCardLang => {
  const lang = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (lang === "ms" || lang === "zh") return lang;
  return "en";
};

export const localize = (text: TLocalized, lang: TCardLang): string =>
  text[lang];
