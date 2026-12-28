import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { PolicyError, propose } from "../../core/actions";
import { hasIssueOrProposal } from "../../core/issues";
import { contacts } from "../../db/schema";
import { withTenant } from "../../db/tenant";
import { createIssueParams } from "../../packs/b2b-saas/actions";
import type { AgentTool } from ".";
import { redact } from "./find-similar";

const input = z.strictObject({
  action: z.enum(["create_issue"]), params: createIssueParams, reason: z.string().describe("Why, in one sentence for the teammate"),
});

export const proposeAction: AgentTool<z.infer<typeof input>> = {
  name: "propose_action",
  description: "Proposes a new engineering issue for a defect the customer describes. Nothing happens until a teammate approves it, so never tell the customer that it has been reported. Use only what the customer said, leave out names and contact details, and use it at most once.",
  input,
  async run({ orgId, ticketId, contactId, candidates = [] }, { action, params, reason }) {
    try {
      await withTenant(orgId, async (tx) => {
        const [c] = await tx.select({ name: contacts.name, email: contacts.email }).from(contacts)
          .where(and(eq(contacts.orgId, orgId), eq(contacts.id, contactId)));
        const clean = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, redact(v, [c.name, c.email.split("@")[0]])]));
        if (await hasIssueOrProposal(tx, orgId, ticketId)) throw new PolicyError("An issue is already proposed for this ticket.");
        await propose(tx, orgId, ticketId, action, clean, reason, candidates);
      });
      return { content: "Proposed. A teammate will decide.", sources: [] };
    } catch (e) {
      if (e instanceof PolicyError) return { content: `Not proposed. ${e.message}`, sources: [] };
      throw e;
    }
  },
};
