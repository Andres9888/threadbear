// A deployment with a few computers' archive in it, for the tests of what
// reads it (archive:search and archive:readText): its queries and mutations
// one at a time on the in-memory backend, the stored files read by range over
// a faked fetch.
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { call, load, memoryBackend, THREAD_BASICS } from './convex-memory.ts';
import { ARCHIVE_FORMAT, packFiles, seqsIn, type ArchiveBlock } from '../../src/archive-format.ts';
import { SegmentWriter } from '../../src/archive-segment-build.ts';
import type { Computer } from '../../src/archive-said.ts';

export const OWNER = 'owner-key';
export const MINI_KEY = 'tbr_mac-mini';
export const LAPTOP = 'laptop000001';
export const STUDIO = 'studio000001';
export const MINI = 'cb921b2447ea';
export const T = '11111111-aaaa-4000-8000-000000000001';
export const U = '22222222-bbbb-4000-8000-000000000002';
// The thread whose agent asks.
export const ASKER = '99999999-ffff-4000-8000-00000000000f';
export const HOUR = 3_600_000;
export const MIB = 1024 * 1024;
export const T0 = Date.UTC(2026, 11, 1);

const { sha256 } = load('lib') as { sha256: (s: string) => Promise<string> };
export const sync = load('sync');
export const moves = load('moves');
export const archive = load('archive');
export const archiveSearch = load('archiveSearch');
export const { noteTaken } = load('archiveFiles') as unknown as { noteTaken: (ctx: unknown, runnerId: string, what: { from: number; to: number }) => Promise<number> };
export const { SEARCH_BUDGET } = archiveSearch as { SEARCH_BUDGET: Record<'owner' | 'key' | 'keys', Record<'hour' | 'day', { reads: number; bytes: number }>> };

export type Read = { computer: string; title: string; events: { seq: number; ts: number; kind: string; tool?: string; text: string; from?: number; big?: true }[]; next?: number; nextOffset?: number; holes: { from: number; to: number; some?: true }[]; through: number; stopped?: string } | null;
export type Answer = { hits: { threadId: string; title: string; runnerId: string; seq: number; snippet: string }[]; words: string[]; computers: Computer[]; unread: string[]; leftOut: string[]; others?: true; more: boolean; unsure: number; capped?: 'time' | 'text'; cost: { reads: number; bytes: number; ms: number } };

export async function setup(t: TestContext) {
  process.env.RUNNER_KEY = OWNER;
  delete process.env.RUNNER_KEY_NEXT;
  process.env.CONVEX_SITE_URL = 'https://site.example';
  const b = memoryBackend();
  await b.ctx.db.insert('runnerKeys', { runnerId: MINI, keyHash: await sha256(MINI_KEY), name: 'mac-mini', createdAt: 1 });
  await b.ctx.db.insert('backendMarks', { name: 'limits-2026-11-07' });
  await b.ctx.db.insert('backendMarks', { name: 'limits-2026-11-07-done' });
  for (const [runnerId, name] of [[LAPTOP, 'Laptop'], [STUDIO, 'Studio'], [MINI, 'Mini']] as const) await b.ctx.db.insert('runners', { runnerId, name, version: '1', lastSeenAt: Date.now(), startedAt: new Date().toISOString(), draining: false, threadCount: 0 });
  await b.ctx.db.insert('archiveCounters', { name: 'rev', value: 5 });
  const blobs = new Map<string, Uint8Array>();
  const fetched: string[] = [];
  const logs: string[] = [];
  // What a test does as a file is read, or answers in its place.
  const on: { read?: (id: string) => Promise<Response | void> | Response | void; call?: (name: string) => void } = {};
  t.mock.method(console, 'log', (s: string) => void logs.push(s));
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
    const id = String(input).split('/').at(-1)!;
    fetched.push(id);
    const own = await on.read?.(id);
    if (own) return own;
    const m = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('Range') ?? '');
    const bytes = blobs.get(id);
    return bytes && m && b.hasFile(id) ? new Response(bytes.slice(Number(m[1]), Number(m[2]) + 1), { status: 206 }) : new Response(null, { status: 404 });
  });
  // The functions an action calls, one at a time, as each is a transaction of its own.
  let chain: Promise<unknown> = Promise.resolve();
  const calls: string[] = [];
  const alone = <R>(f: () => Promise<R>): Promise<R> => {
    const p = chain.then(f, f);
    chain = p.catch(() => undefined);
    return p;
  };
  const run = (ref: unknown, args: Record<string, unknown>) => {
    const [, mod, name] = String(ref).split('.');
    return alone(() => (calls.push(name!), on.call?.(name!), call(b.ctx, load(mod!)[name!], args)));
  };
  const search = (query: string, more: Record<string, unknown> = {}) => call({ runQuery: run, runMutation: run }, archive.search, { key: OWNER, runnerId: LAPTOP, query, ...more }) as Promise<Answer>;
  // As the Studio's agent, by default: another computer's thread.
  const read = (threadId: string, fromSeq: number, more: Record<string, unknown> = {}) => call({ runQuery: run, runMutation: run }, archive.readText, { key: OWNER, runnerId: STUDIO, asker: { threadId: ASKER }, threadId, fromSeq, ...more }) as Promise<Read>;
  return { b, blobs, fetched, logs, on, calls, alone, search, read };
}
/** Another computer on a key of its own, which shares nothing, its agents let search the others by the user's switch (or not). `as`: what it passes to ask as itself. */
export async function bruce(s: S, on = true) {
  const [key, runnerId] = ['tbr_bruce', 'bruce0000001'];
  await s.b.ctx.db.insert('runnerKeys', { runnerId, keyHash: await sha256(key), name: 'bruce', createdAt: 1 });
  await s.b.ctx.db.insert('runners', { runnerId, name: 'Bruce', version: '1', lastSeenAt: Date.now(), startedAt: new Date().toISOString(), draining: false, threadCount: 0 });
  const allow = (allowed: boolean) => call(s.b.ctx, archive.allowSearch, { key: OWNER, runnerId, allowed });
  if (on) await allow(true);
  return { key, runnerId, allow, as: { key, runnerId, elsewhere: true, asker: { threadId: ASKER } }, reads: { key, runnerId } };
}
export type S = Awaited<ReturnType<typeof setup>>;
export type Doc = { num: number; seq: number; text: string; ts?: number; piece?: number; kind?: string; tool?: string };
const tsOf = (d: Doc) => d.ts ?? T0 + d.seq * 60_000;

