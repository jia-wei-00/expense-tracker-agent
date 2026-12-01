# Local-first Data With Cloud Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Android app keeps every user's ledger in a local Room database; paid users sync it two ways with Supabase, free users never write to Supabase.

**Architecture:** One Supabase migration adds `updated_at` (trigger-maintained) to the five ledger tables and turns `import_local_data` into the push endpoint (upsert dirty rows, insert-if-missing clean rows, apply deletes). The Kotlin repositories move from Postgrest to Room behind their existing public APIs; a `SyncEngine` (push / pull / delete check) and a `SyncCoordinator` (plan state, triggers, ordering) run sync only while the plan is active.

**Tech Stack:** Supabase Postgres (plpgsql), Kotlin 2.3 / AGP 8.13 / Hilt / KSP, Room, supabase-kt 3.3 (postgrest, realtime), JUnit4 + Robolectric + kotlinx-coroutines-test.

**Spec:** `docs/superpowers/specs/2026-12-02-local-first-sync-design.md` (this repo). Read it before any task.

**Repos and branches**
- Part A: `C:\vscode\expense-tracker-hono-local-first`, branch `feat/local-first-sync` (from `origin/main`, no Telegram code).
- Part B: `C:\vscode\expense-tracker-kotlin` — create a worktree `C:\vscode\expense-tracker-kotlin-local-first` on a new branch `feat/local-first-sync` from `master`. Check `git status` first; never touch uncommitted work in the main checkout.

## Global Constraints

- Supabase: no new tables; the only new column is `updated_at` on `expense`, `expense_category`, `budget`, `loan`, `loan_record`. No soft deletes: server deletes stay real `delete`s.
- Conflict rule: the last write to reach the server wins (server clock only). Never send or compare phone timestamps for conflicts.
- Free users: no writes to Supabase ledger tables, ever. Reads of their own rows are allowed (seed download, 6.5 of the spec).
- The local database is one file per user id (`ledger-<userId>.db`). Nothing in this project deletes that file or clears its tables on sign-out, lapse or sync failure.
- The delete check never runs after a plan start until the full push of that plan start has succeeded.
- `spend_date` / `pay_date` are Malaysia wall clock strings `YYYY-MM-DDTHH:mm:ss` (column is `timestamp without time zone`); store and send them unchanged.
- `loan_record.amount` is TEXT on the server; keep it a string locally.
- Recurring expenses, chat, Telegram: out of scope; recurring stays cloud-only and gated by `checkAccess(Tier.PLUS)` as today.
- Retention: `purge_lapsed_user_data` stays at 90 days; do not edit it.
- Applying a migration to the production Supabase project is outward-facing: ask the user before running `apply_migration`.
- hono repo: `npm run typecheck` and `npm run lint` must not gain errors. Kotlin: `./gradlew :app:testDebugUnitTest` green, `./gradlew :app:assembleDebug` builds.

## Review Focus

1. Plan starts after the cloud copy was purged (server empty, phone full): the phone must keep every row and re-upload it — pinned in Task 7 (`plan start after purge keeps and re-uploads every row`).
2. A free user signs out and back in: all local rows are still there — pinned in Task 2 (`sign out keeps the database file`).
3. A synced row deleted while lapsed: the delete reaches the server on resubscribe — pinned in Task 6 (`pending delete survives lapse and is pushed`).
4. A pulled row arrives while the local copy has unpushed edits: the local edit is kept and pushed — pinned in Task 6 (`pull skips dirty local row`).
5. A server-created expense (AI tool) whose category the phone has not pulled yet: categories are pulled before expenses, and an unknown category maps to null ("Uncategorized"), never a crash — pinned in Task 6 (`expense with unknown category pulls as uncategorized`).

---

## Part A — Supabase (hono repo)

### Task 1: `updated_at` + push endpoint migration

**Files:**
- Create: `migrations/20261202000000_local_first_sync.sql`
- Create: `scripts/sql/test-local-first-sync.sql` (rollback-only test script)
- Modify: `src/types/database.ts` (regenerate), `docs/subscription-api.md` (Retention / sync section), `AGENTS.md` (one line under Subscriptions & AI quota)

