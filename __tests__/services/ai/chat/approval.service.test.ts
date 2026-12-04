import { RUN_LEASE_MS } from "@/constants/ai";
import {
  approvalDropsOf,
  openToolCalls,
  pendingApprovals,
  toolCallsRunning,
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

describe("openToolCalls", () => {
  it("lists every tool call without a result", () => {
    const running: TChatMessagePart = {
      type: "tool-listExpenses",
      toolCallId: "call-running",
      state: "input-available",
      input: { limit: 5 },
    };
    expect(
      openToolCalls(assistantWith([done, running, approvedUnexecuted, pending])),
    ).toEqual([running, approvedUnexecuted, pending]);
    expect(openToolCalls(undefined)).toEqual([]);
  });
});

describe("toolCallsRunning", () => {
  const now = new Date("2026-12-03T10:00:00.000Z");
  const leased = (ms: number): TChatMessage => ({
    ...assistantWith([approvedUnexecuted]),
    metadata: { runStartedAt: new Date(now.getTime() - ms).toISOString() },
  });

  it("approved calls under a held lease are running", () => {
    expect(toolCallsRunning(leased(30 * 1000), now)).toBe(true);
  });

  it("a call stored mid-run under a held lease is running", () => {
    const midRun: TChatMessage = {
      ...assistantWith([
        {
          type: "tool-listExpenses",
          toolCallId: "call-running",
          state: "input-available",
          input: { limit: 5 },
        },
      ]),
      metadata: leased(30 * 1000).metadata,
    };
    expect(toolCallsRunning(midRun, now)).toBe(true);
  });

  it("pending approvals under a held lease are not running", () => {
    const waiting = { ...assistantWith([pending]), metadata: leased(0).metadata };
    expect(toolCallsRunning(waiting, now)).toBe(false);
  });

  it("an expired lease, no approved calls or no message are not running", () => {
    expect(toolCallsRunning(leased(RUN_LEASE_MS), now)).toBe(false);
    expect(toolCallsRunning(assistantWith([approvedUnexecuted]), now)).toBe(false);
    expect(
      toolCallsRunning(
        { ...assistantWith([done]), metadata: leased(0).metadata },
        now,
      ),
    ).toBe(false);
    expect(toolCallsRunning(undefined, now)).toBe(false);
  });
});

describe("approvalDropsOf", () => {
  it("approvalDropsOf reads stored drops", () => {
    const drops = approvalDropsOf({
      ...assistantWith([approvedUnexecuted]),
      metadata: { approvalDrops: { "call-approved": [0, 2] } },
    });
    expect(drops).toEqual(new Map([["call-approved", [0, 2]]]));
  });

  it("returns an empty map for old messages", () => {
    expect(approvalDropsOf(assistantWith([approvedUnexecuted])).size).toBe(0);
    expect(approvalDropsOf(undefined).size).toBe(0);
  });
});