let made = 0;
// A segment of these, stored, its row as putSegment leaves it.
export async function segment(s: S, runnerId: string, docs: Doc[], o: { builtRev?: number; t0?: number; t1?: number | null } = {}): Promise<string> {
  const [t0, t1] = [o.t0 ?? 0, o.t1 ?? null];
  const w = new SegmentWriter({ runnerId, rules: 1, t0, t1, builtRev: o.builtRev ?? 3, buildSeq: ++made });
  let num = -1;
  for (const d of [...docs].sort((x, y) => x.num - y.num || x.seq - y.seq)) {
    if (d.num !== num) w.thread((num = d.num));
    w.add(d.seq, 0, tsOf(d), d.text);
  }
  const chunks: Buffer[] = [];
  const { runnerId: _r, t0: _0, t1: _1, builtRev, buildSeq, dictStart: _d, ...front } = w.finish((x) => void chunks.push(Buffer.from(x))).header;
  const bytes = new Uint8Array(Buffer.concat(chunks));
  const id = (await s.b.ctx.db.insert('archiveSegments', { runnerId, put: 'seeded', replaces: [], t0, t1, builtRev, buildSeq, parts: 1, bytes: bytes.length, at: made, front })) as string;
  const file = s.b.file(`seg${made}`, bytes.length);
  s.blobs.set(file, bytes);
  await s.b.ctx.db.insert('archiveSegmentFiles', { segmentId: id, part: 0, storageId: file, bytes: bytes.length });
  return id;
}
// A thread with a stored stretch for each of these, its files as an upload records them (`known`: with their own seqs).
export async function thread(s: S, threadId: string, runnerId: string, num: number, stretches: Doc[][][], o: { known?: boolean; key?: string } = {}): Promise<void> {
  const { b } = s;
  await call(b.ctx, sync.upsertThreads, { key: o.key ?? OWNER, threads: [{ threadId, runnerId, ...THREAD_BASICS, title: `Thread ${num}`, view: 'inbox', needsYou: false }] });
  let [files, bytes] = [0, 0];
  for (const parts of stretches) {
    const seqs = parts.flat().map((d) => d.seq);
    const [fromSeq, toSeq] = [Math.min(...seqs), Math.max(...seqs)];
    for (const [part, docs] of parts.entries()) {
      const blocks = docs.map((d): ArchiveBlock => ({ seq: d.seq, piece: d.piece ?? 0, ts: tsOf(d), kind: d.kind ?? 'user', ...(d.tool === undefined ? {} : { tool: d.tool }), z: d.text ? new Uint8Array(zlib.deflateRawSync(d.text)) : null, len: d.text.length }));
      const data = packFiles({ rules: 1, threadId, fromSeq, toSeq }, blocks, MIB)[0]!;
      const storageId = b.file(`text${num}-${fromSeq}-${part}`, data.length);
      s.blobs.set(storageId, data);
      await b.ctx.db.insert('archiveText', { threadId, runnerId, uploadedBy: runnerId, rev: 1, fromSeq, toSeq, part, parts: parts.length, storageId, bytes: data.length, events: docs.length, sha256: 'a'.repeat(64), rules: 1, format: ARCHIVE_FORMAT, at: 1, ...(o.known === false ? {} : seqsIn(data)) });
      files++;
      bytes += 4096;
    }
  }
  await b.ctx.db.insert('archiveMarks', { threadId, runnerId, throughSeq: Math.max(...stretches.flat(2).map((d) => d.seq)), rules: 1, rev: 1, updatedAt: 1 });
  await b.ctx.db.insert('archiveNums', { threadId, num });
  await b.ctx.db.insert('archiveUsage', { runnerId, bytes, files, allowed: true });
}
export const fine = (to = Date.now()) => ({ to, gaps: [], threads: [] });
export const report = async (s: S, runnerId: string, r: unknown, taken?: number) => {
  const after = s.b.rows('archiveReports').find((x) => x.runnerId === runnerId)?.at;
  assert.ok('at' in (await call(s.b.ctx, archive.indexReport, { key: OWNER, runnerId, report: r, ...(after === undefined ? {} : { after }), ...(taken === undefined ? {} : { taken }) })));
};
export const where = (a: Answer) => a.hits.map((h) => `${h.threadId[0]}${h.seq}`).sort();
// A thread of single-event stretches, one word in all of them, and its segment.
export const events = (num: number, n: number, word = 'apple'): Doc[] => Array.from({ length: n }, (_, seq) => ({ num, seq, text: `${word} e${seq}x` }));
export async function simple(s: S, threadId = T, runnerId = LAPTOP, num = 7, n = 3): Promise<string> {
  const docs = events(num, n);
  await thread(s, threadId, runnerId, num, docs.map((d) => [[d]]));
  return segment(s, runnerId, docs);
}
