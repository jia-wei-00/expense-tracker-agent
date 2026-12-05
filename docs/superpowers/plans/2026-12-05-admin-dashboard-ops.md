# Admin Dashboard — Shell & Operations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A deployed, Access-protected admin dashboard with Secrets, Feature flags, Users and plan-grant pages.

**Architecture:** A new repo `expense-tracker-admin` with one Cloudflare Worker. It serves a Vite + React + shadcn SPA and runs a Hono API under `/api/*`. Every API request must carry a valid Cloudflare Access JWT. External calls (Cloudflare API, Supabase service role, RevenueCat) live in `src/worker/services/`. Each external client takes `fetch` or a client as a parameter, so tests inject fakes.

**Tech Stack:** Cloudflare `vite-react-template`, Hono, React 19, shadcn/ui (Tailwind v4), TanStack Query, React Router, zod, jose, `@supabase/supabase-js`, Vitest, Bun.

**Spec:** `C:\vscode\expense-tracker-hono\docs\superpowers\specs\2026-12-05-admin-dashboard-design.md`. Plan 2 of 3. It depends on plan 1 (`2026-12-05-admin-dashboard-api-changes.md`): Task 4 needs the `admin_*` functions, and Task 5 needs the webhook change to be deployed.

## Global Constraints

- Repo at `C:\vscode\expense-tracker-admin`, package manager Bun.
- Code rules copied from the API repo: no casts (`as T`, `!`, `any`, ts-ignore); zod parses every external response and request body; types named `T…`, using `type`, not `interface`; named exports; ≤ 300 lines per file and ≤ 50 lines per function; `switch` ends with `satisfies never`. Copy the API repo's `eslint.config.js` and add `eslint-plugin-react-hooks`.
- Worker layers mirror the API repo: `src/worker/routes/*.route.ts` → `handlers/*.handler.ts` → `services/*.service.ts`; `schemas/`, `types/`, `constants/`. React lives in `src/react-app/` (`pages/`, `components/`, `lib/`). zod schemas both sides use live in `src/shared/schemas/`.
- Never return or log a secret value.
- Vars (`wrangler.jsonc`): `TEAM_DOMAIN = "https://leongjw98.cloudflareaccess.com"`, `ACCESS_AUD`, `CF_ACCOUNT_ID`, `TARGET_WORKER = "expense-tracker-agent"`, `SUPABASE_URL = "https://ydpvxgjfcftaipcpirph.supabase.co"`, `REVENUECAT_PROJECT_ID`, `REVENUECAT_ENTITLEMENT_PLUS = "entlddef165690"`, `REVENUECAT_ENTITLEMENT_PRO = "entl1af48d1330"`.
- Secrets: `CF_API_TOKEN` (Workers Scripts: Edit), `SUPABASE_SECRET_KEY`, `REVENUECAT_API_KEY` (v2, `customer_information:customers:read_write`).
- Every write logs one JSON line: `{ log: "admin_action", email, action, target }`.
- Plan values: `AI_LIMITS = { plus: { chat: 200, scan: 60 }, pro: { chat: 600, scan: 200 } }`, copied from the API repo's `src/constants/subscription.ts`.

## Review Focus

- **A `workers.dev` or preview URL that skips Access:** `/api/*` still returns 403 without a valid JWT, and also with a JWT whose `aud` belongs to another Access app. Pinned in Task 1.
- **A Cloudflare API error** (bad token, unknown secret, rate limit): the page shows Cloudflare's error message instead of an empty list or a crash. Pinned in Task 2 (`success: false` envelope).
- **A feature-flag value edited into a non-object** (`[]`, `"x"`, `null`): rejected with 422 before reaching Postgres, whose check constraint would otherwise give a 500. Pinned in Task 3.
- **Granting to a user who never opened the paywall** (RevenueCat may 404 an unknown customer): the dialog shows RevenueCat's message and changes nothing. Pinned in Task 5 (non-2xx RevenueCat response).
- **Granting an end date of today or earlier:** refused in the UI and with 422 from the API, because RevenueCat requires `expires_at` in the future. Pinned in Task 5.

---

### Task 1: Scaffold, Access guard, deploy

