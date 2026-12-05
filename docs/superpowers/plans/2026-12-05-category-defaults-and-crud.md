# Default Categories, Category CRUD and One Device per Account — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** New users start with default categories in their language; every user can create, rename (merge) and delete (move records) categories; an account is signed in on one device at a time; the AI's category cache is cleared per user after a change.

**Architecture:** Categories sync like expenses — a rename is a dirty row, a delete is a pending delete carrying its move target, and `import_local_data` moves every row (expenses, budgets, recurring) server-side before deleting. One active device per account (newest sign-in wins via `signOut(others)` + `user_profile.active_device_id`) removes concurrent editors. The app calls a Worker endpoint to clear that user's KV category cache after a category change is pushed.

**Tech Stack:** Supabase Postgres (RLS, plpgsql), Hono on Cloudflare Workers, vitest; Kotlin + Jetpack Compose, Room, supabase-kt, JUnit.

**Spec:** `docs/superpowers/specs/2026-12-05-category-defaults-and-crud-design.md` (backend repo).

## Global Constraints

- Worktrees: backend `C:\vscode\expense-tracker-hono-categories` (branch `feat/category-crud` from origin/main); app `C:\vscode\expense-tracker-kotlin-categories` (branch `feat/category-crud` from origin/master 5548526 — create it in Task 3). Never touch `C:\vscode\expense-tracker-hono` or `C:\vscode\expense-tracker-kotlin`.
- No push to main/master, no merge, no deploy. One PR per repo at the end.
- Migration: one file `migrations/20261205000000_category_crud_and_device.sql`; it deletes no data. Supabase MCP is unavailable in this session, so the user applies it (dashboard SQL editor) before the app build is tested; nobody runs SQL against production otherwise.
- Defaults (exact): expense **Food, Transportation, Household, Entertainment, Healthcare, Others**; income **Salary, Other income**; plus **Loan** (`LOAN_CATEGORY_NAME = "Loan"`, never translated in storage). ms / zh names come from string resources (builder writes natural translations).
- Limit: 10 expense + 10 income user categories, Loan excluded, app-side only.
- Loan: never renamed, merged into or deleted — enforced in the app and in `import_local_data`.
- Tool keys, tool input schemas and `chatInstructions()` unchanged.
- hono: `npm test`, `npm run typecheck`, `npm run lint` gain no errors; AGENTS.md › Code rules.
- kotlin: `./gradlew :app:testDebugUnitTest :app:assembleDebug :app:compileDebugAndroidTestKotlin` green; no `!!`, no unchecked casts, files ≤ ~300 lines; strings in `values/`, `values-ms/`, `values-zh-rCN/`; Room migrations tested, never destructive. Never run connected/instrumented tests or install on the phone without the user.
- Every commit message ends with `Co-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>`.

## Review Focus

1. Delete "Food" → move to "Groceries" while Food has expenses, a budget (Groceries also has one) and a recurring item: nothing ends up uncategorized; Groceries keeps its own budget — Task 1 (SQL review + verification script), Task 3 (`delete moves local expenses and keeps target budget`).
2. Rename onto an existing same-type name merges, onto the other type or "Loan" is refused — Task 3 (`rename onto existing name merges`, `rename to Loan refused`), Task 1 (server ignores Loan).
3. A returning user or second phone never gets duplicate defaults; a new user offline at first launch gets them once the seed succeeds — Task 4 (`defaults only after empty successful seed`, `no defaults when seed brings categories`).
4. Old phone after another sign-in: signed out on next start/sync, local data kept — Task 6 (`mismatched active device signs out and keeps the database`).
5. Free user deletes/renames while free, then subscribes: changes reach the cloud with the plan-start push — Task 3 (`pending category delete survives lapse and is pushed`).

---

## Backend (`C:\vscode\expense-tracker-hono-categories`)

### Task 1: Migration — category writes, move-on-delete, device claim

**Files:** Create `migrations/20261205000000_category_crud_and_device.sql`, `migrations/tests/20261205000000_verify.sql` (a self-contained check script that runs inside `begin … rollback` against a throwaway test user it creates and deletes in the same transaction). Modify `src/types/database.ts` (hand-edit: `user_profile.active_device_id`, RPC `claim_device`), AGENTS.md (Subscriptions & AI quota / local-first bullets: categories now updatable/deletable via sync; `claim_device`).

- [ ] Step 1: Write the migration:
  - RLS on `expense_category`: `users update own categories` / `users delete own categories` (owner + `(select public.has_active_plan())`), matching the existing policy style in `20261203000000_local_first_sync.sql`.
  - Replace `import_local_data(payload jsonb)` from `20261203000000_local_first_sync.sql` (copy it, change only): dirty categories overwrite `name` by `client_id` (merge-by-name on a same-type clash, reported in `category_merges`; never touch a row named `Loan` with `is_expense`); new `deletes.categories [{client_id, move_to_client_id}]` processed after the category upsert and before expenses/budgets — move `expense`, `budget` (drop the moved budget if the target has one), `recurring_expense` rows to the target, then delete; skip if the target is unknown or of the other type; ignore `Loan`.
  - `alter table public.user_profile add column active_device_id text;` and `create function public.claim_device(p_device_id text) returns void` (SECURITY DEFINER, `set search_path = ''`, upsert own `user_profile` row with `auth.uid()`; grant execute to authenticated).
