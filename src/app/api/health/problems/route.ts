import { findProblems, type Problem } from "../../../../core/health";

export const dynamic = "force-dynamic";

let last: { at: number; problems: Promise<Problem[]> } | undefined;

/** For an uptime monitor: 503 with the names of current problems. See docs/runbook.md. */
export async function GET(): Promise<Response> {
  // Anyone can call this, so the database is asked at most once every 15 seconds.
  if (!last || Date.now() - last.at > 15_000) last = { at: Date.now(), problems: findProblems() };
  try {
    const problems = await last.problems;
    return Response.json({ problems }, { status: problems.length ? 503 : 200 });
  } catch (e) {
    console.error("health check failed", { error: e instanceof Error ? e.name : "unknown" });
    return Response.json({ problems: ["check-failed"] }, { status: 503 });
  }
}