**Files:**
- Create: the repo from `npm create cloudflare@latest -- expense-tracker-admin --template=cloudflare/templates/vite-react-template`, then `npx shadcn@latest init`. Also add the shadcn `sidebar`, `button`, `input`, `table`, `dialog`, `switch`, `badge`, `card`, `sonner` and `textarea` components.
- Create: `src/worker/index.ts` (Hono app `new Hono<TAppEnv>()`, mounts `/api`), `src/worker/types/common.ts` (`TAppEnv` with `Bindings: CloudflareBindings`, `Variables: { adminEmail: string }`), `src/worker/middlewares/access.middleware.ts`, `src/worker/services/access.service.ts`.
- Create: `src/react-app/App.tsx` (sidebar layout with Overview placeholder, Users, Feature flags and Secrets routes), `src/react-app/lib/api.ts`.
- Create: `AGENTS.md` (structure, commands, and the code rules above), `eslint.config.js`, `vitest.config.ts`.
- Modify: `wrangler.jsonc` (name `expense-tracker-admin`, the vars above, assets `not_found_handling: "single-page-application"`, `run_worker_first: ["/api/*"]`).
- Test: `__tests__/worker/services/access.service.test.ts`

**Interfaces:**
- Produces:
  - `verifyAccessJwt(token: string | undefined, opts: { jwks: JWTVerifyGetKey; issuer: string; audience: string }): Promise<string | null>`, returning the verified email or null.
  - `accessGuard` middleware, which sets `c.var.adminEmail` or answers 403 `application/problem+json`.
  - `logAdminAction(c, action: string, target: string): void`.
  - React `apiFetch<T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T>`. It parses the response with `schema`, and on a non-2xx response throws an `Error` carrying the problem `detail`.

- [ ] **Step 1: Write the failing tests.** Make a key pair with jose `generateKeyPair("RS256")` and a local JWKS with `createLocalJWKSet`. Then:
  - a valid token (`iss` = `TEAM_DOMAIN`, `aud` = `"test-aud"`, `email` claim) returns its email;
  - `undefined` returns null;
  - a wrong `aud` returns null;
  - an expired token returns null;
  - a token signed by another key returns null.
- [ ] **Step 2: Run and confirm they fail.** Run `bunx vitest run __tests__/worker/services/access.service.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement `verifyAccessJwt` and `accessGuard`.** The middleware reads header `cf-access-jwt-assertion` and uses `createRemoteJWKSet(new URL(`${TEAM_DOMAIN}/cdn-cgi/access/certs`))`, created once per isolate. Add `GET /api/me`, which returns `{ email }`; the header uses it to show who's signed in.
- [ ] **Step 4: Run all tests, typecheck and lint.** Run `bun run test && bun run typecheck && bun run lint`. Expected: PASS, no errors.
- [ ] **Step 5: Create the Access application (owner).** Zero Trust → Access → Applications → Self-hosted, on the dashboard hostname. The owner picks the hostname (a custom domain, or the `workers.dev` URL with Access turned on) and the policy "Emails: <owner's address>". Copy the AUD tag into `ACCESS_AUD`.
- [ ] **Step 6: Deploy and check.** Run `bun run deploy`. Expected:
  - in a browser, the hostname asks for the Access login, then shows the sidebar and the signed-in email;
  - `curl -i https://<workers.dev URL>/api/me` gives 403.
- [ ] **Step 7: Commit.** Run `git init`, then commit everything with the message `feat: scaffold admin dashboard behind Cloudflare Access`.

---

### Task 2: Secrets page

**Files:**
- Create: `src/worker/services/cloudflare.service.ts`, `src/worker/schemas/cloudflare.schema.ts`, `src/worker/handlers/secrets.handler.ts`, `src/worker/routes/secrets.route.ts`, `src/shared/schemas/secrets.schema.ts`, `src/react-app/pages/secrets-page.tsx`
- Test: `__tests__/worker/services/cloudflare.service.test.ts`, `__tests__/shared/schemas/secrets.schema.test.ts`