**Interfaces:**
- Produces (consumed by Task 6): `import_local_data(payload jsonb) returns jsonb`.
  - payload: as today (`migrations/20261027000100_import_local_data.sql` header) plus a boolean `dirty` on every row object and an optional `deletes: {"expenses": [uuid], "budgets": [uuid], "loans": [uuid], "loan_records": [uuid]}` (categories are never deleted: the app has no category delete).
  - returns `{"<table>": {"<client_id>": {"id": <bigint>, "updated_at": "<timestamptz>"}}, "category_merges": {"<sent client_id>": "<server client_id>"}}` for tables `categories`, `loans`, `expenses`, `budgets`, `loan_records`.
- Produces: column `updated_at timestamptz not null default now()` on the five tables, kept current by trigger `set_updated_at` (`before update`, `new.updated_at = now()`), index `<table>_user_updated_at_idx on (user_id, updated_at)`.

- [ ] **Step 1: Write the rollback-only test script** `scripts/sql/test-local-first-sync.sql`. It runs in `begin; … rollback;`, impersonates the paid test user (`set local role authenticated; set local request.jwt.claims = '{"sub":"<uuid>"}'`, uuid passed via `\set` or edited in before running) and asserts with `do $$ … assert … $$`:
  - `updated_at bumps on update`: update an expense's name; `updated_at` > previous value.
  - `dirty row overwrites cloud`: push `{expenses:[{client_id: X, name:'B', dirty:true, …}]}` for an existing X named 'A'; row name is 'B'.
  - `clean row never overwrites cloud`: same with `dirty:false`; name stays 'A'.
  - `clean row is inserted when missing`: unknown client_id with `dirty:false` is inserted.
  - `deletes remove only the caller's rows`: `deletes.expenses=[X]` removes X; a client_id owned by another user is untouched.
  - `category merge is reported`: sending category "food" (new client_id) when "Food" exists returns `category_merges[new] = existing client_id`.
  - `plan required`: as a user without entitlement the call raises `P0402`.
