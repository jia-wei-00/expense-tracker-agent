import { CARD_VALUES } from "@/constants/approval-card";
import type {
  TCardContext,
  TCardFieldMeta,
  TCardRef,
  TCardRefIds,
  TCardRow,
} from "@/types/approval-card";
import { fieldMeta, localize } from "@/utils/card-field";
import { z } from "zod";

/** The top-level fields of a tool input, in schema order, without `lang`. */
const fieldsOf = (schema: z.ZodObject) =>
  Object.entries(schema.shape).flatMap(([key, field]) =>
    key !== "lang" && field instanceof z.ZodType ? [{ key, field }] : [],
  );

/** A ref id as the card shows it: its name, "Overall" for `null`, or `#<id>`. */
export const refName = (ctx: TCardContext, ref: TCardRef, id: number) => {
  const name = ctx.names[ref].get(id);
  if (name === null) return localize(CARD_VALUES.overall, ctx.lang);
  return name ?? `#${id}`;
};

/** The card text of a value that is not a ref, money or a date. */
const textOf = (
  value: unknown,
  meta: TCardFieldMeta | undefined,
  ctx: TCardContext,
) => {
  if (value === null)
    return meta?.nullLabel ? localize(meta.nullLabel, ctx.lang) : "—";
  if (typeof value === "boolean") {
    const values = meta?.values ?? {
      true: CARD_VALUES.yes,
      false: CARD_VALUES.no,
    };
    return localize(value ? values.true : values.false, ctx.lang);
  }
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  // An array or object without an override.
  return JSON.stringify(value);
};

/** One row for one input field. An unlabelled field is labelled with its key. */
const rowOf = (
  key: string,
  value: unknown,
  meta: TCardFieldMeta | undefined,
  ctx: TCardContext,
): TCardRow => {
  const label = meta ? localize(meta.label, ctx.lang) : key;
  if (meta?.ref && typeof value === "number") {
    return { kind: "text", label, value: refName(ctx, meta.ref, value) };
  }
  if (meta?.kind === "money" && typeof value === "number") {
    return { kind: "money", label, value };
  }
  if (meta?.kind === "date" && typeof value === "string") {
    return { kind: "date", label, value };
  }
  return { kind: "text", label, value: textOf(value, meta, ctx) };
};

/** The ids of every field registered with a `ref`. */
export const fieldRefIds = (
  schema: z.ZodObject,
  input: Readonly<Record<string, unknown>>,
): TCardRefIds => {
  const ids: TCardRefIds = {};
  for (const { key, field } of fieldsOf(schema)) {
    const ref = fieldMeta(field)?.ref;
    const value = input[key];
    if (ref && typeof value === "number")
      ids[ref] = [...(ids[ref] ?? []), value];
  }
  return ids;
};

/** One row per set input field, in schema order. */
export const genericRows = (
  schema: z.ZodObject,
  input: Readonly<Record<string, unknown>>,
  ctx: TCardContext,
): TCardRow[] =>
  fieldsOf(schema).flatMap(({ key, field }) => {
    const value = input[key];
    return value === undefined
      ? []
      : [rowOf(key, value, fieldMeta(field), ctx)];
  });
