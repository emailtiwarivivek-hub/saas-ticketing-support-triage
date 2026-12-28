import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";

/** A problem to show to the person who added the page. */
export class ImportError extends Error { override name = "ImportError"; }

const MAX_BYTES = 5 * 1024 * 1024, TIMEOUT_MS = 10_000, MAX_REDIRECTS = 3;

const blocked = new BlockList();
for (const range of ["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
  "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24",
  "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4"]) {
  const [net, bits] = range.split("/");
  blocked.addSubnet(net, Number(bits), "ipv4");
}
// Inside the public IPv6 range, but documentation-only or able to carry a private IPv4 address.
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const)
  blocked.addSubnet(net, bits, "ipv6");
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");

export function isPublicAddress(ip: string): boolean {
  if (isIP(ip) === 4) return !blocked.check(ip, "ipv4");
  return isIP(ip) === 6 && publicV6.check(ip, "ipv6") && !blocked.check(ip, "ipv6");
}

export type FetchedPage = { url: string; contentType: string; text: string };

/** Fetches one public web page. `allow` is replaced only in tests. */
export async function fetchPage(address: string, allow: (ip: string) => boolean = isPublicAddress): Promise<FetchedPage> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let url = address;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const result = await request(url, allow, signal).catch((e) => {
      if (e instanceof ImportError) throw e;
      throw new ImportError(signal.aborted ? "The page took longer than 10 seconds to load" : "The page could not be reached");
    });
    if (!("redirect" in result)) return result;
    url = result.redirect;
  }
  throw new ImportError("The page redirects too many times");
}

async function request(address: string, allow: (ip: string) => boolean, signal: AbortSignal): Promise<FetchedPage | { redirect: string }> {
  if (!URL.canParse(address)) throw new ImportError("This is not a valid web address");
  const url = new URL(address);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw new ImportError("Only plain http and https addresses can be imported");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const found = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true });
  if (!found.length || !found.every((f) => allow(f.address)))
    throw new ImportError("This address is not on the public internet");
  const [{ address: ip, family }] = found;

  return new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const req = client.get(url, {
      signal, agent: false,
      headers: { "accept-encoding": "identity", accept: "text/html, text/plain, text/markdown", "user-agent": "SupportDeskImporter/1.0" },
      // Connects to the address checked above, so DNS cannot answer differently the second time.
      lookup: (_host, options, done) => {
        if (options.all) (done as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [{ address: ip, family }]);
        else done(null, ip, family);
      },
    }, (res) => {
      const fail = (message: string) => { res.destroy(); reject(new ImportError(message)); };
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.destroy();
        const next = URL.canParse(res.headers.location, url) ? new URL(res.headers.location, url).href : "";
        return resolve({ redirect: next });
      }
      if (status !== 200) return fail(`The page answered with error ${status}`);
      const type = res.headers["content-type"] ?? "";
      const contentType = type.split(";")[0].trim().toLowerCase();
      if (!["text/html", "application/xhtml+xml", "text/plain", "text/markdown"].includes(contentType))
        return fail("Only web pages and text files can be imported from an address");
      if ((res.headers["content-encoding"] ?? "identity") !== "identity") return fail("The page uses an unsupported format");
      const parts: Buffer[] = [];
      let size = 0;
      res.on("data", (part: Buffer) => {
        size += part.length;
        if (size > MAX_BYTES) fail("The page is larger than 5 MB");
        else parts.push(part);
      });
      res.on("error", reject);
      res.on("end", () => resolve({ url: url.href, contentType, text: decode(Buffer.concat(parts), type) }));
    });
    req.on("error", reject);
  });
}

function decode(bytes: Buffer, contentType: string): string {
  const charset = /charset="?([\w-]+)/i.exec(contentType)?.[1] ?? "utf-8";
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}
