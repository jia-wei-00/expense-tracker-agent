# Admin Dashboard — API Repo Changes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let RevenueCat promotional grants reach `user_profile`, and add the service-role-only SQL functions the admin dashboard's Users page reads.

**Architecture:** The webhook gains one event type, `NON_RENEWING_PURCHASE`, applied only when `store = PROMOTIONAL`. Every other non-renewing purchase keeps today's `ignored_type` ack. One migration adds two `security definer` functions, executable by `service_role` only.

**Tech Stack:** Hono on Workers, zod, Vitest, Postgres (Supabase).

**Spec:** `docs/superpowers/specs/2026-12-05-admin-dashboard-design.md` (sections "Plan grants" and "Changes in this repo"). This is plan 1 of 3. Plan 2 (`2026-12-05-admin-dashboard-ops.md`) builds the dashboard and depends on this plan's migration. Plan 3 (Overview charts) is written later.

## Global Constraints

- Code rules in `AGENTS.md` and `docs/coding-rules.md`: no casts, `switch` ends with `satisfies never`, named exports, `@/` imports.
- `npm run typecheck`, `npm run lint` and `npm test` add no new failures.
- Migrations are applied to the shared production Supabase project by hand (Supabase dashboard or `supabase db query --linked`). **Applying one is outward-facing: confirm with the owner first.**
- No new tables.

## Review Focus

- A Google Play one-off purchase (`NON_RENEWING_PURCHASE`, `store: "PLAY_STORE"`) must still be acked `ignored_type` and leave `user_profile` alone. Pinned in Task 1.
- A promotional grant whose payload lacks `expiration_at_ms` (a lifetime grant) must not write a plan with no expiry silently. The dashboard always sends `expires_at`, so log it like `rc_webhook_no_tier`. Pinned in Task 1.
- The `PROMOTIONAL` revoke and expiry events (`CANCELLATION`, `EXPIRATION`) already parse. No change, but Task 1's test covers an `EXPIRATION` with `store: "PROMOTIONAL"`.
- `admin_search_users('')` returns the 50 newest users. That's the Users page's default list, not an error. Checked in Task 2.
- `anon` and `authenticated` must not be able to execute the admin functions. Checked in Task 2.

---

### Task 1: Webhook applies promotional grants

**Files:**
- Modify: `src/schemas/revenuecat.schema.ts:20-30` (`lifecycleEventTypeSchema`)
- Modify: `src/constants/subscription.ts` (`REVENUECAT_EVENT_FLAGS`)
- Modify: `src/services/subscription/revenuecat.service.ts` (export `patchFromEvent`, add `isIgnoredPurchase`, use it in `handleRevenuecatEvent`)
- Modify: `docs/subscription-api.md` ("Backend reference")
- Test: `__tests__/services/subscription/revenuecat.service.test.ts`

**Interfaces:**
- Produces: `isIgnoredPurchase(event: TRevenuecatEvent): boolean` and `patchFromEvent(event: TLifecycleEvent): TSubscriptionPatch`, both exported from `@/services/subscription/revenuecat.service`.

- [ ] **Step 1: Write the failing tests**

`isIgnoredPurchase`:
- `true` for `{ type: "NON_RENEWING_PURCHASE", store: "PLAY_STORE" }` and when `store` is missing.
- `false` for `{ type: "NON_RENEWING_PURCHASE", store: "PROMOTIONAL" }`.
- `false` for `{ type: "RENEWAL", store: "PLAY_STORE" }`.

`patchFromEvent`, for a promotional grant:

```ts
{ id: "e1", event_timestamp_ms: 1, type: "NON_RENEWING_PURCHASE", app_user_id: "<uuid>",
  entitlement_ids: ["pro"], period_type: "PROMOTIONAL", store: "PROMOTIONAL",
  expiration_at_ms: Date.UTC(2027, 0, 5), environment: "PRODUCTION", product_id: "rc_promo_pro_custom" }
```

expect `toMatchObject({ p_tier: "pro", p_expires_at: "2027-01-05T00:00:00.000Z", p_period_type: "PROMOTIONAL", p_store: "PROMOTIONAL", p_will_renew: false, p_billing_issue: false, p_is_trial: false })`.

An `EXPIRATION` with `store: "PROMOTIONAL"` and `entitlement_ids: ["plus"]` gives `p_will_renew: false` and `p_tier: "plus"`.

Build the events with `lifecycleEventSchema.parse(...)`, not a cast.

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `npx vitest run __tests__/services/subscription/revenuecat.service.test.ts`
Expected: FAIL. `isIgnoredPurchase` and `patchFromEvent` aren't exported, and `NON_RENEWING_PURCHASE` isn't a valid enum value.

- [ ] **Step 3: Implement**

- Add `"NON_RENEWING_PURCHASE"` to `lifecycleEventTypeSchema`.
- Add `NON_RENEWING_PURCHASE: { willRenew: false, billingIssue: false }` to `REVENUECAT_EVENT_FLAGS`. The `Record` type makes this a compile error until it's there.
- `isIgnoredPurchase(event)`: `event.type === "NON_RENEWING_PURCHASE" && !("store" in event && event.store === "PROMOTIONAL")`.
- In `handleRevenuecatEvent`, return `"ignored_type"` for `isIgnoredPurchase(event)` before `lifecycleEventSchema.safeParse`, so a non-promotional purchase can never reach the "known type failed validation → throw" branch.
- In `patchFromEvent`, when `event.type === "NON_RENEWING_PURCHASE"` and `expiration_at_ms == null`, `console.warn` a JSON line `{ log: "rc_webhook_promo_no_expiry", id }`. The patch is unchanged.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `npm test && npm run typecheck && npm run lint`
Expected: all tests pass; typecheck and lint show no errors beyond the known ones in `docs/coding-rules.md`.

