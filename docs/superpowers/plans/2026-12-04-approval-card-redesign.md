# Approval Card Redesign and Per-Record Skip Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cleaner approval cards (header with icon + subtitle, two-column details, totals, red deletes, keyboard-safe panel) and a real per-record × on `addExpense` / `deleteExpense` that skips just that record.

**Architecture:** The backend card gains `subtitle`, `icon`, `skippable` and `items[].index`. The app answers an approval with `drop: [indexes]`; the backend validates it against the stored call, stores it in `metadata.approvalDrops` in the same conditional update, and the two list tools skip those records at run time and report `skipped` in their result. The stored tool input is never changed.

**Tech Stack:** Hono on Cloudflare Workers, AI SDK `ai@7`, zod v4, vitest; Kotlin + Jetpack Compose, JUnit.

**Spec:** `docs/superpowers/specs/2026-12-04-approval-card-redesign-design.md` (backend repo). Mockups: https://claude.ai/artifact/VK8J3TAFMVU1dHUyNxJcaR

## Global Constraints

- Worktrees: backend `C:\vscode\expense-tracker-hono-card-redesign` (branch `feat/approval-card-redesign` from origin/main 49e67ca); app `C:\vscode\expense-tracker-kotlin-card-redesign` (branch `feat/approval-card-redesign` from origin/master 5548526). Never touch `C:\vscode\expense-tracker-hono` or `C:\vscode\expense-tracker-kotlin`.
- No push to `main` / `master`, no merge: finish with one PR per repo for the user to review.
- The stored tool input is never rewritten; the app can only leave records out (by index into the stored list), never add or change one. Tool keys never change.
- All new card fields (`subtitle`, `icon`, `skippable`, `items[].index`) and `metadata.approvalDrops`, `drop`, `skipped` are optional on read: old stored cards, messages and tool outputs must still validate (no `migrations/` script).
- `drop`: unique non-negative ints, max 50, only with `approve: true`, only on `addExpense` / `deleteExpense`; 422 for another tool, an index ≥ the stored list length, duplicates, or all indexes. Never required.
- Card icons: `add` | `edit` | `delete` | `recurring` | `budget` exactly; subtitles and icons per the spec's table; subtitles localized en/ms/zh in `src/constants/approval-card.ts` like titles.
- `chatInstructions()` and the write tools' input JSON schemas stay unchanged (the model sees nothing new except `skipped` in two tool results).
- hono: `npm test`, `npm run typecheck`, `npm run lint` gain no errors (lint baseline: run it once at the start and record it); AGENTS.md › Code rules (no casts, types in `src/types/`, ≤300-line files, functions ≤50 lines). `expense.tools.ts` is 254 lines: move `addExpense` / `deleteExpense` into `src/services/ai/tools/expense-write.tools.ts` if it would pass 300.
- kotlin: `./gradlew :app:testDebugUnitTest :app:assembleDebug :app:compileDebugAndroidTestKotlin` green; no `!!`, no unchecked casts, files ≤ ~300 lines; new strings in `values/`, `values-ms/`, `values-zh-rCN/`.
- Every commit message ends with `Co-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>`.

## Review Focus

1. A `deleteExpense` with a duplicated id and one not-found id: items are one per distinct found id, dropping the duplicate's item deletes neither copy, the not-found id has no item — Task 1 (`delete items follow ids order, one per distinct found id`), Task 3 (`dropping a duplicated id skips every copy`).
2. Continuation fails after the approval, then Retry: the same records are skipped, nothing skipped is written — Task 3 (`approvalDrops survives the continuation save`, `retry continue applies stored drops`).
3. The AI never claims a skipped record was saved: its tool result carries `skipped` — Task 3 (`addExpense returns skipped names and writes only kept rows`).
4. Old stored pending card (no indexes) on the new app: approve/reject whole works, no per-row × — Task 4 (`card without skippable has no droppable rows`).
5. Keyboard open with a tall card: the first card's title and the buttons stay visible — Task 5 (manual check in the PR; layout uses the space above the keyboard).

---

## Backend

### Task 1: Card format additions

