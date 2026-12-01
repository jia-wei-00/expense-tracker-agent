# Local-first data with cloud sync for paid users — design

Status: draft for review (2026-12-02)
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
  - local changes are pushed up;
  - rows created or edited on the server (AI chat tools, recurring-expense
    cron, another device) come down;
  - rows deleted on the server disappear from the phone.
- Subscribing (first time or again) uploads everything on the phone,
  including edits and deletes made while unsubscribed.
- Lapsing stops sync; the phone keeps all data and keeps working offline.

## 3. Non-goals

- Telegram. Not part of this design.
- Recurring expenses for free users. Recurring stays a paid-only feature run
  by the existing `process_recurring_expenses` cron, which already skips
  users without an active plan. The recurring screen stays cloud-direct
  (no Room table) and is locked for free users.
- Chat history (`chat_session` / `chat_message`) stays server-only. AI chat
  and scan are paid features already.
- Backup or device-to-device transfer for free users. A free user who
  uninstalls or loses the phone loses the data. (Existing export/backup
  features, if any, are untouched.)
- Changing the retention window. `purge_lapsed_user_data` keeps its current
  90 days in this project. Shortening it to 1 month is a separate change
  that needs its own confirmation with a dry-run count first.

## 4. Anti-goals (would make this a failure even if it "works")

- **Losing a free user's data.** The phone is their only copy. Sign-out,
  plan changes, sync errors and app updates must never wipe or corrupt the
  local database.
- **Wiping the phone after a cloud purge.** After the retention job deletes
  the cloud copy, the server has no rows. The phone must never read "row
  missing on the server" as "user deleted it" until it has re-uploaded
  everything (see 6.5).
- New tables or more than the one new column per table in Supabase.
- Soft deletes. Deletes stay real `delete`s on the server, so no existing
  query (AI ledger, report RPCs, purge) has to learn to skip deleted rows.

## 5. Approaches considered

1. **Custom sync on Room + one server column (`updated_at`)** — chosen.
   No new service or cost; builds on `client_id` and `import_local_data`,
   which are already live. Costs us the sync code (est. 300–500 lines Kotlin).
2. **PowerSync** (hosted sync service with a Kotlin SDK) — rejected: another
   paid/hosted dependency and sync rules to maintain, for a sync problem
   that is simple here (one owner per row).
3. **Full re-download on every app open, no schema change** — rejected:
   Supabase egress grows with every user and every row (~3 GB/month at
   100 users), and it needs a full diff on the phone anyway.

Within (1) the user chose: `updated_at` only (no `deleted_at`); deletes are
detected with an id-list check plus Realtime delete events.

## 6. Design

### 6.1 Supabase (one migration, `expense-tracker-hono/migrations/`)

- Add `updated_at timestamptz not null default now()` to the five tables,
  with a `before update` trigger setting `updated_at = now()`, and an index
  on `(user_id, updated_at)` per table. Existing rows get `now()`.
