import { sql } from "drizzle-orm";
import {
  type AnyPgColumn, boolean, customType, date, foreignKey, index, integer, jsonb, numeric, pgSchema, real, text, timestamp, unique, uuid,
} from "drizzle-orm/pg-core";
import type { ExternalIssue } from "../connectors/issue-tracker";
import type { Priority, Status } from "../core/types";
import type { Pack } from "../packs/types";

export const app = pgSchema("app");
export const control = pgSchema("control");

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });
const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });
const time = (name: string) => timestamp(name, { withTimezone: true });
const base = () => ({
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: text("org_id").notNull(),
  createdAt: time("created_at").notNull().defaultNow(),
});

export type Delivery = "none" | "queued" | "sending" | "sent" | "failed" | "unknown";

// Foreign keys between tenant tables include org_id, so a row can never point into another organisation.

/** A customer company. Contacts belong to it by the domain of their email address. */
export const accounts = app.table("accounts", {
  ...base(),
  name: text("name").notNull(),
  domain: text("domain").notNull(),
  tier: text("tier").$type<"standard" | "vip">().notNull().default("standard"),
}, (t) => [unique().on(t.orgId, t.id), unique().on(t.orgId, t.domain)]);

export const contacts = app.table("contacts", {
  ...base(),
  email: text("email").notNull(),
  name: text("name").notNull(),
  accountId: uuid("account_id"),
}, (t) => [
  unique().on(t.orgId, t.id), unique().on(t.orgId, t.email), index().on(t.orgId, t.accountId),
  foreignKey({ columns: [t.orgId, t.accountId], foreignColumns: [accounts.orgId, accounts.id] }),
]);

export const tickets = app.table("tickets", {
  ...base(),
  number: integer("number").notNull(),
  subject: text("subject").notNull(),
  status: text("status").$type<Status>().notNull(),
  priority: text("priority").$type<Priority>().notNull(),
  contactId: uuid("contact_id").notNull(),
  type: text("type"),
  /** Where it lives. Zendesk owns its tickets: we keep a copy, send no email, and run no timers. */
  source: text("source").$type<"native" | "zendesk">().notNull().default("native"),
  connectionId: uuid("connection_id"),
  externalId: text("external_id"),
  externalUpdatedAt: time("external_updated_at"),
  externalClosed: boolean("external_closed").notNull().default(false),
  // The status over there that ours still has to replace. Until then, theirs does not replace ours.
  statusFrom: text("status_from").$type<Status>(),
  // Set when the model service could not be reached, so people know not to wait for a draft.
  aiState: text("ai_state").$type<"unavailable">(),
  assigneeId: text("assignee_id"),
  replyToken: text("reply_token").notNull().unique(),
  firstResponseDueAt: time("first_response_due_at").notNull(),
  firstRespondedAt: time("first_responded_at"),
  resolutionDueAt: time("resolution_due_at").notNull(),
  solvedAt: time("solved_at"),
  pausedAt: time("paused_at"),
  firstResponseBreachedAt: time("first_response_breached_at"),
  resolutionBreachedAt: time("resolution_breached_at"),
  // Its text is gone for good. The row stays so that results still add up.
  erasedAt: time("erased_at"),
  updatedAt: time("updated_at").notNull().defaultNow(),
}, (t) => [
  unique().on(t.orgId, t.id),
  unique().on(t.orgId, t.number),
  index().on(t.orgId, t.status),
  index().on(t.orgId, t.assigneeId),
  index().on(t.orgId, t.contactId),
  unique().on(t.orgId, t.connectionId, t.externalId),
  foreignKey({ columns: [t.orgId, t.contactId], foreignColumns: [contacts.orgId, contacts.id] }),
  foreignKey({ columns: [t.orgId, t.connectionId], foreignColumns: [connections.orgId, connections.id] }),
]);