- [ ] **Step 5: Update the docs**

In `docs/subscription-api.md` "Backend reference", add a line: promotional grants (dashboard or RevenueCat) arrive as `NON_RENEWING_PURCHASE` with `store: PROMOTIONAL` and are applied like a purchase. Other non-renewing purchases are acked and ignored. Revoke and expiry arrive as `CANCELLATION` or `EXPIRATION`. Add the same rule to the subscription section of `AGENTS.md`, after "Tier comes from `event.entitlement_ids`".

- [ ] **Step 6: Commit**

```bash
git add src/schemas/revenuecat.schema.ts src/constants/subscription.ts src/services/subscription/revenuecat.service.ts __tests__/services/subscription docs/subscription-api.md AGENTS.md
git commit -m "feat: apply RevenueCat promotional grants"
```

---

### Task 2: Admin user functions migration

**Files:**
- Create: `migrations/20261206000000_admin_functions.sql`
- Modify: `src/types/database.ts` (regenerated)

**Interfaces:**
- Produces (Postgres, `service_role` only):
  - `public.admin_search_users(p_query text)` returns a table of `user_id uuid, email text, created_at timestamptz, last_sign_in_at timestamptz, tier text, entitled_until timestamptz, store text, period_type text`.
  - `public.admin_user_detail(p_user_id uuid)` returns a table with the search columns plus `will_renew boolean, billing_issue boolean, product_id text, last_event_at timestamptz, ai_period text, ai_chat_count int, ai_scan_count int, expense_count bigint, budget_count bigint, recurring_count bigint, chat_session_count bigint`. Zero or one row.

- [ ] **Step 1: Write the migration**

Both functions:
- `language sql stable security definer set search_path = ''`, with fully qualified names.
- Header comment: "Applied to production YYYY-MM-DD", filled in when applied.
- `revoke execute … from public, anon, authenticated; grant execute … to service_role;`

`admin_search_users`:
- Matches `u.email ilike '%' || p_query || '%' or u.id::text = p_query`.
- Ordered by `u.created_at desc`, `limit 50`.
- Joins: `auth.users u` left join `public.user_profile` left join `public.user_entitlement` on `user_id`. `tier` is `coalesce(p.tier, 'free')`.

`admin_user_detail`:
- Same joins.
- `ai_period` is `to_char(now() at time zone 'Asia/Kuala_Lumpur', 'YYYY-MM')`, the same period rule as `consume_ai_usage`.
- `ai_usage` left-joined on that period, counts `coalesce(…, 0)`.
- The four counts are scalar subqueries on `expense`, `budget`, `recurring_expense` and `chat_session` by `user_id`.

- [ ] **Step 2: Ask the owner to approve applying it, then apply**

Run (after approval): `supabase db query --linked -f migrations/20261206000000_admin_functions.sql`
Expected: no error. Fill in the applied date in the header comment.

- [ ] **Step 3: Verify the functions and their grants**

Run via `supabase db query --linked`:
- `select count(*) from public.admin_search_users('');` returns at most 50 and more than 0.
- `select * from public.admin_user_detail((select id from auth.users order by created_at limit 1));` returns 1 row with `ai_period` = the current Malaysia month.
- `select has_function_privilege('authenticated', 'public.admin_search_users(text)', 'execute'), has_function_privilege('anon', 'public.admin_user_detail(uuid)', 'execute');` returns `false, false`.

- [ ] **Step 4: Regenerate types**

Run: `supabase gen types typescript --linked > src/types/database.ts`, then `npm run typecheck`.
Expected: `database.ts` gains both functions under `Functions`; typecheck adds no errors.

- [ ] **Step 5: Commit**

```bash
git add migrations/20261206000000_admin_functions.sql src/types/database.ts
git commit -m "feat: service-role admin user functions"
```

---

### Task 3: Deploy and live check

- [ ] **Step 1: Deploy, after the owner approves**

Run: `npm run deploy`. Before running it, ask about the unrelated `AI_PROVIDER` edit in `wrangler.jsonc`: deploy with it or stash it first.

- [ ] **Step 2: Live check with a real grant**

In RevenueCat → Customers → the owner's own account, grant `plus` for 1 day. Expected, within a minute:
- Workers logs show the `NON_RENEWING_PURCHASE` event with outcome `applied`.
- `select tier, store, period_type, expires_at from public.user_profile where user_id = '<owner id>'` shows `plus / PROMOTIONAL / PROMOTIONAL / tomorrow`.

Then revoke it. The logged revoke event type (`CANCELLATION` or `EXPIRATION`) answers a "to verify" item in the spec, so record it there.

**Note:** this replaces the owner's own one-year Pro with a 1-day Plus. Grant `pro` for one year afterwards to restore it, or use a test account.
