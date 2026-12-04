# Default categories, category management and one device per account — design

Date: 2026-12-05. Repos: `expense-tracker-hono` (backend + Supabase migrations) and `expense-tracker-kotlin` (app).

## Why

A new user starts with no categories, so manual entry has nothing to pick, the AI has no category id to use, and auto-capture's category lookup finds nothing. Today categories can only be added: there is no rename or delete in the app, and on the server `expense_category` is insert-only (no UPDATE policy, never deleted; `import_local_data` matches categories by `client_id`, then merges by name). The owner wants new users to start with a default set and full category management (create, rename, delete).

Rename and delete across two phones that edit at the same time needs tombstones and redirects. The owner chose instead to allow **one signed-in device per account** (the newest sign-in wins), which removes concurrent multi-device editing and the two-phone data merge.

## Goals

- **Defaults.** A new user's empty category list is filled once with **6 expense** categories (Food, Transportation, Household, Entertainment, Healthcare, Others) and **2 income** categories (Salary, Other income), stored **in the app's current language** at creation (en / ms / zh), plus the system **Loan** category.
- **Loan.** Always present (created with the defaults; on demand for existing users, as today), cannot be renamed or deleted, does not count towards the limit. Stored under the fixed name `LOAN_CATEGORY_NAME` ("Loan", it is looked up by that name), shown translated in the UI.
- **Limit.** At most **10 expense** and **10 income** user categories (Loan excluded). Checked only when the user adds a category (Add disabled with "Maximum 10 expense categories" / income); sync never rejects, so an account over the limit simply cannot add more until it is under.
- **Create / rename / delete** on Settings → Categories (Expense / Income tabs), for every user (free: on the phone only; paid: synced).
- **Delete asks where the records go:** "Delete *Food*? 23 expenses, 1 budget and 2 recurring items use it. Move them to: [category of the same type]". Expenses, budgets and recurring items move, then the category is deleted. If the target already has a budget, the target's budget is kept and the deleted category's budget is removed.
- **Rename onto an existing name (same type) offers a merge:** "*Food* already exists. Merge *Makan* into it? Its 12 expenses will move to *Food*." — exactly delete-with-move with the existing category as target. Renaming onto a name used by the other type, or onto "Loan", is refused.
- **One device per account.** Signing in on a phone signs every other device out (newest sign-in wins). The old phone is signed out on its next sync or app start; its login screen then shows a note that stays until the next sign-in: "You signed in on another device" when its own check found the other device, or "You were signed out — you may have signed in on another device" when its session ended without the user signing out (the revoked session was cleared by the SDK). Its local data stays on it.
- **AI category cache** stays (KV, 300 s) and is cleared **for that user only** after their category change reaches the cloud.

## Non-goals

- The AI creating, renaming or deleting categories (it only reads them).
- Undo for delete / merge.
- Using the same account on two devices at once (phone + tablet).
- Icons or colours beyond the existing maps (the ms / zh names of the defaults are added to them).
- Server-side enforcement of the 10 limit.

## Anti-goals

- Losing a record because its category was deleted.
- A sync failure caused by the category limit.
- Defaults created for an existing user, or twice on one account.
- Soft deletes (the local-first design has none).
- Locking a user out because an old phone is lost (hence newest-wins, not "block the new sign-in").

## Approaches

1. **Categories sync like expenses + one device per account (chosen).** Rename = a dirty category row; delete = a pending delete carrying the move target; the server moves every row pointing at the category (including recurring items, which are cloud-only) and deletes it in the same `import_local_data` transaction. With one active device there is no concurrent editor, so no tombstone/redirect table.
2. Multi-device with a server redirect table so late offline rows follow a deleted category — rejected by the owner in favour of one device per account.
3. A server-only "delete category" endpoint — rejected: online only, and free users never write to Supabase.
4. Soft delete — rejected: the sync design has no soft deletes.

## Design

### Server (one Supabase migration)