export const messages = app.table("messages", {
  ...base(),
  // Orders messages saved in the same millisecond.
  seq: integer("seq").notNull().generatedAlwaysAsIdentity(),
  ticketId: uuid("ticket_id").notNull(),
  kind: text("kind").$type<"inbound" | "reply" | "note">().notNull(),
  authorUserId: text("author_user_id"),
  contactId: uuid("contact_id"),
  bodyText: text("body_text").notNull(),
  emailMessageId: text("email_message_id"),
  // Its comment in the system that owns the ticket, and who wrote it there if it was one of their agents.
  externalId: text("external_id"),
  externalAuthor: text("external_author"),
  isAutomated: boolean("is_automated").notNull().default(false),
  delivery: text("delivery").$type<Delivery>().notNull().default("none"),
}, (t) => [
  unique().on(t.orgId, t.id),
  unique().on(t.orgId, t.emailMessageId),
  unique().on(t.orgId, t.ticketId, t.externalId),
  index().on(t.orgId, t.ticketId, t.seq),
  foreignKey({ columns: [t.orgId, t.ticketId], foreignColumns: [tickets.orgId, tickets.id] }),
  foreignKey({ columns: [t.orgId, t.contactId], foreignColumns: [contacts.orgId, contacts.id] }),
]);

export const attachments = app.table("attachments", {
  ...base(),
  messageId: uuid("message_id").notNull(),
  filename: text("filename").notNull(),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  content: bytea("content").notNull(),
}, (t) => [
  index().on(t.orgId, t.messageId),
  foreignKey({ columns: [t.orgId, t.messageId], foreignColumns: [messages.orgId, messages.id] }),
]);

export const ticketCounters = app.table("ticket_counters", {
  orgId: text("org_id").primaryKey(),
  lastNumber: integer("last_number").notNull(),
});

export const inboundEmails = app.table("inbound_emails", {
  ...base(),
  providerMessageId: text("provider_message_id").notNull(),
  payload: jsonb("payload"),
  // Sent by someone signed in with the address it comes from.
  signedIn: boolean("signed_in").notNull().default(false),
  processedAt: time("processed_at"),
  error: text("error"),
}, (t) => [unique().on(t.orgId, t.providerMessageId)]);

export const auditEvents = app.table("audit_events", {
  ...base(),
  ticketId: uuid("ticket_id"),
  actorType: text("actor_type").$type<"user" | "contact" | "system">().notNull(),
  actorId: text("actor_id"),
  action: text("action").notNull(),
  data: jsonb("data").notNull().default(sql`'{}'::jsonb`),
}, (t) => [
  index().on(t.orgId, t.ticketId),
  foreignKey({ columns: [t.orgId, t.ticketId], foreignColumns: [tickets.orgId, tickets.id] }),
]);

export const knowledgeDocs = app.table("knowledge_docs", {
  ...base(),
  source: text("source").$type<"url" | "markdown" | "pdf">().notNull(),
  // The URL, or the title of an uploaded file. Importing the same origin again replaces it.
  origin: text("origin").notNull(),
  title: text("title").notNull(),
  // "internal": only for employees who proved who they are.
  audience: text("audience").$type<"public" | "internal">().notNull().default("public"),
  status: text("status").$type<"pending" | "ready" | "failed">().notNull().default("pending"),
  error: text("error"),
  // An uploaded file, until the worker has read it.
  upload: bytea("upload"),
  contentHash: text("content_hash"),
  refreshedAt: time("refreshed_at"),
}, (t) => [unique().on(t.orgId, t.id), unique().on(t.orgId, t.source, t.origin)]);

export const knowledgeChunks = app.table("knowledge_chunks", {
  ...base(),
  docId: uuid("doc_id").notNull(),
  position: integer("position").notNull(),
  heading: text("heading").notNull(),
  text: text("text").notNull(),
  search: tsvector("search").notNull().generatedAlwaysAs(
    sql`setweight(to_tsvector('english', "heading"), 'A') || setweight(to_tsvector('english', "text"), 'B')`),
}, (t) => [
  index().on(t.orgId, t.docId),
  index().using("gin", t.search),
  foreignKey({ columns: [t.orgId, t.docId], foreignColumns: [knowledgeDocs.orgId, knowledgeDocs.id] }).onDelete("cascade"),
]);

