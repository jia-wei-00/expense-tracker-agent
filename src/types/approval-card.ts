export type TCardLang = "en" | "ms" | "zh";

/** One text per card language. */
export type TLocalized = Record<TCardLang, string>;

export type TCardRef = "category" | "recurring" | "budget" | "expense";

/** Card meta of one tool input field, kept in the private `cardField` registry. */
export type TCardFieldMeta = {
  label: TLocalized;
  kind?: "text" | "money" | "date";
  /** The field holds an id; the card shows the name it points to. */
  ref?: TCardRef;
  /** Shown instead of `null`, e.g. "Overall". */
  nullLabel?: TLocalized;
  /** Shown instead of a boolean, e.g. Resume / Pause. */
  values?: { true: TLocalized; false: TLocalized };
};

export type TCardRow =
  | { kind: "text"; label: string; value: string }
  | { kind: "money"; label: string; value: number }
  | { kind: "date"; label: string; value: string };

/** One record in a multi-record add or delete. */
export type TCardItem = {
  name: string;
  amount: number;
  isExpense: boolean;
  category: string | null;
  date: string | null;
};

export type TApprovalCard = {
  toolCallId: string;
  title: string;
  destructive: boolean;
  rows: TCardRow[];
  items: TCardItem[];
};
