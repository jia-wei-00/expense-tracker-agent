# Approval card redesign and per-record skip — design

Date: 2026-12-04. Repos: `expense-tracker-hono` (backend) and `expense-tracker-kotlin` (app). Builds on `2026-12-04-approval-cards-design.md` (server-described cards, shipped in backend #4 / app #2, v1.15.0).
Mockups: https://claude.ai/artifact/VK8J3TAFMVU1dHUyNxJcaR (Add recurring, Add records, Two changes, Skip one record).

## Why

On a phone the shipped cards look messy: the title is just another grey line, details are `Label: value` lines in small grey text, and with the keyboard open the card title scrolls out of view. An add-records card with two records has a single × that removes both, which reads like a bug. The owner wants a cleaner card and a real × per record on add and delete, so one wrong record can be skipped without rejecting the rest.

## Goals

- Each card has a header (icon chip, bold title, subtitle, a × that removes the whole change), details as a two-column table (label left, value right), items as transaction rows, and a total row for add/delete record lists.
- Delete cards are red (title, chip, border); the subtitle says it can't be undone.
- Panel header "Review N change(s) · Nothing saved yet"; buttons "Cancel" / "Confirm", or "Cancel all" / "Confirm N" with several changes, or "Confirm K record(s)" for one change with records.
- With the keyboard open the panel fits the space above it, scrolls from the top (the first card's title is visible) and keeps its buttons visible.
- On `addExpense` and `deleteExpense`, each record row has its own ×: the row is struck through ("Skipped · will not be saved") with an Undo; Confirm runs the stored call without the skipped records.

## Non-goals

- Editing a record's values from the card.
- Per-record skip on any tool other than `addExpense` and `deleteExpense` (`updateExpense` changes one record per call; its header × already removes just that one).
- Showing past (answered) cards in chat history.
- The Qwen model switch (separate, later).

## Anti-goals

- The app able to add or change what a write does (it may only leave records out).
- Any change to what the model sees in its own past calls: the stored tool input stays exactly as the model produced it (Anthropic replay); skipped records are reported in the tool result.
- A skip that runs twice or is lost on retry: the skip list must survive a failed continuation and its retry.
- The AI saying a skipped record was saved.

## Approaches considered (per-record skip)

1. **The app sends a drop list; the backend skips those records at run time and keeps the stored call unchanged** — chosen. Safe (only removal, by index into the stored call), keeps one tap and one tool call per batch.
2. **The backend rewrites the stored tool input** without the dropped records — rejected: changes model-produced history that is replayed to Anthropic.
3. **One tool call per record** (no arrays in add/delete) — rejected: N tool calls and N cards for a 10-line receipt, more tokens, and a stored-history migration.

## Design

### Card format additions (backend `approvalCardSchema`, app parser)

```ts
{
  …existing (toolCallId, title, destructive, rows, items),
  subtitle: string | null,                                         // "testing", "2 records", "Food"
  icon: "add" | "edit" | "delete" | "recurring" | "budget",        // chip glyph; app falls back to a generic glyph for unknown values
  items: [{ …existing (name, amount, isExpense, category, date), index: number }], // index into the stored call's list
  skippable: boolean,                                              // rows may carry their own ×
}
```

All four new fields are optional on read (old stored cards still validate and render: no subtitle, generic icon, no per-row ×). Per tool (subtitle text localized en/ms/zh like titles):

| Tool | icon | subtitle | skippable |
|---|---|---|---|
| addExpense | add | "N records" | true |
| updateExpense | edit | the expense's name | false |
| deleteExpense | delete | "N records · can't be undone" | true |
| addRecurring | recurring | the recurring name (input `name`) | false |
| updateRecurring | recurring | the recurring item's name | false |
| setRecurringActive | recurring | the recurring item's name | false |
| deleteRecurring | delete | the recurring item's name | false |
| setBudget | budget | "Monthly" | false |
| deleteBudget | delete | the budget's category or "Overall" | false |

The card spec gains optional `icon`, `subtitle(input, ctx)` and `skipList` (the input field holding the list: `expenses` / `ids`). `icon` is required on the spec type, so the compiler checks every spec has one.

### Skip contract

`POST /ai/chat { sessionId, approvals: [{ callId, approve, drop? }] }`; `drop` is a list of unique non-negative integer indexes (max 50), only allowed with `approve: true` on a call whose spec has a `skipList`. 422 when: `drop` on any other tool, an index outside the stored list (`expenses.length` / `ids.length`), duplicates, or `drop` covering every index (the app sends `approve: false` itself when every row is skipped). `drop` is never required: the app sends it only for a card with `skippable: true`, so an old stored card (no indexes) is simply approved or rejected whole.

**What an index means.** `index` is the position in the stored call's list. `addExpense`: the position in `expenses`, one item per entry. `deleteExpense`: the position in `ids`; items are built in `ids` order, one per *distinct* found id, carrying the position of its first occurrence; ids not found get no item (they stay in the "Not found" row and cannot be dropped — deleting them does nothing anyway). At run time a dropped position is expanded to every position holding the same id, so a duplicated id is never deleted through its other copy.

Stored: the accepted drops go into the assistant message's metadata, `metadata.approvalDrops: { [toolCallId]: number[] }`, written in the same conditional update that records the approval (single-use as today; the update's `contains` match on the pending parts is unchanged). `chatMetadataSchema` gains it (optional). It survives the run: a continuation reads its stored message as the base of the reply and the final save spreads `reply.metadata`, so the drops stay on the message for a retry (a test pins this). Drops only matter on the paths that run approved calls (the approval continuation and a retry's "continue" plan); the "replace" plan only runs when no approved call is waiting.

Run time: the tools read drops through a per-request lookup, `c.var.approvalDrops` (the stored `metadata.approvalDrops` record, unset by default), which the chat handler sets from the last stored message after `prepareTurn` (approvals) / `prepareRetry` (continue plan) and before `startChatRun`; a tool reads `c.var.approvalDrops?.[toolCallId] ?? []`. `addExpense` / `deleteExpense` filter their stored list by it, run the rest, and return `{ ok, data, skipped }`: `data` holds only the rows actually written / deleted (the existing "Not found" error text is unchanged); `skipped` is the skipped expense names for `addExpense`, the skipped ids for `deleteExpense`. `skipped` is a new optional field on those two tools' output schemas (old stored outputs still validate; no migration) and reaches the model through `toModelOutput` (the whole sorted-key envelope). The prompt gets no new rule.

### App

- `ApprovalCard` parses `subtitle`, `icon`, `skippable` and `items[].index` (all optional).
- `PendingApproval` keeps a per-approval set of dropped indexes (UI state in the ViewModel keyed by the unique approval id, kept through Confirm and a failed request, cleared when the chat session changes). Confirm answers every pending approval in one request: `approve: true` with `drop` for an approval with skipped rows, `approve: false` for one whose rows are all skipped, `approve: true` for the rest.
- Button labels: one change with items → "Confirm K record(s)", K = kept rows; several changes → "Confirm N", N = changes not fully skipped; nothing left to approve → "Nothing to save", disabled; otherwise "Confirm".
- Tile: header row (chip by `icon`, title, subtitle, header ×), rows as a two-column table with dividers (money value bold), items as transaction rows with per-row × / Undo when `skippable`, total row for items (all expenses → "Total spent", all income → "Total income", mixed → no total), destructive styling. Exact look: the mockups.
- Panel: header "Review N change(s) · Nothing saved yet"; buttons as in Goals; height = the space actually available above the keyboard (not a fraction of the screen), scroll starts at the top, buttons outside the scroll.
- New strings in `values/`, `values-ms/`, `values-zh-rCN/`.

### Rollout

Backend first. The current app (v1.15.0) ignores the new card fields and never sends `drop`. The new app against the old backend: no `skippable`, so no per-row × (header × only).

## Left to the builder

Compose structure, chip colors per icon (mockup palette), Malay/Chinese wording of the new strings, how the drop lookup is threaded into the tools (it must be filled from the stored message before a tool executes), test names.