/** One row per model call. Never holds ticket text. */
export const agentRuns = app.table("agent_runs", {
  ...base(),
  ticketId: uuid("ticket_id"),
  step: text("step").notNull(),
  model: text("model").notNull(),
  inputTokens: integer("input_tokens").notNull().default(0),
  cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
  cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
  durationMs: integer("duration_ms").notNull(),
  outcome: text("outcome").$type<"ok" | "unavailable" | "bad_output" | "error">().notNull(),
  errorCode: text("error_code"),
}, (t) => [
  index().on(t.orgId, t.ticketId), index().on(t.orgId, t.createdAt),
  foreignKey({ columns: [t.orgId, t.ticketId], foreignColumns: [tickets.orgId, tickets.id] }),
]);

// What the agent made for one customer message. The unique key makes running its job twice harmless.
const forMessage = () => ({ ...base(), ticketId: uuid("ticket_id").notNull(), messageId: uuid("message_id").notNull() });
const forMessageKeys = (t: Record<"orgId" | "ticketId" | "messageId", AnyPgColumn>) => [
  unique().on(t.orgId, t.messageId),
  index().on(t.orgId, t.ticketId),
  foreignKey({ columns: [t.orgId, t.ticketId], foreignColumns: [tickets.orgId, tickets.id] }),
  foreignKey({ columns: [t.orgId, t.messageId], foreignColumns: [messages.orgId, messages.id] }),
];

export const triageResults = app.table("triage_results", {
  ...forMessage(),
  // Null when the model failed and only the fixed rules ran.
  result: jsonb("result"),
  escalationReasons: text("escalation_reasons").array().notNull(),
  correctedType: text("corrected_type"),
  correctedBy: text("corrected_by"),
}, forMessageKeys);

export type DraftStatus = "ready" | "blocked" | "superseded" | "used" | "discarded";

export const drafts = app.table("drafts", {
  ...forMessage(),
  body: text("body").notNull(),
  citations: jsonb("citations").notNull(),
  checks: jsonb("checks").notNull(),
  status: text("status").$type<DraftStatus>().notNull(),
  editRatio: real("edit_ratio"),
  sentMessageId: uuid("sent_message_id"),
  // What the ticket was sorted as, and which model and prompts wrote this. A correction later must not move its review.
  ticketType: text("ticket_type"),
  agentVersion: text("agent_version").notNull().default(""),
  // Set while it waits to be sent without a person.
  autoSendAt: time("auto_send_at"),
  // Sent without a person, and chosen to be reviewed afterwards.
  sampled: boolean("sampled").notNull().default(false),
}, (t) => [unique().on(t.orgId, t.id), index().on(t.orgId, t.ticketType, t.agentVersion), ...forMessageKeys(t)]);

export type Outcome = "unchanged" | "minor" | "major" | "rejected";

/** How good a draft was, from what a teammate did with it or from an admin's review. */
export const draftReviews = app.table("draft_reviews", {
  ...base(),
  draftId: uuid("draft_id").notNull(),
  reviewerId: text("reviewer_id").notNull(),
  outcome: text("outcome").$type<Outcome>().notNull(),
  critical: boolean("critical").notNull().default(false),
}, (t) => [
  unique().on(t.orgId, t.draftId),
  foreignKey({ columns: [t.orgId, t.draftId], foreignColumns: [drafts.orgId, drafts.id] }),
]);

export const handoffBriefs = app.table("handoff_briefs", { ...forMessage(), content: jsonb("content").notNull() }, forMessageKeys);

/** Counts public form use for its hourly limits. Rows older than an hour are removed. */
export const formSubmissions = app.table("form_submissions", {
  ...base(),
  emailHash: text("email_hash").notNull(),
  ipHash: text("ip_hash").notNull(),
}, (t) => [index().on(t.orgId, t.createdAt)]);