**Files:** Modify `src/schemas/approval-card.schema.ts`, `src/types/approval-card.ts`, `src/constants/approval-card.ts`, `src/services/ai/approval/card-specs.ts`, `card.service.ts` (and `card-generic.service.ts` if the subtitle needs it). Test: `__tests__/services/ai/approval/card.service.test.ts`, `card-specs.test.ts`, `__tests__/schemas/approval-card.schema.test.ts`.

**Interfaces — produces:** `approvalCardSchema` with optional `subtitle: string | null`, `icon: "add"|"edit"|"delete"|"recurring"|"budget"`, `skippable: boolean`, `items[].index: number`; `TCardSpec` gains `icon`, optional `subtitle(input, ctx): string | null`, optional `skipList: "expenses" | "ids"`; `CARD_SUBTITLES` (localized: "N records", "N records · can't be undone", "Monthly").

- [ ] **Step 1: Failing tests:** `card has icon and subtitle per spec table` (setBudget → icon budget, subtitle "Bulanan" in ms; addRecurring → recurring, subtitle = input name; deleteBudget overall → "Overall"); `add items carry their index` (two expenses → indexes 0,1; `skippable: true`); `delete items follow ids order, one per distinct found id` (ids `[5,9,5,7]`, 7 not found → items for 5 (index 0) and 9 (index 1) only, "Not found #7" row, subtitle "2 records · can't be undone"); `non-list tools are not skippable`; `old card without new fields still parses`; coverage test: every spec has an `icon`.
- [ ] **Step 2:** `npm test -- approval` → FAIL. **Step 3:** implement. **Step 4:** `npm test && npm run typecheck && npm run lint` → PASS. **Step 5:** commit `feat: card icon, subtitle and skippable items`.

### Task 2: The `drop` contract

**Files:** Modify `src/schemas/ai.ts` (`approvalsSchema` item gains `drop`; `chatMetadataSchema` gains `approvalDrops: z.record(z.string(), z.array(z.number().int().nonnegative()))` optional), `src/services/ai/chat/approval.service.ts` (validate, store with the approval), `src/types/ai.ts`. Test: `__tests__/services/ai/chat/approval.service.test.ts`, `__tests__/schemas/ai.test.ts`.

**Interfaces — produces:** `metadata.approvalDrops` on the stored assistant message; a helper `approvalDropsOf(message: TChatMessage | undefined): ReadonlyMap<string, number[]>` (in `approval.service.ts`) used by Task 3.

- [ ] **Step 1: Failing tests:** `drop is stored with the approval in one update`; `drop on a non-list tool is 422`; `drop index out of range is 422`; `duplicate drop indexes are 422`; `drop covering every index is 422`; `drop with approve false is 422`; `approval without drop stores no approvalDrops`; `approvalDropsOf reads stored drops` (and returns an empty map for old messages).
- [ ] **Step 2:** FAIL. **Step 3:** implement — the list length comes from the stored part's input (`expenses.length` / `ids.length`), the spec's `skipList` names the field; drops go into `metadata` of the message passed to `updateIfUnchanged` (its `contains` match unchanged). **Step 4:** PASS + typecheck + lint. **Step 5:** commit `feat: approve with dropped records`.

### Task 3: Skip at run time; docs

**Files:** Modify `src/types/common.ts` (`TAuthVariables.approvalDrops?: ReadonlyMap<string, number[]>`), `src/handlers/ai.handler.ts` (after `prepareTurn` / `prepareRetry`: `c.set("approvalDrops", approvalDropsOf(<last assistant message of the run's messages>))`), `src/services/ai/tools/expense.tools.ts` (or the new `expense-write.tools.ts`), `src/schemas/expense.ts` (output schemas of add/delete gain optional `skipped`), `docs/chat-api.md`, `AGENTS.md`, `src/types/*` as needed. Test: `__tests__/services/ai/tools/expense-write.tools.test.ts`, `__tests__/services/ai/chat/run.service.test.ts`.

