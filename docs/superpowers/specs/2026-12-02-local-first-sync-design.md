# Local-first data with cloud sync for paid users — design

Status: approved (2026-12-02), revised 2026-12-03 (no Realtime, delete
detection, WorkManager, offline UI, sync indicator, policy wrap, no undo)
Repos: `expense-tracker-kotlin` (most of the work, base branch `master`) and
`expense-tracker-hono` (one migration + docs, base `origin/main`, without the
Telegram PR).

## 1. Intent

Free users must cost nothing in Supabase. Their data lives only on the phone.
Paying users get their data in the cloud (so the AI chat, recurring expenses
and a second device can see it). When a plan ends, the phone keeps
everything; the cloud copy is deleted later by the existing retention job.
When the user subscribes again, the phone uploads its data again.

## 2. Goals

- The Android app reads and writes a local database (Room) for every user,
  free or paid. One set of screens and code paths for both.
- Free: nothing is written to Supabase. (Auth and the read of the user's own
  subscription state still go to Supabase, as today.)
- Paid: two-way sync of the five ledger tables (`expense`,
  `expense_category`, `budget`, `loan`, `loan_record`):
  - local changes are pushed up (also from the background, once a network is
    available);
  - rows created or edited on the server (AI chat tools, recurring-expense
    cron, another device) come down;
  - rows deleted on the server disappear from the phone.
- Subscribing (first time or again) uploads everything on the phone,
  including edits and deletes made while unsubscribed.
- Lapsing stops sync; the phone keeps all data and keeps working offline.

## 3. Non-goals

- Telegram. Not part of this design.
- Supabase Realtime for the ledger. `postgres_changes` authorizes every event
  per subscriber on one thread, and the Free/Pro plans cap concurrent
  connections at 200/500. Pulls run on triggers instead (6.4).
- Recurring expenses for free users. Recurring stays a paid-only feature run
  by the existing `process_recurring_expenses` cron, which already skips
  users without an active plan. The recurring screen stays cloud-direct
  (no Room table) and is locked for free users.
- Chat history (`chat_session` / `chat_message`) stays server-only. AI chat
  and scan are paid features already.
- Backup or device-to-device transfer for free users. A free user who
  uninstalls or loses the phone loses the data.
- Undo after a delete. Never added (deletes already ask for confirmation).
- Changing the retention window (90 days), the Supabase plan (Free) or prices.

## 4. Anti-goals (would make this a failure even if it "works")

- **Losing a free user's data.** The phone is their only copy. Sign-out,
  plan changes, sync errors and app updates must never wipe or corrupt the
  local database.
- **Wiping the phone after a cloud purge.** After the retention job deletes
  the cloud copy, the server has no rows. The phone must never read "row
  missing on the server" as "user deleted it" until it has re-uploaded
  everything (see 6.5).
- **Deleting a local edit.** Delete detection only ever removes rows that are
  synced (`server_id` set) and not `dirty`.
- New tables or more than the one new column per table in Supabase.
- Soft deletes. Deletes stay real `delete`s on the server, so no existing
  query (AI tools, report RPCs, purge) has to learn to skip deleted rows.

## 5. Approaches considered

1. **Custom sync on Room + one server column (`updated_at`)** — chosen.
   No new service or cost; builds on `client_id` and `import_local_data`.
2. **PowerSync** — rejected: another paid/hosted dependency for a sync
   problem that is simple here (one owner per row).
3. **Full re-download on every app open** — rejected: egress grows with
   every user and row (~3 GB/month at 100 users).

Within (1): `updated_at` only (no `deleted_at`); server deletes are found by
a count check and a per-screen range compare (6.4), not by Realtime.

## 6. Design

### 6.1 Supabase (one migration, `expense-tracker-hono/migrations/`)

- Add `updated_at timestamptz not null default now()` to the five tables,
  a `before update` trigger setting `updated_at = now()`, and an index on
  `(user_id, updated_at)` per table. Existing rows get `now()`.