**Interfaces:**
- Produces:
  - `createCloudflareClient({ accountId, token, fetch }): TCloudflareClient`, with:
    - `listSecretNames(script): Promise<string[]>`
    - `listPlainVars(script): Promise<{ name: string; text: string }[]>`
    - `putSecret(script, name, text): Promise<void>`
    - `deleteSecret(script, name): Promise<void>`
  - Each method throws `CloudflareApiError(message)` when the envelope has `success: false`, joining `errors[].message`.
  - Routes, with `script` = `TARGET_WORKER`:
    - `GET /api/secrets` → `{ secrets: string[], vars: { name, text }[] }`
    - `PUT /api/secrets/:name` with body `{ value }` → 204
    - `DELETE /api/secrets/:name` → 204
  - `secretNameSchema`: `/^[A-Za-z_][A-Za-z0-9_]*$/`, at most 128 characters.
  - `secretValueSchema`: a non-empty string.

- [ ] **Step 1: Write the failing tests.** Use a fake `fetch` that records the request and returns canned envelopes. Assert:
  - `putSecret` sends `PUT https://api.cloudflare.com/client/v4/accounts/acc/workers/scripts/expense-tracker-agent/secrets` with `Authorization: Bearer tok` and body `{"name":"X","text":"v","type":"secret_text"}`;
  - `listPlainVars` maps `GET …/settings` `result.bindings` to only the `type: "plain_text"` entries;
  - `listSecretNames` returns the `name`s;
  - `{ success: false, errors: [{ code: 10000, message: "Authentication error" }] }` makes any method throw `CloudflareApiError("Authentication error")`;
  - `secretNameSchema` rejects `"1ABC"`, `"A-B"` and `""`, and accepts `"GROQ_API_KEY"`.
- [ ] **Step 2: Run and confirm they fail.** Run `bunx vitest run __tests__/worker/services/cloudflare.service.test.ts __tests__/shared`. Expected: FAIL.
- [ ] **Step 3: Implement the client, handler and routes.** Map `CloudflareApiError` to a 502 problem with `detail` = the message. Log `admin_action` with `secret.put` or `secret.delete` and the name only, never the value.
- [ ] **Step 4: Build the Secrets page.**
  - Table of secret names, each with "Replace" and "Delete". Replace opens a dialog with a password-type `Input`; Delete opens a dialog that enables its button only once the exact name is typed.
  - "Add secret" button.
  - Read-only card "Settings (from wrangler.jsonc)" listing the plain vars.
  - Banner: "Changing a secret restarts the API Worker on a new version."
- [ ] **Step 5: Run tests, typecheck and lint.** Expected: PASS.
- [ ] **Step 6: Live check whether a secret PUT deploys (a "to verify" spec item).**
  1. Deploy, then add a secret `ADMIN_PROBE` = `1` from the page.
  2. In the API repo, run `npx wrangler deployments list`. Expected: a new deployment at 100%.
  3. If there's only a new version and no deployment, add `deployLatestVersion(script)` to `TCloudflareClient` (`POST /accounts/{id}/workers/scripts/{script}/deployments`, `{ strategy: "percentage", versions: [{ version_id, percentage: 100 }] }`) and call it after put and delete. Add a test for that call.
  4. Delete `ADMIN_PROBE`. Record the answer in the spec.
- [ ] **Step 7: Commit.** Message: `feat: secrets page`.

---

### Task 3: Feature flags page

**Files:**
- Create: `src/worker/services/supabase.service.ts` (`createAdminClient(env)` using `SUPABASE_URL` and `SUPABASE_SECRET_KEY`, typed with `Database`), `src/worker/types/database.ts` (copied from the API repo after plan 1 Task 2), `src/worker/services/flags.service.ts`, `src/worker/handlers/flags.handler.ts`, `src/worker/routes/flags.route.ts`, `src/shared/schemas/flags.schema.ts`, `src/shared/utils/flags.ts`, `src/react-app/pages/flags-page.tsx`
- Test: `__tests__/shared/utils/flags.test.ts`, `__tests__/shared/schemas/flags.schema.test.ts`

**Interfaces:**
- Produces:
  - `flagValueSchema = z.record(z.string(), z.json())`
  - `flagKeySchema = z.string().regex(/^[a-z][a-z0-9_]*$/).max(64)`
  - `isSwitchMap(value: TFlagValue): value is Record<string, boolean>`, true when every field is boolean (an empty object counts)
  - `GET /api/flags` → `{ flags: { key, value, updated_at }[] }`, ordered by key
  - `PUT /api/flags/:key` with body `{ value }` → 204. It upserts `value` with `updated_at = now()`. There is no DELETE route.

