# Chat API — client contract

The backend owns chat history. The client sends only the new user message (or
approval decisions); history is loaded and persisted server-side.

All requests need `Authorization: Bearer <supabase access_token>`.

## Sessions and history: read directly from Supabase

RLS limits both tables to the signed-in user. The client may **read**
`chat_session` / `chat_message` and **rename/delete** `chat_session`. It cannot
write `chat_message`.

```ts
// Session list (newest first)
supabase.from("chat_session").select("id, title, updated_at").order("updated_at", { ascending: false });

// History for useChat({ id: sessionId, messages })
const { data } = await supabase.from("chat_message").select("data").eq("session_id", sessionId).order("id");
// `data` is untyped jsonb: validate instead of casting.
const messages = await validateUIMessages({ messages: (data ?? []).map((row) => row.data) });

// Rename / delete (delete cascades to messages and cancels pending approvals)
supabase.from("chat_session").update({ title }).eq("id", sessionId);
supabase.from("chat_session").delete().eq("id", sessionId);
```

A new chat needs no request: generate a UUID client-side (`crypto.randomUUID()`)
and send the first message. The session is created and titled from that message.

## `POST /ai/chat`

Response: an AI SDK UI message stream (`useChat` / `DefaultChatTransport`).

**New message**

```json
{
  "sessionId": "uuid",
  "message": {
    "id": "client-generated id",
    "role": "user",
    "parts": [
      { "type": "text", "text": "52.11 pants yesterday" },
      { "type": "file", "mediaType": "image/jpeg", "url": "https://… or data:…" }
    ]
  }
}
```

Only `role: "user"` with `text` / `file` parts (`image/*`, `audio/*`) is accepted.

**Answer pending approvals**

Write tools (`addExpense`, `updateExpense`, `deleteExpense`) stop with tool parts
in `state: "approval-requested"`; render `part.input` as a confirm card.
`addExpense` takes `{ expenses: [...] }` and `deleteExpense` takes `{ ids: [...] }`,
so one call (one approval) can cover several records; their outputs return
`data` as an array. Every
pending call in the last assistant message must be answered in one request:

```json
{ "sessionId": "uuid", "approvals": [{ "callId": "<part.toolCallId>", "approve": true }] }
```

**Skip records.** An approved `addExpense` / `deleteExpense` call may leave
records out with `drop`: the indexes (`items[].index` of its card) of the
records not to write, into the stored list (`expenses` / `ids`).

```json
{ "sessionId": "uuid", "approvals": [{ "callId": "<part.toolCallId>", "approve": true, "drop": [1] }] }
```

`drop` is optional (send it only for a card with `skippable: true`): unique
non-negative integers, at most 50, only with `approve: true`. It is `422` on
any other tool, with an index outside the stored list, with duplicates, or when
it covers every record (to skip them all, send `approve: false`). The stored
input never changes: the drops are kept on the assistant message
(`metadata.approvalDrops`, by `toolCallId`) and applied when the call runs.
Dropping one copy of an id that `deleteExpense` lists twice skips every copy.
A call that ran with records left out has `skipped` in its output: the skipped
expense names for `addExpense`, the skipped ids for `deleteExpense`; `data`
holds only the rows actually written / deleted. Outputs of calls approved whole
have no `skipped`.

The server executes approved calls with the **stored** arguments and streams the
continuation of the same assistant message. A rejected call is stored as
`state: "output-denied"`; sending a new message instead cancels the pending
calls the same way. Every other tool call of the last reply that has no result
is closed the same way (`output-denied`, with an `approval.reason`) when a new
message is sent instead of a retry: approved calls whose run failed before they
executed, and calls a failed reply stored mid-run (a call whose input was still
streaming is dropped). While such calls may still be running (their run started
under 3 minutes ago), a new message is `409 Approval in progress, retry` and is
not charged.

**Retry a failed turn**

```json
{ "sessionId": "uuid", "retry": true }
```

Reruns the last turn of the session when it failed for reasons that are not the
user's (network, 5xx, stream error). Free: it never consumes the monthly limit.
The server decides what to do from the stored history:

| Last stored state | Retry does |
|---|---|
| user message with no assistant reply, stored within the last 15 minutes | runs the agent again on the stored history |
| assistant reply with `metadata.error: true` | replaces it (same message id) with a fresh run; tool results it already has are kept, so a write that ran is never redone |
| approved tool calls that never ran | runs the continuation, executing them once |
| pending approvals, a user message older than 15 minutes, or anything else | `409 Nothing to retry` |

The response is the same UI message stream as a new message. A retry while the
first run may still be going (within 3 minutes of its start) is
`409 Reply still running`. After a `409`, reload the transcript from
`chat_message`.

**Errors** (`application/problem+json`, returned before streaming starts)

| Status | When |
|---|---|
| 402 | No active subscription — see `docs/subscription-api.md` |
| 404 | Session not found / not yours |
| 403 | Input turned off by a feature flag (`detail` says which) |
| 409 | No pending approval, unknown or already answered `callId`, reused message id, approval in progress; retry: `Nothing to retry`, `Reply still running` |
| 410 | Approval older than 10 minutes — send a new message instead |
| 413 | Request body over 8 MB |
| 422 | Invalid body (including more than 4 files, or a `data:` file over 5 MB), `File URL not allowed` (an `https:` URL outside `${SUPABASE_URL}/storage/v1/object/public/`), not every pending call was answered, or a `drop` that is not allowed (on a rejected call or another tool, an index out of range, duplicates, every record) |
| 429 | Monthly AI limit reached; body carries `used`, `quota`, `period` |

