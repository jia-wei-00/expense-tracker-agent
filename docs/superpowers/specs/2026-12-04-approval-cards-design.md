# Server-described approval cards — design

Date: 2026-12-04. Repos: `expense-tracker-hono` (backend) and `expense-tracker-kotlin` (app).

## Why

Every write tool (`needsApproval: true`) stops the chat and waits for the user to approve. Today the app draws each tool's card with its own code (`PendingActionPanel.kt` branches for add/update/delete expense, `ApprovalCards.kt` for recurring and budgets) and resolves names from on-phone data. Every new write tool therefore needs an app release, and old apps had to be shielded from new tools (`GATED_WRITE_TOOLS` + `X-Client-Features`).

The owner wants the backend to describe each card, so the app draws any write tool, present or future, with one generic renderer. The app is not released yet, so the gating mechanism can be deleted outright.

## Goals

- The backend builds one card per pending approval and sends it with the message; the app has no per-tool approval code.
- A new write tool needs backend changes only: label its input fields and give it a title.
- Card values always come from the exact stored tool call plus the database. The model never writes card text.
- The card is in the language the AI is replying in (`en`, `ms`, `zh`).
- `GATED_WRITE_TOOLS`, `APPROVAL_CARD_FEATURE`, `X-Client-Features` and `client-features.ts` are removed; the model is always offered every tool.

## Non-goals

- An AI-written note on the card (considered and dropped; easy to add later as a clearly secondary line).
- "Before → after" values on update cards (a per-tool `build` can add it later).
- Editing a pending call's values from the card.
- Any change to how approvals are answered (`POST /ai/chat {approvals}`), stored, superseded or retried.

## Anti-goals (a failure even if it works)

- A card that can disagree with the call that will run (any model-written card text).
- A write tool field the user never sees on the card (a hidden change).
- Any change to what the model sees: tool definitions sent to the model may only change by the new `lang` field; replayed history must stay identical (Anthropic thinking blocks, prompt cache).
- Approving being blocked because a card could not be built.

## Approaches considered

1. **Per-tool card builders in the backend.** One function per write tool. Flexible, but every tool is hand-written and nothing checks that a field was left out.
2. **Model-written card text** (in the tool args, validated by zod). Rejected: zod checks shape, not truth; a mistaken or manipulated model could describe a delete as a small add. The tool's `outputSchema` was also considered and rejected: output exists only after the call runs, the card is needed before.
3. **Labels on the input schema fields + one generic builder + optional per-tool override** — **chosen**. Field labels (in three languages) live in a separate zod registry, so they never reach the model. One builder walks the stored args; a per-tool `build` handles lists. A unit test fails if any write tool field has no label, which is stricter than approach 1.

The SDK's `tool-approval-request` chunk has an undocumented `approvalDescriptor` field; it is not used, because it is not part of the stored tool part and not documented.

## Design

### Card format (`src/schemas/approval-card.schema.ts`)

```ts
type TCardRow =
  | { kind: "text";  label: string; value: string }
  | { kind: "money"; label: string; value: number }   // app formats with the user's currency
  | { kind: "date";  label: string; value: string };  // ISO local datetime; app formats

type TCardItem = {            // one record in a multi-record add/delete
  name: string; amount: number; isExpense: boolean;
  category: string | null; date: string | null;
};

type TApprovalCard = {
  toolCallId: string;
  title: string;
  destructive: boolean;       // drawn in red (delete tools)
  rows: TCardRow[];
  items: TCardItem[];
};
```

It is sent as an AI SDK data part on the assistant message: `{ type: "data-approval-card", id: <toolCallId>, data: TApprovalCard }`. Data parts are stored with the message (so the card survives reopening the chat), are not sent to the model by `convertToModelMessages`, and a later part with the same `id` replaces the earlier one.

### Field labels (`cardField` registry)

`cardField = z.registry<TCardFieldMeta>()`, separate from zod's global registry, so `z.toJSONSchema` (what the model sees) never includes it.

```ts
type TLocalized = { en: string; ms: string; zh: string };
type TCardFieldMeta = {
  label: TLocalized;
  kind?: "text" | "money" | "date";          // default "text"
  ref?: "category" | "recurring" | "budget" | "expense";  // id → name from the DB
  nullLabel?: TLocalized;                     // e.g. category null → "Overall"
  values?: { true: TLocalized; false: TLocalized };  // booleans, e.g. Resume / Pause
};
```

Usage: `amount: z.number().positive().describe("…").register(cardField, { label: LABELS.amount, kind: "money" })`. `.register` must be the last call on the field's own chain: zod's `.describe()` returns a new schema, which would drop the registry entry; `.optional()` / `.nullable()` / `.default()` wrappers applied afterwards are fine, the builder unwraps them. Shared label texts live in `src/constants/approval-card.ts` (`LABELS`, `CARD_TITLES`).

### Language

Every write tool's input gets `lang: z.string().max(8).optional()` with a description telling the model to set it to the language of its reply: `en`, `ms` or `zh`. It is a plain string, not an enum, so a stray value such as `"fr"` can never make the tool call fail validation; anything other than `ms` / `zh` (case-insensitive) means English. The prompt gets one rule saying the same, plus a rule that the AI replies only in English, Malay or Simplified Chinese: the language of the user's latest message when it is one of these, otherwise English. So the reply, the card and the app's own languages always match. Every write tool's `execute` destructures `lang` away and never passes it to the database (`addRecurring` spreads its input into the insert today; `updateRecurring` spreads `fields`).

