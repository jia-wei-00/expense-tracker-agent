import { RETRY_RERUN_WINDOW_MS } from "@/constants/ai";
import {
  classifyRetry,
  cutBackToLastToolResult,
  retryRun,
} from "@/services/ai/chat/retry.service";
import type { TChatMessage, TChatMessagePart } from "@/types/ai";
import { describe, expect, it } from "vitest";

const now = new Date("2026-12-03T10:00:00.000Z");

/** `now` minus `ms`, as stored in `metadata.savedAt`. */
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();

const user: TChatMessage = {
  id: "u-1",
  role: "user",
  parts: [{ type: "text", text: "delete lunch" }],
  metadata: { savedAt: ago(60 * 1000) },
};

const assistantWith = (
  parts: TChatMessagePart[],
  metadata?: TChatMessage["metadata"],
): TChatMessage => ({ id: "msg-a", role: "assistant", parts, metadata });

const text = (value: string): TChatMessagePart => ({
  type: "text",
  text: value,
});

const ran: TChatMessagePart = {
  type: "tool-deleteExpense",
  toolCallId: "call-1",
  state: "output-available",
  input: { ids: [7] },
  output: { ok: true, data: [{ id: 7 }] },
  approval: { id: "approval-1", approved: true },
};

const approvedUnexecuted: TChatMessagePart = {
  type: "tool-deleteExpense",
  toolCallId: "call-2",
  state: "approval-responded",
  input: { ids: [8] },
  approval: { id: "approval-2", approved: true },
};

const pending: TChatMessagePart = {
  type: "tool-deleteExpense",
  toolCallId: "call-3",
  state: "approval-requested",
  input: { ids: [9] },
  approval: { id: "approval-3" },
};

describe("classifyRetry", () => {
  it("user message without reply reruns", () => {
    expect(classifyRetry([user], now)).toEqual({ kind: "rerun", leaseMessage: user });

    const run = retryRun([user], { kind: "rerun", leaseMessage: user });
    expect(run).toEqual({ messages: [user], leaseMessage: user });
  });
});

describe("classifyRetry rerun window", () => {
  it("user message older than the rerun window is not retryable", () => {
    // A deleted reply must not turn one paid message into endless free reruns.
    const atEdge = { ...user, metadata: { savedAt: ago(RETRY_RERUN_WINDOW_MS) } };
    expect(classifyRetry([atEdge], now)).toEqual({
      kind: "rerun",
      leaseMessage: atEdge,
    });

    const stale = { ...user, metadata: { savedAt: ago(RETRY_RERUN_WINDOW_MS + 1) } };
    expect(classifyRetry([stale], now)).toBeNull();
  });

  it("user message without a readable savedAt is not retryable", () => {
    expect(classifyRetry([{ ...user, metadata: undefined }], now)).toBeNull();
    expect(
      classifyRetry([{ ...user, metadata: { savedAt: "not a date" } }], now),
    ).toBeNull();
  });
});

describe("classifyRetry after a reply", () => {
  it("approved calls that never ran continue", () => {
    const reply = assistantWith([ran, approvedUnexecuted]);
    expect(classifyRetry([user, reply], now)).toEqual({
      kind: "continue",
      leaseMessage: reply,
    });
    expect(retryRun([user, reply], { kind: "continue", leaseMessage: reply }))
      .toEqual({ messages: [user, reply], leaseMessage: reply });
  });

  it("approved-unexecuted wins over the error marker", () => {
    const reply = assistantWith([approvedUnexecuted, text("x")], {
      error: true,
    });
    expect(classifyRetry([user, reply], now)).toEqual({
      kind: "continue",
      leaseMessage: reply,
    });
  });

  it("pending approvals are not retryable", () => {
    expect(classifyRetry([user, assistantWith([pending])], now)).toBeNull();
    expect(
      classifyRetry([user, assistantWith([pending], { error: true })], now),
    ).toBeNull();
  });

  it("finished reply is not retryable", () => {
    expect(classifyRetry([user, assistantWith([text("Done.")])], now)).toBeNull();
    expect(classifyRetry([], now)).toBeNull();
  });
});

describe("replacing a failed reply", () => {
  it("errored reply is replaced with its id", () => {
    const reply = assistantWith([{ type: "step-start" }, text("Half an")], {
      error: true,
    });
    const plan = classifyRetry([user, reply], now);
    expect(plan).toEqual({ kind: "replace", reply, base: undefined });

    // Started again from the user message, the new reply keeps the failed one's id.
    expect(plan && retryRun([user, reply], plan)).toEqual({
      messages: [user],
      leaseMessage: reply,
      replyId: reply.id,
    });
  });

  it("errored reply after tool results keeps the results", () => {
    const reply = assistantWith(
      [{ type: "step-start" }, ran, { type: "step-start" }, text("Dele")],
      { error: true },
    );
    const base = assistantWith([{ type: "step-start" }, ran], { error: true });
    const plan = classifyRetry([user, reply], now);
    expect(plan).toEqual({ kind: "replace", reply, base });

    // The run continues `base` (same id), so the write that ran is never redone.
    const run = plan && retryRun([user, reply], plan);
    expect(run).toEqual({ messages: [user, base], leaseMessage: reply });
    expect(run?.messages.at(-1)?.parts).toContainEqual(ran);
  });
});

describe("cutBackToLastToolResult", () => {
  it("keeps parts up to the last tool result", () => {
    const denied: TChatMessagePart = {
      type: "tool-deleteExpense",
      toolCallId: "call-4",
      state: "output-denied",
      input: { ids: [10] },
      approval: { id: "approval-4", approved: false, reason: "no" },
    };
    const reply = assistantWith([ran, text("a"), denied, text("b")]);
    expect(cutBackToLastToolResult(reply)).toEqual(
      assistantWith([ran, text("a"), denied]),
    );
  });

  it("unresolved earlier tool part is cut", () => {
    // A call left without a result must never be kept, even before a result.
    const reply = assistantWith([
      ran,
      text("a"),
      approvedUnexecuted,
      { ...ran, toolCallId: "call-5" },
      text("b"),
    ]);
    expect(cutBackToLastToolResult(reply)).toEqual(assistantWith([ran]));
    expect(
      cutBackToLastToolResult(assistantWith([pending, ran])),
    ).toBeUndefined();
  });

  it("is undefined without a tool result", () => {
    expect(
      cutBackToLastToolResult(assistantWith([text("a"), pending])),
    ).toBeUndefined();
  });
});