- [ ] Step 2: Write the verification script covering Review Focus 1 and 2 and `claim_device`, using `set local role authenticated` + `request.jwt.claims` for a test uid and an active entitlement row; every assertion `raise exception` on failure; ends with `rollback`.
- [ ] Step 3: `npm run typecheck` (database.ts edit). Commit `feat: category rename/delete sync and device claim migration`.
- [ ] Note for the controller: the user applies the migration and runs the verification script in the Supabase SQL editor before Task 7's device test.

### Task 2: `POST /ai/categories/refresh`

**Files:** `src/routes/ai.route.ts` (route behind the existing user-JWT `withSupabase({ auth: "user" })`), `src/handlers/ai.handler.ts` (or a new `categories.handler.ts`), `src/libs/cache.ts` (a `deleteCached(kv, key)` helper if none), `docs/chat-api.md`, AGENTS.md. Test: `__tests__/handlers/categories.handler.test.ts`.

- [ ] Step 1: Failing tests: `refresh deletes only the caller's category key` (fake KV records `delete(cacheKey("categories", CACHE_KEY_VERSION.CATEGORIES, userId))`), `refresh returns 204`, `unauthenticated is 401`.
- [ ] Step 2: Implement (reuse `cacheKey` exactly as `getCategories` builds it). **Step 3:** `npm test && npm run typecheck && npm run lint`. **Step 4:** commit `feat: per-user category cache refresh endpoint`.

## App (`C:\vscode\expense-tracker-kotlin-categories`)

### Task 3: Category data layer and sync

**Files:** `data/local/Entities.kt` (`PendingDeleteEntity` gains `moveToClientId: String? = null`), `data/local/LedgerDatabase.kt` (version 3 + `MIGRATION_2_3`, schema exported), DAOs, `data/repository/CategoryRepository.kt` (`rename`, `delete`, `merge`, `canAdd(isExpense)`), `data/sync/SyncPush.kt` (dirty category names; `deletes.categories` with `move_to_client_id`), `data/sync/SyncPull.kt` + `DeleteDetection.kt` (apply renames; remove synced clean categories missing on the server after the pull), and the post-push `POST /ai/categories/refresh` call when the push carried a category change. Tests under `app/src/test/.../data/`.

- [ ] Step 1: Failing tests: `migration 2 to 3 keeps pending deletes`; `rename marks dirty`; `rename onto existing name merges`; `rename to other-type name refused`; `rename to Loan refused`; `delete moves local expenses and keeps target budget`; `merge is delete with move`; `Loan cannot be deleted or renamed`; `limit blocks the 11th expense category and ignores Loan`; `push sends dirty category name and category deletes with target`; `pending category delete survives lapse and is pushed`; `pull applies a rename`; `synced clean category missing on server is removed after pull`; `category push triggers cache refresh; failure ignored`.
- [ ] Step 2: FAIL → Step 3: implement → Step 4: full command green → Step 5: commit `feat: category rename, delete and merge with sync`.

### Task 4: Defaults

**Files:** `CategoryRepository` / `SyncCoordinator` or `SyncSession` (create defaults once after a successful seed that found no categories), string resources (default names en/ms/zh), `core/ui/components/TransactionRow.kt` and `core/ui/theme/CategoryPalette.kt` (ms/zh default names). Tests.

- [ ] Step 1: Failing tests: `defaults only after empty successful seed` (6 expense + 2 income + Loan, names from the current locale); `no defaults when seed brings categories`; `no defaults while seed has not succeeded`; `defaults created once` (second trigger no-op); `ms name gets the Food icon and hue`.
- [ ] Steps 2–5 as above; commit `feat: default categories for new users`.

### Task 5: Settings → Categories screen

**Files:** new `feature/settings/categories/` (screen, ViewModel, dialogs), navigation entry from Settings, strings (3 locales). androidTest compile-only.

- [ ] Expense / Income tabs; rows with rename and delete (Loan locked); Add (disabled at the limit with the message); delete dialog with counts (expenses, budgets; recurring for paid users) and a same-type target picker; merge confirmation on a duplicate name; refusal messages (other type, Loan). ViewModel unit tests for the dialog state and counts.
- [ ] **"＋ New category" at the bottom of the category picker in the add/edit expense form** (`feature/expense/ExpenseForm.kt` and its ViewModels): opens the same add dialog (same type as the form's expense/income toggle, same limit check, same duplicate-name handling — an exact duplicate just selects the existing category); on success the new category is selected in the form. Hidden or disabled with the limit message when the type is at 10. Test: `new category from the form is created and selected`.
- [ ] Commit `feat: categories screen and new category from the expense form`.

### Task 6: One device per account

**Files:** device id store (DataStore/SharedPreferences, generated once per install), `data/repository/AuthRepository.kt` (after every successful sign-in: `auth.signOut(SignOutScope.OTHERS)` then `claim_device(deviceId)`), an active-device check on app start/foreground and before each sync (read own `user_profile.active_device_id`; set and different → sign out with "You signed in on another device", database file kept), strings. Tests.

- [ ] Failing tests: `sign-in signs out other sessions and claims the device`; `mismatched active device signs out and keeps the database`; `matching or unset active device does nothing`; `check failure (offline) does not sign out`. Implement; full command; commit `feat: one signed-in device per account`.

### Task 7: Verify and open PRs

- [ ] Ask the user to apply the migration and run the verification script (Task 1). Then, with the user, install the debug build (`./gradlew :app:installDebug`, never uninstall/`pm clear`) and check: new account gets the defaults in the phone's language; rename / merge / delete with move; sign in on a second device signs the first out.
- [ ] Push both branches; open one PR per repo with the migration-first rollout order and the manual checklist.
