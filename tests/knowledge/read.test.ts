import { deflateSync } from "node:zlib";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { chunk } from "../../src/knowledge/chunk";
import { fetchPage, isPublicAddress } from "../../src/knowledge/fetch-url";
import { readHtml, readPdf } from "../../src/knowledge/read";

test("chunks follow headings and stay within 1,500 characters without losing words", () => {
  const long = Array.from({ length: 900 }, (_, i) => `word${i}`).join(" ");
  const chunks = chunk(`intro\n\n# Exporting data\nabout\n\n## Limits\n${long}\n\n\`\`\`\n# not a heading\n\`\`\`\n# Billing\nx`);
  expect(chunks.map((c) => c.heading)).toEqual(expect.arrayContaining(["", "Exporting data", "Exporting data > Limits", "Billing"]));
  expect(chunks.every((c) => c.text.length <= 1500)).toBe(true);
  expect(chunks.map((c) => c.text).join(" ").match(/word\d+/g)).toHaveLength(900);
  expect(chunks.some((c) => c.text.includes("# not a heading"))).toBe(true);
  expect(chunk("x".repeat(4000)).map((c) => c.text.length)).toEqual([1500, 1500, 1000]);
  expect(chunk(" \n ")).toEqual([]);
});

test("a web page keeps headings and drops menus", () => {
  expect(readHtml(`<title>Help &amp; docs</title><body><nav>Menu</nav><main><h2>Limits</h2><p>50,000 <a href="/x">rows</a></p></main><footer>F</footer>`))
    .toEqual({ title: "Help & docs", text: "## Limits\n\n50,000 rows" });
});

test("a scanned PDF without text and a broken PDF give clear errors", async () => {
  const pdf = (stream: string) => Buffer.from(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length ${stream.length}>>stream
${stream}
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>`);
  expect(await readPdf(pdf("BT /F1 12 Tf 10 100 Td (Exports stop at 50000 rows) Tj ET"))).toBe("Exports stop at 50000 rows");
  await expect(readPdf(pdf("0 0 10 10 re f"))).rejects.toThrow("No readable text found");
  await expect(readPdf(Buffer.from("not a pdf"))).rejects.toThrow("could not be opened");
});

test("private, loopback, link-local and metadata addresses are not public", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.31.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1",
    "::1", "::", "fe80::1", "fd00:ec2::254", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::a00:1", "2002:a00:1::", "2001:db8::1", "nonsense"])
    expect(isPublicAddress(ip), ip).toBe(false);
  for (const ip of ["8.8.8.8", "172.32.0.1", "2606:4700:4700::1111"]) expect(isPublicAddress(ip), ip).toBe(true);
});

test("URLs that lead to internal addresses are refused", async () => {
  for (const url of ["http://127.0.0.1/", "http://localhost/", "http://[::1]/", "http://2130706433/", "http://0x7f.1/",
    "http://169.254.169.254/latest/meta-data", "http://[::ffff:10.0.0.1]/"])
    await expect(fetchPage(url), url).rejects.toThrow("not on the public internet");
  for (const url of ["file:///etc/passwd", "ftp://x.com", "http://user:pw@example.com/"])
    await expect(fetchPage(url), url).rejects.toThrow(/Only plain http/);
});

describe("fetching from a local server", () => {
  let server: http.Server, base: string;
  const local = (ip: string) => ip === "127.0.0.1";
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const go = (to: string) => res.writeHead(302, { location: to }).end();
      if (req.url === "/ok") res.writeHead(200, { "content-type": "text/html; charset=iso-8859-1" }).end(Buffer.from("<p>caf\xe9</p>", "latin1"));
      else if (req.url === "/once") go("/ok");
      else if (req.url === "/loop") go("/loop");
      else if (req.url === "/inside") go("http://10.0.0.1/");
      else if (req.url === "/big") res.writeHead(200, { "content-type": "text/plain" }).end(Buffer.alloc(5 * 1024 * 1024 + 1, 97));
      else if (req.url === "/image") res.writeHead(200, { "content-type": "image/png" }).end("x");
      else res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => { server.close(); });

  test("reads a page after a redirect, in its own character set", async () => {
    expect(await fetchPage(`${base}/once`, local)).toEqual({ url: `${base}/ok`, contentType: "text/html", text: "<p>café</p>" });
  });
  test.each([
    ["/inside", "not on the public internet"], ["/loop", "too many times"], ["/big", "larger than 5 MB"],
    ["/image", "Only web pages"], ["/missing", "error 404"],
  ])("%s is refused", async (path, message) => {
    await expect(fetchPage(base + path, local)).rejects.toThrow(message);
  });
});

/** A small file whose page unpacks to `megabytes` of text commands. */
function pdfBomb(megabytes: number): Buffer {
  const stream = deflateSync(Buffer.alloc(megabytes * 1_000_000, "BT (a) Tj ET\n"), { level: 9 });
  return Buffer.concat([Buffer.from(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]/Resources<</Font<</F<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>>>/Contents 4 0 R>>endobj
4 0 obj<</Length ${stream.length}/Filter/FlateDecode>>stream
`), stream, Buffer.from("\nendstream endobj\ntrailer<</Root 1 0 R>>\n%%EOF")]);
}

test("a PDF that takes too long is given up, and other work goes on meanwhile", async () => {
  const bomb = pdfBomb(100);
  expect(bomb.length).toBeLessThan(1_000_000);
  let ticks = 0;
  const timer = setInterval(() => ticks++, 50);
  await expect(readPdf(bomb, 2000)).rejects.toThrow("too long to read");
  clearInterval(timer);
  expect(ticks).toBeGreaterThan(10);
});
