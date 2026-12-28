/** Reads a request body, or gives null as soon as it is larger than `max`. The size header cannot be trusted: it may be missing. */
export async function readBody(request: Request, max: number): Promise<Buffer<ArrayBuffer> | null> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of (request.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    size += part.length;
    if (size > max) return null;
    parts.push(part);
  }
  return Buffer.concat(parts);
}
