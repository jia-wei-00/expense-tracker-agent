import { streamOf } from "../../../helpers/stream";
import {
  continuedMessage,
  readReply,
  saveOnceRun,
} from "@/services/ai/chat/run.service";
import type { TChatMessage, TChatMessagePart } from "@/types/ai";
import { describe, expect, it } from "vitest";

const approved: TChatMessagePart = {
  type: "tool-deleteExpense",
  toolCallId: "call-1",
  state: "approval-responded",
  input: { ids: [7] },
  approval: { id: "approval-1", approved: true },
};

const ran: TChatMessagePart = {
  type: "tool-deleteExpense",
  toolCallId: "call-1",
  state: "output-available",
  input: { ids: [7] },
  output: { ok: true, data: [{ id: 7 }] },
  approval: { id: "approval-1", approved: true },
};

const assistantWith = (parts: TChatMessagePart[]): TChatMessage => ({
  id: "msg-a",
  role: "assistant",
  parts,
});

/** A save handler that records every message it is given. */
function recorder() {
  const saved: TChatMessage[] = [];
  const save = (message: TChatMessage) => {
    saved.push(message);
    return Promise.resolve();
  };
  return { saved, save };
}

describe("saveOnceRun", () => {
  it("saveOnceRun saves once when every approved call has run", async () => {
    const { saved, save } = recorder();
    const onSnapshot = saveOnceRun(assistantWith([approved]), save);

    await onSnapshot(assistantWith([ran]));
    await onSnapshot(assistantWith([ran, { type: "text", text: "Deleted." }]));

    expect(saved).toEqual([assistantWith([ran])]);
  });

  it("saveOnceRun never saves without approved calls", async () => {
    const { saved, save } = recorder();
    const onSnapshot = saveOnceRun(
      { id: "u-1", role: "user", parts: [{ type: "text", text: "hi" }] },
      save,
    );

    await onSnapshot(assistantWith([{ type: "text", text: "Hello." }]));

    expect(saved).toEqual([]);
  });

  it("saveOnceRun waits while a call has no output", async () => {
    const { saved, save } = recorder();
    const second: TChatMessagePart = { ...approved, toolCallId: "call-2" };
    const onSnapshot = saveOnceRun(assistantWith([approved, second]), save);

    await onSnapshot(assistantWith([ran, second]));
    expect(saved).toEqual([]);

    const bothRan = assistantWith([ran, { ...ran, toolCallId: "call-2" }]);
    await onSnapshot(bothRan);
    expect(saved).toEqual([bothRan]);
  });
});

describe("readReply", () => {
  it("readReply returns the last snapshot and failed on a stream error", async () => {
    const stream = streamOf([
      { type: "start", messageId: "msg-r" },
      { type: "start-step" },
      { type: "text-start", id: "t-1" },
      { type: "text-delta", id: "t-1", delta: "Half an ans" },
      { type: "text-end", id: "t-1" },
      { type: "error", errorText: "provider overloaded" },
    ]);
    const snapshots: TChatMessage[] = [];

    const { reply, failed } = await readReply({
      stream,
      onSnapshot: (snapshot) => {
        snapshots.push(snapshot);
        return Promise.resolve();
      },
    });

    expect(failed).toBe(true);
    expect(reply?.id).toBe("msg-r");
    expect(reply?.parts).toEqual([
      { type: "step-start" },
      expect.objectContaining({ type: "text", text: "Half an ans" }),
    ]);
    expect(snapshots.at(-1)).toEqual(reply);
  });

  it("readReply reports success when the stream ends cleanly", async () => {
    const { reply, failed } = await readReply({
      stream: streamOf([
        { type: "start", messageId: "msg-r" },
        { type: "text-start", id: "t-1" },
        { type: "text-delta", id: "t-1", delta: "Done." },
        { type: "text-end", id: "t-1" },
        { type: "finish" },
      ]),
    });

    expect(failed).toBe(false);
    expect(reply?.parts).toEqual([
      expect.objectContaining({ type: "text", text: "Done." }),
    ]);
  });
});

describe("readReply with a checkpoint", () => {
  it("a failing checkpoint save still yields the final reply", async () => {
    // The approved call has run; the checkpoint save fails, but reading must go
    // on so the final save still records the output (else a retry reruns it).
    const before = assistantWith([approved]);
    const onSnapshot = saveOnceRun(before, () =>
      Promise.reject(new Error("db down")),
    );

    const { reply, failed } = await readReply({
      message: before,
      onSnapshot,
      stream: streamOf([
        { type: "start", messageId: "msg-a" },
        {
          type: "tool-output-available",
          toolCallId: "call-1",
          output: { ok: true, data: [{ id: 7 }] },
        },
        { type: "text-start", id: "t-1" },
        { type: "text-delta", id: "t-1", delta: "Deleted." },
        { type: "text-end", id: "t-1" },
        { type: "finish" },
      ]),
    });

    expect(failed).toBe(false);
    expect(reply?.parts).toEqual([
      expect.objectContaining({ toolCallId: "call-1", state: "output-available" }),
      expect.objectContaining({ type: "text", text: "Deleted." }),
    ]);
  });
});

describe("approval drops across a continuation", () => {
  it("approvalDropsOf survives the continuation save", async () => {
    const before: TChatMessage = {
      ...assistantWith([approved]),
      metadata: { approvalDrops: { "call-1": [1] } },
    };
    const { saved, save } = recorder();

    const { reply } = await readReply({
      message: before,
      onSnapshot: saveOnceRun(before, save),
      stream: streamOf([
        { type: "start", messageId: "msg-a" },
        {
          type: "tool-output-available",
          toolCallId: "call-1",
          output: { ok: true, data: [{ id: 7 }] },
        },
        { type: "finish", messageMetadata: { usage: { totalTokens: 3 } } },
      ]),
    });

    expect(saved[0]?.metadata?.approvalDrops).toEqual({ "call-1": [1] });
    expect(reply?.metadata).toMatchObject({
      approvalDrops: { "call-1": [1] },
      usage: { totalTokens: 3 },
    });
  });
});

describe("continuedMessage", () => {
  it("is the last message when it is an assistant message", () => {
    const user: TChatMessage = { id: "u-1", role: "user", parts: [] };
    const assistant = assistantWith([approved]);

    expect(continuedMessage([user, assistant])).toBe(assistant);
    expect(continuedMessage([assistant, user])).toBeUndefined();
    expect(continuedMessage([])).toBeUndefined();
  });
});
