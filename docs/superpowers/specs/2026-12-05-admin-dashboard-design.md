# Admin dashboard — design

Date: 2026-12-05. Status: draft for approval.

## Intent

One private web dashboard from which the owner runs the app without the CLI or SQL:
change the API Worker's secrets, flip feature flags, look up a user and give them a
plan, and see at a glance whether the app earns money and where to improve it.
Assumed (not stated): a solo operator who wants to do this from any device,
including a phone, when something breaks.

## Goals

1. **Secrets** — list, set, replace and delete the secrets of the `expense-tracker-agent`
   Worker. Plain vars (`AI_PROVIDER`, model names, …) are shown read-only.
2. **Feature flags** — view and edit every `public.feature_flags` row.
3. **Users** — search by email or user id; see plan, entitlement, AI usage this month
   against `AI_LIMITS`, expense count, sign-up and last sign-in.
4. **Plan grants** — give a user Plus or Pro until a date, and revoke it, through
   RevenueCat.
5. **Business overview** — charts for revenue, AI cost and margin, growth, and upsell
   signals (see Overview page).

## Non-goals

- Editing plain vars from the dashboard (they stay in `wrangler.jsonc`, edited and
  deployed by hand; every deploy resets them).
- More than one admin, roles or permissions inside the app. Access decides who gets in.
- Editing or deleting user data (expenses, chats, accounts).
- New tables or a data warehouse for analytics.

## Anti-goals (a failure even if it works)

- Any admin key (Supabase service role, Cloudflare API token, RevenueCat secret,
  Google service account) inside the public API Worker.
- Any way to reach the admin API without a verified Cloudflare Access login, including
  `workers.dev` and preview URLs.
- Showing a secret's value.
- A plan change that RevenueCat silently overwrites later.
- A dashboard bug that can break or slow the API Worker.

## Constraints

- Workers free-plan limits are per account and shared with the API Worker
  (100k requests/day; requests that only serve static files are free). Admin traffic is
  negligible.
- RevenueCat Charts & Metrics API: 25 requests/minute. Chart responses must be cached.
- Supabase cost: no new tables. New SQL is functions only.
- `feature_flags` is cached in the API Worker's KV for 60 s (`CACHE_TTL.FEATURE_FLAGS`),
  and KV deletes take about as long to propagate, so a flag change takes effect within
  about a minute. The dashboard says so instead of purging the cache.
- The admin repo follows this repo's code rules (`AGENTS.md`, `docs/coding-rules.md`):
  strict TS, no casts, zod at every boundary, typecheck and lint clean. *(Builder's call
  how to adapt the ESLint config to React.)*

## Approaches considered

| | Approach | Trade-off | Verdict |
|---|---|---|---|
| A | **New repo, one Worker**: Vite + React + shadcn SPA plus a Hono API, behind Cloudflare Access | Supabase types are copied (`supabase gen types`) instead of shared | **Chosen.** Simplest to keep secure, one Cloudflare account, can't break the API |
| B | Same repo, second Worker in `admin/` | Shares `database.ts`, but a React toolchain inside a backend repo tangles lint, tsconfig, tests and AGENTS.md rules | Rejected |
| C | Next.js + shadcn on Vercel | Access can't easily guard it, so custom auth plus an allowlist; keys split over two platforms | Rejected |
| D | Admin routes inside the API Worker | Puts the service role key and Cloudflare token in the public-facing Worker | Ruled out |

## Decisions

### Repo and stack

- New repo `expense-tracker-admin` *(name: my call)*, scaffolded from
  `npm create cloudflare@latest -- expense-tracker-admin --template=cloudflare/templates/vite-react-template`
  (Hono API in `src/worker/`, React SPA in `src/react-app/`, Cloudflare Vite plugin).
- shadcn/ui via `npx shadcn@latest init` (Vite, Tailwind v4). Charts use shadcn Charts
  (Recharts). *(Data fetching with TanStack Query and routing with React Router: my calls.)*
- Assets config: `not_found_handling: "single-page-application"`,
  `run_worker_first: ["/api/*"]`.
- Package manager Bun, as in this repo.

### Access and auth

- A Cloudflare Access application (team `leongjw98.cloudflareaccess.com`) on the
  dashboard's hostname; the policy allows only the owner's email. The owner picks the
  address during setup.
