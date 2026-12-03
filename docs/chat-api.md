# Chat API — client contract

The backend owns chat history. The client sends only the new user message (or
approval decisions); history is loaded and persisted server-side.

All requests need `Authorization: Bearer <supabase access_token>`.

`POST /ai/chat` also accepts an optional `X-Client-Features` header: a
comma-separated list of tokens (trimmed, case-insensitive) saying what the app
can render. Send `X-Client-Features: approval-card` only if the app can show
approval cards for every write tool. Without it, the recurring and budget write
tools (`addRecurring`, `updateRecurring`, `setRecurringActive`,
`deleteRecurring`, `setBudget`, `deleteBudget`) are not offered to the model;
read tools are always offered. Stored history from any device still loads.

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

The server executes approved calls with the **stored** arguments and streams the
continuation of the same assistant message. A rejected call is stored as
`state: "output-denied"`; sending a new message instead cancels the pending
calls the same way.

**Errors** (`application/problem+json`, returned before streaming starts)

| Status | When |
|---|---|
| 402 | No active subscription — see `docs/subscription-api.md` |
| 404 | Session not found / not yours |
| 409 | No pending approval, unknown or already answered `callId`, reused message id |
| 410 | Approval older than 10 minutes — send a new message instead |
| 422 | Invalid body, or not every pending call was answered |
| 429 | Monthly AI limit reached; body carries `used`, `quota`, `period` |

Each new `message` consumes one chat unit of the monthly limit; `approvals`
requests are free. See `docs/subscription-api.md` for limits per tier.

**Metadata**: the assistant message's `metadata.usage` (`inputTokens`,
`outputTokens`, `totalTokens`) arrives on `finish`, for the context meter.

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

`422` when no expense could be read from the image.
