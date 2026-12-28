// Runs as its own process, started by read.ts: PDF bytes come in, the text of each page goes out as JSON.
import { buffer } from "node:stream/consumers";
import { extractText, getDocumentProxy } from "unpdf";

const pdf = await getDocumentProxy(new Uint8Array(await buffer(process.stdin)), { verbosity: 0 });
process.stdout.write(JSON.stringify((await extractText(pdf, { mergePages: false })).text));
