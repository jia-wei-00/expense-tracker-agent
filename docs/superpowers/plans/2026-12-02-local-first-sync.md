# Local-first Sync, Chat Tools + Retry, Auto-capture Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every user's ledger lives in a local Room database and paid users sync it two ways with Supabase (no Realtime); the AI chat gets file limits, recurring and budget tools, a shared approval card and a free retry; the app can suggest records from payment notifications on the phone.

**Architecture:** One Supabase migration adds `updated_at`, turns `import_local_data` into the push endpoint and wraps `has_active_plan()` in the write policies. The Kotlin repositories move from Postgrest to Room behind their public APIs; a `SyncEngine` (push / pull / delete detection) and a `SyncCoordinator` (plan state, triggers, WorkManager) run sync only while the plan is active. The Worker gains limits, eight tools gated by `X-Client-Features`, a run service with a checkpoint and a run lease, and a retry body variant. Auto-capture is an on-phone `NotificationListenerService` with bundled patterns, local-only Room tables and question notifications.

**Tech Stack:** Supabase Postgres (plpgsql); Hono + TypeScript, AI SDK `ai` v7, zod 4, vitest; Kotlin 2.3 / AGP 8.13 / Hilt / KSP, Room, WorkManager + hilt-work, supabase-kt 3.3, RevenueCat 10, JUnit4 + Robolectric + kotlinx-coroutines-test.

**Specs (read the one for your part before any task; they live in the hono worktree):**
- `docs/superpowers/specs/2026-12-02-local-first-sync-design.md` (Parts A, B)
- `docs/superpowers/specs/2026-12-03-ai-chat-tools-retry-design.md` (Parts C, D)
- `docs/superpowers/specs/2026-12-03-auto-capture-design.md` (Part E)
- Binding decisions: `.superpowers/sdd/2026-12-02-local-first-sync/decisions-2026-12-03.md` (hono worktree, git-ignored).

**Repos and branches**
- hono: `C:\vscode\expense-tracker-hono-local-first`, branch `feat/local-first-sync` (on `origin/main` d224a6f, no Telegram code). Paths below without a prefix in Parts A/C are relative to it.
- kotlin: `C:\vscode\expense-tracker-kotlin-local-first`, branch `feat/local-first-sync` (from `origin/master` bb63019). Kotlin paths are relative to `app/src/main/java/spend/wise/` unless they start with `app/`.
- Never touch `C:\vscode\expense-tracker-hono` (local `main`) or `C:\vscode\expense-tracker-kotlin` (local `master`): both hold uncommitted user work.

## Global Constraints

