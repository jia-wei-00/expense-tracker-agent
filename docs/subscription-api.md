# Subscriptions — client contract

Subscriptions are sold through RevenueCat (App Store / Play Store). The backend
owns the subscription state: a RevenueCat webhook writes `user_profile`, the
`/ai` routes read it, and clients read it directly from Supabase under RLS.

| Plan | Monthly | Yearly | RevenueCat entitlement |
|---|---|---|---|
| Plus | RM20 | RM200 | `plus` |
| Pro | RM50 | RM500 | `pro` |

Free users have no AI access and keep their data on the device only; cloud
storage and sync start with a paid plan (see **Retention**). The Pro plan offers
a store free trial; the store decides eligibility.

## Client flow

1. Sign in with Supabase, then identify the user to RevenueCat **before**
   showing the paywall, so purchases are never attributed to an anonymous id:

   ```kotlin
   Purchases.sharedInstance.logIn(supabaseUserId)   // Android
   ```
   ```swift
   Purchases.shared.logIn(supabaseUserId)           // iOS
   ```

2. Purchase / restore through the RevenueCat SDK as usual.
3. RevenueCat calls the backend webhook within seconds. Re-read `user_profile`
   (or subscribe to it with Realtime) to refresh the UI; do not trust the SDK's
   `customerInfo` alone for server-gated features.
4. Trial availability comes from the SDK
   (`checkTrialOrIntroductoryPriceEligibility` on iOS, the offering's free phase
   on Android). `user_profile.trial_used` is informational copy only.

## Reading state from Supabase

RLS limits every table below to the signed-in user. Clients cannot write them.

```ts
// Full subscription state (missing row = free). Also holds the push token.
supabase.from("user_profile").select("tier, expires_at, grace_expires_at, period_type, will_renew, billing_issue, trial_used").maybeSingle();

// One row for any non-free tier, including lapsed ones: the plan is active
// only while `entitled_until` is in the future. Prefer this over `tier`.
supabase.from("user_entitlement").select("tier, entitled_until").maybeSingle();

// This month's AI usage (period is the Asia/Kuala_Lumpur calendar month).
supabase.from("ai_usage").select("chat_count, scan_count").eq("period", "2026-10").maybeSingle();
```

## Plan-gated writes

On `expense`, `chat_session` and `chat_message`, reading stays ownership-only,
but insert, update and delete also require an active plan
(`migrations/20261102000000_require_plan_rls.sql`,
`20261102000100_plan_gate_writes_only.sql`). Write policies are
`auth.uid() = user_id and has_active_plan()`, where `has_active_plan()` reads
`user_entitlement.entitled_until > now()`. A free or lapsed user can still
list and export their rows but gets Postgres error `42501` on any write, so
the app should check `user_entitlement` before offering add/edit/delete rather
than retry. The Worker is unaffected: the chat flow rejects free users with
402 before any write, and `chat_message` writes use the service role.

`expense_category` UPDATE and DELETE also need an active plan
(`migrations/20261205000000_category_crud_and_device.sql`).

Known gap: `budget`, `loan` and `loan_record` insert/update, and
`expense_category` insert, check ownership only, not `has_active_plan()` (fix
pending on branch `fix/plan-gate-remaining-writes`).

`user_profile` columns:

| Column | Meaning |
|---|---|
| `tier` | `free` / `plus` / `pro` as last reported. Check `user_entitlement` (or `expires_at`) for whether it is active. |
| `expires_at` | End of the current period. `will_renew` says whether the store will bill again. |
| `grace_expires_at` | Set while a billing issue is in its grace period; access continues until then. |
| `period_type` | `TRIAL`, `INTRO`, `NORMAL`, `PROMOTIONAL`, `PREPAID`. |
| `billing_issue` | The last renewal failed; prompt the user to fix payment. |
| `trial_used` | The user has started a trial at some point (sticky). |
| `active_device_id` | Set by `claim_device(p_device_id)` on every sign-in (newest wins). A device whose own id differs signs out. |

`user_profile` and `ai_usage` are in the Realtime publication, so a client may
subscribe to `postgres_changes` on its own rows instead of polling.

Push tokens are set with the existing RPCs, which now write `user_profile`:

```ts
supabase.rpc("set_push_token", { p_token, p_platform: "ios" });
supabase.rpc("clear_push_token");
```

## AI limits

Per Asia/Kuala_Lumpur calendar month; yearly plans have the same monthly limits.

| Tier | Chat messages (`POST /ai/chat` with `message`) | Receipt scans (`POST /ai/scan`) |
|---|---|---|
| free | 0 | 0 |
| plus | 200 | 60 |
| pro | 600 | 200 |

Approval replies (`POST /ai/chat` with `approvals`) are not counted. A chat
unit is consumed only after the request is validated and before anything is
stored, so a 402/429 leaves no session or message behind. A scan unit is
consumed before the model runs, so a 422 "Could not read receipt" still costs
one.

**Errors** (`application/problem+json`):

