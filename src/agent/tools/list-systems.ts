import { z } from "zod";
import { listSystems } from "../../core/directory";
import { withTenant } from "../../db/tenant";
import type { AgentTool } from ".";

export const listSystemsTool: AgentTool<Record<string, never>> = {
  name: "list_systems",
  description: "Lists the systems employees can ask access to, and the access levels of each. Takes no arguments.",
  input: z.strictObject({}),
  async run({ orgId }) {
    const text = JSON.stringify((await withTenant(orgId, (tx) => listSystems(tx, orgId))).map((s) => ({ system: s.name, accessLevels: s.accessLevels })));
    return { content: text, sources: [{ id: "systems", kind: "account", label: "List of systems", text }] };
  },
};
