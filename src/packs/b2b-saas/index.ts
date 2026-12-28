import type { Pack } from "../types";

export const b2bSaas: Pack = {
  id: "b2b-saas",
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
  // Wide on purpose: a false match costs a teammate a minute, a missed one costs more.
  escalationPatterns: [
    // Our automatic replies tell customers to answer with this one word.
    { reason: "human_requested", pattern: /^\W*(a )?(real )?(human|person|agent)( please)?\W*$/im },
    { reason: "human_requested", pattern: /\b(talk|speak|chat|connect|transfer|escalate|put)\b[^.?!\n]{0,30}\b(humans?|person|people|someone|somebody|representative|rep|manager|supervisor|agent)\b/i },
    { reason: "human_requested", pattern: /\b(get|give|need|want|like|reach|have)\b[^.?!\n]{0,20}\b(human|representative|supervisor)\b/i },
    { reason: "human_requested", pattern: /\b(real|actual|live) (human|person|agent)\b/i },
    { reason: "human_requested", pattern: /\b(not|stop|no more|don't want|instead of)\b[^.?!\n]{0,30}\b(bots?|robots?|chatbots?|automated)\b/i },
    { reason: "human_requested", pattern: /\b((phone|call|ring) me|(on|have) a call with|call with (you|one of|someone))\b/i },
    { reason: "security", pattern: /\b(signed|logged) in\b[^.?!\n]{0,60}\b(never|unknown|strange|suspicious|wasn't me|not me)\b/i },
    { reason: "security", pattern: /\b(keys?|passwords?|tokens?|credentials)\b[^.?!\n]{0,40}\b(public(ly)?|exposed)\b/i },
    { reason: "security", pattern: /\b(hacked|breach(ed)?|compromised|vulnerabilit(y|ies)|unauthori[sz]ed|data leak|leaked|phishing|stolen|security (incident|issue|hole|flaw|bug)|(other|another|different) (customer|company)'?s? (data|account|records))\b/i },
    { reason: "legal", pattern: /\b(lawyers?|attorneys?|solicitors?|lawsuit|legal (action|team|notice)|(to|will|and) sue|suing|subpoena|gdpr|ccpa|data protection (authority|officer))\b/i },
    { reason: "outage", pattern: /\b(outage|(is|are|been|completely|totally) down|(nobody|no one|none of us) can|everyone (is|gets)|(whole|entire) (team|company|office)|all (of )?(our |the |\d+ )(of our )?(users|staff|customers|employees))\b/i },
    { reason: "threat_of_harm", pattern: /\b((kill|hurt|harm|shoot|stab) (myself|yourself|himself|herself|themsel(f|ves)|you|him|her|them|someone|somebody|people)|suicid(e|al)|(end|take) (my|his|her|their) (own )?life|self[- ]harm)\b/i },
  ],
  requiredFields: {
    bug: ["steps to reproduce", "expected and actual result", "error message"],
    login_access: ["email address used to sign in", "error message"],
    billing: ["invoice number or date"],
  },
  tools: ["search_knowledge", "get_account", "find_similar_tickets"],
  actions: ["link_issue", "create_issue"],
};
