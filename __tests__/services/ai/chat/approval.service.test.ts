import {
  RUN_LEASE_MS,
  SUPERSEDED_REASON,
  UNEXECUTED_REASON,
} from "@/constants/ai";
import {
  approvalsRunning,
  pendingApprovals,
  supersededMessage,
  supersedeUpdate,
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

describe("approvalsRunning", () => {
  const now = new Date("2026-12-03T10:00:00.000Z");
  const leased = (ms: number): TChatMessage => ({
    ...assistantWith([approvedUnexecuted]),
    metadata: { runStartedAt: new Date(now.getTime() - ms).toISOString() },
  });

  it("approved calls under a held lease are running", () => {
    expect(approvalsRunning(leased(30 * 1000), now)).toBe(true);
  });

  it("an expired lease, no approved calls or no message are not running", () => {
    expect(approvalsRunning(leased(RUN_LEASE_MS), now)).toBe(false);
    expect(approvalsRunning(assistantWith([approvedUnexecuted]), now)).toBe(false);
    expect(
      approvalsRunning(
        { ...assistantWith([done]), metadata: leased(0).metadata },
        now,
      ),
    ).toBe(false);
    expect(approvalsRunning(undefined, now)).toBe(false);
  });
});
