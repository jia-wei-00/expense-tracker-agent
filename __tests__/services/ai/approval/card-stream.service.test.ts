import { chunksOf, streamOf } from "../../../helpers/stream";
import { withApprovalCards } from "@/services/ai/approval/card-stream.service";
import { readReply } from "@/services/ai/chat/run.service";
import type { TChatMessage } from "@/types/ai";
import type { TApprovalCard, TPendingCall } from "@/types/approval-card";
import type { UIMessageChunk } from "ai";
import { describe, expect, it, vi } from "vitest";

const input = { category: null, amount: 500 };

const cardOf = (toolCallId: string): TApprovalCard => ({
  toolCallId,
  title: "Set budget",
  destructive: false,
  rows: [{ kind: "money", label: "Amount", value: 500 }],
  items: [],
});

/** A step that asks to approve `setBudget` call `toolCallId`. */
const approvalStep = (toolCallId: string): UIMessageChunk[] => [
  { type: "start-step" },
  {
    type: "tool-input-available",
    toolCallId,
    toolName: "setBudget",
    input,
  },
  {
    type: "tool-approval-request",
    approvalId: `approval-${toolCallId}`,
    toolCallId,
  },
  { type: "finish-step" },
];

const chunks: UIMessageChunk[] = [
  { type: "start", messageId: "msg-a" },
  ...approvalStep("c1"),
  { type: "finish" },
];

const buildCards = (calls: TPendingCall[]) =>
  Promise.resolve(calls.map(({ toolCallId }) => cardOf(toolCallId)));

describe("withApprovalCards", () => {
  it("emits a card after the approval request, before finish-step", async () => {
    const build = vi.fn(buildCards);

    const output = await chunksOf(withApprovalCards(streamOf(chunks), build));

    expect(build).toHaveBeenCalledWith([
      { toolCallId: "c1", toolName: "setBudget", input },
    ]);
    const finishStep = output.findIndex(
      (chunk) => chunk.type === "finish-step",
    );
    expect(output[finishStep - 1]).toEqual({
      type: "data-approval-card",
      id: "c1",
      data: cardOf("c1"),
    });
    expect(
      output.filter((chunk) => chunk.type !== "data-approval-card"),
    ).toEqual(chunks);
  });

  it("emits the cards at the end when the stream has no finish-step", async () => {
    const unfinished = chunks.filter((chunk) => chunk.type !== "finish-step");

    const output = await chunksOf(
      withApprovalCards(streamOf(unfinished), buildCards),
    );

    expect(output.at(-1)).toEqual({
      type: "data-approval-card",
      id: "c1",
      data: cardOf("c1"),
    });
  });

  it("stored reply holds the card part", async () => {
    const { reply } = await readReply({
      stream: withApprovalCards(streamOf(chunks), buildCards),
    });

    expect(reply?.parts).toContainEqual({
      type: "data-approval-card",
      id: "c1",
      data: cardOf("c1"),
    });
  });
});

describe("withApprovalCards when the build fails", () => {
  it("build failure passes the stream through unchanged", async () => {
    const output = await chunksOf(
      withApprovalCards(streamOf(chunks), () =>
        Promise.reject(new Error("db down")),
      ),
    );

    expect(output).toEqual(chunks);
  });

  it("a build that throws at once passes the stream through", async () => {
    const output = await chunksOf(
      withApprovalCards(streamOf(chunks), () => {
        throw new Error("bad wiring");
      }),
    );

    expect(output).toEqual(chunks);
  });

  it("slow build times out", async () => {
    const output = await chunksOf(
      withApprovalCards(
        streamOf(chunks),
        () => new Promise<TApprovalCard[]>(() => undefined),
        50,
      ),
    );

    expect(output).toEqual(chunks);
  });

  it("a card that fails its schema is not sent", async () => {
    const output = await chunksOf(
      withApprovalCards(streamOf(chunks), () =>
        Promise.resolve([
          {
            ...cardOf("c1"),
            rows: [{ kind: "money", label: "Amount", value: Number.NaN }],
          },
        ]),
      ),
    );

    expect(output).toEqual(chunks);
  });
});

describe("withApprovalCards on a continuation", () => {
  it("continuation keeps earlier cards and adds the new one", async () => {
    const base: TChatMessage = {
      id: "msg-a",
      role: "assistant",
      parts: [
        { type: "step-start" },
        {
          type: "tool-setBudget",
          toolCallId: "c1",
          state: "approval-responded",
          input,
          approval: { id: "approval-c1", approved: true },
        },
        { type: "data-approval-card", id: "c1", data: cardOf("c1") },
      ],
    };
    const continuation: UIMessageChunk[] = [
      { type: "start", messageId: "msg-a" },
      ...approvalStep("c2"),
      { type: "finish" },
    ];

    const { reply } = await readReply({
      message: base,
      stream: withApprovalCards(streamOf(continuation), buildCards),
    });

    const cards = reply?.parts.filter(
      (part) => part.type === "data-approval-card",
    );
    expect(cards?.map((part) => part.id)).toEqual(["c1", "c2"]);
  });
});