- The Worker verifies `cf-access-jwt-assertion` on every `/api/*` request with `jose`
  (`createRemoteJWKSet(<TEAM_DOMAIN>/cdn-cgi/access/certs)`, issuer `TEAM_DOMAIN`,
  audience = the Access app's AUD tag) and answers 403 otherwise. This holds on every
  hostname, so a `workers.dev` or preview URL that bypasses Access still gets nothing.
- The verified email is logged on every write.

### Secrets page

- Admin Worker secrets: `CF_API_TOKEN` (permission **Workers Scripts: Edit**; it can't be
  limited to one Worker, which is why Access matters). Vars: `CF_ACCOUNT_ID`,
  `TARGET_WORKER = "expense-tracker-agent"`.
- List: `GET /accounts/{id}/workers/scripts/{script}/secrets` gives names only.
- Read-only vars: `GET …/scripts/{script}/settings` gives `bindings`; show the
  `plain_text` ones with their values.
- Set or replace: `PUT …/secrets` with `{ name, text, type: "secret_text" }`. Delete:
  `DELETE …/secrets/{name}`, confirmed by typing the secret's name.
- **Verify during build:** the API docs say PUT "creates a new version". Confirm it is
  also deployed, as `wrangler secret put` is. If not, the dashboard deploys that version
  explicitly.
- The page warns that a change restarts the API Worker on a new version.

### Feature flags page

- Reads and writes `public.feature_flags` with the Supabase service-role client.
- A value whose fields are all booleans is shown as switches. Any other value gets a
  JSON editor that only accepts a JSON object (the table's check constraint). Adding a
  new key is allowed; deleting one is not, because a missing key means "on".
- Saving sets `updated_at = now()` and shows "takes effect within about a minute".

### Users page

- Search and detail come from SQL functions in a migration in **this** repo's
  `migrations/` (the shared Supabase project). `security definer`, execute granted to
  `service_role` only, revoked from `anon` and `authenticated`:
  - `admin_search_users(p_query text)` matches email (ILIKE) or exact id. It returns
    id, email, created_at, last_sign_in_at, tier, entitled_until, store and period_type,
    limited to 50 rows.
  - `admin_user_detail(p_user_id uuid)` returns that plus will_renew, billing_issue,
    this month's `ai_usage`, and counts of expenses, budgets, recurring items and chat
    sessions.
- AI usage is shown against `AI_LIMITS` (copied into the admin repo's constants).

### Plan grants

- RevenueCat API v2 secret key `REVENUECAT_API_KEY` with
  `customer_information:customers:read_write`, `charts_metrics:overview:read` and
  `charts_metrics:charts:read`. Vars: `REVENUECAT_PROJECT_ID`, and each entitlement's
  **REST API Identifier** (`entl…`, on its RevenueCat page) as
  `REVENUECAT_ENTITLEMENT_PLUS` (`entlddef165690`) and `REVENUECAT_ENTITLEMENT_PRO`
  (`entl1af48d1330`).
  Grants target only `plus` and `pro`. The older `spendwise_pro` entitlement is ignored,
  because the webhook doesn't map it to a tier. Promotional grants need no store
  products attached.
- Grant: `POST /v2/projects/{p}/customers/{userId}/actions/grant_entitlement` with
  `{ entitlement_id, expires_at }` (ms since epoch, must be in the future). The customer
  id is the Supabase user id (the app's RevenueCat `app_user_id`).
- Revoke: `POST …/actions/revoke_granted_entitlement` with `{ entitlement_id }`.
- RevenueCat sends a grant as a `NON_RENEWING_PURCHASE` webhook with store and period
  type `PROMOTIONAL`. Expiry sends `EXPIRATION`; revoke sends `CANCELLATION` or
  `EXPIRATION` (verify which).
- **Guard:** `user_profile` holds one subscription per user, so a promotional event
  would overwrite a paying user's `expires_at`. The dashboard refuses to grant while the
  user has an active store subscription (`upper(store) <> 'PROMOTIONAL'` and
  `entitled_until > now()`). `upper()` is needed because the 2026-10-26 one-off Pro grant
  wrote `store = 'promotional'` in lowercase. *(My call.)*
- **One grant at a time.** A user has at most one active RevenueCat grant. Changing it
  means revoke, then grant. This keeps one grant's expiry from cutting another short.
  *(My call.)*
- **Database-only plans** (the one-year Pro every existing account got on 2026-10-26;
  RevenueCat doesn't know about them): **any grant is allowed** (owner's decision). The
  grant's webhook replaces the row, so a shorter or lower grant cuts the year short.
  The confirm dialog states exactly what it replaces, e.g. "Replaces Pro until
  2027-10-26 with Plus until 2027-01-05". *(Wording: my call.)* The dashboard can't
  revoke or end a database-only plan, since it isn't in RevenueCat; that stays out of
  scope.
- After a grant, the user detail re-reads `user_profile` until the webhook lands, for up
  to about 10 s, then shows "pending webhook".

### Overview page

The overview reads only from RevenueCat, Google Analytics and existing tables. All
amounts are in USD. External responses are cached in the admin Worker's own KV namespace
`ADMIN_CACHE` for 1 hour, with a manual refresh button. *(TTL: my call.)*

| Question | Chart | Source |
|---|---|---|
| Are we earning? | KPI tiles: MRR, revenue over the last 28 days, active subscriptions, active trials | RevenueCat `GET /v2/projects/{p}/metrics/overview` |
| | Revenue by month, 12 months | RevenueCat chart `revenue` |
| | MRR movement (new, churned, expansion) | chart `mrr_movement` |
| | Paying users by plan | chart `actives`, segmented by entitlement or product |
| | Trial conversion rate, churn | charts `trial_conversion_rate`, `churn` |
| What does it cost? | AI cost by month, and revenue vs AI cost with margin % | `chat_message.metadata.usage` tokens plus `ai_usage.scan_count`, priced by a per-model table in the admin constants. Labelled **estimate**: stored usage doesn't record which model answered. |
| Is it growing? | DAU, MAU and new users over 90 days | GA4 Data API `runReport`: `activeUsers`, `active28DayUsers`, `newUsers` by `date` |
| | Retention D1, D7, D30 | GA4 `cohortSpec`, `cohortActiveUsers` |
| | Users by app version and by country (top 10) | GA4 `appVersion`, `country` |
| Where do upgrades come from? | Sign-ups by month | `admin_product_stats()` (auth.users.created_at) |
| | Free → paid conversion | RevenueCat chart `conversion_to_paying` |
| | Users at or near their AI limit this month (upsell list) | `admin_product_stats()` over `ai_usage` vs `AI_LIMITS` |
| | Feature adoption: users with budgets, recurring items, chats, scans this month | `admin_product_stats()` |

- `admin_product_stats()` and `admin_ai_usage(p_months int)` go in the same migration
  as the user functions, with the same grants. The AI-limit thresholds are passed in as
  parameters, the same pattern as `consume_ai_usage`.
- GA4 auth: the Google service-account JSON is the secret `GA_SERVICE_ACCOUNT`. The
  Worker signs an RS256 JWT with Web Crypto (pkcs8, RSASSA-PKCS1-v1_5 SHA-256), exchanges
  it at `https://oauth2.googleapis.com/token` (scope `analytics.readonly`) and caches the
  access token until shortly before it expires. Var: `GA_PROPERTY_ID`. The service
  account is added as a Viewer on the GA4 property.
- **Assumed:** the Kotlin app already sends events to Firebase Analytics, linked to a
  GA4 property. If not, the "Is it growing?" charts move to a later phase and need app
  changes.

```
┌ MRR ─────┬ Revenue 28d ┬ AI cost (est) ┬ Margin ┬ MAU ────┐
├──────────┴─────────────┴───────────────┴────────┴─────────┤
│ Revenue vs AI cost — 12 months (line)                      │
├─────────────────────────────┬──────────────────────────────┤
│ Paying users by plan (bars) │ MRR movement (stacked bars)  │
├─────────────────────────────┼──────────────────────────────┤
│ DAU / MAU 90 days (area)    │ Retention D1/D7/D30          │
├─────────────────────────────┼──────────────────────────────┤
│ Feature adoption            │ Near AI limit (upsell list)  │
└─────────────────────────────┴──────────────────────────────┘
Sidebar: Overview · Users · Feature flags · Secrets
```

### Changes in this repo (API Worker)

1. **Webhook accepts promotional grants.** Add `NON_RENEWING_PURCHASE` to
   `lifecycleEventTypeSchema` and to `REVENUECAT_EVENT_FLAGS` as
   `{ willRenew: false, billingIssue: false }`. Today it's acked as `ignored_type`, so a
   grant would never reach `user_profile`. Only `store = PROMOTIONAL` is applied. Any
   other non-renewing purchase is still acked as `ignored_type`, as today, so one-off
   store purchases can't write a plan with no expiry. *(My call.)* Update `docs/subscription-api.md`. Add tests
   for a grant event, then expiry.
2. **Migration** `20261206000000_admin_functions.sql` with the four `admin_*` functions.
   Function names and the timestamp are my calls.

## Phases

1. **Shell** — repo, template, shadcn, Access application plus JWT check, deploy, empty
   pages. Done when the deployed dashboard opens only after Access login and `/api/*`
   returns 403 without the header.
2. **Operations** — Secrets, Feature flags, Users and plan grants, plus the API-repo
   webhook change and the migration.
3. **Overview** — RevenueCat tiles and charts, AI cost estimate, product stats, then
   GA4.

## Left to the builder

- Component and layout details, chart types within each row, empty, loading and error
  states, toasts, dark mode.
- How the admin repo shares or copies `database.ts` and `AI_LIMITS`.
- The model price table's shape and initial values.
- Adapting the coding rules and lint setup to a React app.

## To verify during the build

- Whether Cloudflare's secrets `PUT` deploys immediately.
- Which webhook a revoke sends, and whether `grant_entitlement` works for a customer who
  has never opened the paywall.
- Whether promotional grants count in RevenueCat's MRR and revenue (affects how the
  tiles are labelled).
- The GA4 property id, and that Firebase Analytics is linked.
- The dashboard hostname: a custom domain on the account, or `workers.dev` protected by
  Access.