| Status | When | Body extras |
|---|---|---|
| 402 | No active plan (`title: "Subscription required"`) — open the paywall | — |
| 429 | Monthly limit reached (`title: "Monthly AI limit reached"`) | `kind`, `used`, `quota`, `period`, `tier` |

```json
{ "status": 429, "title": "Monthly AI limit reached", "detail": "Used 200/200 chats for 2026-10; resets on the 1st (Asia/Kuala_Lumpur).",
  "kind": "chat", "used": 200, "quota": 200, "period": "2026-10", "tier": "plus" }
```

A downgrade applies the lower limit immediately; an upgrade applies the higher
limit immediately and keeps this month's counts.

## Retention (lapsed subscribers)

Free users store everything on the device and have no cloud rows. Paid
devices sync two ways through the ledger tables' `updated_at` column (set by a
trigger on every update; devices pull rows changed since their cursor) and the
`import_local_data(payload jsonb)` push RPC. When a plan gains entitlement the
app pushes every local row; afterwards it pushes only what changed.

Push payload (all keys optional, idempotent on `(user_id, client_id)`):

```json
{
  "categories":   [{ "client_id", "name", "is_expense", "created_at", "dirty" }],
  "loans":        [{ "client_id", "name", "total_amount", "interest_rate", "created_at", "dirty" }],
  "expenses":     [{ "client_id", "name", "amount", "is_expense", "spend_date", "category_client_id", "created_at", "dirty" }],
  "budgets":      [{ "client_id", "category_client_id", "amount", "created_at", "dirty" }],
  "loan_records": [{ "client_id", "loan_client_id", "amount", "pay_date", "created_at", "dirty" }],
  "deletes":      { "expenses": [], "budgets": [], "loans": [], "loan_records": [],
                    "categories": [{ "client_id", "move_to_client_id" }] }
}
```

- `dirty: true` rows overwrite the cloud copy (last write to reach the server
  wins); `dirty: false` or missing rows are inserted only if the cloud has no
  such row.
- `deletes` lists `client_id`s to remove. Deleting a loan also deletes its loan
  records, listed or not.
- Categories are matched by `client_id`, then merged by name (same type),
  else inserted. A `dirty` category renames the cloud row; a rename onto a
  name the account already uses for the same type merges into that category
  (listed in `category_merges`). `deletes.categories` run after that, in the
  order sent: the category's expenses, budget (dropped instead when the
  target already has one) and recurring items move to `move_to_client_id`,
  then the category is deleted. A delete whose target is unknown or of the
  other type, or that another user's rows still point at, is skipped. `Loan` (expense) is never renamed, merged into or
  deleted. A row pushed later for a deleted category becomes uncategorized.

Result: one object per table keyed by `client_id`, each value
`{ "id": <bigint>, "updated_at": <timestamptz> }`, plus
`"category_merges": { "<sent client_id>": "<cloud client_id>" }` for categories
merged by name (the device re-points its rows to the cloud `client_id`).

Every day at 05:00 Asia/Kuala_Lumpur,
`purge_lapsed_user_data()` deletes all rows (expenses, categories, budgets,
loans, recurring expenses, chat history) of users whose plan and billing
grace ended more than 90 days ago; at 04:30 the admin Worker removes their
chat images and voice notes through the Storage API (SQL may not delete
storage objects). Files are matched by uploader, so images must be uploaded
with the user's session. `user_profile` (keeps `trial_used` and the WhatsApp
link) is not deleted. Re-subscribing within the window keeps the cloud copy;
after it, the app re-uploads from the device.

## Backend reference

- Webhook: `POST /webhooks/revenuecat`, authenticated by the `Authorization`
  header configured in the RevenueCat dashboard (`REVENUECAT_WEBHOOK_AUTH`).
  `REVENUECAT_ENVIRONMENT` lists the applied environments, comma-separated
  (`"PRODUCTION,SANDBOX"`: SANDBOX lets Play license testers' test purchases
  through); events from any other environment are acknowledged and ignored. Duplicate and out-of-order deliveries are handled
  by the `apply_subscription_event` RPC.
- Promotional grants (dashboard or RevenueCat) arrive as
  `NON_RENEWING_PURCHASE` with `store: PROMOTIONAL` and are applied like a
  purchase. Other non-renewing purchases are acked and ignored, and so is a
  promotional grant with no known entitlement (`ignored_type`; applying it
  would move `expires_at` but keep the stored tier). Revoke and expiry arrive
  as `CANCELLATION` or `EXPIRATION`; a promotional `CANCELLATION` is a revoke,
  so `expires_at` becomes the event time.
- A promotional event never overwrites an active store subscription: when the
  stored `store` is not `PROMOTIONAL` (any case) and the plan is active
  (paid tier, `greatest(expires_at, grace_expires_at) > now`), the event is
  only audited and acked as `ignored_promotional`.
- Tier is derived from `event.entitlement_ids` (`pro` wins over `plus`).