Adding `lang` changes the tool definitions the model sees, so the prompt cache prefix changes once at deploy; accepted (removing the "update the app" prompt line changes it anyway). Old stored tool calls have no `lang` and still validate because it is optional; no `migrations/` script is needed for stored sessions.

### Card specs and the builder (`src/services/ai/approval/`)

- `card-specs.ts`: one entry per write tool — `{ title: TLocalized; destructive: boolean; build?: (input, ctx) => Promise<Pick<TApprovalCard,"rows"|"items">> }` — typed against the agent's tool names.
- `card.service.ts`:
  - `buildApprovalCards(c, calls: { toolCallId, toolName, input }[])` builds every card of one step, each in the language of its own call's `lang`: it parses each input with the tool's input schema, collects every `ref` id across the calls, resolves them with one query per ref type (`.in("id", ids).eq("user_id", userId)` on the user-scoped client, so RLS applies too), then builds each card. The whole build has a 3-second timeout; on timeout no cards are sent for that step.
  - Generic build: for each top-level input field in schema order (all write tool inputs are flat objects; `updateRecurring`'s `fields` is only a rest-destructure in `execute`), skipping `lang` and `undefined` values, unwrap to the registered field and make one row: `ref` → resolved name, or `#<id>` when not found or not the user's; `null` → `nullLabel` or `—`; boolean → `values` label or a localized Yes/No; `kind` money/date → typed row; an array or object without an override → its JSON text; anything else → text. An unlabelled field still shows, labelled with its raw key. (`setBudget.category` is a category id or null, so it uses `ref: "category"` with `nullLabel`.)
  - Ref names: category → `expense_category.name`; recurring → `recurring.name`; budget → its category name, or the localized "Overall" when its category is null; expense → `expense.name`.
  - Overrides: `addExpense` → `items` from `expenses` (category names resolved); `deleteExpense` → `items` from the rows found for `ids`, plus a text row listing ids not found.
- A tool without a spec, or a builder error, logs and produces no card for that call.

### Delivery (`run.service.ts`)

`startChatRun` pipes the agent's UI stream through `withApprovalCards` before teeing it, so the client and the saved reply get the same chunks:

- It remembers `tool-input-available` chunks (toolCallId → toolName, input).
- It collects `tool-approval-request` chunks during a step, and before forwarding that step's `finish-step` (or at the end of the stream), it builds those calls' cards in one `buildApprovalCards` call and emits one `data-approval-card` chunk per card.
- Card-building failure never fails the stream.

Cards stay in the message after the call is approved, denied or superseded; the app only shows a card while its tool part is `approval-requested`. A retry that re-runs the model gets new `toolCallId`s and therefore new cards; a replaced failed reply takes its old cards with it. On a continuation, the earlier cards stay and new ones are appended. A test with the real `readUIMessageStream` proves an injected `data-approval-card` chunk ends up as a stored part.

`TChatMessage` becomes `UIMessage<TChatMessageMetadata, { "approval-card": TApprovalCard }, InferUITools<TChatTools>>`, and `loadHistory` passes `dataSchemas: { "approval-card": approvalCardSchema }` to `validateUIMessages`.

### Removed (backend)

`GATED_WRITE_TOOLS`, `APPROVAL_CARD_FEATURE`, `CLIENT_FEATURES_HEADER`, `src/utils/client-features.ts` and its test, `X-Client-Features` from CORS `allowHeaders`, the `features` parameter of `chatAgent` and wherever the handler parses the header, and the prompt line "Only the tools you are given exist… tell the user to update the app". Docs: `docs/chat-api.md` (the header goes; the `data-approval-card` part is documented), `AGENTS.md`.

### App (Kotlin)

- `UIPart.ApprovalCard(id, card)` parsed from `data-approval-card` parts (lenient; an unparseable card becomes `UIPart.Other`). `ChunkApplier` handles `data-approval-card` chunks: replace the part with the same `id`, else append. `toDisplayParts` ignores it.
- `PendingApproval` gets `card: ApprovalCard?`, matched to the tool part by `toolCallId` in `pendingApprovalsOf`.
- A row with an unknown `kind` (a newer backend) is shown as text with its value as a string; an unknown item field is ignored.
- `ApprovalCardTile` (exists today, taking the old model) is rewritten to take the new card: title; rows (`money` with the user's currency symbol, `date` with the app's date format); items in transaction-row style; error colour when `destructive`.
- No card → today's generic `key: value` tile (input fields except `lang`), titled with the existing `agent_pending_generic` string and the tool name, so approving always works.
- Removed: `ApprovalCards.kt` (`ApprovalLookup`, `approvalCardOf`, `RepositoryApprovalLookup`), `ApprovalSources.kt`, `DeleteApprovalRow.kt`, the add/update/delete branches and `updateFields` in `PendingActionPanel.kt`, `PendingApproval`'s per-tool accessors (`addItems`, `expenseIds`, …), `WriteTool` / `canonicalWriteTool` where only approval rendering used them, and `X-Client-Features` (`CLIENT_FEATURES`).

### Rollout

Either order is safe: the current app ignores `data-*` chunks and parts, and the new app without cards falls back to the generic tile. Backend first.

## Left to the builder

Exact translations (Malay and Chinese wording), the Compose layout details of the tile, test names.
