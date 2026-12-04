import type {
  approvalCardSchema,
  cardFieldMetaSchema,
  cardIconSchema,
  cardItemSchema,
  cardRowSchema,
  localizedSchema,
} from "@/schemas/approval-card.schema";
import type {
  deleteBudgetSchema,
  setBudgetSchema,
} from "@/schemas/budget.schema";
import type {
  addExpensesSchema,
  deleteExpenseSchema,
  updateExpenseSchema,
} from "@/schemas/expense";
import type {
  addRecurringSchema,
  deleteRecurringSchema,
  setRecurringActiveSchema,
  updateRecurringSchema,
} from "@/schemas/recurring.schema";
import type { TSupabaseClient } from "@/types/common";
import type { z } from "zod";

export type TCardLang = "en" | "ms" | "zh";

/** One text per card language. */
export type TLocalized = z.infer<typeof localizedSchema>;

/** Card meta of one tool input field, kept in the private `cardField` registry. */
export type TCardFieldMeta = z.infer<typeof cardFieldMetaSchema>;

export type TCardRef = NonNullable<TCardFieldMeta["ref"]>;

export type TCardRow = z.infer<typeof cardRowSchema>;

/** One record in a multi-record add or delete. */
export type TCardItem = z.infer<typeof cardItemSchema>;

export type TCardIcon = z.infer<typeof cardIconSchema>;

/** Count phrase with `{n}` where the number goes, by plural form. */
export type TCountPhrase = {
  one: TLocalized;
  other: TLocalized;
};

export type TApprovalCard = z.infer<typeof approvalCardSchema>;

/** Ids a card needs resolved to names, per ref type. */
export type TCardRefIds = Partial<Record<TCardRef, number[]>>;

/**
 * Resolved names per ref type. A budget whose category is null maps to
 * `null`, which a card shows as the localized "Overall". An id missing from
 * its map (not found, or not the user's) shows as `#<id>`.
 */
export type TRefNames = Record<TCardRef, Map<number, string | null>>;

/** What a card builder may use besides the tool input. */
export type TCardContext = {
  lang: TCardLang;
  names: TRefNames;
  supabase: TSupabaseClient;
  userId: string;
};

/**
 * The part of a card a spec's `build` override makes. Its `subtitle`, when
 * set, wins over the spec's (for a subtitle that depends on what was found).
 */
export type TCardBody = Pick<TApprovalCard, "rows" | "items" | "subtitle">;

/** How one write tool's call becomes a card. */
export type TCardSpec<S extends z.ZodObject> = {
  schema: S;
  title: TLocalized;
  destructive: boolean;
  icon: TCardIcon;
  /** Second line of the card; `null` for none. */
  subtitle?: (input: z.output<S>, ctx: TCardContext) => string | null;
  /** The input field holding the list whose records may be skipped. */
  skipList?: "expenses" | "ids";
  /** Ids to resolve besides the fields registered with a `ref`. */
  refs?: (input: z.output<S>) => TCardRefIds;
  /** Replaces the generic one-row-per-field build. */
  build?: (input: z.output<S>, ctx: TCardContext) => Promise<TCardBody>;
};

/** The input schema of every write tool, by tool key. */
export type TCardSchemas = {
  addExpense: typeof addExpensesSchema;
  updateExpense: typeof updateExpenseSchema;
  deleteExpense: typeof deleteExpenseSchema;
  addRecurring: typeof addRecurringSchema;
  updateRecurring: typeof updateRecurringSchema;
  setRecurringActive: typeof setRecurringActiveSchema;
  deleteRecurring: typeof deleteRecurringSchema;
  setBudget: typeof setBudgetSchema;
  deleteBudget: typeof deleteBudgetSchema;
};

export type TWriteToolName = keyof TCardSchemas;

export type TCardSpecs = { [K in TWriteToolName]: TCardSpec<TCardSchemas[K]> };

/** A write tool call waiting for approval. */
export type TPendingCall = {
  toolCallId: string;
  toolName: string;
  input: unknown;
};

/** A call whose input parsed: the ids it needs and how to build its card. */
export type TPreparedCard = {
  ids: TCardRefIds;
  build: (ctx: TCardContext) => Promise<TApprovalCard>;
};