- [ ] **Step 1: Failing tests:** `addExpense returns skipped names and writes only kept rows` (expenses lunch/coffee/parking, drops `[1]` → insert called with lunch+parking, result `skipped: ["coffee"]`); `deleteExpense skips dropped ids` (ids `[5,9]`, drop `[0]` → delete `.in("id",[9])`, `skipped: [5]`); `dropping a duplicated id skips every copy` (ids `[5,9,5]`, drop `[0]` → deletes only 9); `no drops runs everything unchanged`; `approvalDropsOf survives the continuation save` (readReply with a base message carrying `metadata.approvalDrops` → the saved reply still has it); `retry continue applies stored drops` (the handler/prepare path sets `c.var.approvalDrops` from the stored message — test the helper that picks the message plus the tool reading `c.var`); `input JSON schemas unchanged` (write tools' `z.toJSONSchema` has no new keys).
- [ ] **Step 2:** FAIL. **Step 3:** implement. Docs: `docs/chat-api.md` documents `drop`, the 422 cases, the new card fields and `skipped`; AGENTS.md one bullet in "Chat sessions" (drops stored in `metadata.approvalDrops`, read via `c.var.approvalDrops`, stored input never rewritten). **Step 4:** PASS + typecheck + lint. **Step 5:** commit `feat: skip dropped records when running approved calls`.

## App

### Task 4: Parse new fields; drop state and request

**Files:** Modify `feature/agent/ai/ApprovalCard.kt` (subtitle, icon, skippable, items[].index — all optional), `AgentViewModel.kt` / `AgentUiState.kt` (dropped indexes per approval id; toggle; cleared when pending approvals change), the approval request builder (`AgentRequests.kt`: `drop`, and `approve:false` for fully skipped), and a pure `confirmLabelOf(...)` for button text. Test: `ApprovalCardTest.kt`, `AgentMessageTest.kt`, a new `ApprovalAnswerTest.kt`.

- [ ] **Step 1: Failing tests:** `parses subtitle icon skippable and item index`; `card without skippable has no droppable rows`; `unknown icon falls back to generic`; `confirm sends drop for partly skipped and reject for fully skipped` (two approvals); `confirm label` cases (one change with 3 items, 1 skipped → "Confirm 2 records"; several changes with one fully skipped → "Confirm 1"; all skipped → "Nothing to save"; no items → "Confirm").
- [ ] **Step 2:** `./gradlew :app:testDebugUnitTest --tests "spend.wise.feature.agent.*"` → FAIL. **Step 3:** implement. **Step 4:** full command from Global Constraints → green. **Step 5:** commit `feat: skip single records on approval cards`.

### Task 5: Redesigned tile and panel

**Files:** Modify `feature/agent/ApprovalCardTile.kt`, `PendingActionPanel.kt`, string resources (3 locales). Update androidTests `PendingActionPanelTest.kt`, `PanelKeyboardCheckTest.kt` to compile and cover per-row skip.

Look per the mockups: header (icon chip by `icon`, bold title, subtitle, header ×), rows as a two-column table with dividers and the money value bold, items as transaction rows with a per-row × / Undo when `skippable` (skipped: struck through, muted, "Skipped · will not be saved"), total row (all expenses "Total spent", all income "Total income", mixed none; kept rows only), destructive: red title, chip and 1dp red border. Panel: "Review N change(s) · Nothing saved yet"; buttons "Cancel" / "Cancel all" and the `confirmLabelOf` text, disabled when nothing to save; height = the space available above the keyboard (e.g. `BoxWithConstraints` within the IME-padded column), scroll from the top, buttons outside the scroll.

- [ ] **Step 1:** androidTest `skip row shows undo and updates total` (compile-only gate here). **Step 2:** implement. **Step 3:** full command → green. **Step 4:** commit `feat: redesigned approval cards`.

### Task 6: Verify and open PRs

- [ ] **Step 1:** Install the debug build on `adb -s bf5381fc` with `./gradlew :app:installDebug` (never uninstall or `pm clear`). If taps are blocked, say so; the user checks by hand.
- [ ] **Step 2:** Push both branches; open one PR per repo with: what changed, the mockup link, rollout order (backend first), and a manual checklist: add 3 expenses and skip one; delete 2 with one duplicate id; keyboard open on a tall card; old pending card from v1.15.0 still approves.