- [ ] **Step 2: Write the migration.** Columns, trigger function `public.set_updated_at()`, five triggers, five indexes, then `create or replace function public.import_local_data(payload jsonb)` keeping SECURITY INVOKER, the plan check, category merge-by-name and the budget one-per-category skip. Per table: `insert … on conflict (user_id, client_id) do update set <fields> where excluded_is_dirty` (carry `dirty` through the recordset and filter, or split dirty/clean inserts — implementer's choice). Deletes run before inserts, in FK order `loan_records, loans, budgets, expenses`, each `where user_id = uid and client_id = any(...)`. Keep the existing `revoke`/`grant`.
- [ ] **Step 3: Ask the user to approve applying the migration to production**, then apply it with the Supabase MCP `apply_migration` (name `local_first_sync`).
- [ ] **Step 4: Run the test script** via `execute_sql` (it rolls back). Expected: no assertion errors.
- [ ] **Step 5: Regenerate types** (`generate_typescript_types` → `src/types/database.ts`), update the docs lines, run `npm run typecheck` and `npm run lint` (no new errors).
- [ ] **Step 6: Commit** `feat: updated_at and two-way push for local-first sync`.

---

## Part B — Android (kotlin repo worktree)

### Task 2: Room foundation

**Files:**
- Modify: `gradle/libs.versions.toml`, `app/build.gradle.kts` (room-runtime, room-ktx, room-compiler via `ksp`, room-testing; test: robolectric, kotlinx-coroutines-test, androidx-test-core; `testOptions.unitTests.isIncludeAndroidResources = true`)
- Create: `app/src/main/java/spend/wise/data/local/` — `LedgerDatabase.kt`, `Entities.kt`, `ExpenseDao.kt`, `CategoryDao.kt`, `BudgetDao.kt`, `LoanDao.kt`, `SyncStateDao.kt`, `LedgerDatabaseProvider.kt`
- Modify: `app/src/main/java/spend/wise/core/di/AppModule.kt` (provide `LedgerDatabaseProvider`)
- Test: `app/src/test/java/spend/wise/data/local/LedgerDatabaseProviderTest.kt`, `DaoTest.kt`

**Interfaces:**
- Produces entities (every synced entity has `id: Long` autoGenerate local PK used by the UI, `clientId: String` unique, `serverId: Long?` unique, `dirty: Boolean`, `createdAt: String`):
  - `CategoryEntity(name: String, isExpense: Boolean)`
  - `ExpenseEntity(name: String, amount: Double, isExpense: Boolean, spendDate: String, categoryId: Long?)` (`categoryId` = local category id)
  - `BudgetEntity(categoryId: Long?, amount: Double)`
  - `LoanEntity(name: String, totalAmount: Double, interestRate: Double?)`
  - `LoanRecordEntity(loanId: Long, amount: String, payDate: String)`
  - `PendingDeleteEntity(table: String, clientId: String)` composite PK
  - `SyncStateEntity(key: String PK, value: String)` — keys: `cursor:<table>`, `plan_active`, `seeded`
- Produces `LedgerDatabaseProvider` with `val database: StateFlow<LedgerDatabase?>` that opens `ledger-<userId>.db` when `AuthRepository.session` has a user, closes it on sign-out, and never deletes a file. Each DAO has suspend writes plus `Flow` reads, and `dirtyRows()`, `byClientId`, `byServerId`, `upsertFromServer(...)`.
- Table names for `PendingDeleteEntity.table` and cursors: `"expenses"`, `"categories"`, `"budgets"`, `"loans"`, `"loan_records"` (same keys as the RPC payload).

- [ ] **Step 1: Failing tests** (Robolectric, in-memory DB where possible):
  - `sign out keeps the database file`: open for user A, insert a category, emit sign-out, emit sign-in A again; the category is still there and `ledger-A.db` exists.
  - `each user gets their own file`: rows inserted for A are not visible after switching to B.
  - `deleting a synced row records a pending delete`; `deleting an unsynced row records nothing` (helper `LedgerDatabase.deleteExpense(id)` etc., or a DAO transaction).
  - `spend date round-trips unchanged`: `"2026-12-02T09:30:00"` in, same string out.
- [ ] **Step 2:** Run `./gradlew :app:testDebugUnitTest --tests "spend.wise.data.local.*"` → FAIL (classes missing).
- [ ] **Step 3:** Implement entities, DAOs, `LedgerDatabase` (version 1, `exportSchema = true` with schema dir `app/schemas`), provider and DI.
- [ ] **Step 4:** Tests PASS; `./gradlew :app:assembleDebug` builds.
- [ ] **Step 5: Commit** `feat: per-user Room ledger database`.

### Task 3: Categories and budgets on Room

**Files:** Modify `data/repository/CategoryRepository.kt`, `data/repository/BudgetRepository.kt`, `data/model/Models.kt` (if UI models need a constructor from entities). Test: `app/src/test/java/spend/wise/data/repository/CategoryRepositoryTest.kt`, `BudgetRepositoryTest.kt`.

**Interfaces:**
- Consumes: Task 2 DAOs/provider.
- Produces: unchanged public APIs (`categories`, `ensureLoaded`, `refresh`, `nameById`, `idByName`, `displayName`, `add`, `findOrCreateLoanCategory`, `budgets`, `add/update/delete`, `BudgetExistsException`), now backed by Room. `Category.id` / `Budget.id` are local ids. Every write sets `dirty = true`, generates `clientId = UUID.randomUUID()` on insert, and calls `SyncTrigger.requestPush()` (interface defined here: `fun interface SyncTrigger { fun requestPush() }`, bound to a no-op until Task 7). `applyInsert/applyUpdate/applyDelete` are removed (realtime moves to Task 7).

- [ ] **Step 1: Failing tests:** `add category is dirty with a client id`; `find or create loan category creates one Loan row`; `second budget for same category throws BudgetExistsException` (local unique index on `categoryId`, null allowed once).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS; app builds; Budget and Category screens compile unchanged.
- [ ] **Step 5: Commit** `feat: categories and budgets read and write Room`.

### Task 4: Expenses on Room

**Files:** Modify `data/repository/ExpenseRepository.kt` (split into `ExpenseRepository.kt` + `ExpenseQueries.kt` if over 300 lines), `feature/expense/AddExpenseViewModel.kt` (scanned rows keep `clientId = AddEntry.id`; manual rows get a new UUID in the repository). Test: `ExpenseRepositoryTest.kt`.

**Interfaces:**
- Unchanged public API (`pagedExpenses`, `hasMore`, `monthly`, `trends`, paging, filters, `loadMonth`, `loadTrends`, `add`, `update`, `delete`, `bulkDelete`, `cachedById`, `fetchById`), now Room queries. `PAGE_SIZE = 15`, `TREND_MONTHS = 4` unchanged.
- New: `suspend fun byServerId(serverId: Long): Expense?` — the AI approval UI (`DeleteApprovalRow.kt`, `PendingActionPanel.kt`) receives server ids from tool calls; switch those two call sites to `byServerId`.
- `applyRealtime*`, `invalidateMonth`, `invalidateAllMonths`, `invalidateTrends` may stay as no-ops or go; Room `Flow`s refresh the UI.

- [ ] **Step 1: Failing tests:** `filters by name, type and date range`; `monthly summary groups by category name with Uncategorized for null`; `trend covers last 4 months`; `bulk delete records pending deletes for synced rows only`; `byServerId finds a pulled row`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** PASS; `./gradlew :app:connectedDebugAndroidTest` not required, but `PendingActionPanelTest` must still compile.
- [ ] **Step 5: Commit** `feat: expenses read and write Room`.

### Task 5: Loans on Room

**Files:** Modify `data/repository/LoanRepository.kt`. Test: `LoanRepositoryTest.kt`.

**Interfaces:** unchanged public API (`loans`, `records`, `ensureLoaded`, `refresh`, `cachedById`, `getById`, `add`, `update`, `delete`, `refreshRecords`, `addRecord`, `deleteRecord`). `addRecord` still also adds the "Loan" expense through `ExpenseRepository` (Task 4) in the same flow; record `amount` stored as `amount.toString()`.

- [ ] **Step 1: Failing tests:** `paid amount sums records`; `deleting a loan deletes its records and records pending deletes for synced ones`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat: loans read and write Room`.

### Task 6: SyncEngine (push, pull, delete check)

**Files:**
- Create: `data/sync/SyncApi.kt` (interface + `SupabaseSyncApi` implementation), `data/sync/SyncPayloads.kt` (serializable payload/result types), `data/sync/SyncEngine.kt`
- Test: `app/src/test/java/spend/wise/data/sync/SyncEngineTest.kt` with a `FakeSyncApi` (in-memory server keyed by client_id that mimics Task 1's RPC rules)

**Interfaces:**
- `interface SyncApi { suspend fun push(payload: PushPayload): PushResult; suspend fun pullChanged(table: String, sinceIso: String?): List<JsonObject>; suspend fun listClientIds(table: String): Set<String> }` — `SupabaseSyncApi` calls `postgrest.rpc("import_local_data", payload)`, `from(table).select { gt("updated_at", since); order("updated_at") }` and `select("client_id")`, paging with `range` in 1000-row pages (PostgREST caps responses at 1000 rows).
- `class SyncEngine(api: SyncApi, db: LedgerDatabase)` with:
  - `suspend fun push(fullUpload: Boolean): Boolean` — sends dirty rows (`dirty: true`) and pending deletes; with `fullUpload` also every clean row (`dirty: false`). Chunks of ≤1000 rows, categories and loans in the first chunk. On success stores `serverId`, clears `dirty` and sent pending deletes, applies `category_merges` (rewrite the local category's `clientId`; local ids stay, so expenses/budgets need no repointing). Returns false on any failure, leaving state untouched for retry.
  - `suspend fun pull(full: Boolean)` — order `categories, loans, expenses, budgets, loan_records`; since = stored cursor minus 1 minute (`null` when `full`); upsert by `clientId`, mapping server FK ids to local ids by `serverId` (unknown → null); skip rows whose local copy is `dirty`; store the max `updated_at` as the cursor.
  - `suspend fun checkDeletes()` — per table, delete local rows with `serverId != null && !dirty` whose `clientId` is not in `listClientIds`. No pending delete is recorded for these.
  - `suspend fun seedIfEmpty()` — when `seeded` is unset and the local DB has no rows: `pull(full = true)`; then set `seeded`.

- [ ] **Step 1: Failing tests:**
  - `push sends dirty rows and clears dirty`
  - `full upload sends clean rows as not dirty`
  - `failed push leaves dirty and pending deletes in place`
  - `pending delete survives lapse and is pushed` (delete synced row, push fails/plan off, later push succeeds → server row gone)
  - `pull skips dirty local row`
  - `expense with unknown category pulls as uncategorized`
  - `pull uses cursor minus one minute`
  - `delete check removes only synced clean rows missing on server`
  - `category merge rewrites local client id`
  - `seed downloads cloud rows once into an empty database`
- [ ] **Step 2:** Run `./gradlew :app:testDebugUnitTest --tests "spend.wise.data.sync.*"` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat: sync engine for push, pull and delete check`.

### Task 7: SyncCoordinator, realtime and triggers

**Files:**
- Create: `data/sync/SyncCoordinator.kt` (implements `SyncTrigger` from Task 3; bind it in DI instead of the no-op)
- Modify: `data/realtime/RealtimeSync.kt` (ledger channels write into Room; add channels for `budget`, `loan`, `loan_record`; keep the `user_profile` channel)
- Modify: `feature/agent/AgentViewModel.kt` (await `SyncCoordinator.flushBeforeChat()` before `runRequest`; on failure still send the message)
- Test: `app/src/test/java/spend/wise/data/sync/SyncCoordinatorTest.kt`

**Interfaces:**
- Consumes: `BillingRepository.state` (`SubscriptionState.isActive`), `LedgerDatabaseProvider.database`, `SyncEngine`.
- `class SyncCoordinator` with `requestPush()` (debounced, 2 s), `suspend fun flushBeforeChat()` (push with a 5 s timeout), and internal `onPlanChanged(active: Boolean)` / `onAppStart()` / `onReconnect()`.
- State machine, per spec 6.5, persisted in `SyncStateEntity("plan_active")`:
  - on database open: `seedIfEmpty()` (any plan);
  - inactive → active (or first run with an active plan): `push(fullUpload = true)` until success, then `pull(full = true)`, then enable `checkDeletes()` on app start and realtime ledger handling; store `plan_active = true` only after the push succeeded;
  - active → inactive: stop pushes, pulls and realtime ledger handling; keep dirty rows and pending deletes;
  - while active: `requestPush()` after local writes, `push` + `pull` on app start/reconnect, `checkDeletes()` on app start after a successful push.
- Realtime while active: insert/update events → `pull(full = false)` (debounced); delete events → delete the local row by `serverId` (old record id), no pending delete.

- [ ] **Step 1: Failing tests (fake engine/api, virtual time):**
  - `plan start after purge keeps and re-uploads every row` (server empty, phone has rows, plan turns active → every row pushed, none deleted locally)
  - `delete check never runs before the plan-start push succeeds` (first push fails → no `checkDeletes` call)
  - `free user never pushes` (writes while inactive → zero push calls)
  - `lapse stops sync and keeps dirty rows`
  - `flush before chat times out after 5 seconds and lets the message through`
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** PASS; app builds.
- [ ] **Step 5: Commit** `feat: sync coordinator, realtime into Room, flush before chat`.

### Task 8: End-to-end check and docs

**Files:** Modify `README.md` (kotlin: local-first + sync section), `docs/subscription-api.md` (hono: client sync flow), spec status line → "implemented".

- [ ] **Step 1: Manual run on a device/emulator against production Supabase with the user's test accounts** (ask the user which accounts to use):
  - free account: add/edit/delete rows offline and online; Supabase shows no new ledger rows for that user;
  - buy/restore a plan (or use the promotional Pro account): all rows appear in Supabase; an AI chat expense appears on the phone; a delete in the app removes the cloud row;
  - second device signs in: data downloads.
- [ ] **Step 2:** `./gradlew :app:testDebugUnitTest` and `:app:assembleDebug` green; hono `npm run typecheck` / `npm run lint` no new errors.
- [ ] **Step 3: Commit** `docs: local-first sync`.
