import { SUPERSEDED_REASON, UNEXECUTED_REASON } from "@/constants/ai";
import {
  pendingApprovals,
  supersededMessage,
  unexecutedApprovals,
} from "@/services/ai/chat/approval.service";
import type { TChatMessage, TChatMessagePart } from "@/types/ai";
import { describe, expect, it } from "vitest";

const assistantWith = (parts: TChatMessagePart[]): TChatMessage => ({
  id: "msg-a",
  role: "assistant",
  parts,
});

const approvedUnexecuted: TChatMessagePart = {
  type: "tool-deleteExpense",
  toolCallId: "call-approved",
  state: "approval-responded",
  input: { ids: [7] },
  approval: { id: "approval-1", approved: true },
};

const pending: TChatMessagePart = {
  type: "tool-deleteExpense",
  toolCallId: "call-pending",
  state: "approval-requested",
  input: { ids: [8] },
  approval: { id: "approval-2" },
};

const done: TChatMessagePart = {
  type: "tool-deleteExpense",
  toolCallId: "call-done",
  state: "output-available",
  input: { ids: [9] },
  output: { ok: true, data: [{ id: 9 }] },
  approval: { id: "approval-3", approved: true },
};

describe("unexecutedApprovals", () => {
  it("unexecutedApprovals lists approved calls without output", () => {
    expect(
      unexecutedApprovals(assistantWith([done, approvedUnexecuted, pending])),
    ).toEqual([approvedUnexecuted]);
    expect(
      unexecutedApprovals({
        id: "u",
        role: "user",
        parts: [{ type: "text", text: "hi" }],
      }),
    ).toEqual([]);
    expect(unexecutedApprovals(undefined)).toEqual([]);
  });
});

describe("pendingApprovals", () => {
  it("lists only calls waiting for a decision", () => {
    expect(
      pendingApprovals(assistantWith([done, approvedUnexecuted, pending])),
    ).toEqual([pending]);
  });
});

describe("supersededMessage", () => {
  it("new message settles approved calls that never ran as denied", () => {
    const settled = supersededMessage(
      assistantWith([done, approvedUnexecuted, pending]),
    );

    expect(settled.parts).toEqual([
      done,
      {
        ...approvedUnexecuted,
        state: "output-denied",
        approval: { id: "approval-1", approved: false, reason: UNEXECUTED_REASON },
      },
      {
        ...pending,
        state: "output-denied",
        approval: { id: "approval-2", approved: false, reason: SUPERSEDED_REASON },
      },
    ]);
    expect(unexecutedApprovals(settled)).toEqual([]);
    expect(pendingApprovals(settled)).toEqual([]);
  });
});
