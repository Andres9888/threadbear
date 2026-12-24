#!/usr/bin/env node
// Counts the archive's stored text files (archiveText) whose header has a
// tool name that isn't one (archive-format.ts toolName; an empty one hides nothing): before 24 Dec 2026
// a command some agents gave as a tool's name went up in it unmasked. The
// runner sends such threads again by itself (archive-upload.ts sendNamed);
// this says whether any file is left. Reads only, and says counts only.
// About 4 minutes for 10,000 files. Exits 1 while any is left.
//
//   node runner/scripts/archive-names.ts <deployment name>
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { toolName } from '../src/archive-format.ts';

const run = promisify(execFile);
const deployment = process.argv[2];
if (!deployment) {
  console.error('usage: node runner/scripts/archive-names.ts <deployment name>');
  process.exit(2);
}
type Page = { rows: { threadId: string; url: string | null }[]; next: string; done: boolean };

async function page(cursor: string | null): Promise<Page> {
  const query = `const p = await ctx.db.query('archiveText').paginate({ numItems: 500, cursor: ${JSON.stringify(cursor)} });
    return { rows: await Promise.all(p.page.map(async (r) => ({ threadId: r.threadId, url: await ctx.storage.getUrl(r.storageId) }))), next: p.continueCursor, done: p.isDone };`;
  const { stdout } = await run('npx', ['convex', 'run', '--deployment', deployment!, '--inline-query', query], { maxBuffer: 64 << 20 });
  return JSON.parse(stdout) as Page;
}

async function bytes(url: string, from: number, to: number): Promise<Buffer> {
  const r = await fetch(url, { headers: { range: `bytes=${from}-${to}` } });
  if (r.status !== 206) throw new Error(`HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

// A file is 8 bytes of name, its header's length, its header, then the text (archive-format.ts).
async function toolsOf(url: string): Promise<string[]> {
  const size = (await bytes(url, 0, 11)).readUInt32BE(8);
  return (JSON.parse((await bytes(url, 12, 11 + size)).toString('utf8')) as { tools: string[] }).tools;
}

let files = 0;
let bad = 0;
let unread = 0;
const threads = new Set<string>();
for (let cursor: string | null = null, done = false; !done; ) {
  const p: Page = await page(cursor);
  const left = [...p.rows];
  await Promise.all(
    Array.from({ length: 16 }, async () => {
      for (let r = left.pop(); r; r = left.pop()) {
        files++;
        // Gone or unreadable: replaced meanwhile, so counted apart.
        const tools = r.url ? await toolsOf(r.url).catch(() => undefined) : undefined;
        if (!tools) unread++;
        else if (tools.some((t) => t && toolName(t) === undefined)) {
          bad++;
          threads.add(r.threadId);
        }
      }
    }),
  );
  cursor = p.next;
  done = p.done;
}
console.log(`${files} files: ${bad} have a tool name that isn't one (${threads.size} threads), ${unread} not read`);
process.exitCode = bad || unread ? 1 : 0;