export type Provider = "linear" | "jira" | "zendesk" | "shopify";

/** An outside service that an organisation has connected. */
export const connections = app.table("connections", {
  ...base(),
  provider: text("provider").$type<Provider>().notNull(),
  externalOrgId: text("external_org_id").notNull(),
  credentialsEncrypted: text("credentials_encrypted").notNull(),
  keyVersion: integer("key_version").notNull(),
  // Disconnected rows stay, because issues still point at them. Their credentials are erased.
  status: text("status").$type<"active" | "needs_attention" | "disconnected">().notNull().default("active"),
  settings: jsonb("settings").$type<ConnectionSettings>().notNull(),
  // How far the regular check for changes has read.
  syncCursor: text("sync_cursor"),
}, (t) => [unique().on(t.orgId, t.id), unique().on(t.orgId, t.provider, t.externalOrgId)]);
export type ConnectionSettings = {
  /** Shown to people. */
  workspace: string;
  /** Where new issues can go. Only for issue trackers. */
  teams: { id: string; name: string }[]; teamId: string | null;
  /** Zendesk: whether we ask customers of solved tickets if it helped. Someone may use Zendesk's own survey. */
  askWhenSolved?: boolean;
  /** Our webhook in the service, so that disconnecting can remove it. */
  webhookId?: string;
  /** Jira: webhooks end after 30 days unless we renew them. */
  webhookExpiresAt?: string;
  /** Jira: what its API calls the site. */
  cloudId?: string;
  /** Zendesk: earlier comments are history, which the agent does not answer. */
  startedAt?: string;
  /** Shopify: it has not approved our app for customer details yet. */
  needsDataApproval?: boolean;
};

export const webhookEvents = app.table("webhook_events", {
  ...base(),
  provider: text("provider").$type<Provider>().notNull(),
  deliveryId: text("delivery_id").notNull(),
  // Only what identifies the change. Details are read again from the service.
  payload: jsonb("payload").notNull(),
  processedAt: time("processed_at"),
}, (t) => [unique().on(t.orgId, t.id), unique().on(t.orgId, t.provider, t.deliveryId)]);

export type ProposalStatus = "proposed" | "approved" | "rejected" | "running" | "done" | "failed" | "unknown";

/** A change that waits for a person. The stored parameters are exactly what runs. */
export const actionProposals = app.table("action_proposals", {
  ...base(),
  ticketId: uuid("ticket_id").notNull(),
  action: text("action").notNull(),
  params: jsonb("params").notNull(),
  paramsHash: text("params_hash").notNull(),
  reason: text("reason").notNull(),
  // Other issues the teammate can choose instead.
  candidates: jsonb("candidates").$type<ExternalIssue[]>().notNull().default([]),
  status: text("status").$type<ProposalStatus>().notNull().default("proposed"),
  idempotencyKey: uuid("idempotency_key").notNull().unique().defaultRandom(),
  decidedBy: text("decided_by"),
  // When it was first carried out. Limits per day count from here.
  startedAt: time("started_at"),
  result: jsonb("result"),
}, (t) => [
  index().on(t.orgId, t.ticketId),
  foreignKey({ columns: [t.orgId, t.ticketId], foreignColumns: [tickets.orgId, tickets.id] }),
]);

export const issues = app.table("issues", {
  ...base(),
  connectionId: uuid("connection_id").notNull(),
  externalId: text("external_id").notNull(),
  key: text("key").notNull(),
  url: text("url").notNull(),
  title: text("title").notNull(),
  state: text("state").$type<ExternalIssue["state"]>().notNull(),
  completedAt: time("completed_at"),
}, (t) => [
  unique().on(t.orgId, t.id), unique().on(t.orgId, t.connectionId, t.externalId),
  foreignKey({ columns: [t.orgId, t.connectionId], foreignColumns: [connections.orgId, connections.id] }),
]);

