import { withContext } from "../../../helpers/context";
import { createFakeDb } from "../../../helpers/fake-db";
import { loadMessages } from "@/services/ai/chat/message.service";
import { toModelHistory } from "@/services/ai/chat/model-input.service";
import { budgetTools } from "@/services/ai/tools/budget.tools";
import { expenseTools } from "@/services/ai/tools/expense.tools";
import { recurringTools } from "@/services/ai/tools/recurring.tools";
import type { TChatMessage, TChatMessagePart } from "@/types/ai";
import { convertToModelMessages } from "ai";
import { describe, expect, it } from "vitest";

const metadata = { savedAt: "2026-12-04T01:00:00.000Z" };

const user: TChatMessage = {
  id: "msg-u",
  role: "user",
  metadata,
  parts: [{ type: "text", text: "Set my budget to 500" }],
};

const pending: TChatMessagePart = {
  type: "tool-setBudget",
  toolCallId: "c1",
  state: "approval-requested",
  input: { category: null, amount: 500 },
  approval: { id: "approval-c1" },
};

const card = {
  toolCallId: "c1",
  title: "Set budget",
  destructive: false,
  rows: [{ kind: "money", label: "Amount", value: 500 }],
  items: [],
};

const reply = (extra: unknown[] = []) => ({
  id: "msg-a",
  role: "assistant",
  metadata,
  parts: [{ type: "step-start" }, pending, ...extra],
});

/**
 * Loads `messages` (oldest first) as stored rows of session `s-1`. The error
 * is returned, not thrown: Hono would turn a throw into a 500 response.
 */
const load = async (messages: unknown[]) => {
  // The table returns newest first, as `loadMessages` orders it.
  const rows = messages.map((data) => ({ data })).reverse();
  const db = createFakeDb({ chat_message: rows });
  const result = await withContext(db.supabase, async (c) => {
    const tools = {
      ...expenseTools(c),
      ...recurringTools(c),
      ...budgetTools(c),
    };
    try {
      return {
        messages: await loadMessages(
          c.var.supabaseContext.supabase,
          "s-1",
          tools,
        ),
      };
    } catch (error) {
      return { error };
    }
  });
  return { messages: result?.messages, error: result?.error };
};

describe("loadMessages", () => {
  it("history without cards loads", async () => {
    const { messages, error } = await load([user, reply()]);

    expect(error).toBeUndefined();
    expect(messages?.map((message) => message.id)).toEqual(["msg-u", "msg-a"]);
  });

  it("history with a card loads", async () => {
    const part = { type: "data-approval-card", id: "c1", data: card };

    const { messages, error } = await load([user, reply([part])]);

    expect(error).toBeUndefined();
    expect(messages?.[1]?.parts).toContainEqual(part);
  });

  it("a card without a title fails validation", async () => {
    const untitled = Object.fromEntries(
      Object.entries(card).filter(([key]) => key !== "title"),
    );
    const part = { type: "data-approval-card", id: "c1", data: untitled };

    const { messages, error } = await load([user, reply([part])]);

    expect(messages).toBeUndefined();
    expect(error).toBeInstanceOf(Error);
  });
});

describe("toModelHistory", () => {
  it("model messages ignore approval card parts", async () => {
    const withoutCard: TChatMessage = {
      id: "msg-a",
      role: "assistant",
      parts: [{ type: "step-start" }, pending],
    };
    const withCard: TChatMessage = {
      ...withoutCard,
      parts: [
        ...withoutCard.parts,
        {
          type: "data-approval-card",
          id: "c1",
          data: {
            toolCallId: "c1",
            title: "Set budget",
            destructive: false,
            rows: [{ kind: "money", label: "Amount", value: 500 }],
            items: [],
          },
        },
      ],
    };

    expect(
      await convertToModelMessages(toModelHistory([user, withCard])),
    ).toEqual(
      await convertToModelMessages(toModelHistory([user, withoutCard])),
    );
  });
});