- Extend `import_local_data(payload)` (same name and signature):
  - **upsert** rows marked `dirty: true` (on `(user_id, client_id)` conflict,
    overwrite the fields); rows marked `dirty: false` are
    **insert-if-missing** (never overwrite the cloud copy);
  - accept `deletes: { "<table>": [client_id, ...] }` and delete those rows
    (only the caller's; categories are never deleted);
  - keep: plan check (`P0402`), SECURITY INVOKER, category merge by name,
    budget one-per-category; return each row's server `id` and `updated_at`,
    plus `category_merges` (sent `client_id` → existing cloud `client_id`).
- Wrap `public.has_active_plan()` as `(select public.has_active_plan())` in
  every plan-gated write policy (drop and recreate the policies; no data is
  touched), so Postgres evaluates it once per statement instead of per row.
- Conflict rule: **the last write to reach the server wins.** One clock (the
  server's). Two phones editing the same row offline: the last to reconnect
  wins (accepted).
- Size: one 8-byte column + one index entry per row on five tables; at
  100,000 rows about 2–4 MB including indexes.

### 6.2 Android local database (Room)

- One database file **per signed-in user id**. Sign-out closes it; it is
  never deleted. Signing back in reopens the same file. No destructive
  migrations, ever.
- Five tables mirroring the server ones, keyed by `client_id` (UUID) with
  local references (`category`, `loan`) by local id. Each row also stores
  `server_id` (nullable), `dirty`, and the last seen server `updated_at`.
- Offline write rules: add and update set `dirty = true`; deleting a synced
  row records `pending_delete(table, client_id)`; deleting a never-uploaded
  row records nothing. So add → edits → one insert with the final values;
  add → delete → nothing sent; synced edit → delete → only the delete.
- Repositories (`ExpenseRepository`, `CategoryRepository`, `BudgetRepository`,
  `LoanRepository`) switch from Postgrest to Room. Places that receive
  server ids (AI approval cards, receipt scan, the cloud-direct recurring
  screen) map them through `server_id`.
- Spend dates keep the existing rule: Malaysia wall clock
  `YYYY-MM-DDTHH:mm:ss`, unchanged.

### 6.3 Push (paid only)

- Triggers: after local writes (debounced), on app start and foreground, on
  network regained, right before an `/ai/chat` request (short timeout; the
  message goes anyway), and from a **WorkManager** job with a
  network-connected constraint, enqueued whenever there is something to push
  (so edits made offline upload even if the app is closed).
- Sends all `dirty` rows and `pending_delete` entries to `import_local_data`,
  chunked (≤1000 rows; categories and loans in the first chunk). On success:
  store `server_id` / `updated_at`, clear `dirty` and the sent deletes, apply
  `category_merges`, then pull. On failure: keep everything; retry later.

### 6.4 Pull and delete detection (paid only)

- Triggers: app start, app foreground, network regained, after every
  successful push, and right after an `/ai/chat` run finishes (approval
  continuations too).
- Per table: rows with `updated_at > cursor − 1 minute`, paged; upsert by
  `client_id`; skip rows whose local copy is `dirty`; categories and loans
  before the rows that reference them (unknown category → Uncategorized).
- Delete detection, only while the plan is active **and** after the
  plan-start full push succeeded; only rows with `server_id != null` and
  `!dirty` may be deleted:
  - **Count check** on app open/foreground (after push and pull): per table
    compare the cloud row count with the local synced, non-dirty count; only
    when they differ fetch the `client_id` list (paged by 1000) and delete
    local rows missing from it.
  - **Page-open compare**: when a screen shows a date range (History pages,
    month views), pull, then fetch that range's expense `client_id`s and
    delete local rows in the same range missing from the response.
- Plan state: `SubscriptionReader` (`user_profile` / `user_entitlement`) as
  today, refreshed by the RevenueCat customer-info listener and on every app
  foreground. The `user_profile` Realtime channel and the ledger channels are
  removed.

### 6.5 Plan changes

- **Plan becomes active** (purchase, resubscribe, or first launch of this
  version for a paid user):
  1. push everything: `dirty` rows and deletes as normal, every other row as
     insert-if-missing (restores the cloud after a purge without
     overwriting newer cloud rows);
  2. repeat until everything is uploaded;
  3. full pull (cursor reset);
  4. only then enable delete detection.
  The delete detection never runs before step 2 has succeeded after a plan
  start. *Known limit (accepted):* with two devices, a row deleted in the
  cloud while the other device was lapsed comes back when it resubscribes.
- **New, empty local database** (new phone, reinstall, first launch), any
  plan: download the user's cloud rows once (reads are allowed on any plan)
  and store them as synced. Free users have no cloud rows.
- **Plan lapses:** stop push, pull, WorkManager and delete detection; keep
  `dirty` rows and `pending_delete`; they are pushed on the next plan start.

### 6.6 App UI

- AI chat and receipt scan show "You're offline" instead of trying when
  there is no network.
- Settings shows "N changes waiting to sync" for paid users (dirty rows +
  pending deletes); hidden at 0 and for free users.
- No undo after delete.

### 6.7 What stays the same

- `/ai/chat`, `/ai/scan` and the backend read and write Supabase directly.
- Recurring expenses: cloud-only, paid-only. `purge_lapsed_user_data`: 90
  days. New users start with no categories; the app's "Loan" category is
  created in Room like any other row.

## 7. Left to the builder

- Room entity/DAO layout, debounce timing, chunk size, WorkManager backoff,
  throttling of the count check and page compare.
- Test strategy, with at least: the plan-start ordering in 6.5, lapse →
  edit/delete offline → resubscribe before and after a purge, category merge
  by name, server-created rows arriving, a server delete found by the count
  check and by a page compare, a dirty row never deleted by either.