export const issueLinks = app.table("issue_links", {
  ...base(),
  issueId: uuid("issue_id").notNull(),
  ticketId: uuid("ticket_id").notNull(),
  // The message that told this customer about the fix. Set once, so nobody is told twice.
  announcedMessageId: uuid("announced_message_id"),
}, (t) => [
  unique().on(t.orgId, t.issueId, t.ticketId), index().on(t.orgId, t.ticketId),
  foreignKey({ columns: [t.orgId, t.issueId], foreignColumns: [issues.orgId, issues.id] }),
  foreignKey({ columns: [t.orgId, t.ticketId], foreignColumns: [tickets.orgId, tickets.id] }),
  foreignKey({ columns: [t.orgId, t.announcedMessageId], foreignColumns: [messages.orgId, messages.id] }),
]);

export type ResolutionState = "awaiting" | "confirmed" | "unconfirmed" | "reopened";
export type Evidence = "customer_link" | "customer_message" | "system";

/** One row each time a ticket is solved. The newest one counts. */
export const resolutions = app.table("resolutions", {
  ...base(),
  seq: integer("seq").notNull().generatedAlwaysAsIdentity(),
  ticketId: uuid("ticket_id").notNull(),
  state: text("state").$type<ResolutionState>().notNull().default("awaiting"),
  evidence: text("evidence").$type<Evidence>(),
  handledBy: text("handled_by").$type<"human" | "ai_assisted" | "ai_auto">().notNull(),
  solvedAt: time("solved_at").notNull(),
  settledAt: time("settled_at"),
  // The message that asks whether the problem is solved. Its link is added when it is sent, so teammates never see it.
  requestMessageId: uuid("request_message_id"),
}, (t) => [
  unique().on(t.orgId, t.id), index().on(t.orgId, t.ticketId, t.seq), index().on(t.orgId, t.solvedAt), index().on(t.orgId, t.requestMessageId),
  foreignKey({ columns: [t.orgId, t.ticketId], foreignColumns: [tickets.orgId, tickets.id] }),
  foreignKey({ columns: [t.orgId, t.requestMessageId], foreignColumns: [messages.orgId, messages.id] }),
]);

/** What kind of support team this is. No row means the default in packs/registry.ts. */
export const packSettings = app.table("pack_settings", { orgId: text("org_id").primaryKey(), pack: text("pack").$type<Pack["id"]>().notNull() });

/** No row means the default in retention.ts. */
export const dataSettings = app.table("data_settings", {
  orgId: text("org_id").primaryKey(),
  retentionMonths: integer("retention_months").notNull(),
});

/** What the AI may cost per calendar month (UTC). What it did cost is the sum of agent_runs. */
export const budgets = app.table("budgets", {
  orgId: text("org_id").primaryKey(),
  monthlyLimitUsd: numeric("monthly_limit_usd", { precision: 12, scale: 2 }).notNull(),
  // The highest warning already sent, and the month it was about.
  warnedPercent: integer("warned_percent").notNull().default(0),
  warnedMonth: text("warned_month").notNull().default(""),
});

/** The most a model call in progress can cost. Removed when its real cost is recorded. */
export const spendReservations = app.table("spend_reservations", {
  ...base(),
  ticketId: uuid("ticket_id"),
  usd: numeric("usd", { precision: 12, scale: 6 }).notNull(),
}, (t) => [index().on(t.orgId)]);

/** People who may ask for access. An address here is where confirmations go, but a sender address alone proves nothing. */
export const employees = app.table("employees", {
  ...base(),
  email: text("email").notNull(),
  name: text("name").notNull(),
  department: text("department").notNull().default(""),
  managerId: uuid("manager_id"),
  active: boolean("active").notNull().default(true),
}, (t) => [
  unique().on(t.orgId, t.id), unique().on(t.orgId, t.email),
  foreignKey({ columns: [t.orgId, t.managerId], foreignColumns: [t.orgId, t.id] }),
]);

