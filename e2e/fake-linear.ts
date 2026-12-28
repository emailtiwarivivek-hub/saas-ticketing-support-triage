import http from "node:http";
import { FAKE_LINEAR_PORT } from "./env";

export const WORKSPACE = "22222222-2222-4222-8222-222222222222";
type Issue = { id: string; identifier: string; url: string; title: string; state: { type: string } };

/** Stands in for Linear's API. POST /complete marks every issue as completed; GET /issues lists them. */
function serve() {
  const issues: Issue[] = [];
  const graphql = ({ query, variables }: { query: string; variables: { input?: { id: string; title: string } } }) => {
    if (query.includes("organization")) return { organization: { id: WORKSPACE, name: "Acme Eng" }, teams: { nodes: [{ id: "team_1", name: "Core" }] } };
    if (query.includes("attachmentCreate")) return { attachmentCreate: { success: true } };
    if (query.includes("searchIssues")) return { searchIssues: { nodes: issues } };
    if (query.includes("issueCreate")) {
      const { id, title } = variables.input!, identifier = `ENG-${issues.length + 1}`;
      issues.push({ id, identifier, title, url: `https://linear.app/acme/issue/${identifier}`, state: { type: "started" } });
      return { issueCreate: { issue: issues.at(-1) } };
    }
    return { issues: { nodes: issues.filter((i) => i.id === (variables as { id?: string }).id) } };
  };
  http.createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(part as Buffer);
    if (req.url === "/complete") for (const i of issues) i.state.type = "completed";
    const body = req.url === "/oauth/token" ? { access_token: "a", refresh_token: "r", expires_in: 86_400 }
      : req.url === "/graphql" ? { data: graphql(JSON.parse(Buffer.concat(parts).toString())) } : issues;
    res.setHeader("content-type", "application/json").end(JSON.stringify(body));
  }).listen(FAKE_LINEAR_PORT, "127.0.0.1");
}

if (process.argv[1]?.endsWith("fake-linear.ts")) serve();