- Extend `import_local_data(payload)` (keep the name; nothing calls it yet):
  - **upsert** for rows marked `dirty: true` in the payload (on
    `(user_id, client_id)` conflict, update the row's fields); rows marked
    `dirty: false` keep today's insert-if-missing behaviour (see 6.5);
  - accept `deletes: { "<table>": [client_id, ...] }` and delete those rows
    (only the caller's, FK order as in the purge);
  - keep: plan check (`P0402`), SECURITY INVOKER, category merge by name,
    budget one-per-category, the returned id map (add each row's server
    `updated_at`).
- Conflict rule: **the last write to reach the server wins.** One clock (the
  server's), so phone clock skew cannot matter. Effect: edits made while
  unsubscribed overwrite the older cloud copy on resubscribe, which is what
  we want.
- No RLS change: reads are already open to the owner; writes already need a
  plan.
- Size: one 8-byte column + one index entry per row on five tables. Today
  177 expense rows; at 100,000 rows it is about 2–4 MB including indexes.

### 6.2 Android local database (Room)

- One database file **per signed-in user id**. Sign-out closes it; it is
  never deleted. Signing back in reopens the same file.
- Five tables mirroring the server ones. Keys and references use
  `client_id` (UUID) — `category_client_id`, `loan_client_id` — so rows can
  exist before the server knows them. Each row also stores:
  - `server_id` (nullable bigint) — set once the server has the row;
  - `dirty` (bool) — changed locally since the last successful push;
  - the server `updated_at` last seen (for information; the pull cursor is
    kept separately per table).
- A local-only `pending_delete(table, client_id)` table records deletes of
  rows that had reached the server, so they can be pushed later (also
  across a lapse). Deleting a row that never reached the server just
  deletes it.
- Repositories (`ExpenseRepository`, `CategoryRepository`, `BudgetRepository`,
  `LoanRepository`) switch from Postgrest to Room for every read and write.
  Summary/trend/filter queries become Room queries.
- Spend dates keep the existing rule: Malaysia wall clock,
  `YYYY-MM-DDTHH:mm:ss`, no timezone shift (the column is
  `timestamp without time zone`).

### 6.3 Push (paid only)

- Triggered after local writes (debounced), on app start, on reconnect, and
  right before an `/ai/chat` request (so the AI sees the user's latest
  rows).
- Sends all `dirty` rows and all `pending_delete` entries to
  `import_local_data`, chunked (~1000 rows; categories and loans in the first
  chunk). On success: store `server_id` / `updated_at` from the id map,
  clear `dirty`, clear the sent `pending_delete` entries. On failure: leave
  everything as is and retry later (the RPC is idempotent).
- Category merge: if the server matched a local category to an existing
  cloud category by name, the phone rewrites its local category to that
  row's `client_id` and repoints local expenses/budgets.

### 6.4 Pull (paid only)

- Per table: `select … where updated_at > cursor - 1 minute` (the overlap
  covers transactions that commit late), upsert into Room by `client_id`.
  Skip a pulled row when the local copy is `dirty` (the local edit is pushed
  next and wins under 6.1's rule). Advance the cursor to the newest
  `updated_at` received.
- Realtime (the existing `RealtimeSync`, now writing into Room instead of
  in-memory caches): inserts/updates trigger a pull; deletes remove the local
  row by id.
- Delete check on app start (after a successful push): fetch the list of
  `client_id`s per table for this user; delete local rows that have a
  `server_id`, are not `dirty`, and are not in the list.
- Server-created rows (AI tools, recurring cron) have a server-generated
  `client_id` and arrive through the pull like any other row.

### 6.5 Plan changes

- **Plan becomes active** (first purchase, resubscribe, or first launch of
  this app version for an existing paid user):
  1. push everything on the phone: `dirty` rows and `pending_delete`
     entries as normal (upsert / delete), and every other row as
     **insert-if-missing** (the payload marks each row `dirty` or not;
     `import_local_data` upserts dirty rows and only inserts clean ones that
     the server lacks). This restores the cloud after a purge without
     overwriting newer cloud rows that another device or the AI wrote while
     this phone was lapsed;
  2. repeat until everything is uploaded;
  3. full pull (cursor reset) — this also seeds an empty phone (new device,
     existing paid users after the update);
  4. only then enable the delete check and Realtime.
  Step order is a hard rule: the delete check never runs before step 2 has
  succeeded after a plan start.
  *Known limit (accepted, our call):* with two devices, a row deleted in the
  cloud by device A while device B was lapsed comes back when B
  resubscribes, because "missing on the server" is indistinguishable from
  "purged". Avoiding it would need tombstones, which this design rules out.
- **New, empty local database for any user** (new phone, reinstall, first
  launch of this version), whatever the plan: if the user has rows in the
  cloud, download them once (reads are allowed for the owner on any plan)
  and store them as synced (`server_id` set, not `dirty`). A lapsed user who
  reinstalls within the 90-day window gets their data back this way; a free
  user sees nothing extra (no cloud rows). Today no user without a plan has
  cloud rows (checked 2026-12-02: 0 users). *(Our call.)*
- **Plan lapses:** stop push, pull and Realtime. Keep `dirty` flags and
  `pending_delete` entries; they are pushed on the next plan start.
- Plan state comes from the existing `SubscriptionReader` / `user_profile`
  Realtime; "active" means `user_entitlement.entitled_until > now()` as
  today.

### 6.6 What stays the same

- `/ai/chat`, `/ai/scan` and the backend read and write Supabase directly.
  Scan results are saved by the app into Room and pushed like any other row.
- Recurring expenses: cloud-only, paid-only, unchanged.
- `purge_lapsed_user_data`: unchanged (90 days).
- New users start with no categories, as today (there is no signup trigger
  seeding them; checked 2026-12-02). The app's only self-created category,
  "Loan" (`CategoryRepository.findOrCreateLoanCategory`), is created in Room
  like any other row. If default categories are added later, they are
  seeded on the phone, never by a server trigger, and dedupe by name on
  upload.

## 7. Left to the builder

- Room entity/DAO layout, the sync worker mechanism (WorkManager or an
  app-scope coroutine), debounce timing, chunk size, retry backoff.
- How the UI shows sync state (if at all) and what the locked recurring
  screen says to free users.
- Test strategy, with at least: the plan-start ordering in 6.5, lapse →
  edit/delete offline → resubscribe before and after a purge, category merge
  by name, server-created rows arriving, a server delete arriving while the
  app is closed.
