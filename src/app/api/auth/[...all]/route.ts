import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "../../../../auth/server";
import { readBody } from "../../read-body";

const handlers = toNextJsHandler(auth);
export const GET = handlers.GET;

export async function POST(request: Request): Promise<Response> {
  const body = await readBody(request, 100_000);
  if (!body) return new Response("Too large", { status: 413 });
  return handlers.POST(new Request(request.url, { method: "POST", headers: request.headers, body: body.length ? body : undefined }));
}