- [ ] **Step 1: Write the failing tests.**
  - `isSwitchMap({ gallery: false, mic: true })` is true; `isSwitchMap({ enabled: true, max: 3 })` is false.
  - `flagValueSchema` rejects `[]`, `"x"` and `null`, and accepts `{}`.
  - `flagKeySchema` rejects `"Chat"` and accepts `"chat_assistant"`.
- [ ] **Step 2: Run and confirm they fail.** Expected: FAIL.
- [ ] **Step 3: Implement the service, handler and routes.** Validate with `zValidator`, so a bad body gets 422. Log `admin_action` `flag.save` with the key.
- [ ] **Step 4: Build the Flags page.**
  - One card per row. When `isSwitchMap`, show a `Switch` per field plus "Add field". Otherwise show a JSON `Textarea` that parses on save and shows the zod error inline.
  - "New flag" button, using `flagKeySchema`.
  - After saving, a toast: "Saved. Takes effect within about a minute."
- [ ] **Step 5: Run tests, typecheck and lint, then deploy.** Live check: toggle `budget.enabled` off, then on again. The `updated_at` shown changes each time.
- [ ] **Step 6: Commit.** Message: `feat: feature flags page`.

---

### Task 4: Users page

**Files:**
- Create: `src/worker/services/users.service.ts`, `src/worker/handlers/users.handler.ts`, `src/worker/routes/users.route.ts`, `src/shared/schemas/users.schema.ts`, `src/shared/constants/plans.ts` (`AI_LIMITS`), `src/shared/utils/plan.ts`, `src/react-app/pages/users-page.tsx`, `src/react-app/pages/user-detail.tsx`
- Test: `__tests__/shared/utils/plan.test.ts`

**Interfaces:**
- Consumes: plan 1's `admin_search_users(p_query)` and `admin_user_detail(p_user_id)`, through `supabase.rpc`.
- Produces:
  - `GET /api/users?q=` (q at most 100 characters, default `""`) → `{ users: TUserRow[] }`
  - `GET /api/users/:id` (uuid) → `TUserDetail`, or 404
  - `planStatus(row: { tier, entitled_until, store }, now: Date)` → one of:
    - `{ kind: "free" }`
    - `{ kind: "store", tier, until }`, a paid store subscription
    - `{ kind: "rc_grant", tier, until }`, where `store === "PROMOTIONAL"` (uppercase, from RevenueCat)
    - `{ kind: "db_promo", tier, until }`, where `store === "promotional"` (lowercase, the 2026-10-26 one-off)
    - `{ kind: "lapsed", tier, until }`, a non-free tier with `entitled_until <= now`

- [ ] **Step 1: Write the failing tests.** Use `now = 2026-12-05T00:00Z` and one case per `planStatus` kind:
  - `{ tier: "pro", entitled_until: "2027-10-26…", store: "promotional" }` → `db_promo`
  - store `"PROMOTIONAL"` → `rc_grant`
  - store `"PLAY_STORE"` → `store`
  - `entitled_until` in the past → `lapsed`
  - tier `"free"` → `free`
- [ ] **Step 2: Run and confirm they fail.** Expected: FAIL.
- [ ] **Step 3: Implement the service, handler, routes and `planStatus`.**
- [ ] **Step 4: Build the pages.**
  - Users: a search `Input`, debounced 300 ms, and a table (email, plan badge from `planStatus`, until, sign-up date, last sign-in). The empty query lists the 50 newest users.
  - Detail: plan card (tier, until, store, period type, will renew, billing issue); AI usage this month as `chat_count / AI_LIMITS[tier].chat` and the same for scans, with progress bars (free shows "no AI access"); counts of expenses, budgets, recurring items and chat sessions; sign-up and last sign-in.
- [ ] **Step 5: Run tests, typecheck and lint, then deploy.** Live check: searching part of the owner's email finds them, and the detail page matches the data in Supabase.
- [ ] **Step 6: Commit.** Message: `feat: users page`.

---

### Task 5: Plan grants