- `expense_category`: UPDATE and DELETE RLS policies for the owner, plan-gated like other synced writes (`(select public.has_active_plan())`).
- `import_local_data` (replace the function; same signature):
  - `categories[]` with `dirty: true` **overwrite** `name` (matched by `client_id`); a clean row stays insert-if-missing. A dirty rename onto a name the account already uses for the same type merges into that category (as the existing insert merge does) and is reported in `category_merges`. A category that the same payload deletes (`deletes.categories`) is never a merge target, for a rename or for a new category's name merge. The plan-start full push uses the same rules.
  - New `deletes.categories: [{ client_id, move_to_client_id }]` (the app's local `client_id`s). Processed **after** the category upsert (so a new, renamed or merged target resolves through `cat_map`) and **before** expenses/budgets: move `expense.category`, `budget.category` (drop the moved budget when the target already has one) and `recurring_expense.category` to the target for this user, then delete the category. Unknown category → no-op. Unknown target, or a target of the other type → the delete is skipped (the category stays). A row named `Loan` (expense) is never renamed, merged into, or deleted.
  - An expense or budget pushed later that points at a deleted category resolves to `null` (Uncategorized), as unknown categories do today. With one active device this only happens if an old phone signs back in with unsynced rows.
- `user_profile.active_device_id text` (nullable) and RPC `claim_device(p_device_id text)` (SECURITY DEFINER, `auth.uid()`), called on every sign-in. Clients already read their own `user_profile` under RLS.
- No data is deleted by the migration (policies, a function replacement, a column, an RPC).

### Backend Worker

- `POST /ai/categories/refresh` (user JWT, no body): deletes the KV key `categories:<CACHE_KEY_VERSION.CATEGORIES>:<userId>` for the caller only, returns 204. Keep `getCategories`'s KV cache (300 s TTL as the backstop if the call never arrives). KV is eventually consistent: another region may serve the old list for up to ~60 s.

### App (Kotlin)

- **Categories**
  - `CategoryRepository`: `rename(id, name)`, `delete(id, moveTo)`, `merge(from, into)` (= delete with move), all local Room transactions. Rename marks the row dirty. Delete/merge moves the local expenses and budgets (keeping the target's budget), records a **pending category delete** `{client_id, move_to_client_id}`, deletes the row, requests a push. Pending deletes and dirty renames behave like the existing pending expense deletes (kept while free or lapsed, sent with the plan-start full push). Room version bump with a tested migration.
  - Push: dirty categories carry their new name; `deletes.categories` carries the pending deletes. Pull: renamed categories (newer `updated_at`) update the local name; a synced, clean local category missing on the server is removed after the pull (its rows were moved by the server and arrive in the same pull, so none is left pointing at it). `DeleteDetection.kt`'s "categories are never deleted" changes accordingly.
  - After a successful push that carried a category rename or delete, call `POST /ai/categories/refresh` (fire-and-forget; failures ignored).
  - Defaults: created once, in one transaction, when the local category list is empty **after a successful first cloud download (seed) that found no categories**. If the seed can't run yet (offline), defaults wait until it succeeds. Names from string resources in the app's current language. Loan is created with them.
  - Settings → Categories: two tabs; rows with rename and delete (Loan shown locked); Add with the limit state; delete dialog with counts (expenses and budgets from the local database, recurring count for paid users from the loaded list) and a same-type target picker; merge prompt on a duplicate name.
  - Icon and colour maps get the ms / zh names of the defaults. New strings in `values/`, `values-ms/`, `values-zh-rCN/`.
- **One device per account**
  - A device id generated once per install and kept in app storage.
  - On every successful sign-in: `auth.signOut(scope = others)` (revokes other sessions' refresh tokens) and `claim_device(deviceId)`.
  - On app start/foreground and before each sync: read `user_profile.active_device_id`; when it is set and differs from this device's id, sign out and show the persistent login-screen note "You signed in on another device". A session that ends without a user-initiated sign-out (supabase-kt clears a revoked session itself) shows "You were signed out — you may have signed in on another device" instead. The local database file is kept (as on any sign-out), so data comes back if the user signs in on this phone again (which then signs the other one out).

### Known cases

- A free user who switches phones starts empty on the new phone (their data was never in the cloud) — as today.
- An old phone that signs back in pushes its unsynced rows; a row pointing at a category deleted meanwhile becomes Uncategorized.
- The 10 limit is app-side only.

## Left to the builder

Exact SQL, Room schema details (pending category deletes table or reuse of the existing pending-deletes table), Compose layout, exact copy and translations, test names.