Each new `message` consumes one chat unit of the monthly limit; `approvals`
and `retry` requests are free. See `docs/subscription-api.md` for limits per tier.

**Metadata**: the assistant message's `metadata.usage` (`inputTokens`,
`outputTokens`, `totalTokens`) arrives on `finish`, for the context meter.
A stored reply whose run failed mid-stream carries `metadata.error: true` (what
streamed before the failure is kept); show "Couldn't get a reply. [Retry]"
under it. A reply that succeeds (including a retried one) has no `error` key.

### Approval cards

For every write call waiting for approval the backend streams one card part,
just before the step ends (or at the end of the stream), and stores it on the
assistant message:

```ts
{
  type: "data-approval-card",
  id: toolCallId, // same as data.toolCallId
  data: {
    toolCallId: string,
    title: string,        // e.g. "Add records"; already in the user's language
    subtitle?: string | null, // e.g. "2 records", the record's name, "Monthly"
    icon?: "add" | "edit" | "delete" | "recurring" | "budget", // chip glyph
    destructive: boolean, // true for delete tools
    skippable?: boolean,  // items may be left out one by one (`drop`)
    rows: (
      | { kind: "text"; label: string; value: string }
      | { kind: "money"; label: string; value: number }
      | { kind: "date"; label: string; value: string }
    )[],
    items: {
      name: string; amount: number; isExpense: boolean; category: string | null; date: string | null;
      index?: number, // position in the stored list (`expenses` / `ids`): the value `drop` takes
    }[],
  },
}
```

- Texts are in the language of the `Accept-Language` header the app sends on every `POST /ai/chat` (its UI language): `ms`, `zh`, else English.
- `money` values are numbers; `date` values are ISO local datetimes
  (`YYYY-MM-DDTHH:mm:ss`).
- `items` lists the records of `addExpense` / `deleteExpense`; it is empty for the other tools.
  `deleteExpense` has one item per distinct id found, carrying the index of its
  first occurrence; ids not found get no item (they are in the "Not found" row).
- `subtitle`, `icon`, `skippable` and `items[].index` are optional: cards stored
  before they existed have none of them (no subtitle, a generic glyph, no
  per-row skip). Fall back to approving or rejecting such a card whole.
- Match a card to its tool part by `id` = `toolCallId`. Show it only while that
  tool part is `approval-requested`: the card stays in the message after the
  call is answered.
- A card may be absent (the build failed or timed out). Fall back to rendering
  the tool part's `input`.

### React Native wiring

```ts
import { fetch as expoFetch } from "expo/fetch";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, isToolUIPart, lastAssistantMessageIsCompleteWithApprovalResponses } from "ai";

const chat = useChat({
  id: sessionId,
  messages: initialMessages, // from chat_message
  sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
  transport: new DefaultChatTransport({
    api: `${AI_BASE_URL}/ai/chat`,
    // expo/fetch's signature differs from the global fetch type (AI SDK Expo guide).
    fetch: expoFetch as unknown as typeof fetch,
    headers: async () => ({ Authorization: `Bearer ${await getAccessToken()}` }),
    prepareSendMessagesRequest: ({ id, messages }) => {
      const last = messages.at(-1)!;
      if (last.role === "assistant") {
        const approvals = last.parts.flatMap((p) =>
          isToolUIPart(p) && p.state === "approval-responded"
            ? [{ callId: p.toolCallId, approve: p.approval.approved }]
            : [],
        );
        return { body: { sessionId: id, approvals } };
      }
      return { body: { sessionId: id, message: last } };
    },
  }),
});

// Confirm / reject card
chat.addToolApprovalResponse({ id: part.approval.id, approved: true });
```

The client must not write `expense` itself for chat-proposed actions; the
approved tool call does the write.

## `POST /ai/scan`

Stateless receipt extraction; nothing is stored.

```json
{ "url": "https://… or data:image/jpeg;base64,…", "mediaType": "image/jpeg" }
```

`url` follows the chat file rules: a base64 `data:` URL of at most 5 MB decoded,
or an `https:` URL under `${SUPABASE_URL}/storage/v1/object/public/`.

Response: one proposed `expense` row per category on the receipt (at least one):

```json
{
  "success": true,
  "data": [
    { "name": "groceries", "amount": 42.3, "category": 3, "is_expense": true, "spend_date": "2026-11-15T14:05:22" },
    { "name": "detergent & tissue", "amount": 18.9, "category": 7, "is_expense": true, "spend_date": "2026-11-15T14:05:22" }
  ]
}
```

- Each entry has the shape of an `expense` insert row; the client adds its own
  `client_id` (`id`, `user_id`, `created_at` come from the database).
- Amounts add up to the paid total (tax, service charge, discounts and rounding
  included).
- `spend_date` is Malaysia local `YYYY-MM-DDTHH:mm:ss` with no offset, the
  format of the `expense.spend_date` column (`timestamp without time zone`). All
  entries share it; a receipt with a date but no time gives `T00:00:00`.

Errors (`application/problem+json`): `413` when the body is over 8 MB; `422`
for an invalid body (including a `data:` URL over 5 MB or not base64), `File URL
not allowed` (refused before a scan unit is consumed), or when no expense could
be read from the image.
