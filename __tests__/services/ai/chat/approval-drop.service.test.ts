import { HTTP_STATUS } from "@/constants/error";
import { applyApprovals } from "@/services/ai/chat/approval.service";
import type { TApproval, TChatMessage, TChatMessagePart } from "@/types/ai";
import { describe, expect, it } from "vitest";
import { createFakeAdmin } from "../../../helpers/fake-admin";

const sessionId = "session-1";
const savedAt = new Date().toISOString();

const expense = (name: string) => ({
  name,
  amount: 5,
  category: 3,
  is_expense: true,
  spend_date: "2026-12-04T09:00:00",
});

const addCall: TChatMessagePart = {
  type: "tool-addExpense",
  toolCallId: "call-add",
  state: "approval-requested",
  input: { expenses: [expense("coffee"), expense("lunch"), expense("taxi")] },
  approval: { id: "approval-add" },
};

const deleteCall: TChatMessagePart = {
  type: "tool-deleteExpense",
  toolCallId: "call-delete",
  state: "approval-requested",
  input: { ids: [7, 8] },
  approval: { id: "approval-delete" },
};

const updateCall: TChatMessagePart = {
  type: "tool-updateExpense",
  toolCallId: "call-update",
  state: "approval-requested",
  input: { id: 7, amount: 9 },
  approval: { id: "approval-update" },
};

/** A history whose last message waits for approval of `parts`. */
const waiting = (
  parts: TChatMessagePart[],
  metadata: TChatMessage["metadata"] = { savedAt },
): TChatMessage[] => [
  { id: "u-1", role: "user", parts: [{ type: "text", text: "hi" }] },
  { id: "msg-a", role: "assistant", parts, metadata },
];

/** Answers `parts` with `approvals` against a fake admin client. */
const answer = (parts: TChatMessagePart[], approvals: TApproval[]) => {
  const { admin, updates } = createFakeAdmin();
  const result = applyApprovals(admin, sessionId, waiting(parts), approvals);
  return { result, updates };
};

/** Expects `approvals` to be refused with a 422 before anything is written. */
const refused = async (parts: TChatMessagePart[], approvals: TApproval[]) => {
  const { result, updates } = answer(parts, approvals);
  await expect(result).rejects.toMatchObject({
    status: HTTP_STATUS.UNPROCESSABLE_ENTITY,
  });
  expect(updates).toEqual([]);
};

describe("applyApprovals stores drops", () => {
  it("drop is stored with the approval in one update", async () => {
    const { result, updates } = answer(
      [addCall, deleteCall],
      [
        { callId: "call-add", approve: true, drop: [2, 0] },
        { callId: "call-delete", approve: true, drop: [1] },
      ],
    );
    const stored = (await result).at(-1);

    const approvalDrops = { "call-add": [0, 2], "call-delete": [1] };
    expect(updates).toHaveLength(1);
    expect(updates[0]?.values).toMatchObject({
      data: { metadata: { savedAt, approvalDrops } },
    });
    expect(updates[0]?.contains).toEqual([
      [
        "data",
        {
          parts: [
            { toolCallId: "call-add", state: "approval-requested" },
            { toolCallId: "call-delete", state: "approval-requested" },
          ],
        },
      ],
    ]);
    expect(stored?.metadata).toMatchObject({ savedAt, approvalDrops });
    expect(stored?.metadata?.runStartedAt).toEqual(expect.any(String));
  });

  it("drop keeps the drops of earlier approvals on the message", async () => {
    const { admin } = createFakeAdmin();
    const messages = await applyApprovals(
      admin,
      sessionId,
      waiting([addCall], { savedAt, approvalDrops: { "call-old": [3] } }),
      [{ callId: "call-add", approve: true, drop: [1] }],
    );
    expect(messages.at(-1)?.metadata?.approvalDrops).toEqual({
      "call-old": [3],
      "call-add": [1],
    });
  });

});

describe("applyApprovals without drops", () => {
  it("approval without drop stores no approvalDrops", async () => {
    const { result, updates } = answer(
      [addCall, updateCall],
      [
        { callId: "call-add", approve: true, drop: [] },
        { callId: "call-update", approve: false },
      ],
    );
    const stored = (await result).at(-1);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.values).not.toHaveProperty("data.metadata.approvalDrops");
    expect(Object.keys(stored?.metadata ?? {}).sort()).toEqual([
      "runStartedAt",
      "savedAt",
    ]);
  });
});

describe("applyApprovals refuses drops", () => {
  it("drop on a non-list tool is 422", async () => {
    await refused([updateCall], [{ callId: "call-update", approve: true, drop: [0] }]);
  });

  it("drop index out of range is 422", async () => {
    await refused([deleteCall], [{ callId: "call-delete", approve: true, drop: [2] }]);
    await refused([addCall], [{ callId: "call-add", approve: true, drop: [3] }]);
  });

  it("duplicate drop indexes are 422", async () => {
    await refused([addCall], [{ callId: "call-add", approve: true, drop: [1, 1] }]);
  });

  it("drop covering every index is 422", async () => {
    await refused([addCall], [{ callId: "call-add", approve: true, drop: [2, 0, 1] }]);
  });

  it("drop with approve false is 422", async () => {
    await refused([addCall], [{ callId: "call-add", approve: false, drop: [0] }]);
  });

  it("drop checks come after the pending-call checks", async () => {
    const { result } = answer(
      [addCall],
      [{ callId: "call-unknown", approve: true, drop: [9] }],
    );
    await expect(result).rejects.toMatchObject({ status: HTTP_STATUS.CONFLICT });
  });
});
