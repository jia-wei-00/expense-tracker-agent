import { z } from "zod";

export const localizedSchema = z.object({
  en: z.string(),
  ms: z.string(),
  zh: z.string(),
});

/** Card meta of one tool input field. */
export const cardFieldMetaSchema = z.object({
  label: localizedSchema,
  kind: z.enum(["text", "money", "date"]).optional(),
  /** The field holds an id; the card shows the name it points to. */
  ref: z.enum(["category", "recurring", "budget", "expense"]).optional(),
  /** Shown instead of `null`, e.g. "Overall". */
  nullLabel: localizedSchema.optional(),
  /** Shown instead of a boolean, e.g. Resume / Pause. */
  values: z
    .object({ true: localizedSchema, false: localizedSchema })
    .optional(),
});

/**
 * Card meta of tool input fields. A registry of its own (not zod's global
 * one), so `z.toJSONSchema` never shows the labels to the model. `.register`
 * must be the last call on a field's own chain: `.describe()` returns a new
 * schema and would drop the entry. Wrappers such as `.optional()` go after it.
 */
export const cardField = z.registry<z.infer<typeof cardFieldMetaSchema>>();

export const cardRowSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), label: z.string(), value: z.string() }),
  z.object({ kind: z.literal("money"), label: z.string(), value: z.number() }),
  z.object({ kind: z.literal("date"), label: z.string(), value: z.string() }),
]);

export const cardItemSchema = z.object({
  name: z.string(),
  amount: z.number(),
  isExpense: z.boolean(),
  category: z.string().nullable(),
  date: z.string().nullable(),
  /** Position in the stored call's list (`expenses` / `ids`). */
  index: z.number().int().nonnegative().optional(),
});

export const cardIconSchema = z.enum([
  "add",
  "edit",
  "delete",
  "recurring",
  "budget",
]);

export const approvalCardSchema = z.object({
  toolCallId: z.string(),
  title: z.string(),
  destructive: z.boolean(),
  rows: z.array(cardRowSchema),
  items: z.array(cardItemSchema),
  /** What the card is about, e.g. "2 records" or an item's name. */
  subtitle: z.string().nullable().optional(),
  icon: cardIconSchema.optional(),
  /** Items may be left out one by one. */
  skippable: z.boolean().optional(),
});