/** What people can ask access to. */
export const systems = app.table("systems", {
  ...base(),
  name: text("name").notNull(),
  ownerEmployeeId: uuid("owner_employee_id"),
  sensitivity: text("sensitivity").$type<"standard" | "sensitive">().notNull(),
  accessLevels: text("access_levels").array().notNull(),
}, (t) => [
  unique().on(t.orgId, t.id), unique().on(t.orgId, t.name),
  foreignKey({ columns: [t.orgId, t.ownerEmployeeId], foreignColumns: [employees.orgId, employees.id] }),
]);

export type AccessState = "unconfirmed" | "awaiting_approval" | "approved" | "denied" | "provisioned" | "expired";
export type ApproverRole = "manager" | "system_owner";

/** One per ticket. We record who approved it. IT staff grant the access themselves. */
export const accessRequests = app.table("access_requests", {
  ...base(),
  ticketId: uuid("ticket_id").notNull(),
  employeeId: uuid("employee_id").notNull(),
  systemId: uuid("system_id").notNull(),
  level: text("level").notNull(),
  reason: text("reason").notNull(),
  expiresOn: date("expires_on"),
  state: text("state").$type<AccessState>().notNull().default("unconfirmed"),
  // Of who, what and until when. Confirmations and approvals count only for the hash they were given for.
  paramsHash: text("params_hash").notNull(),
  // The customer message it was last read from, so running the agent twice is harmless.
  messageId: uuid("message_id"),
  // Why IT must choose an approver.
  problem: text("problem"),
  stateSince: time("state_since").notNull().defaultNow(),
  remindedAt: time("reminded_at"),
  itToldAt: time("it_told_at"),
  provisionedBy: text("provisioned_by"),
  note: text("note"),
  removalTicketId: uuid("removal_ticket_id"),
}, (t) => [
  unique().on(t.orgId, t.id), unique().on(t.orgId, t.ticketId), index().on(t.orgId, t.state),
  foreignKey({ columns: [t.orgId, t.ticketId], foreignColumns: [tickets.orgId, tickets.id] }),
  foreignKey({ columns: [t.orgId, t.employeeId], foreignColumns: [employees.orgId, employees.id] }),
  foreignKey({ columns: [t.orgId, t.systemId], foreignColumns: [systems.orgId, systems.id] }),
  foreignKey({ columns: [t.orgId, t.messageId], foreignColumns: [messages.orgId, messages.id] }),
  foreignKey({ columns: [t.orgId, t.removalTicketId], foreignColumns: [tickets.orgId, tickets.id] }),
]);

export const approvals = app.table("approvals", {
  ...base(),
  accessRequestId: uuid("access_request_id").notNull(),
  approverId: uuid("approver_id").notNull(),
  role: text("role").$type<ApproverRole>().notNull(),
  decision: text("decision").$type<"approved" | "denied">(),
  // Only for IT.
  comment: text("comment"),
  paramsHash: text("params_hash").notNull(),
  decidedAt: time("decided_at"),
  codeHash: text("code_hash"),
  codeExpiresAt: time("code_expires_at"),
  codeAttempts: integer("code_attempts").notNull().default(0),
  codesSent: integer("codes_sent").notNull().default(0),
}, (t) => [
  unique().on(t.orgId, t.id), unique().on(t.orgId, t.accessRequestId, t.role), index().on(t.orgId, t.approverId),
  foreignKey({ columns: [t.orgId, t.accessRequestId], foreignColumns: [accessRequests.orgId, accessRequests.id] }),
  foreignKey({ columns: [t.orgId, t.approverId], foreignColumns: [employees.orgId, employees.id] }),
]);

