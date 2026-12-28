/** Runs the real image with the settings and commands of render.yaml, on a new database whose admin is not a superuser, as on Render. Needs Docker. */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

type Var = { key?: string; value?: string; generateValue?: boolean; sync?: boolean; fromGroup?: string;
  fromDatabase?: { property: string }; fromService?: { name: string; envVarKey: string } };
type Service = { name: string; dockerCommand?: string; envVars: Var[] };
const file = parse(readFileSync("render.yaml", "utf8")) as {
  databases: { databaseName: string; user: string; postgresMajorVersion: string }[]; envVarGroups: { name: string; envVars: Var[] }[]; services: Service[] };

const NAME = "support-desk-rehearsal", DB = `${NAME}-db`, ADDRESS = "http://127.0.0.1:3105";
const [{ databaseName, user, postgresMajorVersion }] = file.databases;
const secret = () => randomBytes(32).toString("base64"), adminPassword = randomBytes(16).toString("hex");
const typed: Record<string, string> = { APP_URL: "https://desk.example.com", INBOUND_DOMAIN: "in.example.com", SYSTEM_EMAIL_FROM: "desk@example.com", POSTMARK_SERVER_TOKEN: "rehearsal" };

const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const cleanUp = () => {
  for (const c of ["app", "worker", "db"]) try { docker("rm", "-fv", `${NAME}-${c}`); } catch { /* not there */ }
  try { docker("network", "rm", NAME); } catch { /* not there */ }
};
const check = (ok: boolean, what: string) => {
  if (!ok) throw new Error(`failed: ${what}`);
  console.log(`  ok  ${what}`);
};
const until = async (what: string, ready: () => unknown) => {
  for (const end = Date.now() + 90_000; Date.now() < end; await new Promise((r) => setTimeout(r, 500)))
    try { if (await ready()) return check(true, what); } catch { /* not yet */ }
  check(false, what);
};

const settings: Record<string, Record<string, string>> = {};
const fill = (into: Record<string, string>, vars: Var[]) => {
  for (const v of vars) {
    if (v.fromGroup) Object.assign(into, settings[v.fromGroup]);
    else into[v.key!] = v.value ?? (v.generateValue ? secret()
      : v.fromDatabase ? (v.fromDatabase.property === "host" ? DB : `postgres://${user}:${adminPassword}@${DB}/${databaseName}`)
      : v.fromService ? settings[v.fromService.name][v.fromService.envVarKey] : typed[v.key!] ?? "");
  }
  return into;
};
for (const { name, envVars } of [...file.envVarGroups, ...file.services]) settings[name] = fill({}, envVars);

const start = (name: string, ...options: string[]) => {
  const { dockerCommand } = file.services.find((s) => s.name === name)!;
  // Never the real Postmark.
  const vars = Object.entries({ ...settings[name], POSTMARK_API_URL: "http://127.0.0.1:9" }).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  return docker("run", "--network", NAME, "--memory", "512m", "--memory-swap", "512m", ...options, ...vars, NAME, ...(dockerCommand?.split(" ") ?? []));
};
const sql = (query: string) => docker("exec", DB, "psql", "-U", "postgres", "-d", databaseName, "-Atc", query);
const signIn = async (visitor: string) => (await fetch(`${ADDRESS}/api/auth/sign-in/email`, { method: "POST",
  // The second header is what a cheating visitor would send, plus the proxies.
  headers: { "content-type": "application/json", origin: typed.APP_URL, "cf-connecting-ip": visitor, "x-forwarded-for": `${Math.random()}, 10.0.0.1, 10.0.0.2` },
  body: JSON.stringify({ email: `${visitor}@example.com`, password: "not-the-password" }) })).status;

async function main() {
  cleanUp();
  docker("network", "create", NAME);
  docker("run", "-d", "--name", DB, "--network", NAME, "-e", "POSTGRES_PASSWORD=rehearsal", `postgres:${postgresMajorVersion}`);
  execFileSync("docker", ["build", "-q", "-t", NAME, "."], { stdio: "inherit" });
  await until("a new database", () => docker("exec", DB, "psql", "-h", "127.0.0.1", "postgres://postgres:rehearsal@127.0.0.1/postgres", "-Atc", "select 1"));
  docker("exec", DB, "psql", "-U", "postgres", "-c", `create role ${user} login createrole createdb password '${adminPassword}'`, "-c", `create database ${databaseName} owner ${user}`);

  start("support-desk-release", "--rm");
  start("support-desk-release", "--rm");
  check(sql("select count(*) from pg_roles where rolname like 'support\\_%' and not rolsuper and not rolbypassrls and not rolcreaterole") === "3", "three limited database users, also when the release runs twice");

  start("support-desk-worker", "-d", "--name", `${NAME}-worker`);
  start("support-desk-app", "-d", "--name", `${NAME}-app`, "-p", "127.0.0.1:3105:3100");
  await until("the app is healthy", async () => (await fetch(`${ADDRESS}/api/health`)).ok);
  await until("the worker runs and nothing needs attention", async () => (await fetch(`${ADDRESS}/api/health/problems`)).ok);

  const same = [];
  for (let i = 0; i < 4; i++) same.push(await signIn("203.0.113.7"));
  check(same.join() === "401,401,401,429", "sign-in attempts are limited per visitor, whatever they claim");
  check(await signIn("203.0.113.8") === 401, "another visitor is not blocked by that");

  console.log(docker("stats", "--no-stream", "--format", "  {{.Name}} {{.MemUsage}}", `${NAME}-app`, `${NAME}-worker`));
  docker("stop", "-t", "30", `${NAME}-worker`);
  check(docker("inspect", "-f", "{{.State.ExitCode}}", `${NAME}-worker`) === "0", "the worker stops cleanly for a release");
}

main().then(() => console.log("\nThe hosting setup works."), (e) => {
  console.error(e.stderr || e.message);
  for (const c of ["app", "worker"]) try { console.error(c, docker("logs", "--tail", "20", `${NAME}-${c}`)); } catch { /* not started */ }
  process.exitCode = 1;
}).finally(cleanUp);
