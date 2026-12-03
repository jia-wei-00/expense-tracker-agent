import { AGENT_MAX_STEPS, GATED_WRITE_TOOLS } from "@/constants/ai";
import { chatInstructions } from "@/services/ai/prompts/chat.prompt";
import { budgetTools } from "@/services/ai/tools/budget.tools";
import { expenseTools } from "@/services/ai/tools/expense.tools";
import { recurringTools } from "@/services/ai/tools/recurring.tools";
import type { TContext } from "@/types/common";
import { offeredToolNames } from "@/utils/client-features";
import { getModel } from "@/utils/model";
import * as ai from "ai";
import { isStepCount } from "ai";
import { wrapAISDK } from "braintrust";

const { ToolLoopAgent } = wrapAISDK(ai);

/**
 * The chat agent. It answers expense/income questions and proposes changes
 * with the expense tools directly; write tools stop the run for approval.
 *
 * It always holds the full tool map (stored history from another device may
 * contain any tool part and is validated against it); `activeTools` limits
 * what the model is offered, so old clients never get the gated write tools.
 */
export const chatAgent = (
  c: TContext,
  { features }: { features: ReadonlySet<string> },
) => {
  const tools = {
    ...expenseTools(c),
    ...recurringTools(c),
    ...budgetTools(c),
  };
  GATED_WRITE_TOOLS satisfies readonly (keyof typeof tools)[];
  const agent = new ToolLoopAgent({
    model: getModel({ c }),
    instructions: chatInstructions(),
    tools,
    activeTools: offeredToolNames(Object.keys(tools), features).filter(
      (name): name is keyof typeof tools => name in tools,
    ),
    stopWhen: isStepCount(AGENT_MAX_STEPS),
  });
  return agent;
};
