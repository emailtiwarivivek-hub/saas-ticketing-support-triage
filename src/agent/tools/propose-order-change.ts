import { z } from "zod";
import { ConnectionLostError, ServiceRejectedError, ServiceUnavailableError } from "../../connectors/errors";
import { getStore } from "../../connectors/store";
import { PolicyError, propose } from "../../core/actions";
import { confirmedOrder, noteOrderProblem, readOrderName, resolveOrder } from "../../core/shopper";
import { withTenant } from "../../db/tenant";
import { ItemsError, prepareRefund, prepareReturn } from "../../packs/ecommerce/actions";
import type { AgentTool, ToolResult, ToolScope } from ".";

// No field for an amount: it always comes from the store.
const input = z.strictObject({
  orderNumber: z.string(),
  items: z.array(z.strictObject({ item: z.string().describe("The item's number from get_order"), quantity: z.number().int().min(1).max(1000) })).min(1).max(50),
  reason: z.string().describe("What the shopper says is the reason, in one sentence for the teammate"),
});
type Input = z.infer<typeof input>;

async function run({ orgId, ticketId, contactId }: ToolScope, i: Input, action: "propose_refund" | "propose_return"): Promise<ToolResult> {
  const no = (why: string) => ({ content: `Not suggested. ${why} Tell the shopper that the team will look at it, and promise nothing.`, sources: [] });
  const store = await getStore(orgId), orderName = readOrderName(i.orderNumber);
  if (!store || !orderName) return no("The order could not be found.");
  try {
    const found = await resolveOrder({ orgId, ticketId, contactId }, { orderName }, store);
    if (found.status !== "verified") return no("The shopper must first confirm that the order is theirs.");
    const { order } = found, lines = i.items.map((x) => ({ lineItemId: `gid://shopify/LineItem/${x.item.replace(/\D/g, "")}`, quantity: x.quantity }));
    const params = action === "propose_refund" ? await prepareRefund(orgId, order, lines, store) : await prepareReturn(orgId, order, lines);
    const problem = await withTenant(orgId, (tx) => propose(tx, orgId, ticketId, action, params, i.reason.slice(0, 500))).then(() => null, (e) => { if (e instanceof PolicyError) return e.message; throw e; });
    await withTenant(orgId, async (tx) => {
      const row = await confirmedOrder(tx, orgId, ticketId, order.id);
      if (row) await noteOrderProblem(tx, orgId, row.id, problem && `The AI did not suggest a ${action === "propose_refund" ? "refund" : "return"}: ${problem}`);
    });
    return problem ? no("The shop's rules do not allow it now.") : { content: "Suggested. A teammate will decide. Tell the shopper that the team will check it, without an amount.", sources: [] };
  } catch (e) {
    if (e instanceof ItemsError) return no(e.message);
    if (e instanceof ServiceRejectedError || e instanceof ServiceUnavailableError || e instanceof ConnectionLostError) return no("The store did not answer.");
    throw e;
  }
}

export const proposeRefundTool: AgentTool<Input> = {
  name: "propose_refund", input, run: (scope, i) => run(scope, i, "propose_refund"),
  description: "Suggests a refund for items of a confirmed order. The store calculates the amount and a teammate decides, so never name an amount or say that it was approved. Use it at most once.",
};
export const proposeReturnTool: AgentTool<Input> = {
  name: "propose_return", input, run: (scope, i) => run(scope, i, "propose_return"),
  description: "Suggests that items of a confirmed order may be sent back. A teammate decides, so never say that it was approved. Use it at most once.",
};
