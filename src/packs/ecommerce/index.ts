import { COMMON_ESCALATIONS, COMMON_PATTERNS } from "../common";
import type { Pack } from "../types";

export const ecommerce: Pack = {
  id: "ecommerce",
  label: "Online shop",
  audience: "an online shop. The customers are shoppers",
  ticketTypes: [
    { key: "order_status", label: "Order status", description: "Asks where an order is, when it arrives, or whether it was sent", canAutoSend: true, order: "look" },
    { key: "product_question", label: "Product question", description: "Asks about a product: size, material, use, compatibility or stock", canAutoSend: true },
    { key: "policy_question", label: "Policy question", description: "Asks in general about shipping, returns, payment or guarantees, without a particular order", canAutoSend: true },
    { key: "return", label: "Return", description: "Wants to send back an item that arrived as ordered", canAutoSend: false, order: "change" },
    { key: "refund", label: "Refund", description: "Wants money back, or asks about a refund for an order", canAutoSend: false, order: "change" },
    { key: "damaged_or_missing", label: "Damaged or missing", description: "An item arrived broken, wrong or not at all although the parcel came", canAutoSend: false, order: "change" },
    { key: "cancel_order", label: "Cancel order", description: "Wants to cancel an order", canAutoSend: false, order: "change" },
    { key: "change_address", label: "Change address", description: "Wants an order sent to another address", canAutoSend: false, order: "change" },
    { key: "payment_dispute", label: "Payment dispute", description: "Opened or threatens a chargeback or bank dispute, or does not recognise a charge", canAutoSend: false, escalate: "payment_dispute" },
    { key: "product_safety", label: "Product safety", description: "Someone was hurt, had an allergic reaction, or a product is dangerous", canAutoSend: false, escalate: "product_safety" },
    { key: "other", label: "Other", description: "None of the other types fits", canAutoSend: false },
  ],
  escalationPatterns: [
    ...COMMON_PATTERNS,
    { reason: "payment_dispute", pattern: /\b(charge-?\s?backs?|paypal (case|claim|dispute)|(open(ed|ing)?|fil(e|ed|ing)|start(ed|ing)?|rais(e|ed|ing)) (a |an )?((bank|payment|paypal|card) )?(dispute|claim)|disput(e|ed|ing) (the|this|my|a) (charge|payment|transaction|order))\b/i },
    { reason: "payment_dispute", pattern: /\b(my|the) (bank|credit card company|card issuer|card company)\b[^.?!\n]{0,40}\b(reverse|dispute|cancel|money back|claim|refund)\b/i },
    { reason: "payment_dispute", pattern: /\b(unauthori[sz]ed|unknown|fraudulent) (charge|payment|transaction)s?\b|\b(don't|do not|didn't|did not) (recogni[sz]e|make|authori[sz]e) (this|the|that|a) (charge|payment|transaction|order)\b/i },
    { reason: "product_safety", pattern: /\b(allerg(y|ic|ies)|anaphyla\w+|rash|hives|poison(ed|ing|ous)?|toxic|choked|choking|((got|was|were) burn(ed|t)|burn(ed|t) (my|his|her|their|our|me|myself)|injur(ed|y|ies)|hospital|emergency room|stitches|bleeding|electrocuted))\b/i },
    { reason: "product_safety", pattern: /\b(caught fire|on fire|explod(ed|es|ing)|electric(al)? shock|overheat(ed|s|ing)|(started|began) (to smoke|smoking|to burn|burning)|smoke (came|coming)|(cut|hurt) (my|his|her|their|our|me)\b|(made|makes) (me|him|her|us|my \w+) (sick|ill)|unsafe|dangerous|hazard)\b/i },
  ],
  escalations: {
    payment_dispute: "a chargeback, a bank dispute, or a charge they do not recognise",
    product_safety: "an injury, an allergic reaction, or a product that could hurt someone",
    ...COMMON_ESCALATIONS,
  },
  draftRules: [
    "Say how things stand with an order only from get_order, with its time, and cite it. If a parcel is late, say so plainly. Never give or guess a delivery date that get_order does not give.",
    "If get_order shows that a parcel was shipped and they want another address or to cancel, explain that it is too late, and what they can do instead if an article says so.",
    "Refunds, returns, cancellations and address changes are done by a person. Never say that one was done, agreed or approved, and never write an amount to be refunded, not even one the shopper names.",
    "For a refund use propose_refund, and to send something back use propose_return, once you know which items it is about. If you cannot tell which items, ask.",
    "Never repeat a delivery address, phone number or payment detail, even if the shopper wrote it.",
  ],
  requiredFields: {
    order_status: [], return: ["order number", "which items", "reason"], refund: ["order number", "which items", "reason"],
    damaged_or_missing: ["order number", "which items", "what is wrong"], change_address: ["order number", "new address"], cancel_order: ["order number"],
  },
  // Not find_similar_tickets: other shoppers' answers are about their orders.
  tools: ["search_knowledge", "get_order"],
  actions: ["propose_refund", "propose_return"],
  spikes: ["order_status", "damaged_or_missing"],
};
