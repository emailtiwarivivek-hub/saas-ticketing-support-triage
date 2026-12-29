import http from "node:http";
import { FakeShopify } from "../tests/helpers/fake-shopify";
import { FakeZendesk } from "../tests/helpers/fake-zendesk";
import { APP_URL, FAKE_SERVICES_PORT } from "./env";

/** Stands in for other services. POST /control/<service> { call, args } does something there, as its own users would, and returns the result. */
const zendesk = new FakeZendesk(), shopify = new FakeShopify();
const controls: Record<string, object> = { zendesk, shopify };

http.createServer(async (req, res) => {
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part as Buffer);
  const raw = Buffer.concat(parts).toString(), url = new URL(req.url!, "http://x"), send = (r: { status?: number; body: unknown }) =>
    res.writeHead(r.status ?? 200, { "content-type": "application/json" }).end(JSON.stringify(r.body ?? null));
  const [, kind, name] = url.pathname.split("/");
  if (kind === "control") {
    const { call, args = [] } = JSON.parse(raw) as { call: string; args?: unknown[] };
    const target = controls[name] as Record<string, (...a: unknown[]) => unknown>;
    return send({ body: target[call](...args) });
  }
  // The sign-in page of the service: everyone agrees at once.
  if (url.pathname.endsWith("/oauth/authorizations/new"))
    return void res.writeHead(302, { location: `${APP_URL}/api/oauth/zendesk/callback?code=c&state=${url.searchParams.get("state")}` }).end();
  if (url.pathname.endsWith("/admin/oauth/authorize"))
    return void res.writeHead(302, { location: `${APP_URL}/api/oauth/shopify/callback?${shopify.signedAnswer(url.searchParams.get("state")!, { shop: name })}` }).end();
  const answer = kind === "shopify" ? shopify.answer(url.pathname, raw) : zendesk.answer(req.method!, req.url!.replace(`/zendesk/${name}`, ""), raw ? JSON.parse(raw) : null);
  res.writeHead(answer.status, { "content-type": "application/json" }).end(Buffer.from(await answer.arrayBuffer()));
}).listen(FAKE_SERVICES_PORT, "127.0.0.1");
