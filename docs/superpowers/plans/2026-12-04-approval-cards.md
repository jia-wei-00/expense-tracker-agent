# Server-Described Approval Cards Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The backend builds one approval card per pending write-tool call and streams/stores it as a `data-approval-card` part; the app draws every card with one generic tile, and the `X-Client-Features` gating is removed.

**Architecture:** Write-tool input fields carry card labels (en/ms/zh) in a private zod registry (`cardField`) that never reaches the model. `buildApprovalCards` walks the stored args, resolves ids from the DB, and `withApprovalCards` injects the cards into the agent's UI stream before it is teed, so client and saved reply see the same parts. The Kotlin app parses the part and renders it; with no card it falls back to a `key: value` tile.

**Tech Stack:** Hono on Cloudflare Workers, AI SDK `ai@7.0.166`, zod v4, Supabase JS, vitest; Kotlin + Jetpack Compose, kotlinx.serialization, JUnit.

**Spec:** `docs/superpowers/specs/2026-12-04-approval-cards-design.md` (backend repo).

## Global Constraints

- Repos and branches:
  - **Backend:** worktree `C:\vscode\expense-tracker-hono-approval-cards`, branch `feat/approval-cards` from `origin/main`.
  - **App:** worktree `C:\vscode\expense-tracker-kotlin-approval-cards`, branch `feat/approval-cards` from `origin/master`.
  - Never touch `C:\vscode\expense-tracker-hono` (local `main`) or `C:\vscode\expense-tracker-kotlin` (local `master`); both hold the user's uncommitted work. The uncommitted `CACHE_KEY_VERSION` removal in `C:\vscode\expense-tracker-hono-local-first` is a separate decision; leave it alone.
