import { APPROVAL_CARD_SPECS } from "@/services/ai/approval/card-specs";
import {
  fieldRefIds,
  genericRows,
} from "@/services/ai/approval/card-generic.service";
import { resolveRefs } from "@/services/ai/approval/card-refs.service";
import type {
  TApprovalCard,
  TCardContext,
  TCardLang,
  TCardRef,
  TCardRefIds,
  TCardSpec,
  TPendingCall,
  TPreparedCard,
  TWriteToolName,
} from "@/types/approval-card";
import type { TContext } from "@/types/common";
import { localize } from "@/utils/card-field";
import type { z } from "zod";

const isWriteTool = (name: string): name is TWriteToolName =>
  Object.hasOwn(APPROVAL_CARD_SPECS, name);

/** Every ref id of a step, deduplicated, one list per ref type. */
const mergeIds = (all: TCardRefIds[]): Record<TCardRef, number[]> => {
  const unique = (ref: TCardRef) => [
    ...new Set(all.flatMap((ids) => ids[ref] ?? [])),
  ];
  return {
    category: unique("category"),
    recurring: unique("recurring"),
    budget: unique("budget"),
    expense: unique("expense"),
  };
};

/**
 * Parses one call's input against its spec and returns the ids its card
 * needs and how to build it, or `undefined` (logged) when the input is bad
 * or the spec's `refs` throws.
 */
export const prepareCard = <S extends z.ZodObject>(
  spec: TCardSpec<S>,
  call: TPendingCall,
): TPreparedCard | undefined => {
  const parsed = spec.schema.safeParse(call.input);
  if (!parsed.success) {
    console.error(
      `approval card: bad input for ${call.toolName}`,
      parsed.error.message,
    );
    return undefined;
  }
  const input: z.output<S> = parsed.data;
  const fields: Readonly<Record<string, unknown>> = input;
  let ids: TCardRefIds;
  try {
    ids = mergeIds([
      fieldRefIds(spec.schema, fields),
      spec.refs?.(input) ?? {},
    ]);
  } catch (error) {
    console.error(`approval card: refs failed for ${call.toolName}`, error);
    return undefined;
  }

  return {
    ids,
    build: async (ctx) => {
      const body = spec.build
        ? await spec.build(input, ctx)
        : { rows: genericRows(spec.schema, fields, ctx), items: [] };
      return {
        toolCallId: call.toolCallId,
        title: localize(spec.title, ctx.lang),
        destructive: spec.destructive,
        rows: body.rows,
        items: body.items,
        subtitle: body.subtitle ?? spec.subtitle?.(input, ctx) ?? null,
        icon: spec.icon,
        skippable: spec.skipList !== undefined,
      };
    },
  };
};

/**
 * Looks the spec up by tool key. The type parameter keeps each spec paired
 * with its own schema (TypeScript's correlated-union pattern): indexed with
 * the plain union, the specs form a union that `prepareCard` cannot take.
 */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- K is what correlates the spec with its schema; see above
const prepareWriteCall = <K extends TWriteToolName>(
  name: K,
  call: TPendingCall,
) => prepareCard(APPROVAL_CARD_SPECS[name], call);

const prepare = (call: TPendingCall) => {
  if (!isWriteTool(call.toolName)) {
    console.error(`approval card: no spec for ${call.toolName}`);
    return [];
  }
  const prepared = prepareWriteCall(call.toolName, call);
  return prepared ? [{ call, prepared }] : [];
};

/** Builds one card; a builder error is logged and skips that card. */
const buildOne = async (
  { call, prepared }: { call: TPendingCall; prepared: TPreparedCard },
  ctx: TCardContext,
) => {
  try {
    return [await prepared.build(ctx)];
  } catch (error) {
    console.error(`approval card: build failed for ${call.toolName}`, error);
    return [];
  }
};

/**
 * Builds the approval cards of one step's pending write calls, all in `lang`.
 * Ref ids of every call are resolved together, one query per ref type. Never throws: a call without a spec, with an input that fails
 * its schema, or whose builder fails is logged and gets no card.
 */
export const buildApprovalCards = async (
  c: TContext,
  calls: TPendingCall[],
  lang: TCardLang,
): Promise<TApprovalCard[]> => {
  const supabase = c.var.supabaseContext.supabase;
  const userId = c.var.supabaseContext.userClaims?.id;
  if (!userId) {
    console.error("approval card: not authenticated");
    return [];
  }

  const prepared = calls.flatMap(prepare);
  if (prepared.length === 0) return [];
  const names = await resolveRefs(
    supabase,
    userId,
    mergeIds(prepared.map((p) => p.prepared.ids)),
  );
  const cards = await Promise.all(
    prepared.map((p) => buildOne(p, { lang, names, supabase, userId })),
  );
  return cards.flat();
};
