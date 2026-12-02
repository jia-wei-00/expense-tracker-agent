# Auto-capture payments from notifications — design

Status: approved (decisions of 2026-12-03)
Repo: `expense-tracker-kotlin` only (branch `feat/local-first-sync`; depends
on the local-first Room ledger). Reuses the flow and UI ideas of the
personal-build design `2026-11-22-money-notifications-design.md` in
`expense-tracker-kotlin-money-notifications`, with the changes below.

## 1. Intent

When an e-wallet or bank app the user picked posts a "you paid / you
received" notification, SpendWise suggests the matching record and asks
before saving it, so everyday spending gets logged without typing. For
every user, free included, in the normal Play build.

## 2. Goals

- Parsing happens on the phone: no backend, no AI, no quota.
- Confident matches become a question notification (Save / Skip; tap opens
  Add Expense prefilled). Less certain ones wait quietly in **To review**.
- Saved records go through the Room-backed `ExpenseRepository`, so they sync
  only for paid users like any other row.
- Launch apps: Touch 'n Go eWallet, ShopeePay (inside Shopee), GrabPay
  (inside Grab), MAE (Maybank), Ryt Bank. Package names confirmed on the
  test phone (`adb shell pm list packages`).
- Strings in en, ms and zh-CN.

## 3. Non-goals

- AI parsing for paid users (later). The `/ai/notification` endpoint of the
  old design is not built.
- SMS, iOS, statement import, rules engines ("always save X").
- Capturing while signed out (nothing to save into; notifications are
  ignored).

## 4. Anti-goals

- Saving anything the user did not confirm. Never auto-save.
- Reading notifications while the toggle is off, or from apps not picked,
  or sending anything captured off the phone.
- Two records for one real payment (re-posted notification, Save tapped
  twice).
- Losing the To review list when the toggle is turned off.
- Destructive Room migrations (the ledger is a free user's only copy).

## 5. Design

### 5.1 Turning it on

- Settings toggle "Auto-capture payments", default **OFF**.
- Turning it on: a prominent-disclosure screen ("Reads payment
  notifications from apps you choose, to suggest records. Nothing leaves
  your phone.") → Android Notification access settings → app picker
  (installed launch apps listed first and pre-ticked; any installed app can
  be added) → on Android 13+ ask for `POST_NOTIFICATIONS`.
- OFF: the listener ignores every notification even if access is still
  granted; Settings offers a link to remove access in Android settings.
- ON but access revoked: Settings shows "Notification access needed" with a
  button; nothing is captured.
- MIUI/Xiaomi: a note with a button to the app's system settings
  (autostart / battery), as in the old design.

### 5.2 Filters (in order)

1. Only picked apps, only while ON and signed in; never SpendWise's own.
2. **Known patterns** (bundled JSON asset, per package): each pattern gives
   amount, merchant/counterparty and paid vs received, plus an optional
   default category name. A match is *confident* → question notification.
3. **Generic fallback**: `RM`/`MYR` amount + a payment word (paid, received,
   transfer, top up, reload, debited, credited, refund, bayar, terima,
   pindahan, tambah nilai) and none of the exclusion words (OTP, code,
   % off, voucher, cashback, promo, failed, pending, declined, statement)
   → To review only, no notification.
4. **Learning**: after 3 skips of the same app + pattern, ask once "Stop
   asking about <app> <pattern>?". Stop mutes that pattern (its matches are
   ignored); Settings can reset muted patterns.

### 5.3 Items, questions, saving

- Dedupe key = package + notification id + post time, remembered 7 days.
  Saved expense `client_id` = name-based UUID of the key, so a second save
  of the same item is a unique-key conflict, treated as already saved.
- Question: "Paid RM 15.00 · Kopitiam (Food)?" / "Received RM 50.00 · Ali
  (Salary)?" with Save / Skip. Actions need the phone unlocked
  (`setAuthenticationRequired(true)` on Android 12+; older versions open the
  app). Tap → Add Expense prefilled; saving there counts as Save.
- Own-money transfer flag: another item with the same amount in the opposite
  direction within 2 minutes → "Looks like moving your own money".
- To review list: every unanswered item (questions and quiet ones), with
  Save / Skip / Edit; reached from Settings and a Home banner ("3 to
  review", hidden at 0). Items older than 30 days are dropped. It survives
  turning the feature off.
- Category guess: the user's last choice for that merchant, else the
  pattern's default category matched by name to the user's categories, else
  none (Uncategorized).
- Storage: local-only tables in the per-user ledger database (Room
  migration 1 → 2, never synced). `spend_date` is the post time as Malaysia
  wall clock `YYYY-MM-DDTHH:mm:ss`.

## 6. Left to the builder

- Pattern regexes per app, built from real notification samples on the test
  phone (anonymised before they go into test fixtures); the JSON format.
- Channel names/importance, screen layout within the app's design tokens,
  copy in three languages.
- How to exercise the listener on the phone (e.g. a debug-only test
  notification poster, or `adb shell cmd notification post`).