- No push to `main` / `master`. Finish by pushing the feature branches and opening one PR per repo for the user to review.
- The model must see nothing new except the `lang` input field. Card labels never appear in a tool's JSON schema. Data parts never reach `convertToModelMessages`. `chatInstructions()` stays one static string.
- `lang` is `z.string().max(8).optional()`; `ms` / `zh` (case-insensitive) pick those languages, anything else is English. No write tool passes `lang` to the database.
- Data part name is exactly `approval-card` (chunk/part type `data-approval-card`, `id` = the tool call's `toolCallId`). Tool keys never change: `addExpense`, `updateExpense`, `deleteExpense`, `addRecurring`, `updateRecurring`, `setRecurringActive`, `deleteRecurring`, `setBudget`, `deleteBudget`.
- **Ref lookups** use the user-scoped client (`c.var.supabaseContext.supabase`) and filter `.eq("user_id", userId)`. An id not found shows as `#<id>`.
- **Build limits:** one query per ref type per step, and a 3000 ms timeout on a step's card build. On failure or timeout, no cards are sent and the stream continues.
- **hono checks:** `npm test`, `npm run typecheck`, `npm run lint` gain no errors. Tests are vitest in `__tests__/`, mirroring `src/`. Follow AGENTS.md › Code rules: no casts, named types in `src/types/` (`import type` only), ≤ 300-line files, functions ≤ 50 lines, `<name>.<kind>.ts` names in services/schemas.
- **kotlin checks:** `./gradlew :app:testDebugUnitTest` green; `:app:assembleDebug` and `:app:compileDebugAndroidTestKotlin` build after every task. No `!!`, no unchecked casts, files ≤ ~300 lines. New strings go in `values/`, `values-ms/` and `values-zh-rCN/`.
- **Device:** `adb -s bf5381fc`. Install with `./gradlew :app:installDebug`. Never uninstall `spend.wise` and never `pm clear` it.
- **Commits:** every commit message ends with `Co-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>`.

### Card copy (exact; `src/constants/approval-card.ts`)

| Key | en | ms | zh |
|---|---|---|---|
| title.addExpense | Add records | Tambah rekod | 添加记录 |
| title.updateExpense | Update record | Kemas kini rekod | 更新记录 |
| title.deleteExpense | Delete records | Padam rekod | 删除记录 |
| title.addRecurring | Add recurring | Tambah berulang | 添加定期记录 |
| title.updateRecurring | Update recurring | Kemas kini berulang | 更新定期记录 |
| title.setRecurringActive | Pause or resume recurring | Jeda atau sambung berulang | 暂停或恢复定期记录 |
| title.deleteRecurring | Delete recurring | Padam berulang | 删除定期记录 |
| title.setBudget | Set budget | Tetapkan bajet | 设置预算 |
| title.deleteBudget | Delete budget | Padam bajet | 删除预算 |
| label.name | Name | Nama | 名称 |
| label.amount | Amount | Jumlah | 金额 |
| label.category | Category | Kategori | 类别 |
| label.type | Type | Jenis | 类型 |
| label.date | Date | Tarikh | 日期 |
| label.dayOfMonth | Day of month | Hari dalam bulan | 每月日期 |
| label.status | Status | Status | 状态 |
| label.record | Record | Rekod | 记录 |
| label.recurring | Recurring | Berulang | 定期记录 |
| label.budget | Budget | Bajet | 预算 |
| label.notFound | Not found | Tidak dijumpai | 未找到 |
| value.expense / value.income | Expense / Income | Perbelanjaan / Pendapatan | 支出 / 收入 |
| value.resume / value.pause | Resume / Pause | Sambung / Jeda | 恢复 / 暂停 |
| value.yes / value.no | Yes / No | Ya / Tidak | 是 / 否 |
| value.overall | Overall | Keseluruhan | 总体 |

### Field → card meta

| Tool | Field | Meta |
|---|---|---|
| every write tool | `lang` | none (skipped) |
| `addExpense` | `expenses` | override (items) |
| `updateExpense` | `id` | `label.record`, `ref: "expense"` |
| `updateExpense` / `addRecurring` / `updateRecurring` | `name` | `label.name` |
| (same) | `amount` | `label.amount`, `kind: "money"` |
| (same) | `category` | `label.category`, `ref: "category"` |
| (same) | `is_expense` | `label.type`, `values: { true: value.expense, false: value.income }` |
| `updateExpense` | `spend_date` | `label.date`, `kind: "date"` |
| `addRecurring` / `updateRecurring` | `day_of_month` | `label.dayOfMonth` |
| `updateRecurring` / `setRecurringActive` / `deleteRecurring` | `id` | `label.recurring`, `ref: "recurring"` |
| `setRecurringActive` | `is_active` | `label.status`, `values: { true: value.resume, false: value.pause }` |
| `setBudget` | `category` | `label.category`, `ref: "category"`, `nullLabel: value.overall` |
| `setBudget` | `amount` | `label.amount`, `kind: "money"` |
| `deleteBudget` | `id` | `label.budget`, `ref: "budget"` |
| `deleteExpense` | `ids` | override (items) |

`destructive: true` only for `deleteExpense`, `deleteRecurring` and `deleteBudget`.

## Review Focus

1. **The model sends no `lang`, or an odd one like `"fr"` / `"ZH"`:** the call still validates and runs, and the card is English or Chinese respectively. Tests: Task 2 (`unknown lang falls back to English`, `lang is case-insensitive`); Task 1 (`any lang string passes the input schema`).
2. **Stored chats from before this change** (no card parts, no `lang`): they still load, and their pending approvals show the fallback tile. Tests: Task 3 (`history without cards loads`); Task 5 (`approval without card gets null card`); Task 6 (`fallback tile lists input without lang`).
3. **Two write calls in one step, one with a bad ref:** both get cards, matched by `toolCallId`, and the bad id shows `#id`. Tests: Task 2 (`two calls in one step share one query per ref type`, `missing id shows #id`); Task 5 (`cards match approvals by toolCallId`).
4. **A continuation that stops for approval again:** the earlier card stays and the new card is appended to the same assistant message. Test: Task 3 (`continuation keeps earlier cards and adds the new one`).
5. **The card chunk arrives after the approval panel is already showing:** the panel switches from the fallback to the real card without a reload. Test: Task 5 (`card chunk after approval request attaches to pending approval`).

---

## Backend (`C:\vscode\expense-tracker-hono-approval-cards`)

### Task 1: Card schema, field labels and `lang`

**Files:**
- Create: `src/schemas/approval-card.schema.ts`, `src/constants/approval-card.ts`, `src/types/approval-card.ts`
- Modify: `src/schemas/expense.ts`, `src/schemas/recurring.schema.ts`, `src/schemas/budget.schema.ts`, `src/services/ai/tools/expense.tools.ts`, `src/services/ai/tools/recurring.tools.ts`, `src/services/ai/tools/budget.tools.ts`, `src/services/ai/prompts/chat.prompt.ts`
- Test: `__tests__/schemas/approval-card.schema.test.ts`, `__tests__/services/ai/tools/lang.test.ts`, `__tests__/services/ai/prompts/chat.prompt.test.ts`

**Interfaces:**
- Produces:
  - **From `schemas/approval-card.schema.ts`:**
    - `approvalCardSchema` (zod for `TApprovalCard`, shape in the spec, including `toolCallId`);
    - `cardField = z.registry<TCardFieldMeta>()`;
    - `cardLangSchema = z.string().max(8).optional().describe("The language of your reply to the user: en, ms or zh. The approval card is shown in it.")`.
  - **From `types/approval-card.ts`:** `TLocalized`, `TCardLang = "en" | "ms" | "zh"`, `TCardFieldMeta`, `TCardRef = "category" | "recurring" | "budget" | "expense"`, `TCardRow`, `TCardItem`, `TApprovalCard` (via `z.infer`).
  - **From `constants/approval-card.ts`:** `CARD_TITLES`, `CARD_LABELS`, `CARD_VALUES` (exact copy table above), `CARD_BUILD_TIMEOUT_MS = 3000`.
  - **Schemas:** every write tool input schema gets `lang: cardLangSchema` and the field meta table above.

- [ ] **Step 1: Write the failing tests**
  - `approval card schema accepts the spec shape and rejects a row without label`.
  - `card labels never appear in the tool JSON schema`: for each write input schema, `JSON.stringify(z.toJSONSchema(schema))` does not contain `"Jumlah"` / `"金额"` and does not contain `"label"`.
  - `every labelled field is readable through its wrappers`: `cardField.get(unwrap(updateRecurringSchema.shape.amount))?.kind === "money"`. The `unwrap` helper comes from Task 2; until then, unwrap `ZodOptional` / `ZodNullable` inline in the test.
  - `any lang string passes the input schema`: `setBudgetSchema.parse({ category: null, amount: 5, lang: "fr" })` succeeds.
  - `lang never reaches the database`: call `addRecurring` and `updateRecurring` `execute` with `lang: "ms"` against a fake Supabase client that records `insert` / `update` arguments. Assert the recorded objects have no `lang` key. Do the same for every other write tool's recorded write.
  - Prompt tests:
    - `prompt tells the model to set lang`: `chatInstructions()` contains `"lang"`.
    - `prompt limits replies to three languages`: it contains `English, Malay or Simplified Chinese`.
- [ ] **Step 2:** `npm test -- approval-card lang chat.prompt` → FAIL.
- [ ] **Step 3: Implement.**
  - `.register(cardField, …)` is the last call on each field's own chain, after `.describe()`.
  - A shared field such as `dayOfMonth` is registered once, and `.optional()` goes outside the registration.
  - Destructure `lang` out in every write tool's `execute`.
  - Add two prompt rules under Rules, worded exactly:
    - `- Reply only in English, Malay or Simplified Chinese: use the language of the user's latest message when it is one of these, otherwise English.`
    - `- Every write tool takes "lang": set it to the language you are replying in ("en", "ms" or "zh").`
- [ ] **Step 4:** `npm test && npm run typecheck && npm run lint` → PASS, no new errors.
- [ ] **Step 5:** Commit `feat: card labels and lang on write tool inputs`.

### Task 2: Card builder

**Files:**
- Create: `src/services/ai/approval/card-specs.ts`, `src/services/ai/approval/card.service.ts`, `src/services/ai/approval/card-refs.service.ts`, `src/utils/card-field.ts`
- Modify: `src/types/approval-card.ts`
- Test: `__tests__/services/ai/approval/card.service.test.ts`, `__tests__/services/ai/approval/card-specs.test.ts`, `__tests__/utils/card-field.test.ts`

**Interfaces:**
- Consumes: Task 1 exports.
- Produces:
  - **`utils/card-field.ts`:**
    - `unwrapField(schema: z.ZodType): z.ZodType` peels `ZodOptional`, `ZodNullable` and `ZodDefault`.
    - `cardLangOf(value: unknown): TCardLang`.
    - `localize(text: TLocalized, lang: TCardLang): string`.
  - **`card-specs.ts`:** `cardSpec<S extends z.ZodObject>(spec: TCardSpec<S>): TCardSpec<S>` and `APPROVAL_CARD_SPECS`, one entry per write tool key. Each entry is `{ schema, title: TLocalized, destructive: boolean, refs?: (input) => Partial<Record<TCardRef, number[]>>, build?: (input, ctx: TCardContext) => Promise<TCardBody> }`.
  - **`card-refs.service.ts`:** `resolveRefs(supabase: TSupabaseClient, userId: string, ids: Record<TCardRef, number[]>): Promise<TRefNames>`.
    - `TRefNames = Record<TCardRef, Map<number, string>>`.
    - A budget whose category is null resolves to the sentinel `null`, which the builder renders as `value.overall`. Implementers can instead pick a `Map<number, string | null>`; it must be documented in `types`.
  - **`card.service.ts`:** `buildApprovalCards(c: TContext, calls: TPendingCall[]): Promise<TApprovalCard[]>`.
    - `TPendingCall = { toolCallId: string; toolName: string; input: unknown }`.
    - It skips (and `console.error`s) calls with no spec or whose input fails the spec's schema.
  - **`types/approval-card.ts`:** adds `TCardSpec`, `TCardBody = Pick<TApprovalCard, "rows" | "items">`, `TCardContext = { lang; names: TRefNames; supabase; userId }`, `TPendingCall`, `TRefNames`.

- [ ] **Step 1: Write the failing tests.** Use a fake Supabase client that records `from`, `in` and `eq` calls and returns canned rows.
  - `setBudget card`: input `{ category: 3, amount: 500, lang: "ms" }` with category 3 = "Makanan" gives title `Tetapkan bajet`, rows `[{kind:"text",label:"Kategori",value:"Makanan"},{kind:"money",label:"Jumlah",value:500}]`, `destructive: false`.
  - `overall budget`: `category: null` gives a row whose value is `Overall`.
  - `missing id shows #id`: category 99 not returned gives value `#99`.
  - `setRecurringActive false reads Pause`.
  - `unknown lang falls back to English`: `lang: "fr"` gives English. `lang is case-insensitive`: `"ZH"` gives `设置预算`.
  - `unlabelled field shows raw key`: a test-only spec with an unregistered `note` field gives the row `{kind:"text",label:"note",value:"x"}`.
  - `addExpense items`: two expenses give two `items` with the category names resolved, `date` = `spend_date`, and `rows: []`.
  - `deleteExpense items and not found`: ids `[1,2]`, where only 1 exists, gives one item plus the row `{label:"Not found", value:"#2"}`, `destructive: true`.
  - `two calls in one step share one query per ref type`: `setBudget` plus `addRecurring` (both reference categories) make exactly one `expense_category` query, and every query has `eq("user_id", <id>)`.
  - `every write tool has a spec and every field a label`: for every tool in `chatAgent`'s map with `needsApproval` set, `APPROVAL_CARD_SPECS[name]` exists. Every top-level field of `spec.schema` except `lang` has a `cardField` entry with all three languages, unless the spec has `build`. The map is built the way `chatAgent` builds it; a test helper that builds the tool maps with a stub context is fine.
- [ ] **Step 2:** `npm test -- approval card-field` → FAIL.
- [ ] **Step 3: Implement.** The generic build follows the spec's "Generic build" rules. `buildApprovalCards` parses each input with `spec.schema.safeParse`, collects ref ids (field `ref`s plus `spec.refs`), calls `resolveRefs` once, and builds each card in that call's own `cardLangOf(input.lang)`.
- [ ] **Step 4:** `npm test && npm run typecheck && npm run lint` → PASS.
- [ ] **Step 5:** Commit `feat: build approval cards from tool calls`.

### Task 3: Stream cards with the reply and store them

**Files:**
- Create: `src/services/ai/approval/card-stream.service.ts`
- Modify: `src/services/ai/chat/run.service.ts` (`startChatRun`), `src/types/ai.ts` (`TChatMessage`), `src/services/ai/chat/message.service.ts` (`loadMessages`)
- Test: `__tests__/services/ai/approval/card-stream.service.test.ts`, `__tests__/services/ai/chat/message.service.test.ts`

**Interfaces:**
- Consumes: `buildApprovalCards`, `approvalCardSchema`, `CARD_BUILD_TIMEOUT_MS`.
- Produces:
  - `withApprovalCards(stream: ReadableStream<UIMessageChunk>, build: (calls: TPendingCall[]) => Promise<TApprovalCard[]>, timeoutMs?: number): ReadableStream<UIMessageChunk>`.
  - `TChatMessage = UIMessage<TChatMessageMetadata, { "approval-card": TApprovalCard }, InferUITools<TChatTools>>`.

- [ ] **Step 1: Write the failing tests** (chunk streams built by hand, as in `run.service.test.ts`).
  - `emits a card after the approval request, before finish-step`: given the chunks `start, tool-input-available(c1, setBudget), tool-approval-request(c1), finish-step, finish`, the output has `data-approval-card{id:"c1"}` immediately before `finish-step`. `build` receives `[{toolCallId:"c1", toolName:"setBudget", input}]`.
  - `stored reply holds the card part`: piping that output through the real `readReply` gives a reply with a part of type `data-approval-card`, id `c1`.
  - `build failure passes the stream through unchanged`: `build` rejects, and the output equals the input.
  - `slow build times out`: `build` never resolves with `timeoutMs` = 50. The output equals the input and the stream ends.
  - `continuation keeps earlier cards and adds the new one`: `readReply` with a base message holding card `c1` plus a stream that requests `c2` ends with both card parts.
  - `history without cards loads` and `history with a card loads`: call `loadMessages` with a fake client returning stored rows, each with and without a `data-approval-card` part. Both validate. A card part with a missing `title` throws.
  - `model messages ignore approval card parts`: `convertToModelMessages(toModelHistory([msgWithCard]))` deep-equals the same call on the message without the card part.
- [ ] **Step 2:** `npm test -- card-stream message.service` → FAIL.
- [ ] **Step 3: Implement.**
  - `withApprovalCards` is a `TransformStream`.
    - It remembers `tool-input-available` (toolCallId → toolName and input).
    - It queues ids from `tool-approval-request` and forwards every chunk as it comes.
    - On `finish-step`, and in `flush` if calls are still queued, it awaits `build` raced against the timeout, then enqueues the cards before `finish-step`.
  - In `startChatRun`, wrap the agent stream as `withApprovalCards(stream, (calls) => buildApprovalCards(c, calls))` before `tee()`.
  - `loadMessages` passes `dataSchemas: { "approval-card": approvalCardSchema }`.
- [ ] **Step 4:** `npm test && npm run typecheck && npm run lint` → PASS.
- [ ] **Step 5:** Commit `feat: stream and store approval cards`.

### Task 4: Remove client-feature gating; docs

**Files:**
- Delete: `src/utils/client-features.ts`, `__tests__/utils/client-features.test.ts`
- Modify:
  - `src/constants/ai.ts`: remove `CLIENT_FEATURES_HEADER`, `APPROVAL_CARD_FEATURE` and `GATED_WRITE_TOOLS`.
  - `src/services/ai/agents/chat.agent.ts`: `chatAgent(c)` with no `features` and no `activeTools`; update its doc comment.
  - `src/handlers/ai.handler.ts`: drop the header parsing.
  - `src/routes/ai.route.ts`: CORS `allowHeaders: ["Content-Type", "Authorization"]`.
  - `src/services/ai/prompts/chat.prompt.ts`: delete the line `- Only the tools you are given exist. If a request needs a tool you do not have, tell the user to update the app.`
  - `docs/chat-api.md`: remove the header section; add a "Approval cards" section with the `data-approval-card` part shape, `id` = `toolCallId`, and "may be absent; fall back to the tool input".
  - `AGENTS.md`: replace the `X-Client-Features` bullet with one on approval cards: labels via `cardField` in the schemas, specs in `services/ai/approval/card-specs.ts`, the coverage test, and adding a write tool = labels + title + spec.
- Test: `__tests__/services/ai/prompts/chat.prompt.test.ts`

- [ ] **Step 1:** Prompt test `prompt does not mention updating the app`. Run → FAIL.
- [ ] **Step 2:** Make the changes above. `grep -rn "X-Client-Features\|GATED_WRITE_TOOLS\|client-features" src __tests__ docs AGENTS.md` prints nothing.
- [ ] **Step 3:** `npm test && npm run typecheck && npm run lint` → PASS.
- [ ] **Step 4:** Commit `refactor: offer every tool; drop X-Client-Features`.

## App (`C:\vscode\expense-tracker-kotlin-approval-cards`)

### Task 5: Parse cards

**Files:**
- Create: `app/src/main/java/spend/wise/feature/agent/ai/ApprovalCard.kt`
- Modify: `ai/UIMessage.kt` (new `UIPart.ApprovalCard`), `ai/ChunkApplier.kt`, `ai/AgentMessage.kt` (`PendingApproval.card`, `pendingApprovalsOf`, `toDisplayParts`)
- Test: `app/src/test/java/spend/wise/feature/agent/ai/ApprovalCardTest.kt`, `ChunkApplierTest.kt`, `AgentMessageTest.kt`, `UIMessageTest.kt`

**Interfaces:**
- Produces:
  - **Card model:** `data class ApprovalCard(val toolCallId: String, val title: String, val destructive: Boolean, val rows: List<CardRow>, val items: List<CardItem>)`, with `companion fun fromJson(json: JsonElement?): ApprovalCard?`.
    - It returns null when `title` or `toolCallId` is missing.
    - An unknown row `kind` becomes `CardRow.Text` with the value's string.
  - **Rows and items:** `sealed interface CardRow { val label: String; data class Text(label, value: String); data class Money(label, value: Double); data class Date(label, value: String) }` and `data class CardItem(val name: String, val amount: Double, val isExpense: Boolean, val category: String?, val date: String?)`.
  - **Message part:** `UIPart.ApprovalCard(val id: String, val card: ApprovalCard, val raw: JsonObject)`, whose `toJson()` returns `raw`.
  - **Pending approval:** `PendingApproval(approvalId, toolCallId, toolName, input, card: ApprovalCard?)`.

- [ ] **Step 1: Write the failing tests.**
  - `parses the spec card`: the JSON from the spec gives the expected model, with money as a `Double`.
  - `card without title is null`.
  - `unknown row kind becomes text`.
  - `card chunk after approval request attaches to pending approval`: apply `tool-input-available`, `tool-approval-request`, then `{type:"data-approval-card", id:"c1", data:{…}}`. Then `pendingApprovalsOf(listOf(message)).single().card?.title == "Set budget"`.
  - `card chunk with same id replaces the part`.
  - `cards match approvals by toolCallId`: two approvals plus two cards in reverse order are each matched correctly.
  - `approval without card gets null card`.
  - `stored message with card part round-trips`: `UIMessage.fromJson` → `toJson` keeps the part.
  - `card part is not displayed`.
- [ ] **Step 2:** `./gradlew :app:testDebugUnitTest --tests "spend.wise.feature.agent.ai.*"` → FAIL.
- [ ] **Step 3: Implement.** Keep the existing fields `toolName` and `input` on `PendingApproval`. Per-tool accessors are removed in Task 6.
- [ ] **Step 4:** Same command → PASS; `./gradlew :app:assembleDebug` builds.
- [ ] **Step 5:** Commit `feat: parse server approval cards`.

### Task 6: One generic card tile; remove per-tool code and the header

**Files:**
- Modify:
  - `feature/agent/ApprovalCardTile.kt`: rewrite to take `ApprovalCard`. Draw rows (money with `withSymbol(symbol)`, dates with the app's existing date display formatter) and items (as `TransactionRow`s, as the add-expense branch does today). Use `colorScheme.error` for the title when `destructive`.
  - `feature/agent/PendingActionPanel.kt`: one tile per pending approval, `approval.card ?: fallbackCard(approval)`. Remove `categoryRepo`, `lookup`, `expenses` and their call sites if unused.
  - `AgentViewModel.kt`: remove `RepositoryApprovalLookup` and `keepApprovalSourcesLoaded`.
  - `ai/AgentMessage.kt`: drop the per-tool accessors and `AddItem`.
  - `ai/UIMessage.kt`: drop `WriteTool` / `canonicalWriteTool` if nothing else uses them.
  - `ai/UiMessageStream.kt`: drop `CLIENT_FEATURES` and the header.
- Create: `fallbackCard(approval: PendingApproval): ApprovalCard` in `ai/ApprovalCard.kt`.
  - The title is the `agent_pending_generic` string resolved at render time. Use a `titleRes` field, or build in the composable; the implementer picks one.
  - Rows are the input's `key: value` pairs except `lang`.
- Delete: `ai/ApprovalCards.kt`, `ApprovalSources.kt`, `DeleteApprovalRow.kt`, `ApprovalCardsTest.kt`. Remove strings used only by deleted code from all three `values*` folders.
- Test:
  - `test/.../ai/ApprovalCardTest.kt`: `fallback tile lists input without lang`.
  - Update `androidTest/.../PendingActionPanelTest.kt` and `PanelKeyboardCheckTest.kt` to build approvals with cards.

- [ ] **Step 1:** Write `fallback tile lists input without lang`: input `{ "amount": 5, "lang": "ms" }` gives one row `amount: 5`. Run → FAIL.
- [ ] **Step 2:** Make the changes above. `grep -rn "X-Client-Features\|ApprovalLookup\|DeleteApprovalRow\|keepApprovalSourcesLoaded" app/src` prints nothing.
- [ ] **Step 3:** `./gradlew :app:testDebugUnitTest :app:assembleDebug :app:compileDebugAndroidTestKotlin` → PASS.
- [ ] **Step 4:** Commit `refactor: one server-described approval card`.

### Task 7: Verify end to end and open PRs

- [ ] **Step 1: Run the backend locally against production Supabase.**
  - Run `npm run dev` in the backend worktree, using `.dev.vars` from the local-first worktree. Point a debug build at it with `adb -s bf5381fc reverse tcp:8787 tcp:8787` and the app's debug base URL setting, if one exists.
  - If the debug build can't target a local backend, skip to Step 2 and say so in the report.
- [ ] **Step 2: Check without the device.** Send `POST /ai/chat` with `curl` and a test user JWT, asking "set my food budget to RM500 (reply in Malay)".
  - The SSE output contains `data-approval-card` with title `Tetapkan bajet`.
  - Denying it still works: answer with `approve: false`, so nothing is written to production.
- [ ] **Step 3: Open the PRs.** Push both `feat/approval-cards` branches and open one PR per repo. Each body links the spec and plan, lists what was removed, and states the rollout order (backend first, either order safe).

---

## Self-review notes

- **Spec coverage:**
  - format → Task 1;
  - labels → Task 1;
  - `lang` → Tasks 1 and 2;
  - builder → Task 2;
  - delivery, storage and validation → Task 3;
  - gating removal and docs → Task 4;
  - app parsing, rendering, fallback and removals → Tasks 5–6;
  - rollout → Task 7.
- Names are consistent across tasks: `buildApprovalCards`, `withApprovalCards`, `TPendingCall`, `approvalCardSchema`, `cardField`, `ApprovalCard.fromJson`, `fallbackCard`.
