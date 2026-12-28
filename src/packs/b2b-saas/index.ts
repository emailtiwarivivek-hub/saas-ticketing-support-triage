import { COMMON_ESCALATIONS, COMMON_PATTERNS } from "../common";
import type { Pack } from "../types";

export const b2bSaas: Pack = {
  id: "b2b-saas",
  label: "Software company",
  audience: "a software company",
  ticketTypes: [
    { key: "how_to", label: "How-to", description: "Asks how to do something the product supports", canAutoSend: true },
    { key: "bug", label: "Bug", description: "Something does not work as documented, for this customer", canAutoSend: false },
    { key: "login_access", label: "Login or access", description: "Cannot sign in, or lacks access or permissions", canAutoSend: false },
    { key: "billing", label: "Billing", description: "Invoices, charges, refunds, plans or cancellation", canAutoSend: false },
    { key: "feature_request", label: "Feature request", description: "Asks for something the product does not do", canAutoSend: true },
    { key: "outage", label: "Outage", description: "The product is unusable for many people at once", canAutoSend: false },
    { key: "security", label: "Security", description: "A vulnerability, leak, stolen account or suspicious access", canAutoSend: false },
    { key: "other", label: "Other", description: "None of the other types fits", canAutoSend: false },
  ],
  escalationPatterns: [
    ...COMMON_PATTERNS,
    { reason: "security", pattern: /\b(signed|logged) in\b[^.?!\n]{0,60}\b(never|unknown|strange|suspicious|wasn't me|not me)\b/i },
    { reason: "security", pattern: /\b(keys?|passwords?|tokens?|credentials)\b[^.?!\n]{0,40}\b(public(ly)?|exposed)\b/i },
    { reason: "security", pattern: /\b(hacked|breach(ed)?|compromised|vulnerabilit(y|ies)|unauthori[sz]ed|data leak|leaked|phishing|stolen|security (incident|issue|hole|flaw|bug)|(other|another|different) (customer|company)'?s? (data|account|records))\b/i },
    { reason: "outage", pattern: /\b(outage|(is|are|been|completely|totally) down|(nobody|no one|none of us) can|everyone (is|gets)|(whole|entire) (team|company|office)|all (of )?(our |the |\d+ )(of our )?(users|staff|customers|employees))\b/i },
  ],
  escalations: {
    security: "vulnerability, leak, stolen account or suspicious access",
    outage: "many people cannot use the product",
    ...COMMON_ESCALATIONS,
  },
  draftRules: [],
  requiredFields: {
    bug: ["steps to reproduce", "expected and actual result", "error message"],
    login_access: ["email address used to sign in", "error message"],
    billing: ["invoice number or date"],
  },
  tools: ["search_knowledge", "get_account", "find_similar_tickets"],
  actions: ["link_issue", "create_issue"],
};
