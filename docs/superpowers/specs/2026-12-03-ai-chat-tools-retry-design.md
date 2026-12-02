# AI chat: file limits, recurring and budget tools, free retry — design

Status: approved (decisions of 2026-12-03)
Repos: `expense-tracker-hono` (branch `feat/local-first-sync`) and
`expense-tracker-kotlin` (branch `feat/local-first-sync`).

## 1. Intent

Close the open hole in `POST /ai/chat` file parts, let the assistant manage
recurring transactions and budgets like it manages expenses, and let the
user retry a reply that failed for reasons that are not theirs, for free and
without ever writing twice.

## 2. Goals

- `POST /ai/chat` accepts at most 4 file parts per message, `data:` URLs of
  at most 5 MB decoded, request bodies of at most 8 MB, and `https:` file URLs
  only under `${SUPABASE_URL}/storage/v1/object/public/`.
- New tools: read `listRecurring`, `listBudgets`; writes (approval needed)
  `addRecurring`, `updateRecurring`, `setRecurringActive`, `deleteRecurring`,
  `setBudget`, `deleteBudget`.
- Old app versions keep working: they are never offered the new write tools.
- The app shows every write tool in one approval panel, including tools it
  does not know yet.
- `POST /ai/chat {sessionId, retry: true}` reruns a failed turn, never
  consumes quota, and never executes an approved call twice.

## 3. Non-goals

- Loan tools. `/ai/scan` limits (unchanged). Telegram.
- Changing existing tool names or shapes (stored parts are validated
  against them).

## 4. Anti-goals

- A tool call left without a result in stored history (every later turn of
  that session fails at the model provider).
- An approved write executed twice (retry while the first run is still going,
  double tap, retry after a partial save).
- An old app stuck on an approval it cannot render.
- `user_id` taken from the model; any data access outside the user-scoped
  client (RLS stays underneath).

## 5. Design

### 5.1 File limits (security fix #3)

- zod (`chatSchema`): file parts ≤ 4 per message; a `data:` URL's base64
  payload decodes to ≤ 5 MB. Failures are the existing 422 `Validation Error`.
- Route: Hono `bodyLimit` (8 MB) on `POST /ai/chat`; over → 413
  problem+json (`HTTP_STATUS.PAYLOAD_TOO_LARGE`).
- Handler, before `prepareTurn`: every `https:` file URL must have the
  origin of `SUPABASE_URL` and a path under `/storage/v1/object/public/`
  (parsed with `URL`, so look-alike hosts and userinfo tricks fail); else
  422 `File URL not allowed`. The app already uploads to that bucket.

### 5.2 Recurring and budget tools

- Same pattern as the expense tools: input/output zod schemas in
  `src/schemas/`, the `{ ok, data | error }` envelope on every return and
  catch path, user-scoped client, `user_id` from `userClaims`, rules in
  `chat.prompt.ts`.
- Recurring (`recurring_expense`: name, amount, category (not null),
  is_expense, day_of_month 1–31, is_active, last_run_date). `deleteRecurring`
  and `setRecurringActive` take one id.
- Budgets (`budget`, one per category, unique `(user_id, category) nulls not
  distinct`; `category = null` is the overall budget). `listBudgets` returns
  each budget with this Malaysia month's expense total against it (all
  expenses for the overall budget) and what is left. `setBudget {category |
  null, amount}` updates the existing budget for that category or creates
  one; `deleteBudget {id}`. Budget rows sync to phones through `updated_at`.
- Client gating: the app sends `X-Client-Features: approval-card`. Without
  it the agent is not offered the six new write tools (read tools always
  are). The agent is always built with the full tool set, so stored history
  validates against every tool; only the tools offered to the model for this
  run are limited (`activeTools`). The system prompt is the same for both
  (one cached prompt) and says to tell the user to update the app when a
  needed tool is missing.

### 5.3 App approval panel

- One panel (`PendingActionPanel`) for every write tool. Each pending call
  becomes a title plus label/value rows from a small per-tool mapping
  (category server id → name, day of month, "Overall" vs a category budget,
  paused/resumed). Any tool part with `approval` set that the app does not
  know gets a generic card: the tool name and the input JSON's top-level
  fields as rows. The existing expense rows (transaction rows, delete
  lookup) stay as they are inside the same panel.
- `pendingApprovalsOf` keeps unknown tools (today `canonicalWriteTool(...) ?:
  continue` drops them, which would leave such a call unanswerable).
- After a run, status lines for every approval tool: saved / updated /
  deleted / denied / failed; generic "Done" for unknown ones.

### 5.4 Retry

`POST /ai/chat {sessionId, retry: true}`, never metered:

| Last stored state | Retry does |
|---|---|
| user message with no assistant reply | run the agent again on stored history |
| assistant reply marked `metadata.error` | replace it (same `ui_id`) with a fresh run |
| approved calls that never ran | rerun the continuation, executing them |
| pending approvals, or anything else | 409 nothing to retry |

- **Error marker.** A run whose stream errored is still saved (when it has
  parts) with `metadata.error = true`. A fresh run for an errored reply
  starts from that reply cut back to its last tool result (outputs kept, so
  writes that already ran are never redone); with no tool result it starts
  from the user message and reuses the reply's id.
- **Checkpoint.** An approval continuation (and its retry) stores the
  message as soon as every approved call has run, before the model answers
  (`saveOnceRun`, ported from `feat/telegram-dm` without Telegram code). A
  failure after that point is a case-2 retry, never a second write.
- **Run lease.** `metadata.runStartedAt` on the message a run starts from
  (the user message, or the assistant message whose approvals were answered)
  is set when the run starts and cleared when it ends in a caught error. A
  retry claims it with a conditional update that matches the value it read
  and only when it is absent or older than `RUN_LEASE_MS` (3 min); otherwise
  409 `Reply still running`. So a retry while the first run is still
  streaming (client lost the network, server kept going) or a double tap
  never runs twice.
- Residual risk (accepted, as on Telegram): a write that succeeded but whose
  checkpoint save failed or whose isolate died in between may run again on a
  retry after the lease expires.
- App: under the last message, "Couldn't get a reply. [Retry]" after a
  network error, a 5xx or a stream error; not after 402/429 (paywall), 409,
  410, 422. Retry 409 → reload the transcript; if the failed user message is
  not in it, put its text back in the input box.

## 6. Left to the builder

- Exact zod field descriptions and prompt wording; how `activeTools` is
  passed in this `ai` version (agent setting or `prepareStep`).
- Card copy and layout within the existing panel tokens; en/ms/zh-CN strings.
- Test seams: pure helpers (limits, gating, retry classification, cut-back,
  `saveOnceRun`, budget month math) are unit-tested with vitest; database
  paths are verified on the device.
