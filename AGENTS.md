# AGENTS.md

Cloudflare Workers API built with Hono + TypeScript. Package manager is Bun (`bun.lock`); npm scripts also work.

## Commands

- `npm run dev` — `wrangler dev` (local dev; Miniflare state in `.wrangler/`)
- `npm run deploy` — `wrangler deploy --minify`
- `npm run cf-typegen` — regenerates root `worker-configuration.d.ts` exposing the `CloudflareBindings` interface. Run it after editing `wrangler.jsonc` bindings/vars.

- `npm test` — `vitest run`. Unit tests live in `__tests__/`, mirroring `src/` (`src/utils/file-url.ts` → `__tests__/utils/file-url.test.ts`), and import the code under test via `@/`.
- `npm run typecheck` — `tsc --noEmit`.
- `npm run lint` — ESLint (typescript-eslint `strictTypeChecked` + the repo rules in `eslint.config.js`).

Existing code still has known lint/typecheck failures, listed in `docs/coding-rules.md`; don't add new ones.

## Structure

- `src/index.ts` — entrypoint; the Hono app is mounted here. Add routes via `app.route(path, router)`.
- `src/routes/*.route.ts` — route modules. `ai.route.ts` exposes `POST /ai/chat` (8 MB `bodyLimit`, `MAX_CHAT_BODY_BYTES`) and `POST /ai/scan` (user JWT via `withSupabase({ auth: "user" })`). `webhooks.route.ts` exposes `POST /webhooks/revenuecat` (no user JWT; `withSupabase({ auth: "none" })` for the admin client, `revenuecat-auth.middleware.ts` checks the shared secret).
- `src/handlers/*.handler.ts` — read the validated request, call services, build the response. `ai.handler.ts` holds `aiChat` / `aiScan`, reads `X-Client-Features` into the agent and maps `ChatError` to problem+json; `webhook.handler.ts` acknowledges every RevenueCat outcome with 200.
- `src/services/subscription/` — `revenuecat.service.ts` maps a webhook event to the `apply_subscription_event` / `transfer_subscription` RPCs; `usage.service.ts` (`consumeAiUsage`) spends one unit of the monthly AI quota or throws the 402/429 `ChatError`.
- `src/services/ai/` — agent orchestration (Vercel AI SDK `ToolLoopAgent`, wrapped with Braintrust's `wrapAISDK`):
  - `agents/chat.agent.ts` — `chatAgent(c, { features })`: every tool map (expense, recurring, budget) goes in `tools` (so any stored tool part validates), while `activeTools` is what the model is offered (`offeredToolNames`, see Chat sessions); caps runs at `AGENT_MAX_STEPS`.
  - `prompts/*.prompt.ts` — agent instructions as typed functions (e.g. `chatInstructions({ now })`). Keep rules here, not in the agent wiring.
  - `tools/expense.tools.ts`, `recurring.tools.ts`, `budget.tools.ts` — zod-parameterized tools (`listRecurring`, `addRecurring`, `updateRecurring`, `setRecurringActive`, `deleteRecurring`, `listBudgets`, `setBudget`, `deleteBudget` beside the expense tools; keys are stored part types, never rename). Reads auto-execute; writes use `needsApproval: true`. Schemas live in `src/schemas/expense.ts`, `recurring.schema.ts`, `budget.schema.ts`. Every tool declares an `outputSchema` and returns the uniform `{ ok, data | error }` envelope; every `execute` return/catch path must return that envelope too (a bare string fails output validation and crashes the run) — the newer tools wrap their body in `withEnvelope`. `getCategories(c)` is the shared KV-cached category loader.
  - `src/utils/tool-output.ts` — `toModelOutput` (sorted-key JSON, so live and replayed tool results render identically for Anthropic thinking blocks), `withEnvelope`, `toMessage`. `src/utils/client-features.ts` — `parseClientFeatures`, `offeredToolNames`. `src/utils/file-url.ts` — `dataUrlByteLength`, `isAllowedFileUrl`. `src/utils/budget.ts` — budget helpers for the tools.
  - `chat/` — chat persistence. `turn.service.ts` (`prepareTurn`) builds each turn from `session.service.ts` (ownership, create + title), `message.service.ts` (load/save history) and `approval.service.ts` (resolve/supersede pending approvals, settle approved-unexecuted calls), `run.service.ts` (`startChatRun`, `saveOnceRun`, `readReply`: the tee + `waitUntil` run and its saves), `lease.service.ts` (run lease claim/release on `metadata.runStartedAt`), `retry.service.ts` (`prepareRetry`, `classifyRetry`, `cutBackToLastToolResult`), `file-policy.service.ts` (`assertFileUrlsAllowed`) and `model-input.service.ts` (`toModelHistory`). Request-level failures throw `ChatError` (`chat.error.ts`), mapped to problem+json.
- `src/utils/model.ts` — `getModel({ c, provider, fallback? })` returns an AI SDK language model (Gemini via `@ai-sdk/google`, Groq via `@ai-sdk/groq`, Mercury/NVIDIA via `@ai-sdk/openai-compatible`). With `fallback`, a call that fails before responding is retried on the fallback provider (mid-stream errors are not). Omitting `provider` reads `AI_PROVIDER` / `AI_FALLBACK_PROVIDER` from `wrangler.jsonc` vars — the chat agent does this; `aiScan` pins Gemini (image input).
- `src/libs/cache.ts` — KV read-through helper. KV is eventually consistent: only cache stable data (currently the per-user category list). Never cache HITL state or balances.
- `src/constants/` — shared values: `ai.ts` (history limit, agent step limit, approval TTL, run lease, file limits, `X-Client-Features` header + `GATED_WRITE_TOOLS`, denial reasons, title length, role → `chat_message.type`), `cache.ts` (KV TTLs), `error.ts`, `model-config.ts`, `subscription.ts` (`AI_LIMITS` per tier, RevenueCat event flags).
- `src/types/` — shared types. `src/types/database.ts` is generated from the Supabase schema; `TSupabaseClient` is the user-scoped client type, `TSupabaseAdminClient` the service-role one.
- `migrations/` — SQL migrations for the shared Supabase project (applied via the Supabase MCP/dashboard; there is no local Supabase CLI project here).
- `docs/chat-api.md` — client contract for the chat endpoints. `docs/subscription-api.md` — plans, limits, what clients read, retention.

## Subscriptions & AI quota

- `public.user_profile` (one row per user; missing row = free) is the source of truth for the tier, written only by SECURITY DEFINER RPCs: the RevenueCat webhook (service role) and `set_push_token` / `clear_push_token` (`auth.uid()`). Clients read it under RLS. Never use `auth.users.app_metadata` for the tier (stale until the JWT refreshes) and never cache the tier in KV.
- `import_local_data(payload)` is the local-first push endpoint (dirty rows overwrite, clean rows insert-if-missing, `deletes`; returns `{id, updated_at}` per row plus `category_merges`; idempotent on `(user_id, client_id)`). `updated_at` (trigger-maintained) exists on `expense`, `expense_category`, `budget`, `loan` and `loan_record` so devices can pull changes. Categories are insert-only (matched by `client_id`, then merged by name; no UPDATE policy, never deleted). `20261203000000_local_first_sync.sql` was applied to production as three migrations (`local_first_sync_updated_at`, `_wrap_plan_check`, `_push_endpoint`; the plan-check one uses `ALTER POLICY`, same effect). See `docs/subscription-api.md`.
- Tier comes from `event.entitlement_ids` (`pro` over `plus`). "Active" is `user_entitlement.entitled_until > now()` evaluated in SQL, never the `tier` column alone. Duplicate and out-of-order webhook deliveries are handled inside `apply_subscription_event` (`event.id` + `event_timestamp_ms`); the Worker just maps and acks.
- `consume_ai_usage(kind)` checks the tier and increments the Asia/Kuala_Lumpur monthly counter in one statement. `prepareTurn` calls it for a new chat message after loading history and before any write (so a 402/429 leaves no session or message behind); `aiScan` calls it before `generateText`. Approval continuations are never counted. Limits live in `src/constants/subscription.ts` and are passed into the RPC.
- The webhook acks (200) every outcome it understands — `applied`, `duplicate`, `stale`, `unknown_user` (audit row kept with the raw `app_user_id`), `ignored_environment`, `ignored_type` — and returns 500 only for unexpected errors or a known event type whose payload fails validation, so RevenueCat retries instead of losing a purchase.
- The WhatsApp link (`whatsapp_phone`, `whatsapp_verified_at`) lives on `user_profile` since `20261101000000_merge_whatsapp_into_user_profile.sql`, written via `link_whatsapp` / `unlink_whatsapp` (`auth.uid()`) and the service role (verification). `whatsapp_users` is dropped; `expense-tracker-ai-worker` and the Kotlin app must read `user_profile` before that migration is applied.
- Free users' `expense` rows older than 2 months are hard-deleted daily by `purge_free_user_expenses()` (pg_cron, 7-day post-expiry grace). The same job prunes `revenuecat_event` at 90 days.
- Nullable RPC params are trailing `default null` in SQL so the generated types make them optional: pass `undefined`, not `null`.

## Chat sessions & human-in-the-loop

- The backend owns chat history. Each `chat_message` row is one AI SDK `UIMessage` (`data`), keyed by `ui_id` (unique per session); `type` is derived from the role. `metadata.savedAt` is stamped on every write.
- Clients read `chat_session` / `chat_message` directly (RLS select) and may rename/delete sessions directly. Only the backend writes `chat_message`, via `supabaseContext.supabaseAdmin` — always after a user-scoped ownership check of the session. Users have no insert/update policy on `chat_message`, so a stored approval request cannot be edited by the client.
- `POST /ai/chat {sessionId, message}`: the client generates the session UUID; the session is created (titled from the first message) on first use. Only `role: "user"` messages with text/file parts are accepted. File parts: at most 4 per message (`MAX_FILE_PARTS`); `data:` URLs must be base64 and at most 5 MB decoded (`MAX_DATA_URL_BYTES`; non-base64 `data:` URLs are refused); a remote URL must be `https:` on the project's Supabase origin under `/storage/v1/object/public/` (`assertFileUrlsAllowed`, else 422 `File URL not allowed`); the body is capped at 8 MB (413). History (last `CHAT_HISTORY_LIMIT`) is loaded server-side, the reply is streamed as a UI message stream by `startChatRun` (`run.service.ts`), which tees it: one branch goes to the client, the other is read inside `waitUntil` and upserted, so the run and the save finish even if the client disconnects. `finish` attaches `metadata.usage`; a reply whose stream errored is saved with `metadata.error: true`. An approval continuation is saved as soon as every approved call has an output (`saveOnceRun`), before the model answers. `metadata.runStartedAt` (`RUN_LEASE_MS`, 3 min) is the run lease on the message a run answers (set by `appendMessage` and the approval update; `lease.service.ts`); a failed run releases it.
- `X-Client-Features` (comma-separated, case-insensitive) declares what the app can render. Without `approval-card`, `GATED_WRITE_TOOLS` (`addRecurring`, `updateRecurring`, `setRecurringActive`, `deleteRecurring`, `setBudget`, `deleteBudget`) are not in `activeTools`, so the model is never offered them; the full tool map is still passed so stored history from any device validates. The header is read on every `POST /ai/chat` (message, approvals, retry).
- `POST /ai/chat {sessionId, retry: true}` is free (never calls `consume_ai_usage`) and decided by `classifyRetry` from stored history: last message is a user message → rerun on it; approved calls that never ran → continue (execute them once); reply with `metadata.error` and no pending approvals → replace it in place (same id), continuing from `cutBackToLastToolResult` (cut before the first tool call without a result, back to the last result, error flag dropped; with nothing to keep the run starts from the message before it and reuses the id); anything else → 409 `Nothing to retry`. A lease still held → 409 `Reply still running`.
- A write tool stops the run with tool parts in `state: "approval-requested"`. `POST /ai/chat {sessionId, approvals: [{callId, approve}]}` resolves them on the stored message and resumes the agent; tool args always come from the stored message, never the client. Every pending call must be answered (`422`), unknown/answered calls are `409`, and approvals older than `PENDING_TTL_MS` (10 min) are `410`. Resolution is a conditional update, so each approval is single-use under concurrency. The continuation is saved as soon as every approved call has an output (`saveOnceRun`), so a retry never runs a write twice.
- Stored history is validated against the current tool `inputSchema`/`outputSchema` on load (`validateUIMessages`). Changing a tool's input or output shape is therefore a data migration: add a `migrations/` script that rewrites the stored `tool-<name>` parts, or affected sessions fail to load.
- A rejected approval, or a new user message while approvals are pending, marks the call `output-denied` (never `approval-responded` + `approved: false`: that renders differently live and on replay, which breaks Anthropic's thinking-block check). A new user message also settles approved calls that never ran (their continuation failed) as `output-denied` (`UNEXECUTED_REASON`): the SDK only executes approvals at the end of the history, so left open they are tool calls without a result and every later turn fails. While such calls may still be running (run lease held) a new message is `409 Approval in progress, retry`, decided read-only before `consume_ai_usage`, so it is not charged. Deleting the session cascades to `chat_message`, cancelling pending actions.
- Tools close over the user-scoped `supabaseContext.supabase` and inject `userClaims.id` — never take `user_id` from the model.
- `POST /ai/scan {url, mediaType}` is stateless (`services/ai/scan/scan.service.ts`): it returns an array of proposed expenses (`addExpenseSchema` shape), one per category, for the client to review, and writes nothing. The rows are balanced to the receipt's paid total and `spend_date` is normalised to Malaysia local `YYYY-MM-DDTHH:mm:ss` (the column is `timestamp without time zone`).

## Conventions

- `@/` path alias maps to `src/` (defined only in `tsconfig.json`; wrangler's esbuild bundle honors it).
- Return responses via helpers in `src/libs/response.ts`: `successResponse(c, {...})` for 2xx (204 returns empty body) and `errorResponse(c, {...})` for RFC 9457 `application/problem+json` errors. Don't hand-roll `c.json` payloads.
- Use status codes from `src/constants/error.ts` (e.g. `HTTP_STATUS.NOT_FOUND`, `HTTP_STATUS.GONE`) instead of literals.
- Status fields are typed with Hono's `StatusCode`/`ContentfulStatusCode` (from `hono/utils/http-status`). `HTTP_STATUS` is `satisfies Record<string, StatusCode>` — note `NO_CONTENT` (204) is *not* a `ContentfulStatusCode`, so success-response status params use `StatusCode` while error/problem responses use `ContentfulStatusCode`.

## Code rules

Rationale, cast-free recipes and the list of existing violations: `docs/coding-rules.md`. Don't copy a pattern from the violations list; fix it when you touch that code.

**Readability first.** Write the clearest version. Optimize only for clear waste (N+1 queries, independent `await`s run one after another instead of `Promise.all`, reloading cached data) or a measured hot path. If the faster version is harder to read, keep the readable one unless the gain is significant, and comment why.

**No casts.** A cast means the design is wrong; fix the design.
- Banned: `as T`, `as unknown as T`, `<T>x`, `x!`, `any`, `@ts-ignore` / `@ts-expect-error` / `@ts-nocheck`. Allowed: `as const`, `satisfies`.
- Implicit `any` counts too: `JSON.parse`, `res.json()`, an untyped `new Hono()`, an unresolved import.
- Instead: narrow (`typeof`, `instanceof`, `in`, discriminants, `Array.isArray`), parse with zod, let generics infer, or pass a schema so the type follows.
- Data whose type is a guess is `unknown` until a zod schema parses it: request bodies, KV values, `JSON.parse`, `Json` columns, enum-like env vars. SDK parsers count (`zValidator`, tool `inputSchema`/`outputSchema`, `validateUIMessages`); typed Supabase selects are trusted.
- A type argument that claims a shape without checking it is a cast: `kv.get<T>()`, `.returns<T>()`, `.overrideTypes<T>()`. Exception: a call that validates at runtime against the same schemas the type comes from (`validateUIMessages<TChatMessage>`).
- `switch` over a union has no `default`; end it with `value satisfies never`.
- Only escape hatch, at a library boundary that can't be typed: `// eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- cast-reason: <library, why>`.

**Types**
- Every named type lives in `src/types/` in a `.ts` file (not `.d.ts`, which `skipLibCheck` never checks): `types/<domain>.ts` by default, `types/<mirrored source path>.ts` when only one module uses it. `common.ts` and `database.ts` stay at the root.
- Type files use only `import type` and export no values. Derive types from schemas (`z.infer`, `z.enum`) instead of writing the shape twice.
- Never annotate a value with a type derived from itself (e.g. `TChatTools` on `expenseTools`): it's a circular type (TS7022).
- Names are `T` + PascalCase. Use `type`, not `interface`.

**Structure**
- Layers: `routes/` only wires middleware, validator and handler → `handlers/<domain>.handler.ts` reads the request, calls services and builds the response → `services/` holds business logic and never imports `libs/response` → `schemas/` (zod), `libs/` (app helpers tied to Hono/infra), `utils/` (pure helpers; import only constants, schemas, types), `constants/` (literal values only), `types/`.
- Every Hono app declares its env: `new Hono<TAppEnv>()`.
- File names: `<name>.<kind>.ts` in routes, handlers, middlewares, schemas and services (`ai.route.ts`, `chat.agent.ts`); plain `<name>.ts` in types, constants, utils and libs.
- Named exports only (except `src/index.ts`). No barrel files, no circular imports, no empty files or folders. Use the `@/` alias across folders.

**Size.** Aim for ≤ 200 lines per file; 300 is the hard limit. Functions ≤ 50 lines. Generated files and migrations are exempt. Over the limit, split by responsibility into a folder, one concern per file.

**Workers.** Every promise is awaited, returned, or passed to `c.executionCtx.waitUntil(...)`. Secrets come only from `c.env` (wrangler secrets / `.dev.vars`), never code or `wrangler.jsonc` vars.

**Before finishing:** run `npm run typecheck` and `npm run lint`; your change must not add errors.
