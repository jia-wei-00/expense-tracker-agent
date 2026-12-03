import {
  INTERRUPTED_REASON,
  REJECTED_REASON,
  SUPERSEDED_REASON,
  UNEXECUTED_REASON,
} from "@/constants/ai";
import {
  openToolCalls,
  pendingApprovals,
  unexecutedApprovals,
} from "@/services/ai/chat/approval.service";
import {
  supersededMessage,
  supersedeUpdate,
} from "@/services/ai/chat/supersede.service";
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

/** `part` as a new message stores it: denied with `id` and `reason`. */
const denied = (part: TChatMessagePart, id: string, reason: string) => ({
  ...part,
  state: "output-denied",
  approval: { id, approved: false, reason },
});

// A stored errored reply can hold calls in any state the stream reached.
const streaming: TChatMessagePart = {
  type: "tool-listExpenses",
  toolCallId: "call-streaming",
  state: "input-streaming",
  input: { limit: 5 },
};

const running: TChatMessagePart = {
  type: "tool-listExpenses",
  toolCallId: "call-running",
  state: "input-available",
  input: { limit: 5 },
};

const rejectedUnsettled: TChatMessagePart = {
  type: "tool-deleteExpense",
  toolCallId: "call-rejected",
  state: "approval-responded",
  input: { ids: [10] },
  approval: { id: "approval-4", approved: false },
};

describe("supersededMessage", () => {
  it("new message settles approved calls that never ran as denied", () => {
    const settled = supersededMessage(
      assistantWith([done, approvedUnexecuted, pending]),
    );

    expect(settled.parts).toEqual([
      done,
      denied(approvedUnexecuted, "approval-1", UNEXECUTED_REASON),
      denied(pending, "approval-2", SUPERSEDED_REASON),
    ]);
    expect(unexecutedApprovals(settled)).toEqual([]);
    expect(pendingApprovals(settled)).toEqual([]);
  });
});

describe("supersededMessage on an errored reply", () => {
  it("new message leaves no tool call without a result", () => {
    const settled = supersededMessage(
      assistantWith([
        done,
        streaming,
        running,
        rejectedUnsettled,
        approvedUnexecuted,
        pending,
      ]),
    );

    // The streaming call never reached the model (its input is partial, so a
    // denial of it would fail validation on load): it is dropped.
    expect(settled.parts).toEqual([
      done,
      denied(running, "interrupted-call-running", INTERRUPTED_REASON),
      denied(rejectedUnsettled, "approval-4", REJECTED_REASON),
      denied(approvedUnexecuted, "approval-1", UNEXECUTED_REASON),
      denied(pending, "approval-2", SUPERSEDED_REASON),
    ]);
    expect(openToolCalls(settled)).toEqual([]);
  });
});

describe("supersedeUpdate", () => {
  const now = new Date("2026-12-03T10:00:00.000Z");
  const read = {
    ...assistantWith([approvedUnexecuted]),
    metadata: { runStartedAt: "2026-12-03T09:00:00.000Z", savedAt: "2026-12-03T09:00:01.000Z" },
  };

  it("settled approved calls keep the lease taken for them", () => {
    const written = supersedeUpdate(read, now);

    // A retry that read `read` matches the old lease; it no longer does.
    expect(written.metadata?.runStartedAt).toBe(now.toISOString());
    expect(unexecutedApprovals(written)).toEqual([]);
  });

  it("only pending calls take no lease", () => {
    const written = supersedeUpdate(assistantWith([pending]), now);
    expect(written.metadata?.runStartedAt).toBeUndefined();
  });
});