**Files:**
- Create: `src/worker/services/revenuecat.service.ts`, `src/worker/handlers/grants.handler.ts`, `src/worker/routes/grants.route.ts`, `src/shared/schemas/grants.schema.ts`, `src/shared/utils/grant.ts`, `src/react-app/components/grant-dialog.tsx`
- Modify: `src/react-app/pages/user-detail.tsx` (grant and revoke buttons)
- Test: `__tests__/shared/utils/grant.test.ts`, `__tests__/worker/services/revenuecat.service.test.ts`

**Interfaces:**
- Consumes: `planStatus` from Task 4.
- Produces:
  - `createRevenuecatClient({ projectId, apiKey, fetch })` with:
    - `grantEntitlement(customerId, entitlementId, expiresAtMs): Promise<void>`, which calls `POST https://api.revenuecat.com/v2/projects/{p}/customers/{customerId}/actions/grant_entitlement` with body `{ entitlement_id, expires_at }`
    - `revokeGrantedEntitlement(customerId, entitlementId): Promise<void>`, which calls `…/actions/revoke_granted_entitlement` with body `{ entitlement_id }`
    - On a non-2xx response, both throw `RevenuecatApiError(message)`, using the body's `message` field.
  - `grantEndMs(date: string /* YYYY-MM-DD */): number` → that day's 23:59:59 in Asia/Kuala_Lumpur (UTC+8, no DST), in epoch ms.
  - `grantBlockReason(status: TPlanStatus): string | null`:
    - `store` → `"Has a paid store subscription."`
    - `rc_grant` → `"Has a RevenueCat grant. Revoke it first."`
    - otherwise null
  - `replacementText(status: TPlanStatus, tier: "plus" | "pro", endDate: string): string | null`. It returns null for `free` and `lapsed`; otherwise `"Replaces Pro until 2027-10-26 with Plus until 2027-01-05"`, with the tier capitalised and dates formatted `YYYY-MM-DD` in Malaysia time.
  - `POST /api/users/:id/grant` with body `{ tier: "plus" | "pro", endDate: "YYYY-MM-DD" }` → 204. The server re-reads the user, computes `planStatus`, and answers 409 with the `grantBlockReason`. An `endDate` whose `grantEndMs` isn't in the future gets 422.
  - `POST /api/users/:id/revoke` → 204. It answers 409 unless the status is `rc_grant`, and revokes the entitlement id that matches the current tier.

- [ ] **Step 1: Write the failing tests.**
  - `grantEndMs("2027-01-05") === Date.UTC(2027, 0, 5, 15, 59, 59)`.
  - `grantBlockReason`: one case per kind, with the exact strings above.
  - `replacementText({ kind: "db_promo", tier: "pro", until: "2027-10-26T…" }, "plus", "2027-01-05")` returns `"Replaces Pro until 2027-10-26 with Plus until 2027-01-05"`, and returns null for `free`.
  - The RevenueCat client sends the exact URL, `Authorization: Bearer <key>` and body; a 404 `{ message: "Customer not found" }` makes it throw `RevenuecatApiError("Customer not found")`.
- [ ] **Step 2: Run and confirm they fail.** Expected: FAIL.
- [ ] **Step 3: Implement the client, utilities, handler and routes.**
  - Entitlement id: `REVENUECAT_ENTITLEMENT_PLUS` or `REVENUECAT_ENTITLEMENT_PRO`, chosen by tier.
  - `RevenuecatApiError` maps to a 502 problem.
  - Log `admin_action` `plan.grant` with `{ userId, tier, endDate }`, and `plan.revoke` with `{ userId }`.
- [ ] **Step 4: Build the grant dialog and revoke button.**
  - Tier select and a date input with min = tomorrow.
  - When `grantBlockReason` isn't null, the button is disabled and the reason is shown.
  - Shows `replacementText` in a warning callout when it isn't null.
  - After a 204, refetch the detail every 2 s for up to 10 s until `last_event_at` changes, then show "Granted". Otherwise show "Waiting for RevenueCat webhook…" and stop polling.
  - Revoke shows only for `rc_grant`, with a confirm dialog.
- [ ] **Step 5: Run tests, typecheck and lint, then deploy.** Live check, on a test account or the owner's own after plan 1 Task 3:
  1. Grant Plus until tomorrow. The detail page shows Plus / RevenueCat grant within 10 s.
  2. Revoke it. The plan ends within a minute.
- [ ] **Step 6: Commit.** Message: `feat: plan grants via RevenueCat`.