/** Whether a ticket really comes from the address it names: we ask there. */
export const confirmations = app.table("confirmations", {
  ...base(),
  ticketId: uuid("ticket_id").notNull(),
  // The message that asks. Its link is added when it is sent. Null for someone who was signed in.
  requestMessageId: uuid("request_message_id"),
  // For an access request: exactly what they confirm.
  paramsHash: text("params_hash"),
  answer: text("answer").$type<"yes" | "no">(),
  answeredAt: time("answered_at"),
}, (t) => [
  unique().on(t.orgId, t.id), index().on(t.orgId, t.ticketId), index().on(t.orgId, t.requestMessageId),
  foreignKey({ columns: [t.orgId, t.ticketId], foreignColumns: [tickets.orgId, tickets.id] }),
  foreignKey({ columns: [t.orgId, t.requestMessageId], foreignColumns: [messages.orgId, messages.id] }),
]);

/** Which orders a ticket is about, and whether the shopper proved that they are theirs. Holds no name or address. */
export const ticketOrders = app.table("ticket_orders", {
  ...base(),
  ticketId: uuid("ticket_id").notNull(),
  connectionId: uuid("connection_id").notNull(),
  // Null when the store has no such order. The shopper is never told.
  externalOrderId: text("external_order_id"),
  orderName: text("order_name").notNull(),
  verifiedBy: text("verified_by").$type<"link">(),
  verifiedAt: time("verified_at"),
  // The owner of the order said that someone else asked.
  deniedAt: time("denied_at"),
  // Why no refund or return was suggested. Shown to teammates.
  problem: text("problem"),
}, (t) => [
  unique().on(t.orgId, t.ticketId, t.orderName), index().on(t.orgId, t.externalOrderId),
  foreignKey({ columns: [t.orgId, t.ticketId], foreignColumns: [tickets.orgId, tickets.id] }),
  foreignKey({ columns: [t.orgId, t.connectionId], foreignColumns: [connections.orgId, connections.id] }),
]);

/** The most that may be refunded with one approval each, per currency. No row means nothing. */
export const refundLimits = app.table("refund_limits", {
  ...base(),
  currency: text("currency").notNull(),
  perRefund: numeric("per_refund").notNull().default("0"),
  perDay: numeric("per_day").notNull().default("0"),
  maxOrderAgeDays: integer("max_order_age_days").notNull(),
}, (t) => [unique().on(t.orgId, t.currency)]);

export const returnPolicies = app.table("return_policies", {
  ...base(),
  windowDays: integer("window_days").notNull(),
  conditions: text("conditions").notNull().default(""),
  excludedTags: text("excluded_tags").array().notNull().default(sql`'{}'::text[]`),
  returnShippingPaidBy: text("return_shipping_paid_by").$type<"store" | "customer">().notNull(),
}, (t) => [unique().on(t.orgId)]);

export type Mode = "shadow" | "approve" | "auto";

/** How far the agent may go with one kind of ticket. No row means shadow. */
export const autonomySettings = app.table("autonomy_settings", {
  ...base(),
  ticketType: text("ticket_type").notNull(),
  mode: text("mode").$type<Mode>().notNull(),
  changedAt: time("changed_at").notNull().defaultNow(),
  // The model and prompts that earned "auto". Others have to earn it again.
  agentVersion: text("agent_version").notNull().default(""),
}, (t) => [unique().on(t.orgId, t.ticketType)]);

/**
 * Finds the organisation for something that arrives without one, such as a webhook. Holds hashes and IDs only.
 * Use it through org-lookup.ts.
 */
export const orgLookup = control.table("org_lookup", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: text("kind").notNull(),
  keyHash: text("key_hash").notNull(),
  orgId: text("org_id").notNull(),
  targetId: text("target_id").notNull(),
  expiresAt: time("expires_at"),
}, (t) => [unique().on(t.kind, t.keyHash)]);

/** What all organisations together spent on AI in a month ("2026-12"), with the most that calls in progress can cost. Deleted organisations still count. */
export const totalSpend = control.table("total_spend", { month: text("month").primaryKey(), usd: numeric("usd", { precision: 12, scale: 6 }).notNull() });

/** Switches for whoever runs the service. A row means "on". The app can only read them. See docs/runbook.md. */
export const flags = control.table("flags", { name: text("name").$type<"auto_send_stopped">().primaryKey() });
