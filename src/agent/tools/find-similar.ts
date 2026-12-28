import { sql } from "drizzle-orm";
import { z } from "zod";
import { accounts, contacts, messages, tickets } from "../../db/schema";
import { withTenant } from "../../db/tenant";
import type { AgentTool } from ".";

/** Removes email addresses, links, long numbers and the given names. */
export function redact(text: string, names: string[]): string {
  let out = text
    .replace(/\bhttps?:\/\/\S+/gi, "[link]")
    .replace(/[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}/gi, "[email]")
    .replace(/\+?\d(?:[\s().-]*\d){6,}/g, "[number]");
  for (const word of names.flatMap((n) => n.split(/[\s@.,]+/)).filter((w) => w.length > 1))
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${word.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "giu"), "[name]");
  return out;
}

export const findSimilarTickets: AgentTool<{ query: string }> = {
  name: "find_similar_tickets",
  description: "Finds solved tickets from other customers and how they were answered. Use it to learn what usually helps. It is not a source for facts: confirm them with search_knowledge, and never mention another customer.",
  input: z.strictObject({ query: z.string() }),
  async run({ orgId, ticketId }, { query }) {
    const words = query.replaceAll("\0", " ").toWellFormed().slice(0, 500);
    // shortcut: reads the newest 1,000 solved tickets without an index, add a search column when this gets slow.
    const { rows } = await withTenant(orgId, (tx) => tx.execute<{
      id: string; subject: string; reply: string; name: string; email: string; company: string | null;
    }>(sql`
      with solved as (
        select id, subject, contact_id from ${tickets}
        where org_id = ${orgId} and status = 'solved' and erased_at is null and id <> ${ticketId} order by solved_at desc limit 1000
      ), found as (
        select s.id, s.subject, s.contact_id, r.body_text as reply,
          setweight(to_tsvector('english', s.subject), 'A') || to_tsvector('english', r.body_text) as search
        from solved s join lateral (
          select body_text from ${messages} m
          where m.org_id = ${orgId} and m.ticket_id = s.id and m.kind = 'reply' and m.delivery = 'sent' order by m.seq desc limit 1
        ) r on true
      ), q as (select replace(plainto_tsquery('english', ${words})::text, '&', '|')::tsquery as q)
      select f.id, f.subject, f.reply, c.name, c.email, a.name as company
      from q, found f
      join ${contacts} c on c.org_id = ${orgId} and c.id = f.contact_id
      left join ${accounts} a on a.org_id = ${orgId} and a.id = c.account_id
      where f.search @@ q.q order by ts_rank_cd(f.search, q.q) desc limit 5`));
    if (!rows.length) return { content: "No similar tickets found.", sources: [] };
    const found = rows.map((r) => {
      const names = [r.name, r.email.split("@")[0], r.company ?? ""];
      return { id: r.id, subject: redact(r.subject, names), answer: redact(r.reply, names).slice(0, 2000) };
    });
    return {
      content: JSON.stringify(found.map(({ subject, answer }) => ({ subject, answer }))),
      sources: found.map((f) => ({ id: f.id, kind: "similar", label: `Solved ticket: ${f.subject}`, text: f.answer })),
    };
  },
};
