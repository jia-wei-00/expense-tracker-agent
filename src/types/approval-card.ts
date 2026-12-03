import type {
  approvalCardSchema,
  cardFieldMetaSchema,
  cardItemSchema,
  cardRowSchema,
  localizedSchema,
} from "@/schemas/approval-card.schema";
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

export type TApprovalCard = z.infer<typeof approvalCardSchema>;