- Supabase: no new tables; the only new column is `updated_at` on `expense`, `expense_category`, `budget`, `loan`, `loan_record`. No soft deletes. No Realtime for the ledger or `user_profile` (`RealtimeSync` is removed).
- Conflict rule: the last write to reach the server wins (server clock only). Never send or compare phone timestamps for conflicts.
- Free users: no writes to Supabase ledger tables, ever. Reads of their own rows are allowed (seed download).
- Local database: one file per user id (`ledger-<userId>.db`). Nothing deletes that file or clears its tables (sign-out, lapse, sync failure). Never `fallbackToDestructiveMigration`; schemas exported to `app/schemas`, every version bump has a tested migration.
- Delete detection (count check, page-open compare) runs only while the plan is active and after the plan-start full push succeeded, and deletes only rows with `serverId != null && !dirty`.
- `spend_date` / `pay_date` are Malaysia wall clock `YYYY-MM-DDTHH:mm:ss`; store and send unchanged. `loan_record.amount` is TEXT; keep it a string locally.
- Places that receive **server** ids (AI approval cards, `/ai/scan` categories, the cloud-direct recurring screen) map them through `serverId`; UI models use local ids everywhere else.
- AI tool keys are stored part types; use exactly: `listRecurring`, `addRecurring`, `updateRecurring`, `setRecurringActive`, `deleteRecurring`, `listBudgets`, `setBudget`, `deleteBudget`. Never rename existing ones.
- Retry and approval continuations never call `consumeAiUsage`. Tool `execute` paths always return the `{ ok, data | error }` envelope.
- Migrations: the controller applies one to production with the Supabase MCP only if it deletes no data; otherwise stop for the user. Implementers never run `apply_migration` or write SQL against production.
- Device: `adb -s bf5381fc`. Install with `adb install -r` / `./gradlew :app:installDebug`; never uninstall `spend.wise` or `pm clear` it (the phone holds the user's real local data).
- hono: `npm test`, `npm run typecheck`, `npm run lint` gain no errors; tests are vitest in `__tests__/` mirroring `src/` (convention of `feat/telegram-dm`; origin/main has no tests yet). Follow AGENTS.md › Code rules (no casts, types in `src/types/`, ≤300-line files).
- kotlin: `./gradlew :app:testDebugUnitTest` green and `:app:assembleDebug` builds after every task; `:app:assembleRelease :app:bundleRelease` (CI) still build. No `!!`, no unchecked casts, files ≤ ~300 lines. New strings in `values/`, `values-ms/`, `values-zh-rCN/`.
- Every commit message ends with `Co-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>`.

## Review Focus

1. Plan starts after the cloud copy was purged (server empty, phone full): the phone keeps every row and re-uploads it — Task 7 (`plan start after purge keeps and re-uploads every row`).
2. A free user signs out and back in: all local rows are still there — Task 2 (`sign out keeps the database file`).
3. A synced row deleted while lapsed: the delete reaches the server on resubscribe — Task 6 (`pending delete survives lapse and is pushed`).
4. A pulled row arrives while the local copy has unpushed edits: the local edit is kept and pushed — Task 6 (`pull skips dirty local row`).
5. A server-created expense whose category the phone has not pulled yet maps to Uncategorized, never a crash — Task 6 (`expense with unknown category pulls as uncategorized`).
6. Delete detection never removes a dirty or never-uploaded row, and never runs before the plan-start push — Task 6 (`count check deletes only synced clean rows missing on server`, `range compare pulls first so a moved row is not deleted`), Task 7 (`delete check never runs before the plan-start push succeeds`).
7. An approved write is never executed twice (retry while the first run still streams, double tap, failure after the calls ran) — Task 12 (`saveOnceRun saves once when every approved call has run`, `held lease is not claimable`), Task 13 (`errored reply after tool results keeps the results`); on device in Task 21 (F5).
8. Old app versions (no `X-Client-Features`) are never offered the new write tools, and stored history with new tool parts still loads — Task 11 (`missing header offers no gated write tool`); on device in Task 21 (F4).
9. A server id is never used as a local id (category names on approval cards, scan rows, recurring picker) — Tasks 3, 4, 14.
10. Auto-capture never saves without a tap, never reads while OFF, and one payment never becomes two rows — Task 17 (`save twice inserts one expense`), Task 18 (`toggle off ignores everything`).
11. Room 1 → 2 migration keeps every ledger row — Task 17 (`migration 1 to 2 keeps ledger rows`).

---

## Part A — Supabase (hono)

### Task 1: `updated_at`, push endpoint and policy wrap migration

**Files:**
- Create: `migrations/20261203000000_local_first_sync.sql`, `scripts/sql/test-local-first-sync.sql` (rollback-only)
- Modify: `src/types/database.ts` (regenerate), `docs/subscription-api.md` (Retention / sync section), `AGENTS.md` (one line under Subscriptions & AI quota)

**Interfaces:**
- Produces (consumed by Task 6): `import_local_data(payload jsonb) returns jsonb`.
  - payload: as today (header of `migrations/20261027000100_import_local_data.sql`) plus boolean `dirty` on every row object and optional `deletes: {"expenses": [uuid], "budgets": [uuid], "loans": [uuid], "loan_records": [uuid]}` (categories are never deleted).
  - returns `{"<table>": {"<client_id>": {"id": <bigint>, "updated_at": "<timestamptz>"}}, "category_merges": {"<sent client_id>": "<server client_id>"}}` for `categories`, `loans`, `expenses`, `budgets`, `loan_records`.
- Produces: `updated_at timestamptz not null default now()` on the five tables, trigger function `public.set_updated_at()` (`before update`), index `<table>_user_updated_at_idx on (user_id, updated_at)`.
- Produces: every plan-gated policy recreated with the same name, table, command, role and ownership check, with `(select public.has_active_plan())`. From the migrations folder: `expense` "plan users insert/update/delete own expenses"; `chat_session` "plan users insert/update/delete own sessions"; `chat_message` "plan users delete own messages"; `recurring_expense` "plan users insert/update own recurring expenses".

- [ ] **Step 1: Test script** `scripts/sql/test-local-first-sync.sql`: `begin; … rollback;`, impersonates a paid user (`set local role authenticated; set local request.jwt.claims = '{"sub":"<uuid>"}'`, uuid edited in by the controller) and asserts with `do $$ … assert … $$`:
  - `updated_at bumps on update`; `dirty row overwrites cloud` (existing X 'A', push `dirty:true` name 'B' → 'B'); `clean row never overwrites cloud` (`dirty:false` → stays 'A'); `clean row is inserted when missing`;
  - `deletes remove only the caller's rows` (`deletes.expenses=[X]` removes X; another user's client_id untouched);
  - `category merge is reported` ("food" with a new client_id when "Food" exists → `category_merges[new] = existing`);
  - `result carries updated_at`; `plan required` (user without entitlement → `P0402`);
  - `no unwrapped has_active_plan in policies` (no row in `pg_policies` whose `qual`/`with_check` calls `has_active_plan()` outside a `SELECT`).
- [ ] **Step 2: Migration.** Columns, trigger function, five triggers, five indexes; `create or replace function public.import_local_data(payload jsonb)` keeping SECURITY INVOKER, the plan check, merge-by-name and the budget one-per-category skip. Deletes first, FK order `loan_records, loans, budgets, expenses`, each `where user_id = uid and client_id = any(...)`. Per table `on conflict (user_id, client_id) do update … where <row is dirty>` (or split dirty/clean inserts). Then drop + recreate the policies above. Keep the `revoke`/`grant`. Commit `feat: updated_at, two-way push and wrapped plan check for local-first sync`.
- [ ] **Step 3 (controller):** read-only check `select tablename, policyname, cmd from pg_policies where qual like '%has_active_plan%' or with_check like '%has_active_plan%'`; if production has plan-gated policies missing from the migration, add them (implementer fix) before applying. The migration deletes no data, so apply it with `apply_migration` (name `local_first_sync`).
- [ ] **Step 4 (controller):** run the test script via `execute_sql` (paid uuid and an unpaid uuid from `user_entitlement`) → no assertion errors.
- [ ] **Step 5 (after Step 3):** regenerate `src/types/database.ts` (read-only `generate_typescript_types`), update the two docs, `npm run typecheck` and `npm run lint` → no new errors. Commit `chore: regenerate database types for updated_at`.

---

## Part B — Android local-first (kotlin)

### Task 2: Room foundation

**Files:**
- Modify: `gradle/libs.versions.toml`, `app/build.gradle.kts` (room-runtime, room-ktx, room-compiler via `ksp`, room-testing; test: robolectric, kotlinx-coroutines-test, androidx-test-core; `ksp { arg("room.schemaLocation", "$projectDir/schemas") }`; `testOptions.unitTests.isIncludeAndroidResources = true`)
- Create: `data/local/` — `LedgerDatabase.kt`, `Entities.kt`, `ExpenseDao.kt`, `CategoryDao.kt`, `BudgetDao.kt`, `LoanDao.kt`, `SyncStateDao.kt`, `LedgerDatabaseProvider.kt`; `app/schemas/` (generated, committed)
- Modify: `core/di/AppModule.kt`
- Test: `app/src/test/java/spend/wise/data/local/LedgerDatabaseProviderTest.kt`, `DaoTest.kt`

**Interfaces:**
- Entities (every synced one: `id: Long` autoGenerate local PK, `clientId: String` unique, `serverId: Long?` unique, `dirty: Boolean`, `serverUpdatedAt: String?`, `createdAt: String`):
  `CategoryEntity(name, isExpense)`, `ExpenseEntity(name, amount: Double, isExpense, spendDate: String, categoryId: Long?)`, `BudgetEntity(categoryId: Long?, amount: Double)`, `LoanEntity(name, totalAmount: Double, interestRate: Double?)`, `LoanRecordEntity(loanId: Long, amount: String, payDate: String)`, `PendingDeleteEntity(table: String, clientId: String)` (composite PK), `SyncStateEntity(key: String PK, value: String)` with keys `cursor:<table>`, `plan_active`, `seeded`.
- Table keys (pending deletes, cursors, RPC payload): `"expenses"`, `"categories"`, `"budgets"`, `"loans"`, `"loan_records"`.
- `LedgerDatabaseProvider`: `val database: StateFlow<LedgerDatabase?>` — opens `ledger-<userId>.db` when `AuthRepository.session` has a user, closes it on sign-out, never deletes a file.
- DAOs: suspend writes, `Flow` reads, `dirtyRows()`, `byClientId`, `byServerId`, `upsertFromServer(...)`. `LedgerDatabase` transactions `deleteExpense(id)`, `deleteBudget(id)`, `deleteLoan(id)` (+ its records), `deleteLoanRecord(id)`: record a `PendingDeleteEntity` only when `serverId != null`. `fun pendingChangeCount(): Flow<Int>` = dirty rows + pending deletes (Task 8).

- [ ] **Step 1: Failing tests** (Robolectric):
  - `sign out keeps the database file` (A inserts a category, sign-out, sign-in A → row still there, `ledger-A.db` exists); `each user gets their own file`;
  - `deleting a synced row records a pending delete`; `deleting an unsynced row records nothing`;
  - `add then edits stays one dirty row without a server id`; `synced edit then delete leaves only a pending delete`;
  - `spend date round-trips unchanged` (`"2026-12-02T09:30:00"`); `pending change count sums dirty rows and pending deletes`.
- [ ] **Step 2:** `./gradlew :app:testDebugUnitTest --tests "spend.wise.data.local.*"` → FAIL (classes missing).
- [ ] **Step 3:** Implement (version 1, `exportSchema = true`).
- [ ] **Step 4:** PASS; `./gradlew :app:assembleDebug` builds; `app/schemas/.../1.json` exists.
- [ ] **Step 5: Commit** `feat: per-user Room ledger database`.

### Task 3: Categories and budgets on Room

**Files:** Modify `data/repository/CategoryRepository.kt`, `data/repository/BudgetRepository.kt`, `data/model/Models.kt` (`Category.serverId: Long?`), `feature/recurring/RecurringViewModel.kt` (picker local id → `serverId`). Create `data/sync/SyncTrigger.kt`. Test: `app/src/test/java/spend/wise/data/repository/CategoryRepositoryTest.kt`, `BudgetRepositoryTest.kt`, `app/src/test/java/spend/wise/feature/recurring/RecurringCategoryTest.kt`.

**Interfaces:**
- Consumes: Task 2 DAOs/provider.
- Unchanged public APIs (`categories`, `ensureLoaded`, `refresh`, `nameById`, `idByName`, `displayName`, `add`, `findOrCreateLoanCategory`, `budgets`, `add/update/delete`, `BudgetExistsException`), now Room-backed; ids are local. New: `fun byServerId(serverId: Long?): Category?`, `fun nameByServerId(serverId: Long?): String?`. `applyInsert/applyUpdate/applyDelete` removed.
- Every write: `dirty = true`, `clientId = UUID.randomUUID()` on insert, then `SyncTrigger.requestPush()`. `fun interface SyncTrigger { fun requestPush() }`, bound to a no-op until Task 7.
- One budget per category including one overall (`categoryId == null`): SQLite unique indexes treat NULLs as distinct, so the repository also checks the overall case.
- Recurring (cloud-direct): saving maps the chosen local category to `serverId`; a category without one yet → `requestPush()` and the error string `recurring_category_syncing` (en/ms/zh-CN).

- [ ] **Step 1: Failing tests:** `add category is dirty with a client id`; `find or create loan category creates one Loan row`; `second budget for same category throws BudgetExistsException`; `second overall budget throws BudgetExistsException`; `name by server id resolves a pulled category`; `recurring save sends the category server id` (pure mapping helper `recurringCategoryId(local: Category?): Long?`).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** PASS; app builds; Budget, Category and Recurring screens compile unchanged otherwise.
- [ ] **Step 5: Commit** `feat: categories and budgets read and write Room`.

### Task 4: Expenses on Room

**Files:** Modify `data/repository/ExpenseRepository.kt` (split query code into `ExpenseQueries.kt` if over 300 lines), `feature/expense/AddExpenseViewModel.kt`, `feature/agent/DeleteApprovalRow.kt`, `feature/agent/PendingActionPanel.kt`. Test: `app/src/test/java/spend/wise/data/repository/ExpenseRepositoryTest.kt`, `app/src/test/java/spend/wise/feature/expense/ScanCategoryTest.kt`.

**Interfaces:**
- Unchanged public API (`pagedExpenses`, `hasMore`, `monthly`, `trends`, `fetchPage`, `fetchAll`, `refreshPaged`, `ensurePagedLoaded`, `loadNextPage`, `loadMonth`, `refreshMonth`, `loadTrends`, `refreshTrends`, `add`, `update`, `delete`, `bulkDelete`, `cachedById`, `fetchById`) on Room; `PAGE_SIZE = 15`, `TREND_MONTHS = 4`. `ExpenseInsert.clientId` is used when set (scan rows keep `AddEntry.id`; manual rows get a new UUID). A duplicate `clientId` insert throws `DuplicateClientIdException` (Task 17 treats it as saved).
- New: `suspend fun byServerId(serverId: Long): Expense?`. `DeleteApprovalRow` uses it; `PendingActionPanel` resolves category names with `CategoryRepository.nameByServerId` (tool inputs carry server ids).
- Scan: `ScanExpense.category` (server id) → local id via `CategoryRepository.byServerId` in `AddExpenseViewModel`; unknown → null.
- `applyRealtime*` and `invalidate*` removed (Room `Flow`s refresh the UI).

- [ ] **Step 1: Failing tests:** `filters by name, type and date range`; `monthly summary groups by category name with Uncategorized for null`; `trend covers last 4 months`; `bulk delete records pending deletes for synced rows only`; `byServerId finds a pulled row`; `duplicate client id insert throws DuplicateClientIdException`; `scanned row maps server category id to local id`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** PASS; `./gradlew :app:compileDebugAndroidTestKotlin` (keeps `PendingActionPanelTest` compiling).
- [ ] **Step 5: Commit** `feat: expenses read and write Room`.

### Task 5: Loans on Room

**Files:** Modify `data/repository/LoanRepository.kt`. Test: `app/src/test/java/spend/wise/data/repository/LoanRepositoryTest.kt`.

**Interfaces:** unchanged public API (`loans`, `records`, `ensureLoaded`, `refresh`, `cachedById`, `getById`, `add`, `update`, `delete`, `refreshRecords`, `addRecord`, `deleteRecord`). `addRecord` still adds the "Loan" expense through `ExpenseRepository`; record `amount` stored as `amount.toString()`.

- [ ] **Step 1: Failing tests:** `paid amount sums records`; `deleting a loan deletes its records and records pending deletes for synced ones`; `add record also adds a Loan expense`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat: loans read and write Room`.

### Task 6: SyncEngine (push, pull, delete detection, seed)

**Files:**
- Create: `data/sync/SyncApi.kt` (interface + `SupabaseSyncApi`), `data/sync/SyncPayloads.kt`, `data/sync/SyncEngine.kt` (split into `SyncPush.kt` / `SyncPull.kt` / `DeleteDetection.kt` behind the `SyncEngine` facade if over 300 lines)
- Test: `app/src/test/java/spend/wise/data/sync/SyncEngineTest.kt` with `FakeSyncApi` (in-memory server keyed by client_id, mimicking Task 1's RPC rules)

**Interfaces:**
- `interface SyncApi { suspend fun push(payload: PushPayload): PushResult; suspend fun pullChanged(table: String, sinceIso: String?): List<JsonObject>; suspend fun countRows(table: String): Long; suspend fun listClientIds(table: String): Set<String>; suspend fun expenseClientIdsBetween(fromLocal: String, toLocal: String): Set<String> }` — `SupabaseSyncApi`: `postgrest.rpc("import_local_data", …)`; selects ordered by `updated_at`, paged with `range` by 1000 (PostgREST caps responses at 1000); `count(Count.EXACT)` head selects; spend_date `gte/lte` for the range.
- `class SyncEngine(api: SyncApi, db: LedgerDatabase)`:
  - `suspend fun push(fullUpload: Boolean): Boolean` — dirty rows (`dirty: true`) + pending deletes; with `fullUpload` also every clean row (`dirty: false`). Chunks ≤1000, categories and loans in the first chunk. On success: store `serverId`/`serverUpdatedAt`, clear `dirty` and sent deletes, apply `category_merges` (rewrite the local category's `clientId`; local ids stay). False on any failure, state untouched.
  - `suspend fun pull(full: Boolean)` — order `categories, loans, expenses, budgets, loan_records`; since = cursor − 1 minute (`null` when `full`); upsert by `clientId`, server FK ids → local ids by `serverId` (unknown → null); skip dirty local rows; cursor = max `updated_at` received.
  - `suspend fun countCheck()` — per table: if `countRows` ≠ local count of `serverId != null && !dirty`, fetch `listClientIds` and delete local synced clean rows missing from it (no pending delete recorded).
  - `suspend fun reconcileExpenseRange(fromLocal: String, toLocal: String)` — `pull(false)` first, then delete local synced clean expenses with `spendDate` in range whose `clientId` is not in `expenseClientIdsBetween`.
  - `suspend fun seedIfEmpty()` — `seeded` unset and no local rows → `pull(full = true)`; set `seeded`.

- [ ] **Step 1: Failing tests:** `push sends dirty rows and clears dirty`; `full upload sends clean rows as not dirty`; `failed push leaves dirty and pending deletes in place`; `pending delete survives lapse and is pushed`; `add then delete sends nothing`; `pull skips dirty local row`; `expense with unknown category pulls as uncategorized`; `pull uses cursor minus one minute`; `category merge rewrites local client id`; `count check skips the id list when counts match`; `count check deletes only synced clean rows missing on server`; `range compare deletes only rows in range`; `range compare pulls first so a moved row is not deleted` (server moved X's spend_date out of range → X kept with the new date); `seed downloads cloud rows once into an empty database`.
- [ ] **Step 2:** `./gradlew :app:testDebugUnitTest --tests "spend.wise.data.sync.*"` → FAIL.
- [ ] **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat: sync engine for push, pull and delete detection`.

### Task 7: SyncCoordinator, WorkManager, triggers, RevenueCat listener

**Files:**
- Create: `data/sync/SyncCoordinator.kt`, `data/sync/SyncWorker.kt`, `core/network/NetworkMonitor.kt`, `data/sync/SyncModule.kt` (binds `SyncTrigger` to the coordinator)
- Modify: `gradle/libs.versions.toml`, `app/build.gradle.kts` (work-runtime-ktx, hilt-work + `androidx.hilt:hilt-compiler` via ksp, work-testing), `SpendWiseApp.kt` (`Configuration.Provider` with `HiltWorkerFactory`; `ON_START` → `coordinator.onForeground()` and `billing.refresh()`), `app/src/main/AndroidManifest.xml` (`ACCESS_NETWORK_STATE`; remove the default `WorkManagerInitializer` from `androidx.startup`), `data/billing/BillingRepository.kt` (`Purchases.sharedInstance.updatedCustomerInfoListener` → `refresh()`), `navigation/MainTabs.kt` (drop realtime), `feature/agent/AgentViewModel.kt`
- Delete: `data/realtime/RealtimeSync.kt`
- Test: `app/src/test/java/spend/wise/data/sync/SyncCoordinatorTest.kt`

**Interfaces:**
- Consumes: `BillingRepository.state` (`SubscriptionState.isActive`), `LedgerDatabaseProvider.database`, `SyncEngine`, `NetworkMonitor.online: StateFlow<Boolean>`.
- `class SyncCoordinator : SyncTrigger` with `requestPush()` (debounced 2 s; also enqueues unique work `ledger-sync`, `ExistingWorkPolicy.KEEP`, `NetworkType.CONNECTED`), `suspend fun flushBeforeChat()` (push, 5 s timeout), `fun requestPull()` (after a chat run), `fun onForeground()`, `fun onRangeShown(fromLocal: String, toLocal: String)` (throttled per range, 60 s), `suspend fun runOnce(): Boolean` (worker entry: push, then pull; false → `Result.retry()`), `val pendingChanges: Flow<Int>`.
- State machine (spec 6.5), `plan_active` persisted in `SyncStateEntity`:
  - database open: `seedIfEmpty()` (any plan);
  - inactive → active (or first run with an active plan): `push(fullUpload = true)` until success, then `pull(full = true)`; store `plan_active = true` only after that push succeeded; only then are `countCheck()` and `onRangeShown` live;
  - active → inactive: cancel `ledger-sync` work, stop all sync; keep dirty rows and pending deletes;
  - while active: push → pull after every successful push; on start/foreground: push, pull, `countCheck()`; on network regained: push, pull; after a chat run: pull.
- `AgentViewModel`: await `flushBeforeChat()` before `runRequest` (failure still sends); `requestPull()` in `runRequest`'s `finally` (approval continuations too).

- [ ] **Step 1: Failing tests** (fake engine, virtual time, `WorkManagerTestInitHelper`): `plan start after purge keeps and re-uploads every row`; `delete check never runs before the plan-start push succeeds`; `free user never pushes`; `lapse stops sync and keeps dirty rows`; `flush before chat times out after 5 seconds and lets the message through`; `pull runs after a successful push`; `network regained triggers push and pull`; `local write enqueues network-constrained work`; `worker runOnce failure asks for retry`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** PASS; app builds; `grep -r "postgresChangeFlow" app/src/main` → nothing.
- [ ] **Step 5: Commit** `feat: sync coordinator with WorkManager and pull triggers, no realtime`.

### Task 8: Sync indicator, offline chat/scan, page-open compare

**Files:** Create `feature/settings/SyncStatusRow.kt`, `core/ui/OfflineNotice.kt`. Modify `feature/settings/SettingsViewModel.kt`, `SettingsScreen.kt`, `feature/agent/AgentViewModel.kt` (`offline` in `AgentUiState`), `feature/agent/AgentScreen.kt` / `ChatInput.kt`, `feature/expense/AddExpenseViewModel.kt` (scan), `feature/history/HistoryViewModel.kt`, `feature/home/HomeViewModel.kt`, strings (en/ms/zh-CN: `sync_pending_changes` plural, `offline_notice`). Test: `app/src/test/java/spend/wise/feature/settings/SyncStatusTest.kt`, `app/src/test/java/spend/wise/feature/history/VisibleRangeTest.kt`, `app/src/test/java/spend/wise/feature/agent/AgentOfflineTest.kt`.

**Interfaces:**
- `fun syncIndicatorCount(pending: Int, planActive: Boolean): Int?` — null (hidden) at 0 or when not paid.
- `AgentUiState.offline: Boolean`; `val canSend` false when offline (send, voice, image, scan show `offline_notice` instead of calling the network). Receipt scan in Add Expense does the same.
- `fun visibleRange(expenses: List<Expense>): Pair<String, String>?` (min/max `spendDate` of the loaded History pages); History calls `sync.onRangeShown` after each page load; Home after `loadMonth` with the month's first and last second.

- [ ] **Step 1: Failing tests:** `indicator hidden at zero`; `indicator hidden for free users`; `indicator shows the count for paid users`; `visible range spans loaded pages`; `visible range is null for an empty list`; `offline blocks send`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** PASS; app builds.
- [ ] **Step 5: Commit** `feat: sync indicator, offline state for chat and scan, page-open delete check`.

---

## Part C — Backend chat (hono)

### Task 9: vitest and file limits (security #3)

**Files:**
- Create: `vitest.config.ts` (copy of `git show origin/feat/telegram-dm:vitest.config.ts`), `src/utils/file-url.ts`, `src/services/ai/chat/file-policy.service.ts`
- Modify: `package.json` (`vitest` devDependency, `"test": "vitest run"`; `bun install` updates `bun.lock`), `src/constants/ai.ts`, `src/constants/error.ts` (`PAYLOAD_TOO_LARGE: 413`), `src/schemas/ai.ts`, `src/routes/ai.route.ts`, `src/handlers/ai.handler.ts`, `AGENTS.md` (Commands: `npm test`, tests in `__tests__/`)
- Test: `__tests__/utils/file-url.test.ts`, `__tests__/schemas/ai.test.ts`

**Interfaces:**
- Constants: `MAX_FILE_PARTS = 4`, `MAX_DATA_URL_BYTES = 5 * 1024 * 1024`, `MAX_CHAT_BODY_BYTES = 8 * 1024 * 1024`.
- `dataUrlByteLength(url: string): number | null` (decoded size from the base64 length and padding; null when not a base64 `data:` URL); `isAllowedFileUrl(url: string, supabaseUrl: string): boolean` (`data:` → true here (size is the schema's job); `https:` → same origin as `supabaseUrl` and pathname under `/storage/v1/object/public/`).
- `chatSchema`: user message parts refined to ≤ `MAX_FILE_PARTS` file parts and every `data:` URL ≤ `MAX_DATA_URL_BYTES` (422 via the validator).
- `assertFileUrlsAllowed(body: TAiChat, supabaseUrl: string): void` — throws `ChatError(422, "File URL not allowed")`; the handler calls it before `assertChatInputAllowed`.
- Route: `ai.use("/chat", bodyLimit({ maxSize: MAX_CHAT_BODY_BYTES, onError: (c) => errorResponse(c, { status: HTTP_STATUS.PAYLOAD_TOO_LARGE, title: "Request too large" }) }))` registered before `withSupabase`.

- [ ] **Step 1: Failing tests:** `storage public url is allowed`; `other host is rejected`; `look-alike host is rejected` (`https://<project>.supabase.co.evil.com/storage/v1/object/public/a.jpg`); `userinfo trick is rejected` (`https://<project>.supabase.co@evil.com/...`); `signed storage path is rejected`; `dot-dot path is rejected`; `data url of exactly 5 MB passes, one byte more fails`; schema: `four file parts parse`, `five file parts fail`, `oversized data url fails`.
- [ ] **Step 2:** `npm test` → FAIL. **Step 3:** Implement. **Step 4:** `npm test`, `npm run typecheck`, `npm run lint` → pass / no new errors.
- [ ] **Step 5: Commit** `fix: limit chat file parts, data URL size, body size and file hosts`.

### Task 10: Recurring and budget tools

**Files:**
- Create: `src/schemas/tool-result.schema.ts` (`toolResult`, moved from `schemas/expense.ts`), `src/schemas/recurring.schema.ts`, `src/schemas/budget.schema.ts`, `src/utils/tool-output.ts` (`toModelOutput`, `toMessage`, moved from `expense.tools.ts`), `src/utils/budget.ts`, `src/services/ai/tools/recurring.tools.ts`, `src/services/ai/tools/budget.tools.ts`, `src/types/recurring.ts`, `src/types/budget.ts`
- Modify: `src/schemas/expense.ts`, `src/services/ai/tools/expense.tools.ts` (imports only; keys and behaviour unchanged), `src/utils/date.ts`, `src/services/ai/agents/chat.agent.ts` (`tools: { ...expenseTools(c), ...recurringTools(c), ...budgetTools(c) }`)
- Test: `__tests__/utils/budget.test.ts`, `__tests__/utils/date.test.ts`, `__tests__/schemas/recurring.schema.test.ts`, `__tests__/schemas/budget.schema.test.ts`

**Interfaces:**
- `recurringTools(c: TContext)`: `listRecurring {}` → records `{id, name, amount, category, is_expense, day_of_month, is_active, last_run_date}`; `addRecurring {name 1..80, amount > 0, category int > 0, is_expense, day_of_month 1..31}` → record; `updateRecurring {id, name?, amount?, category?, is_expense?, day_of_month?}` → record (no fields → `{ok:false}`); `setRecurringActive {id, is_active}` → record; `deleteRecurring {id}` → `[{id}]`. Writes `needsApproval: true`; inserts set `user_id: userClaims.id`.
- `budgetTools(c: TContext)`: `listBudgets {}` → `{month: "YYYY-MM", budgets: [{id, category, category_name, amount, spent, remaining}]}`; `setBudget {category: int > 0 | null, amount > 0}` → `{id, category, amount}` (update the user's budget for that category, `is null` for overall, else insert); `deleteBudget {id}` → `[{id}]`.
- `malaysiaMonthRange(now: Date): { month: string; from: string; to: string }` — Malaysia local `YYYY-MM-01T00:00:00` and the next month's first instant (exclusive).
- `budgetProgress(budgets: {id; category: number | null; amount}[], expenses: {category: number | null; amount: number}[])` → adds `spent` and `remaining` (overall counts every expense; `is_expense = true` rows only are passed in).

- [ ] **Step 1: Failing tests:** `overall budget counts every expense`; `category budget counts only its category`; `remaining goes negative when overspent`; `month range uses Malaysia time at the UTC month edge` (2026-11-30T17:00Z → `2026-12`); `day of month 0 and 32 are rejected`; `recurring category is required`; `set budget accepts null category`; `set budget rejects zero amount`.
- [ ] **Step 2:** `npm test` → FAIL. **Step 3:** Implement (every `execute` path returns the envelope). **Step 4:** test/typecheck/lint pass.
- [ ] **Step 5: Commit** `feat: recurring and budget tools for the chat agent`.

### Task 11: Client feature gating and prompt rules

**Files:** Create `src/utils/client-features.ts`. Modify `src/constants/ai.ts`, `src/services/ai/agents/chat.agent.ts`, `src/handlers/ai.handler.ts`, `src/routes/ai.route.ts` (CORS `allowHeaders` + `X-Client-Features`), `src/services/ai/prompts/chat.prompt.ts`, `docs/chat-api.md`. Test: `__tests__/utils/client-features.test.ts`, `__tests__/services/ai/prompts/chat.prompt.test.ts`.

**Interfaces:**
- Constants: `CLIENT_FEATURES_HEADER = "X-Client-Features"`, `APPROVAL_CARD_FEATURE = "approval-card"`, `GATED_WRITE_TOOLS = ["addRecurring", "updateRecurring", "setRecurringActive", "deleteRecurring", "setBudget", "deleteBudget"] as const`; `chat.agent.ts` checks it against the built map (`GATED_WRITE_TOOLS satisfies readonly (keyof typeof tools)[]`), so a typo fails typecheck.
- `parseClientFeatures(header: string | undefined): ReadonlySet<string>` (comma-separated, trimmed, lower-cased); `offeredToolNames(all: readonly string[], features: ReadonlySet<string>): string[]`.
- `chatAgent(c: TContext, { features }: { features: ReadonlySet<string> })` — always all tools (so `TChatTools` and `validateUIMessages` see the full set), `activeTools` = `offeredToolNames(...)` (agent setting or `prepareStep`, whichever this `ai` version supports).
- Prompt: one static string; rules for recurring (day of month, category id from `listExpensesCategory`), budgets (overall = null category, one per category, `listBudgets` for "how much is left"), and "only the tools you are given exist; if a request needs one you do not have, tell the user to update the app".

- [ ] **Step 1: Failing tests:** `missing header offers no gated write tool`; `approval-card offers all tools`; `tokens are trimmed and case-insensitive`; `read tools are always offered`; `prompt is identical on every call`; `prompt mentions budgets and recurring`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement; document the header in `docs/chat-api.md`. **Step 4:** pass.
- [ ] **Step 5: Commit** `feat: offer new write tools only to clients with approval cards`.

### Task 12: Run service — checkpoint, error marker, run lease

**Files:**
- Create: `src/services/ai/chat/run.service.ts`, `src/services/ai/chat/lease.service.ts`
- Modify: `src/services/ai/chat/approval.service.ts` (export `pendingApprovals`, add `unexecutedApprovals`; the conditional update of `applyApprovals` also sets `metadata.runStartedAt`), `src/services/ai/chat/message.service.ts` (`appendMessage` sets `metadata.runStartedAt`), `src/schemas/ai.ts` (`chatMetadataSchema` + `error: z.boolean().optional()`, `runStartedAt: z.iso.datetime().optional()`), `src/constants/ai.ts` (`RUN_LEASE_MS = 3 * 60 * 1000`), `src/types/ai.ts` (`TReplySnapshotHandler`, `TReadReplyResult`), `src/handlers/ai.handler.ts`
- Test: `__tests__/services/ai/chat/run.service.test.ts`, `__tests__/services/ai/chat/approval.service.test.ts`, `__tests__/services/ai/chat/lease.service.test.ts`

**Interfaces:**
- From `origin/feat/telegram-dm:src/services/ai/chat/run.service.ts` and `src/services/telegram/continuation.service.ts`, without Telegram code: `generateMessageId`, `usageMetadata`, `saveOnceRun(before: TChatMessage, save: TReplySnapshotHandler): TReplySnapshotHandler`, and `readReply({ stream, message?, onSnapshot? }): Promise<{ reply: TChatMessage | undefined; failed: boolean }>` (returns the last snapshot even when the stream errored).
- `startChatRun({ c, agent, sessionId, messages, leaseMessageId, replyId? }): Promise<ReadableStream<UIMessageChunk>>` — `createAgentUIStream` (`originalMessages`, `generateMessageId` (or `() => replyId`), `messageMetadata: usageMetadata`) then `tee()`: one branch is returned for `createUIMessageStreamResponse`; the other runs inside `c.executionCtx.waitUntil` (keeps the run going if the client leaves): `readReply` with `saveOnceRun` when the last message has approved calls, then `saveMessage` of the final reply (with `metadata.error = true` when `failed`; skipped when it has no parts), and `releaseRunLease` when failed. Replaces `consumeSseStream`/`onEnd` in `aiChat`.
- `leaseExpired(runStartedAt: string | undefined, now: number): boolean`; `claimRunLease(admin, sessionId, message: TChatMessage, now: Date): Promise<boolean>` — conditional update matching the `runStartedAt` value read (or its absence), allowed only when `leaseExpired`; `releaseRunLease(admin, sessionId, uiId): Promise<void>`.

- [ ] **Step 1: Failing tests:** `saveOnceRun saves once when every approved call has run`; `saveOnceRun never saves without approved calls`; `saveOnceRun waits while a call has no output`; `readReply returns the last snapshot and failed on a stream error` (real `ReadableStream` of UI chunks ending in an `error` chunk); `unexecutedApprovals lists approved calls without output`; `absent lease is expired`; `lease younger than three minutes is held`; `held lease is not claimable` (pure precondition used by `claimRunLease`).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement; `aiChat` keeps its error mapping. **Step 4:** test/typecheck/lint pass; `npx wrangler deploy --dry-run` bundles.
- [ ] **Step 5: Commit** `feat: checkpoint approval continuations and mark failed replies`.

### Task 13: Retry body variant

**Files:** Create `src/services/ai/chat/retry.service.ts`. Modify `src/schemas/ai.ts` (`chatSchema` + `z.object({ sessionId: z.uuid(), retry: z.literal(true) })`), `src/types/ai.ts` (`TRetryPlan`), `src/handlers/ai.handler.ts`, `docs/chat-api.md` (retry table, `metadata.error`, 409 `Nothing to retry` / `Reply still running`, 413, header). Test: `__tests__/services/ai/chat/retry.service.test.ts`, `__tests__/schemas/ai.test.ts`.

**Interfaces:**
- `TRetryPlan = { kind: "rerun"; leaseMessage: TChatMessage } | { kind: "replace"; reply: TChatMessage; base: TChatMessage | undefined } | { kind: "continue"; leaseMessage: TChatMessage }`.
- `classifyRetry(messages: TChatMessage[]): TRetryPlan | null` — last is user → rerun; last assistant with `unexecutedApprovals` → continue (wins over the error marker); last assistant with `metadata.error` and no pending approvals → replace; else null.
- `cutBackToLastToolResult(reply: TChatMessage): TChatMessage | undefined` — parts up to and including the last tool part in `output-available` / `output-error` / `output-denied`; `undefined` when there is none.
- `prepareRetry(supabase, admin, sessionId, tools): Promise<{ messages: TChatMessage[]; leaseMessageId: string; replyId?: string }>` — 404 unknown session; null plan → 409 `Nothing to retry`; `claimRunLease` false → 409 `Reply still running`. Replace: history without the reply plus `base` when defined (same id continues), else `replyId = reply.id`. Never calls `consumeAiUsage`.
- Handler: `"retry" in body` → `prepareRetry` → `startChatRun`.

- [ ] **Step 1: Failing tests:** `user message without reply reruns`; `errored reply is replaced with its id`; `errored reply after tool results keeps the results`; `approved calls that never ran continue`; `approved-unexecuted wins over the error marker`; `pending approvals are not retryable`; `finished reply is not retryable`; schema `retry body parses`, `retry false is rejected`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** test/typecheck/lint pass.
- [ ] **Step 5: Commit** `feat: free retry for failed chat turns`.

---

## Part D — Android chat (kotlin)

### Task 14: Shared approval card, generic fallback, statuses

**Files:** Create `feature/agent/ai/ApprovalCards.kt`, `feature/agent/ApprovalCardTile.kt`. Modify `feature/agent/ai/UIMessage.kt` (`WriteTool` + new values, `canonicalWriteTool`), `feature/agent/ai/AgentMessage.kt`, `feature/agent/PendingActionPanel.kt`, `feature/agent/AgentViewModel.kt` (provides the lookup), strings (en/ms/zh-CN). Test: `app/src/test/java/spend/wise/feature/agent/ai/ApprovalCardsTest.kt`, `AgentMessageTest.kt` (extend).

**Interfaces:**
- `enum class WriteTool { ADD, UPDATE, DELETE, ADD_RECURRING, UPDATE_RECURRING, SET_RECURRING_ACTIVE, DELETE_RECURRING, SET_BUDGET, DELETE_BUDGET }`; `canonicalWriteTool(name)` maps the six new keys (camel and snake case).
- `PendingApproval(approvalId, toolCallId, toolName: String, tool: WriteTool?, input)` — `tool == null` = unknown. `pendingApprovalsOf` keeps every `approval-requested` part with an approval id (no `?: continue` drop).
- `interface ApprovalLookup { fun categoryName(serverId: Long?): String?; fun budgetCategory(serverId: Long): String?; fun recurringName(id: Long): String? }` — from `CategoryRepository.nameByServerId`, `BudgetRepository` (by `serverId`), `RecurringRepository` cache.
- `data class CardRow(@StringRes val label: Int, val value: String)`; `data class ApprovalCardModel(@StringRes val title: Int, val subject: String?, val rows: List<CardRow>, val destructive: Boolean)`; `fun approvalCardOf(approval: PendingApproval, lookup: ApprovalLookup, symbol: String): ApprovalCardModel` — per-tool rows for the six new tools; generic: title `agent_pending_generic`, subject = tool name, rows = top-level input fields (`label = agent_field_generic`, value `"key: value"`).
- `PendingActionPanel`: expense ADD/UPDATE/DELETE keep their current rows; every other approval renders `ApprovalCardTile(model, onRemove)`.
- `toDisplayParts`: a status for every tool part with `approval != null`: known tools → saved (add*, setBudget) / updated (update*, setRecurringActive) / deleted (delete*); unknown → `agent_tool_done`; `ok:false` or `output-error` → failed; `output-denied` → denied.

- [ ] **Step 1: Failing tests:** `unknown approval tool is kept pending`; `unknown tool gets a generic card with its input fields`; `set budget with null category reads Overall`; `add recurring shows category name and day of month`; `set recurring active false reads Pause`; `category name comes from the server id`; `set budget output shows saved`; `unknown approval tool output shows done`; `ok false shows failed`.
- [ ] **Step 2:** `./gradlew :app:testDebugUnitTest --tests "spend.wise.feature.agent.*"` → FAIL. **Step 3:** Implement. **Step 4:** PASS; `:app:compileDebugAndroidTestKotlin` builds.
- [ ] **Step 5: Commit** `feat: one approval card for every write tool with a generic fallback`.

### Task 15: Client features header and Retry row

**Files:** Create `feature/agent/RetryRow.kt`, `feature/agent/ai/RetryPolicy.kt`. Modify `feature/agent/ai/UiMessageStream.kt`, `feature/agent/AgentViewModel.kt`, `feature/agent/MessageList.kt`, strings (`agent_retry_prompt` "Couldn't get a reply.", `agent_retry`). Test: `app/src/test/java/spend/wise/feature/agent/ai/RetryPolicyTest.kt`, `ChatRequestTest.kt`.

**Interfaces:**
- `internal fun buildChatRequest(url: String, body: JsonObject, token: String?): Request` — adds `X-Client-Features: approval-card` (`const val CLIENT_FEATURES = "approval-card"`) to every `/ai/chat` request.
- `fun offersRetry(error: Throwable): Boolean` — `IOException`, `ChatStreamException`, `ChatHttpException` with status ≥ 500 → true; 402, 409, 410, 422, 429 (and other 4xx) → false.
- `fun inputToRestore(failed: UIMessage?, stored: List<UIMessage>): String?` — the failed user message's text when its id is not in `stored`.
- `AgentUiState.retry: RetryOffer?` (`data class RetryOffer(val failedUserMessage: UIMessage?)`); `AgentViewModel.retry()` posts `{sessionId, retry: true}`, continuation base = last message when it is an assistant; 409 → `reloadHistory()` then `inputToRestore`; the offer clears on any new send, session switch or success.

- [ ] **Step 1: Failing tests:** `network error offers retry`; `stream error offers retry`; `server error offers retry`; `paywall and limit do not offer retry`; `conflict gone and invalid do not offer retry`; `restores input when the failed message is not stored`; `no restore when it is stored`; `chat request carries the client features header`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** PASS; app builds.
- [ ] **Step 5: Commit** `feat: retry failed chat replies and announce approval-card support`.

---

## Part E — Auto-capture (kotlin)

### Task 16: Patterns and classifier (pure)

**Files:** Create `app/src/main/assets/capture_patterns.json`, `data/capture/CapturePatterns.kt`, `data/capture/CaptureClassifier.kt`, `data/capture/CaptureKeys.kt`. Test: `app/src/test/java/spend/wise/data/capture/CaptureClassifierTest.kt`, `CapturePatternsAssetTest.kt`, `CaptureKeysTest.kt`.

**Interfaces:**
- `@Serializable data class CapturePattern(val id: String, val pkg: String, val regex: String, val amountGroup: String, val merchantGroup: String?, val direction: Direction, val defaultCategory: String? = null)`; `enum class Direction { PAID, RECEIVED }`; `fun parsePatterns(json: String): List<CapturePattern>`.
- `sealed interface Capture { data class Confident(val pkg: String, val patternId: String, val amount: Double, val merchant: String?, val isExpense: Boolean, val defaultCategory: String?) : Capture; data class Quiet(val pkg: String, val amount: Double, val merchant: String?, val isExpense: Boolean) : Capture; data object Ignored : Capture }`.
- `fun classify(pkg: String, title: String?, text: String?, patterns: List<CapturePattern>, picked: Set<String>, muted: Set<String>): Capture` — spec 5.2 order; `muted` holds `"$pkg|$patternId"`; amounts like `RM1,234.50` / `MYR 50`; generic direction from the payment word (received, credited, refund, terima → income).
- `fun dedupeKey(pkg: String, id: Int, postTime: Long): String = "$pkg|$id|$postTime"`; `fun clientIdFor(key: String): String = UUID.nameUUIDFromBytes(key.toByteArray()).toString()`; `fun looksLikeOwnTransfer(amount: Double, isExpense: Boolean, postedAt: Long, others: List<CapturedItem>): Boolean` (same amount, opposite direction, ≤ 120 000 ms).

- [ ] **Step 0:** `adb -s bf5381fc shell pm list packages | grep -i -E "tngdigital|shopee|grab|maybank|ryt"` → record the five package names in the asset. Collect sample texts from `adb -s bf5381fc shell dumpsys notification --noredact` where present; anonymise names and amounts before they enter fixtures.
- [ ] **Step 1: Failing tests:** `known TNG payment is confident with amount and merchant`; `received money is income`; `unpicked app is ignored`; `promo with amount is ignored` ("Get RM5 off today!"); `OTP with amount is ignored`; `failed payment is ignored`; `generic payment word goes quiet`; `muted pattern is ignored`; `thousands separator parses`; `asset parses and every regex compiles`; `client id is stable per key`; `opposite amount within two minutes is own transfer`, `after 121 seconds it is not`, `same direction is not`.
- [ ] **Step 2:** `./gradlew :app:testDebugUnitTest --tests "spend.wise.data.capture.*"` → FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat: on-device payment notification patterns and classifier`.

### Task 17: Capture storage (Room 1 → 2) and repository

**Files:** Create `data/local/CaptureEntities.kt`, `data/local/CaptureDao.kt`, `data/capture/CaptureRepository.kt`. Modify `data/local/LedgerDatabase.kt` (version 2, `autoMigrations = [AutoMigration(from = 1, to = 2)]`), `app/schemas/` (2.json). Test: `app/src/test/java/spend/wise/data/capture/CaptureRepositoryTest.kt`, `app/src/test/java/spend/wise/data/local/LedgerMigrationTest.kt`.

**Interfaces:**
- Local-only (never synced) entities: `CapturedItemEntity(key PK, pkg, appLabel, patternId: String?, merchant: String?, amount: Double, isExpense: Boolean, postedAt: Long, categoryId: Long?, confident: Boolean, ownTransfer: Boolean)`, `CaptureSeenEntity(key PK, seenAt: Long)`, `CapturePatternStatsEntity(pkg, patternId, skips: Int, asked: Boolean, muted: Boolean)` (composite PK), `MerchantCategoryEntity(merchantKey PK, categoryId: Long)`.
- `CaptureRepository` (uses the current user's `LedgerDatabase`; no database → every call is a no-op): `val toReview: Flow<List<CapturedItem>>` (newest first), `val toReviewCount: Flow<Int>`, `suspend fun offer(capture: Capture, key: String, appLabel: String, postedAt: Long): CapturedItem?` (null when ignored or seen within 7 days; guesses the category: merchant memory → pattern default by name → null), `suspend fun save(key: String): Boolean` (via `ExpenseRepository.add` with `clientId = clientIdFor(key)`, `spendDate` = post time as Malaysia wall clock; `DuplicateClientIdException` counts as saved; remembers merchant → category; removes the item), `suspend fun markSaved(key: String, categoryId: Long?)` (Add Expense prefill path), `suspend fun skip(key: String): Boolean` (true when this is the 3rd skip of an app+pattern not yet asked), `suspend fun mute(pkg: String, patternId: String)`, `suspend fun resetMuted()`, `suspend fun mutedKeys(): Set<String>`, `suspend fun prune(now: Long)` (items > 30 days, seen keys > 7 days).

- [ ] **Step 1: Failing tests:** `same key within 7 days is offered once`; `save twice inserts one expense`; `save remembers the merchant category`; `third skip of a pattern asks once`; `muted pattern is reported`; `items older than 30 days are pruned`; `migration 1 to 2 keeps ledger rows` (`MigrationTestHelper` on the exported schemas).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat: local capture queue in the ledger database`.

### Task 18: Listener, question notifications, prefill entry

**Files:**
- Create: `data/capture/CapturePipeline.kt`, `data/capture/CaptureListenerService.kt`, `data/capture/CaptureNotifier.kt`, `data/capture/CaptureActionReceiver.kt`, `feature/expense/ExpensePrefill.kt`; debug-only `app/src/debug/java/spend/wise/debug/CaptureTestReceiver.kt` + `app/src/debug/AndroidManifest.xml`
- Modify: `app/src/main/AndroidManifest.xml` (service with `BIND_NOTIFICATION_LISTENER_SERVICE`, receiver `exported="false"`, `POST_NOTIFICATIONS`), `core/settings/SettingsStore.kt` (`autoCaptureEnabled` default false, `captureApps: Set<String>`), `navigation/Routes.kt` (`AddExpense(prefill: String? = null)`; existing call sites become `AddExpense()`), `navigation/AppNavHost.kt`, `MainActivity.kt` (`EXTRA_ADD_EXPENSE_PREFILL`), `feature/expense/AddExpenseViewModel.kt` (`applyPrefill`, then `capture.markSaved(sourceKey, categoryId)` after a successful save), strings
- Test: `app/src/test/java/spend/wise/data/capture/CapturePipelineTest.kt`, `CaptureNotifierTextTest.kt`, `app/src/test/java/spend/wise/feature/expense/ExpensePrefillTest.kt`

**Interfaces:**
- `class CapturePipeline @Inject constructor(settings: SettingsStore, auth: AuthRepository, repo: CaptureRepository, patterns: CapturePatternSource, notifier: QuestionNotifier)` with `suspend fun onPosted(pkg: String, id: Int, postTime: Long, title: String?, text: String?, appLabel: String)` — OFF, signed out, own package or unpicked → nothing; `Confident` → `offer` + `notifier.ask(item)`; `Quiet` → `offer` only.
- `interface QuestionNotifier { fun ask(item: CapturedItem); fun clear(key: String); fun askStopAsking(pkg: String, patternId: String, appLabel: String) }`; channel `capture_questions`; `fun questionText(item: CapturedItem, symbol: String, categoryName: String?): String` ("Paid RM 15.00 · Kopitiam (Food)?" / "Received RM 50.00 · Ali (Salary)?"), second line `capture_own_transfer` when flagged; Save / Skip actions with `setAuthenticationRequired(true)` on API 31+ (older: activity intents); content intent → `MainActivity` with the prefill extra; notification id = `key.hashCode()`.
- `CaptureListenerService` (`@AndroidEntryPoint`): reads `EXTRA_TITLE` / `EXTRA_TEXT` / `EXTRA_BIG_TEXT`, app label from `PackageManager`, calls the pipeline on the app scope; `onListenerConnected` → `repo.prune(now)`.
- `CaptureActionReceiver`: Save → `repo.save(key)`; Skip → `repo.skip(key)` and, when true, `notifier.askStopAsking`; Stop → `repo.mute`; always `notifier.clear(key)`.
- `@Serializable data class ExpensePrefill(val name: String, val amount: Double, val categoryId: Long?, val isExpense: Boolean, val spendDate: String, val clientId: String? = null, val sourceKey: String? = null)` with `encode()` / `ExpensePrefill.decode(s): ExpensePrefill?` and `toFormState()`; `AddEntry` gains `clientId`.
- Debug hook (debug source set only): `adb shell am broadcast -a spend.wise.debug.CAPTURE_TEST --es pkg <pkg> --es title <t> --es text <x> -n spend.wise/.debug.CaptureTestReceiver` runs `CapturePipeline.onPosted`.

- [ ] **Step 1: Failing tests:** `toggle off ignores everything`; `signed out ignores`; `unpicked app ignored`; `confident posts a question`; `quiet stores without a notification`; `reposted notification asks once`; `question text for a payment`, `for income`, `with own transfer note`; `prefill round-trips`, `bad prefill decodes to null`, `prefill keeps spend date exactly`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** PASS; `:app:assembleDebug :app:assembleRelease` build; the release merged manifest has the listener (it ships to everyone) but not `CaptureTestReceiver`.
- [ ] **Step 5: Commit** `feat: capture listener, question notifications and prefilled Add Expense`.

### Task 19: Settings: toggle, disclosure, access, app picker

**Files:** Create `feature/capture/CaptureSettingsScreen.kt`, `CaptureDisclosureScreen.kt`, `CaptureAppPicker.kt`, `CaptureSettingsViewModel.kt`, `CaptureState.kt`. Modify `feature/settings/SettingsScreen.kt` (row "Auto-capture payments" with status), `navigation/Routes.kt`, `navigation/AppNavHost.kt`, strings. Test: `app/src/test/java/spend/wise/feature/capture/CaptureStateTest.kt`, `app/src/androidTest/java/spend/wise/feature/capture/CaptureDisclosureTest.kt`.

**Interfaces:**
- `enum class CaptureStatus { OFF, NEEDS_ACCESS, ON }`; `fun captureStatus(enabled: Boolean, accessGranted: Boolean): CaptureStatus` (access from `NotificationManagerCompat.getEnabledListenerPackages`, re-read on resume).
- `data class InstalledApp(val pkg: String, val label: String)`; `val LAUNCH_APPS: Set<String>` (the five packages from Task 16); `fun pickerApps(installed: List<InstalledApp>, chosen: Set<String>?): List<Pair<InstalledApp, Boolean>>` — launch apps first, pre-ticked when `chosen == null` (first enable).
- Flow: toggle ON → disclosure (Continue / Not now) → `Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS` → picker → Android 13+ `POST_NOTIFICATIONS` request → ON. OFF keeps access and the list; shows "Remove notification access" (opens the same settings) and the MIUI note with `ACTION_APPLICATION_DETAILS_SETTINGS`. "To review (n)" row → Task 20 screen; "Reset muted" when any are muted.

- [ ] **Step 1: Failing tests:** `off when disabled`; `needs access when enabled without access`; `on when enabled with access`; `launch apps are listed first and pre-ticked on first enable`; `saved choice is kept`; androidTest `disclosure shows the nothing-leaves-your-phone text and Continue calls back`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** unit PASS; `:app:assembleDebugAndroidTest` builds.
- [ ] **Step 5: Commit** `feat: auto-capture settings with disclosure and app picker`.

### Task 20: To review list, Home banner, stop-asking

**Files:** Create `feature/capture/ToReviewScreen.kt`, `ToReviewViewModel.kt`, `feature/home/ToReviewBanner.kt`. Modify `feature/home/HomeScreen.kt`, `navigation/Routes.kt` / `AppNavHost.kt` (`AppRoute.ToReview`), `data/capture/CaptureNotifier.kt` (stop-asking notification with Stop / Keep asking), strings. Test: `app/src/test/java/spend/wise/feature/capture/ToReviewTest.kt`, `app/src/androidTest/java/spend/wise/feature/capture/ToReviewScreenTest.kt`.

**Interfaces:**
- Stateless `ToReviewContent(items: List<CapturedItem>, symbol: String, categoryName: (Long?) -> String, onSave: (String) -> Unit, onSkip: (String) -> Unit, onEdit: (String) -> Unit)`; test tags `review_item_<key>`, `review_save_<key>`, `review_skip_<key>`, `review_edit_<key>`. Edit → `AddExpense(prefill)` with `sourceKey = key`, `clientId = clientIdFor(key)`.
- `fun reviewBannerCount(count: Int): Int?` — null at 0. The banner shows for every user (free included).

- [ ] **Step 1: Failing tests:** `banner hidden at zero`; androidTest `items render newest first`, `save calls back with the key`, `skip calls back`, `own transfer note only on flagged items`, `empty state when nothing waits`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** unit PASS; instrumented on the phone: `./gradlew :app:assembleDebug :app:assembleDebugAndroidTest`, `adb -s bf5381fc install -r -t` both APKs, `adb -s bf5381fc shell am instrument -w -e package spend.wise.feature.capture spend.wise.test/androidx.test.runner.AndroidJUnitRunner` → `OK`, then `adb -s bf5381fc uninstall spend.wise.test` (test APK only).
- [ ] **Step 5: Commit** `feat: to review list and home banner for captured payments`.

---

## Part F — Integration, verification, release

### Task 21: End-to-end verification on device bf5381fc

**Files:** fixes only, wherever a scenario fails (one commit per fix, `fix: …`).

- [ ] **Step 1: Builds and tests.** hono: `npm test && npm run typecheck && npm run lint && npx wrangler deploy --dry-run`. kotlin: `./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug :app:assembleRelease :app:bundleRelease`.
- [ ] **Step 2: Setup.** `npm run dev` in the hono worktree; kotlin `local.properties` `AI_API_URL=http://127.0.0.1:8787`; `adb -s bf5381fc reverse tcp:8787 tcp:8787`; `./gradlew :app:installDebug`. The controller reads Supabase with read-only `execute_sql` to confirm server state. Ask nothing of the user; use the accounts already signed in on the phone (free and the promotional/Test Store paid account).
- [ ] **Step 3: Scenarios** (each: expected result in the app and, where noted, in Supabase):
  - **F1 free:** add, edit, delete online and in airplane mode; sign out/in → rows intact; Supabase gains no ledger rows for that user; Settings shows no sync indicator.
  - **F2 paid plan start:** plan becomes active → every local row appears in Supabase; an empty database seeds from the cloud (sign the paid account in on an emulator, or sign in a second account that has cloud rows; never clear the phone's data).
  - **F3 offline paid:** airplane mode, add 2 / edit 1 / delete 1 synced row → indicator "4 changes waiting"; swipe the app away, network on → WorkManager pushes (`adb shell dumpsys jobscheduler | grep spend.wise`), cloud matches, indicator hidden.
  - **F4 AI tools:** "set a RM500 budget for Food" → card "Budget · Food · RM 500.00" → Confirm → budget on the Budgets screen after the post-chat pull; recurring add / pause / delete with cards. Old-client check without tokens: temporarily (uncommitted) make `parseClientFeatures` return an empty set in the worktree, restart `wrangler dev`, open the session that holds the `tool-setBudget` part and send "set a RM300 overall budget" → history loads, no card, the reply says to update the app; then `git checkout -- src/utils/client-features.ts`.
  - **F5 retry:** airplane mode mid-stream → "Couldn't get a reply. [Retry]" → network on → Retry → one reply, quota unchanged (`ai_usage`); approve an add then cut the network → Retry → exactly one new expense row (Supabase count by name); double-tap Retry → second is 409 and the app reloads.
  - **F6 deletes from server:** AI `deleteExpense` on a row → gone from the phone after the chat run (pull + count check); delete a row from the cloud via the AI while the phone's History shows its month → gone on reopening History (page compare).
  - **F7 limits:** `curl -X POST localhost:8787/ai/chat` with a 9 MB body → 413 before auth (the 422 cases are covered by Task 9's tests); chat with a photo from the phone still works (storage URL allowed).
  - **F8 offline UI:** airplane mode → chat input and receipt scan show "You're offline", nothing is sent.
  - **F9 auto-capture:** Settings toggle ON → disclosure → grant access → picker (launch apps pre-ticked) → ON; debug broadcast with a TNG-style payment → question notification; lock the phone, tap Save → unlock prompt; Save → History row (local; for paid also in Supabase); same broadcast again → no question; generic "bayar RM 12.00" from a picked app → To review only; Skip 3× same pattern → stop-asking prompt → Stop → next one ignored; toggle OFF → broadcast ignored; revoke access in Android settings → "Notification access needed"; Home banner count matches.
- [ ] **Step 4:** Re-run Step 1 after the fixes; record results (scenario → pass/fail) in `.superpowers/sdd/2026-12-02-local-first-sync/progress.md`.

### Task 22: Docs and final whole-branch reviews

**Files:** hono `AGENTS.md` (Commands `npm test`; Structure: tools, run/retry/lease services, file policy, client features; Chat section: limits, retry, error marker, lease; Subscriptions: local-first push endpoint), `docs/chat-api.md`, `docs/subscription-api.md`; kotlin `README.md` (local-first + sync triggers, WorkManager, no realtime, sync indicator, auto-capture incl. MIUI note and the debug broadcast, Room schema export rule); the three specs' status → "implemented".

- [ ] **Step 1:** Write the docs. Commit (each repo) `docs: local-first sync, chat tools and retry, auto-capture`.
- [ ] **Step 2:** Whole-branch review per repo (superpowers:requesting-code-review) against the specs, Global Constraints and Review Focus; fix findings; re-run Task 21 Step 1.

### Task 23 (CONTROLLER only): Push

- [ ] **Step 1:** Confirm the Task 1 migration is applied (`list_migrations` shows `local_first_sync`).
- [ ] **Step 2: Backend first.** `git -C C:\vscode\expense-tracker-hono-local-first fetch origin`; if `origin/main` moved, rebase `feat/local-first-sync` and re-run hono tests; `git push origin feat/local-first-sync:main`. Watch the Workers Build for the worker until it is deployed; smoke test `POST /ai/chat` with a 9 MB body → 413.
- [ ] **Step 3: App.** Same for kotlin: fetch, rebase onto `origin/master` if needed, re-run unit tests, `git push origin feat/local-first-sync:master`; `gh run watch` the `release-apk.yml` run → success.
- [ ] **Step 4:** Report to the user: what shipped, scenario results, residual risks (two-device lapse resurrection; a write whose checkpoint save failed may repeat on retry after the lease).
