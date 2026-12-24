// archive:search (convex/archiveSearch.ts, API 178) as the deployment runs
// it: its queries and mutations one at a time on the in-memory backend, the
// stored files read by range over a faked fetch. What a snippet may show is
// archiveGuard.ts's to say, asked here through a whole search.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { claimMove } from '../helpers/move-claim.ts';
import { call, load, memoryBackend, THREAD_BASICS } from '../helpers/convex-memory.ts';
import { ARCHIVE_FORMAT, packFiles, seqsIn, type ArchiveBlock } from '../../src/archive-format.ts';
import { SegmentWriter } from '../../src/archive-segment-build.ts';
import { saidLines, type Computer } from '../../src/archive-said.ts';

const OWNER = 'owner-key';
const MINI_KEY = 'tbr_mac-mini';
const LAPTOP = 'laptop000001';
const STUDIO = 'studio000001';
const MINI = 'cb921b2447ea';
const T = '11111111-aaaa-4000-8000-000000000001';
const U = '22222222-bbbb-4000-8000-000000000002';
const HOUR = 3_600_000;
const MIB = 1024 * 1024;
const T0 = Date.UTC(2026, 11, 1);

const { sha256 } = load('lib') as { sha256: (s: string) => Promise<string> };
const sync = load('sync');
const moves = load('moves');
const archive = load('archive');
const archiveSearch = load('archiveSearch');
const { noteTaken } = load('archiveFiles') as unknown as { noteTaken: (ctx: unknown, runnerId: string, what: { from: number; to: number }) => Promise<number> };
const { SEARCH_BUDGET } = archiveSearch as { SEARCH_BUDGET: Record<'key' | 'all', Record<'hour' | 'day', { reads: number; bytes: number }>> };

type Answer = { hits: { threadId: string; title: string; runnerId: string; seq: number; snippet: string }[]; words: string[]; computers: Computer[]; unread: string[]; leftOut: string[]; others?: true; more: boolean; unsure: number; capped?: 'time' | 'text'; cost: { reads: number; bytes: number; ms: number } };

async function setup(t: TestContext) {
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
  return { b, blobs, fetched, logs, on, calls, alone, search };
}
type S = Awaited<ReturnType<typeof setup>>;
type Doc = { num: number; seq: number; text: string; ts?: number };
const tsOf = (d: Doc) => d.ts ?? T0 + d.seq * 60_000;

let made = 0;
// A segment of these, stored, its row as putSegment leaves it.
async function segment(s: S, runnerId: string, docs: Doc[], o: { builtRev?: number; t0?: number; t1?: number | null } = {}): Promise<string> {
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
async function thread(s: S, threadId: string, runnerId: string, num: number, stretches: Doc[][][], o: { known?: boolean; key?: string } = {}): Promise<void> {
  const { b } = s;
  await call(b.ctx, sync.upsertThreads, { key: o.key ?? OWNER, threads: [{ threadId, runnerId, ...THREAD_BASICS, title: `Thread ${num}`, view: 'inbox', needsYou: false }] });
  let [files, bytes] = [0, 0];
  for (const parts of stretches) {
    const seqs = parts.flat().map((d) => d.seq);
    const [fromSeq, toSeq] = [Math.min(...seqs), Math.max(...seqs)];
    for (const [part, docs] of parts.entries()) {
      const blocks = docs.map((d): ArchiveBlock => ({ seq: d.seq, piece: 0, ts: tsOf(d), kind: 'user', z: new Uint8Array(zlib.deflateRawSync(d.text)), len: d.text.length }));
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
const fine = (to = Date.now()) => ({ to, gaps: [], threads: [] });
const report = async (s: S, runnerId: string, r: unknown, taken?: number) => {
  const after = s.b.rows('archiveReports').find((x) => x.runnerId === runnerId)?.at;
  assert.ok('at' in (await call(s.b.ctx, archive.indexReport, { key: OWNER, runnerId, report: r, ...(after === undefined ? {} : { after }), ...(taken === undefined ? {} : { taken }) })));
};
const where = (a: Answer) => a.hits.map((h) => `${h.threadId[0]}${h.seq}`).sort();
// A thread of single-event stretches, one word in all of them, and its segment.
const events = (num: number, n: number, word = 'apple'): Doc[] => Array.from({ length: n }, (_, seq) => ({ num, seq, text: `${word} e${seq}x` }));
async function simple(s: S, threadId = T, runnerId = LAPTOP, num = 7, n = 3): Promise<string> {
  const docs = events(num, n);
  await thread(s, threadId, runnerId, num, docs.map((d) => [[d]]));
  return segment(s, runnerId, docs);
}

test('it finds the text of every computer that has any, says which, and never the thread that asks', async (t) => {
  const s = await setup(t);
  await simple(s);
  await simple(s, U, STUDIO, 8, 2);
  await report(s, LAPTOP, fine());
  const a = await s.search('apple');
  assert.deepEqual(where(a), ['10', '11', '12', '20', '21']);
  assert.deepEqual([a.hits.find((h) => h.threadId === U)?.title, a.words, a.unread, a.more, a.unsure], ['Thread 8', ['apple'], [], false, 0]);
  assert.match(a.hits[0]!.snippet, /^apple e\dx$/);
  assert.deepEqual(a.computers.map((c) => [c.name, c.segments, c.searched, c.heard !== undefined]), [['Laptop', 1, 1, true], ['Studio', 1, 1, false]]);
  assert.match(saidLines(a, Date.now()).join('\n'), /^Searched: Laptop to .*\nNot known what may be missing: Studio\.$/);
  assert.deepEqual(where(await s.search('apple', { exclude: [T] })), ['20', '21']);
  assert.deepEqual(where(await s.search('apple', { runners: [LAPTOP] })), ['10', '11', '12']);
  assert.deepEqual((await s.search('apple', { runners: [LAPTOP, LAPTOP] })).computers.map((c) => c.segments), [1], 'asked for twice, said once');
  assert.deepEqual(where(await s.search('e1x', { mode: 'exact' })), ['11', '21']);
  assert.deepEqual(where(await s.search('apple', { since: T0 + 60_000, until: T0 + 120_000 })), ['11', '21']);
  // One nobody has heard of: said, not passed over.
  const none = await s.search('apple', { runners: ['nobody'] });
  assert.deepEqual([none.hits, none.computers.map((c) => [c.name, c.segments, c.heard])], [[], [['nobody', 0, undefined]]]);
  assert.deepEqual((await s.search('...')).hits, []);
});

test("it's the owner's alone, with its bounds", async (t) => {
  const s = await setup(t);
  const kind = (p: Promise<unknown>) => p.then(() => 'ok', (e: { data?: { kind?: string } }) => e.data?.kind);
  assert.equal(await kind(s.search('apple', { key: MINI_KEY, runnerId: MINI })), 'forbidden');
  assert.equal(await kind(s.search('apple', { runnerId: MINI })), 'forbidden', 'one with a key of its own never asks on the main one');
  assert.equal(await kind(s.search('apple', { key: 'wrong' })), 'auth');
  for (const more of [{ since: Infinity }, { runners: ['no such id!'] }, { exclude: ['x y'] }, { runners: Array.from({ length: 51 }, (_, i) => `r${i}`) }, { exclude: Array.from({ length: 101 }, () => T) }]) assert.equal(await kind(s.search('apple', more)), 'badArgs', JSON.stringify(more).slice(0, 40));
  assert.equal(await kind(s.search('x'.repeat(4001))), 'badArgs');
  assert.deepEqual([s.b.rows('archiveSearchUse'), s.fetched, s.logs], [[], [], []], 'nothing counted or read');
});

test('its log line says who, when, how much and how long, and no word of what was asked or found', async (t) => {
  const s = await setup(t);
  await simple(s);
  await s.search('apple e1x');
  assert.equal(s.logs.length, 1);
  const { archiveSearch: l } = JSON.parse(s.logs[0]!) as { archiveSearch: Record<string, unknown> };
  assert.deepEqual(Object.keys(l).sort(), ['at', 'bytes', 'capped', 'ms', 'reads', 'runnerId', 'segments', 'who']);
  assert.deepEqual([l.who, l.runnerId, l.capped, l.reads], ['owner', LAPTOP, 'no', s.fetched.length]);
  assert.doesNotMatch(s.logs[0]!, /apple|e1x|Thread|11111111/);
});

test('text being taken out: nothing of it, between every two batches of every way out', async (t) => {
  const nothing = (a: Answer, of: string) => assert.deepEqual(a.hits.filter((h) => h.threadId === of), [], JSON.stringify(a.hits));
  await t.test('a drop from the middle', async (t) => {
    const s = await setup(t);
    await simple(s, T, LAPTOP, 7, 300);
    for (let i = 0; ; i++) {
      const r = await call(s.b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 10 });
      const a = await s.search('apple', { mode: 'exact', since: T0 });
      assert.deepEqual(a.hits.map((h) => h.seq).sort((x, y) => x - y), Array.from({ length: 10 }, (_, k) => k), 'what stays is found, past all the places that went');
      if (!r.more) {
        assert.ok(i > 0, 'in more than one batch');
        break;
      }
    }
  });
  await t.test('more of it than a search keeps the next best of: said', async (t) => {
    const s = await setup(t);
    await simple(s, T, LAPTOP, 7, 450);
    await call(s.b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 10 });
    const a = await s.search('apple', { mode: 'exact' });
    assert.deepEqual([a.hits, a.more], [[], true]);
  });
  await t.test('a purge of its runner', async (t) => {
    const s = await setup(t);
    await simple(s, T, STUDIO, 7, 30);
    const purge = sync.purgeRunnerRows as (ctx: unknown, id: string) => Promise<boolean>;
    for (let more = true, i = 0; more && i < 50; i++) {
      more = await call(s.b.ctx, { handler: (ctx: unknown) => purge(ctx, STUDIO) }, {});
      nothing(await s.search('apple'), T);
    }
  });
  await t.test('its search switched off', async (t) => {
    const s = await setup(t);
    await simple(s);
    await report(s, LAPTOP, null);
    const a = await s.search('apple');
    nothing(a, T);
    assert.deepEqual([a.computers[0]!.off, s.fetched], [true, []]);
  });
});

test('text taken out while it was being read is not shown', async (t) => {
  const ways: Record<string, (s: S) => Promise<unknown>> = {
    drop: (s) => call(s.b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 1 }),
    clear: (s) => s.b.ctx.db.insert('threadClears', { threadId: T, runnerId: LAPTOP, clearState: { kind: 'clearing', moving: true, retryAt: 1 }, clearStateTimers: [] }),
    off: (s) => report(s, LAPTOP, null),
    purge: (s) => call(s.b.ctx, { handler: (ctx: unknown) => (sync.purgeRunnerRows as (c: unknown, id: string) => Promise<boolean>)(ctx, LAPTOP) }, {}),
  };
  for (const [name, way] of Object.entries(ways)) {
    const s = await setup(t);
    await simple(s);
    let done: Promise<unknown> | undefined;
    s.on.read = async (id) => {
      // Its bytes are given all the same: a file stays readable for a moment.
      const bytes = s.blobs.get(id)!;
      if (id.startsWith('text')) await (done ??= s.alone(() => way(s)));
      return s.b.hasFile(id) ? undefined : new Response(bytes.slice(0), { status: 206 });
    };
    const a = await s.search('apple');
    assert.ok(done, name);
    assert.deepEqual([where(a), a.unsure], [name === 'drop' ? ['10'] : [], 0], name);
    t.mock.restoreAll();
  }
});

test('a segment replaced as it was being read still answers; one whose files have gone is said', async (t) => {
  const s = await setup(t);
  const id = await simple(s);
  let once = false;
  s.on.read = async () => {
    if (once) return;
    once = true;
    await s.alone(() => s.b.ctx.db.patch(id, { retireAt: Date.now() + 30_000 }));
  };
  assert.deepEqual(where(await s.search('apple')), ['10', '11', '12']);
  assert.deepEqual((await s.search('apple')).computers.map((c) => c.segments), [0], 'not live any more');
  // Live, and its file unreadable.
  await s.b.ctx.db.patch(id, { retireAt: undefined });
  s.on.read = (f) => (f.startsWith('seg') ? new Response(null, { status: 404 }) : undefined);
  const a = await s.search('apple');
  assert.deepEqual([a.hits, a.unread, a.computers[0]!.none], [[], [LAPTOP], true]);
  assert.match(saidLines(a, Date.now()).join(), /Part of Laptop's index couldn't be read/);
});

test("a computer that isn't allowed to share is said to be off, and none of its files are read", async (t) => {
  const s = await setup(t);
  await simple(s);
  const laptops = new Set(s.blobs.keys());
  const docs = events(8, 2);
  await thread(s, U, MINI, 8, docs.map((d) => [[d]]), { key: MINI_KEY });
  await segment(s, MINI, docs);
  const off = async () => {
    s.fetched.length = 0;
    const a = await s.search('apple');
    return [where(a), a.computers.filter((c) => c.off).map((c) => c.name), s.fetched.some((f) => !laptops.has(f))];
  };
  assert.deepEqual(await off(), [['10', '11', '12', '20', '21'], [], true]);
  await s.b.ctx.db.patch(s.b.rows('archiveUsage').find((u) => u.runnerId === MINI)!._id, { allowed: undefined });
  assert.deepEqual(await off(), [['10', '11', '12'], ['Mini'], false]);
  // Switched off after it had said what it holds, which goes then.
  await call(s.b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: true });
  assert.ok('at' in (await call(s.b.ctx, archive.indexReport, { key: MINI_KEY, runnerId: MINI, report: fine() })));
  assert.deepEqual(await off(), [['10', '11', '12', '20', '21'], [], true]);
  await call(s.b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: false });
  assert.deepEqual(s.b.rows('archiveReports').filter((r) => r.runnerId === MINI), []);
  assert.deepEqual(await off(), [['10', '11', '12'], ['Mini'], false]);
});

test('text being sent again is named in the answer, by its thread', async (t) => {
  const s = await setup(t);
  await simple(s);
  await report(s, LAPTOP, fine());
  await call(s.b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 1, keep: true });
  assert.deepEqual((await s.search('apple')).computers[0]!.missing, [{ why: 'again', n: 1, some: [{ id: T, title: 'Thread 7' }] }]);
});

test("a thread its computer names as missing isn't named once it's another's, or being cleared", async (t) => {
  const s = await setup(t);
  await simple(s);
  await simple(s, U, STUDIO, 8, 2);
  const missing = async () => (await s.search('apple')).computers.find((c) => c.name === 'Laptop')!.missing.map((m) => [m.n, m.some.map((x) => x.id)]);
  await report(s, LAPTOP, { ...fine(), threads: [{ why: 'sending', n: 2, from: 0, some: [{ id: T, from: 0 }, { id: U, from: 0 }] }] });
  assert.deepEqual(await missing(), [[1, [T]]], "one is the Studio's now");
  await s.b.ctx.db.insert('threadClears', { threadId: T, at: 1 });
  assert.deepEqual(await missing(), []);
});

test("a read that fails is tried once more, but not one that's gone", async (t) => {
  const s = await setup(t);
  await simple(s);
  const seen = new Map<string, number>();
  let answer: (n: number) => Response | void = (n) => (n === 1 ? new Response(null, { status: 503 }) : undefined);
  s.on.read = (id) => (seen.set(id, (seen.get(id) ?? 0) + 1), id.startsWith('text') ? answer(seen.get(id)!) : undefined);
  assert.deepEqual([where(await s.search('apple')), (await s.search('nothing')).unsure], [['10', '11', '12'], 0]);
  // Cut short is no answer either.
  seen.clear();
  answer = (n) => (n === 1 ? new Response(new Uint8Array(3), { status: 206 }) : undefined);
  assert.deepEqual(where(await s.search('apple')), ['10', '11', '12']);
  // Never: said, one count for each place.
  answer = () => new Response(null, { status: 503 });
  assert.deepEqual([(await s.search('apple')).hits, (await s.search('apple')).unsure], [[], 3]);
  seen.clear();
  answer = () => new Response(null, { status: 404 });
  assert.equal((await s.search('apple')).unsure, 3);
  assert.deepEqual((JSON.parse(s.logs.at(-1)!) as { archiveSearch: { unread?: unknown } }).archiveSearch.unread, { "a stored file's read answered N": 3 });
  assert.deepEqual([...seen].filter(([id]) => id.startsWith('text')).map(([, n]) => n), [1, 1, 1]);
});

test("a read given up on isn't tried again once it fails", async (t) => {
  const s = await setup(t);
  await simple(s);
  const slow = await simple(s, U, STUDIO, 8, 2);
  const its = s.b.rows('archiveSegmentFiles').find((f) => f.segmentId === slow)!.storageId;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: T0 + 30 * 24 * HOUR });
  let fail: (() => void) | undefined;
  s.on.read = (id) => (id === its ? new Promise((r) => (fail = () => r(new Response(null, { status: 503 })))) : undefined);
  const answer = s.search('apple');
  while (!fail) await new Promise((r) => setImmediate(r));
  // Past its share of the search's time, and well within all of it.
  t.mock.timers.tick(12_000);
  const a = await answer;
  assert.deepEqual([where(a), a.unread], [['10', '11', '12'], [STUDIO]]);
  fail();
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.equal(s.fetched.filter((id) => id === its).length, 1);
});

test('files from before their own seqs were stored, and rows from before anything said whose they were', async (t) => {
  const s = await setup(t);
  const docs = events(7, 40);
  // One stretch in 8 files, in order.
  await thread(s, T, LAPTOP, 7, [Array.from({ length: 8 }, (_, k) => docs.slice(k * 5, k * 5 + 5))], { known: false });
  for (const r of s.b.rows('archiveText')) await s.b.ctx.db.patch(r._id, { uploadedBy: undefined, rev: undefined });
  await segment(s, LAPTOP, docs);
  for (const seq of [0, 4, 5, 22, 39]) assert.deepEqual(where(await s.search(`e${seq}x`)), [`1${seq}`]);
});

// ---- What searches may read

const MOST = { reads: 1000, bytes: 24 * MIB };
const used = (s: S, key: string, w: 'hour' | 'day' = 'hour') => s.b.rows('archiveSearchUse').find((r) => r.key === key)?.[w] as { from: number; reads: number; bytes: number };
test('what a search may read is counted before it reads, and what it did read after', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: T0 + 30 * 24 * HOUR + 5 * 60_000 });
  const s = await setup(t);
  await simple(s);
  const during: unknown[] = [];
  s.on.read = () => void during.push(structuredClone(used(s, 'owner')));
  const a = await s.search('apple');
  assert.deepEqual(during[0], { from: T0 + 30 * 24 * HOUR, ...MOST });
  const least = { from: T0 + 30 * 24 * HOUR, reads: 50, bytes: a.cost.bytes };
  assert.ok(a.cost.reads < 50 && a.cost.bytes > 0);
  for (const key of ['owner', 'all']) for (const w of ['hour', 'day'] as const) assert.deepEqual(used(s, key, w), least, `${key} ${w}`);
  // The next hour starts afresh; the day goes on.
  t.mock.timers.tick(HOUR);
  await s.search('apple');
  assert.deepEqual([used(s, 'owner').reads, used(s, 'owner', 'day').reads], [50, 100]);
  // One that ends in the hour after it began takes nothing from that one.
  let ticked = false;
  s.on.read = async () => {
    if (ticked) return;
    ticked = true;
    t.mock.timers.tick(HOUR);
    await s.alone(() => s.b.ctx.db.patch(s.b.rows('archiveSearchUse').find((r) => r.key === 'owner')!._id, { hour: { from: T0 + 30 * 24 * HOUR + 2 * HOUR, reads: 70, bytes: 70 } }));
  };
  await s.search('apple').catch(() => undefined);
  assert.deepEqual([used(s, 'owner').reads, used(s, 'owner', 'day').reads], [70, 150]);
});

test('past what they may read, searches are refused with nothing read or counted, till the hour or the day is over', async (t) => {
  const now = T0 + 30 * 24 * HOUR + 22 * HOUR + 5 * 60_000;
  t.mock.timers.enable({ apis: ['Date'], now });
  const s = await setup(t);
  await simple(s);
  const hour = now - (now % HOUR);
  const day = now - (now % (24 * HOUR));
  const seed = async (key: string, h: object, d: object) => {
    for (const r of [...s.b.rows('archiveSearchUse')]) await s.b.ctx.db.delete(r._id);
    await s.b.ctx.db.insert('archiveSearchUse', { key, hour: { from: hour, reads: 0, bytes: 0, ...h }, day: { from: day, reads: 0, bytes: 0, ...d } });
  };
  const why = () => s.search('apple').then(() => 'ok', (e: { data: { kind: string; message: string } }) => `${e.data.kind}: ${e.data.message}`);
  for (const [key, most] of [['owner', SEARCH_BUDGET.key], ['all', SEARCH_BUDGET.all]] as const) {
    for (const w of ['hour', 'day'] as const) {
      for (const what of ['reads', 'bytes'] as const) {
        const over = { [what]: most[w][what] - MOST[what] + 1 };
        await seed(key, w === 'hour' ? over : {}, w === 'day' ? over : {});
        s.fetched.length = 0;
        const said = await why();
        assert.match(said, new RegExp(`^rateLimited: .* this ${w}${key === 'all' ? ', all together' : ''}; again from 2026-12-3\\d|^rateLimited: .* this ${w}`), said);
        assert.deepEqual([s.fetched, s.b.rows('archiveSearchUse').length], [[], 1]);
        // Just room for one.
        await seed(key, w === 'hour' ? { [what]: over[what]! - 1 } : {}, w === 'day' ? { [what]: over[what]! - 1 } : {});
        assert.equal(await why(), 'ok', `${key} ${w} ${what}`);
      }
    }
  }
  await seed('owner', { reads: 1e9 }, {});
  t.mock.timers.tick(HOUR);
  assert.equal(await why(), 'ok');
});

test('one that fails is counted at what it read, and logged as failed', async (t) => {
  const s = await setup(t);
  await simple(s);
  const was = archiveSearch.searchCheck.handler;
  t.after(() => (archiveSearch.searchCheck.handler = was));
  archiveSearch.searchCheck.handler = () => Promise.reject(new Error('the query failed'));
  await assert.rejects(s.search('apple'), /the query failed/);
  assert.equal(used(s, 'owner').reads, 50);
  assert.match(s.logs[0]!, /"capped":"failed"/);
});

test('more segments than a search has reads for: the newest are searched, and how far back is said', async (t) => {
  const s = await setup(t);
  await simple(s);
  const [seg] = s.b.rows('archiveSegments');
  const [file] = s.b.rows('archiveSegmentFiles');
  for (let i = 0; i < 520; i++) {
    const segmentId = await s.b.ctx.db.insert('archiveSegments', { runnerId: LAPTOP, put: 'x', replaces: [], t0: T0 + i * HOUR, t1: T0 + (i + 1) * HOUR, builtRev: 1, buildSeq: 1, parts: 1, bytes: 1, at: 1, front: seg!.front });
    await s.b.ctx.db.insert('archiveSegmentFiles', { segmentId, part: 0, storageId: file!.storageId, bytes: 1 });
  }
  const c = (await s.search('apple')).computers[0]!;
  assert.deepEqual([c.segments, c.searched, c.over, c.from], [512, 400, true, T0 + (520 - 400) * HOUR]);
  assert.ok(!('from' in (await s.search('apple', { since: T0 + 300 * HOUR })).computers[0]!), 'nor said of dates it did reach');
});

// U's best 30 places come first but for T's; the last of U's are gone, so a second batch makes up for them.
async function twoBatches(s: S): Promise<{ during: (f: () => Promise<unknown>) => void }> {
  // T's are the newest.
  const docs = events(7, 4).map((d) => ({ ...d, ts: T0 + 90 * 60_000 }));
  await thread(s, T, LAPTOP, 7, docs.map((d) => [[d]]));
  await segment(s, LAPTOP, docs);
  await simple(s, U, STUDIO, 8, 60);
  await call(s.b.ctx, archive.dropText, { key: OWNER, runnerId: STUDIO, threadId: U, fromSeq: 50 });
  let run: (() => Promise<unknown>) | undefined;
  s.on.read = async (id) => {
    if (!run || !id.startsWith('text') || s.calls.filter((c) => c === 'searchCheck').length < 3) return;
    const f = run;
    run = undefined;
    await s.alone(f);
  };
  return { during: (f) => void ((run = f), (s.calls.length = 0)) };
}

test('text taken out while a later batch is read is not shown either: every hit is asked for once more, all at one moment', async (t) => {
  const s = await setup(t);
  const { during } = await twoBatches(s);
  const ask = () => s.search('apple', { mode: 'exact' });
  assert.equal((await ask()).hits.filter((h) => h.threadId === T).length, 4);
  let went = false;
  during(async () => {
    went = true;
    await call(s.b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 0 });
  });
  const a = await ask();
  assert.ok(went, 'between two batches');
  assert.deepEqual([a.hits.filter((h) => h.threadId === T), a.hits.length], [[], 26]);
});

test("what a computer said is as it stands when the answer is given: a thread made private meanwhile isn't named, nor one it has said anew without", async (t) => {
  const missing = { ...fine(), threads: [{ why: 'sending', n: 2, from: T0, some: [{ id: T, from: T0 }, { id: U, from: T0 + HOUR }] }] };
  const at = async (way: (s: S) => Promise<unknown>, said: unknown = missing) => {
    t.mock.restoreAll();
    const s = await setup(t);
    await simple(s);
    await simple(s, U, STUDIO, 8, 2);
    await s.b.ctx.db.patch(s.b.rows('threads').find((x) => x.threadId === U)!._id, { runnerId: LAPTOP });
    await report(s, LAPTOP, said);
    let once: Promise<unknown> | undefined;
    s.on.read = async (id) => void (id.startsWith('text') && (await (once ??= s.alone(() => way(s)))));
    const a = await s.search('apple');
    assert.ok(once);
    return { c: a.computers.find((c) => c.name === 'Laptop')!, a };
  };
  const names = (c: Computer) => c.missing.map((m) => [m.why, m.n, m.some.map((x) => x.id)]);
  assert.deepEqual(names((await at(async () => undefined)).c), [['sending', 2, [T, U]]]);
  const drop = (s: S, id: string, keep?: true) => call(s.b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: id, fromSeq: 0, ...(keep ? { keep } : {}) });
  const gone = await at((s) => drop(s, T));
  assert.deepEqual([names(gone.c), gone.c.gaps, gone.c.again, JSON.stringify(gone.a).includes('Thread 7')], [[['sending', 1, [U]]], [], undefined, false]);
  // Taken out to be sent again: said, though it wasn't so as the search began.
  assert.deepEqual(names((await at((s) => drop(s, T, true), fine())).c), [['again', 1, [T]]]);
  // Another word of it, which no longer names T: the time it may be missing from is said, not whose it is.
  const anew = await at((s) => report(s, LAPTOP, { ...fine(), threads: [{ ...missing.threads[0]!, n: 1, some: [missing.threads[0]!.some[1]] }] }));
  assert.deepEqual([names(anew.c), anew.c.gaps], [[['sending', 1, [U]]], [{ from: T0, to: anew.c.to! }]]);
  // Off, or purged, meanwhile.
  assert.equal((await at((s) => report(s, LAPTOP, null))).c.off, true);
});

test('a thread that has just moved to a computer with nothing here yet: that computer is listed, as not known', async (t) => {
  const s = await setup(t);
  await simple(s);
  await report(s, LAPTOP, fine());
  await claimMove(s.b, T, STUDIO);
  assert.deepEqual(s.b.rows('archiveMarks').map((m) => m.runnerId), [LAPTOP], 'its mark is still to follow');
  const a = await s.search('apple');
  assert.deepEqual(a.hits, []);
  assert.match(saidLines(a, Date.now()).join('\n'), /Not known what may be missing: Studio\./);
});

test("a thread moved here: what was said in it before may be missing, and that's said from the switch on, by its computer and to when it's asked for", async (t) => {
  const s = await setup(t);
  const start = Date.now();
  await simple(s);
  await report(s, LAPTOP, fine());
  await report(s, STUDIO, fine());
  const moved = async (more = {}) => (await s.search('apple', more)).computers.map((c) => [c.name, c.moved?.n, c.moved?.more, c.moved?.some.map((x) => [x.id, x.title])]);
  assert.deepEqual(await moved(), [['Laptop', undefined, undefined, undefined], ['Studio', undefined, undefined, undefined]]);
  // The switch alone, its rows still the Laptop's.
  await s.b.ctx.db.patch(s.b.rows('threads')[0]!._id, { runnerId: STUDIO });
  await s.b.ctx.db.patch(s.b.rows('archiveMarks')[0]!._id, { movedTo: STUDIO, movedAt: start });
  assert.deepEqual(await moved(), [['Laptop', undefined, undefined, undefined], ['Studio', 1, undefined, [[T, 'Thread 7']]]]);
  assert.match(saidLines(await s.search('apple'), Date.now()).join('\n'), /May be missing: what was said before the move in 1 thread moved to Studio from another computer \(Thread 7\)\./);
  assert.deepEqual((await moved({ since: start }))[1]![1], undefined, 'asked only for since');
  assert.equal((await moved({ since: start - 1 }))[1]![1], 1);
  // Being cleared, or its computer sharing nothing, or not having said: never named.
  const { _id } = await s.b.ctx.db.insert('threadClears', { threadId: T, at: 1 }).then((_id: string) => ({ _id }));
  assert.deepEqual((await moved())[1]![1], undefined);
  await s.b.ctx.db.delete(_id);
  await report(s, STUDIO, null);
  assert.deepEqual((await moved())[1]![1], undefined);
  await s.b.ctx.db.delete(s.b.rows('archiveReports').find((r) => r.runnerId === STUDIO)!._id);
  assert.deepEqual((await moved({ runners: [STUDIO] }))[0]![1], undefined);
  await report(s, STUDIO, fine());
  // More of them than are listed.
  for (let i = 0; i < 21; i++) await s.b.ctx.db.insert('archiveMarks', { threadId: `x${i}`, runnerId: STUDIO, throughSeq: 1, movedTo: STUDIO, movedAt: start - 1 - i, updatedAt: 1 });
  assert.deepEqual((await moved())[1], ['Studio', 1, true, [[T, 'Thread 7']]]);
});

test("a computer in more pieces than one search takes, and more computers than it asks: said, whatever dates are asked for", async (t) => {
  const s = await setup(t);
  await simple(s);
  const [seg] = s.b.rows('archiveSegments');
  const more = (runnerId: string, i: number) => s.b.ctx.db.insert('archiveSegments', { runnerId, put: 'x', replaces: [], t0: T0 + i * HOUR, t1: T0 + (i + 1) * HOUR, builtRev: 1, buildSeq: 1, parts: 1, bytes: 1, at: 1, front: seg!.front });
  for (let i = 0; i < 511; i++) await more(LAPTOP, i);
  const of = async (o = {}) => (await s.search('apple', o)).computers.map((c) => c.over);
  assert.deepEqual(await of(), [undefined], '512 of them');
  await more(LAPTOP, 511);
  // The first, with its text to now, starts before all of them: dropped, and it would have been searched.
  const late = await s.search('apple', { since: T0 + 500 * HOUR });
  assert.deepEqual([late.computers[0]!.over, late.computers[0]!.from], [true, undefined]);
  assert.match(saidLines(late, Date.now()).join('\n'), /Laptop's index is in more pieces than one search looks in/);
  // All together: a share each, what one doesn't need left to the rest.
  for (const id of ['aaaaaaaaaaa1', 'aaaaaaaaaaa2', 'aaaaaaaaaaa3']) for (let i = 0; i < 520; i++) await more(id, i);
  const all = (await s.search('apple')).computers;
  assert.deepEqual(all.map((c) => [c.over, c.segments]), Array.from({ length: 4 }, () => [true, 500]));
  assert.equal((await s.search('apple')).others, undefined);
  for (let i = 0; i < 48; i++) await s.b.ctx.db.insert('archiveMarks', { threadId: `m${i}`, runnerId: `b${String(i).padStart(11, '0')}`, throughSeq: 1, updatedAt: 1 });
  const many = await s.search('apple');
  assert.deepEqual([many.computers.length, many.others], [50, true]);
  assert.match(saidLines(many, Date.now()).join('\n'), /Not every computer was searched/);
});

test('an answer is given though what it read could not be counted', async (t) => {
  const s = await setup(t);
  await simple(s);
  const was = archiveSearch.searchEnd.handler;
  t.after(() => (archiveSearch.searchEnd.handler = was));
  archiveSearch.searchEnd.handler = () => Promise.reject(new Error('changed by another'));
  assert.equal((await s.search('apple')).hits.length, 3);
  assert.equal(used(s, 'owner').reads, MOST.reads, 'as the most it might have');
  assert.match(s.logs.join(), /archiveSearchUncounted/);
});

test('text dated before 1970 is found when no date is asked for', async (t) => {
  const s = await setup(t);
  const docs = [{ num: 7, seq: 0, text: 'apple', ts: -5 * 60_000 }];
  await thread(s, T, LAPTOP, 7, [[docs]]);
  await segment(s, LAPTOP, docs);
  assert.deepEqual(where(await s.search('apple')), ['10']);
  assert.deepEqual(where(await s.search('apple', { since: 1 })), []);
});

// Two computers and their threads at random, by Convex's own functions: text
// sent, taken out to be sent again, or for good as its thread turns private or
// is removed; threads moved from one to the other and back, their rows
// following later; segments built again; and what each computer says of its
// index, at times come late. Searches go on between, with any of that
// happening between any two of their reads. What each answers is held to what
// Convex has as it's given: nothing is shown or named that may not be, and
// whatever isn't found, the answer says may be missing.
async function searchesAtRandom(t: TestContext, seed: number): Promise<{ hits: number; covered: number; during: number }> {
  t.mock.restoreAll();
  const s = await setup(t);
  const { ctx } = s.b;
  let x = seed * 2654435761;
  const rnd = () => ((x = (Math.imul(x ^ (x >>> 15), 2246822519) + 0x9e3779b9) | 0), ((x ^ (x >>> 13)) >>> 0) / 2 ** 32);
  const pick = <V>(xs: readonly V[]) => xs[Math.floor(rnd() * xs.length)]!;
  const log: string[] = [];
  const both = [LAPTOP, STUDIO];
  type Event = { seq: number; ts: number; by: string; rev: number; stored: boolean };
  type Thread = { id: string; num: number; on: string; events: Event[]; movedAt: number; hidden: boolean };
  const threads: Thread[] = [];
  let clock = Date.now() - 30 * 24 * HOUR;
  const segs: Record<string, { id: string; has: Set<Event> } | undefined> = {};
  const late: { runnerId: string; args: Record<string, unknown> }[] = [];
  const lastAt = (runnerId: string) => s.b.rows('archiveReports').find((r) => r.runnerId === runnerId)?.at as number | undefined;
  const markOf = (th: Thread) => s.b.rows('archiveMarks').find((m) => m.threadId === th.id);
  const row = async (th: Thread, e: Event) => {
    const { value } = s.b.rows('archiveCounters').find((c) => c.name === 'rev')!;
    e.rev = value + 1;
    e.stored = true;
    await ctx.db.patch(s.b.rows('archiveCounters').find((c) => c.name === 'rev')!._id, { value: e.rev });
    const text = `apple e${e.seq}x`;
    const data = packFiles({ rules: 1, threadId: th.id, fromSeq: e.seq, toSeq: e.seq }, [{ seq: e.seq, piece: 0, ts: e.ts, kind: 'user', z: new Uint8Array(zlib.deflateRawSync(text)), len: text.length }], MIB)[0]!;
    const storageId = s.b.file(`text${th.num}-${e.seq}-${e.rev}`, data.length);
    s.blobs.set(storageId, data);
    await ctx.db.insert('archiveText', { threadId: th.id, runnerId: th.on, uploadedBy: th.on, rev: e.rev, fromSeq: e.seq, toSeq: e.seq, part: 0, parts: 1, storageId, bytes: data.length, events: 1, sha256: 'a'.repeat(64), rules: 1, format: ARCHIVE_FORMAT, at: 1, first: e.seq, last: e.seq });
    const mark = markOf(th);
    if (mark) await ctx.db.patch(mark._id, { throughSeq: e.seq, rev: e.rev, runnerId: th.on });
    else await ctx.db.insert('archiveMarks', { threadId: th.id, runnerId: th.on, throughSeq: e.seq, rules: 1, rev: e.rev, updatedAt: 1 });
  };
  // Its own events: from its last move on.
  const own = (th: Thread) => th.events.filter((e) => e.by === th.on && e.ts > th.movedAt);
  const has = (th: Thread, e: Event) => e.stored && Boolean(segs[th.on]?.has.has(e)) && s.b.rows('archiveSegments').find((g) => g._id === segs[th.on]!.id)!.builtRev >= e.rev;
  const saying = (runnerId: string) => {
    const missing = threads.filter((th) => th.on === runnerId && !th.hidden).flatMap((th) => {
      const from = own(th).filter((e) => !has(th, e)).map((e) => e.ts);
      return from.length ? [{ id: th.id, from: Math.min(...from) }] : [];
    });
    const some = missing.filter(() => rnd() < 0.9);
    const usage = s.b.rows('archiveUsage').find((u) => u.runnerId === runnerId);
    return { key: OWNER, runnerId, report: { to: clock + 1, gaps: [], threads: missing.length ? [{ why: 'sending', n: missing.length, from: Math.min(...missing.map((m) => m.from)), some }] : [] }, taken: usage?.taken ?? 0, ...(lastAt(runnerId) === undefined ? {} : { after: lastAt(runnerId) }) };
  };
  const open = () => threads.filter((th) => !th.hidden);
  const drop = (th: Thread, fromSeq: number, keep: boolean) => call(ctx, archive.dropText, { key: OWNER, runnerId: th.on, threadId: th.id, fromSeq, ...(keep ? { keep } : {}) });
  const settled = (th: Thread) => markOf(th)?.runnerId === th.on || !markOf(th);
  const ops: Record<string, () => Promise<unknown>> = {
    say: async () => {
      const th = pick(open());
      // Nothing goes up over text of its that is still out.
      if (!settled(th) || own(th).some((e) => !e.stored)) return;
      const e = { seq: th.events.length, ts: (clock += 60_000), by: th.on, rev: 0, stored: true };
      th.events.push(e);
      await row(th, e);
    },
    out: async () => {
      const th = pick(open());
      const mine = own(th).filter((e) => e.stored);
      if (!settled(th) || !mine.length) return;
      const from = pick(mine).seq;
      await drop(th, from, true);
      for (const e of th.events) if (e.seq >= from) e.stored = false;
    },
    back: async () => {
      const th = pick(open());
      if (settled(th)) for (const e of own(th)) if (!e.stored) await row(th, e);
    },
    private: async () => {
      const th = pick(open());
      if (rnd() < 0.6 || !settled(th)) return;
      th.hidden = true;
      await drop(th, 0, false);
    },
    clear: async () => {
      const th = pick(open());
      if (rnd() < 0.6) return;
      th.hidden = true;
      await ctx.db.insert('threadClears', { threadId: th.id, at: 1 });
    },
    move: async () => {
      const th = pick(open());
      if (!settled(th) || (s.b.scheduled as { fn: string }[]).some((j) => j.fn.endsWith('rehomeRows'))) return;
      for (const m of s.b.rows('threadMoves')) await ctx.db.delete(m._id);
      const to = both.find((r) => r !== th.on)!;
      await claimMove(s.b, th.id, to);
      th.on = to;
      th.movedAt = clock;
    },
    rows: async () => {
      const jobs = s.b.scheduled as { fn: string; args: Record<string, unknown> }[];
      const i = jobs.findIndex((j) => j.fn.endsWith('rehomeRows'));
      if (i >= 0) await call(ctx, moves.rehomeRows, jobs.splice(i, 1)[0]!.args);
    },
    build: async () => {
      const runnerId = pick(both);
      const list = threads.filter((th) => th.on === runnerId && !th.hidden).flatMap((th) => own(th).filter((e) => e.stored).map((e) => ({ th, e })));
      if (!list.length) return;
      // Some left out at times, and said in the same moment (putCommit).
      const lacks = rnd() < 0.3 ? new Set([pick(list).e]) : new Set<Event>();
      const was = s.b.rows('archiveSegments').filter((g) => g.runnerId === runnerId && g.retireAt === undefined);
      const { value } = s.b.rows('archiveCounters').find((c) => c.name === 'rev')!;
      const put = list.filter(({ e }) => !lacks.has(e));
      if (!put.length) return;
      const id = await segment(s, runnerId, put.map(({ th, e }) => ({ num: th.num, seq: e.seq, ts: e.ts, text: `apple e${e.seq}x` })), { builtRev: value });
      for (const g of was) await ctx.db.patch(g._id, { retireAt: Date.now() + 30_000 });
      segs[runnerId] = { id, has: new Set(put.map(({ e }) => e)) };
      for (const e of lacks) await call(ctx, { handler: (c: unknown) => noteTaken(c, runnerId, { from: e.ts, to: e.ts + 1 }) }, {});
    },
    report: async () => {
      const runnerId = pick(both);
      const args = saying(runnerId);
      if (rnd() < 0.4) late.push({ runnerId, args });
      else await call(ctx, archive.indexReport, args);
    },
    late: async () => {
      if (late.length) await call(ctx, archive.indexReport, late.splice(Math.floor(rnd() * late.length), 1)[0]!.args);
    },
  };
  const some = ['say', 'say', 'say', 'out', 'back', 'back', 'move', 'rows', 'rows', 'build', 'build', 'build', 'report', 'report', 'report', 'late', 'private', 'clear'];
  let made_ = 0;
  const thread = async () => {
    const id = `${String(++made_).padStart(8, '0')}-aaaa-4000-8000-000000000001`;
    const on = pick(both);
    await call(ctx, sync.upsertThreads, { key: OWNER, threads: [{ threadId: id, runnerId: on, ...THREAD_BASICS, title: `Name${made_}.`, view: 'inbox', needsYou: false }] });
    await ctx.db.insert('archiveNums', { threadId: id, num: made_ });
    threads.push({ id, num: made_, on, events: [], movedAt: 0, hidden: false });
  };
  const act = async (during = '') => {
    if (open().length < 3) await thread();
    const name = pick(some);
    log.push(`${during}${name}`);
    await ops[name]!();
  };
  for (const r of both) await ctx.db.insert('archiveUsage', { runnerId: r, bytes: 0, files: 0, allowed: true });
  const count = { hits: 0, covered: 0, during: 0 };
  for (let i = 0; i < 6; i++) await thread();
  for (let i = 0; i < 60; i++) {
    for (let k = Math.floor(rnd() * 6); k >= 0; k--) await act();
    // As it was when the answer was made up.
    let then: Thread[] = [];
    s.on.call = (name) => {
      if (name === 'searchLast') then = structuredClone(threads);
    };
    s.on.read = async () => {
      if (rnd() > 0.15) return;
      count.during++;
      await s.alone(() => act('during: '));
    };
    const a = await s.search('apple', { mode: 'exact' });
    s.on.read = s.on.call = undefined;
    log.push('searched');
    const told = JSON.stringify(a);
    const why = (what: string) => `seed ${seed}: ${what}\n${log.slice(-40).join('\n')}\n${saidLines(a, Date.now()).join('\n')}\n${JSON.stringify(a.computers)}`;
    for (const th of then) {
      if (th.hidden) assert.ok(!told.includes(`Name${th.num}.`), why(`Name${th.num} is private or gone, and named`));
      for (const h of a.hits.filter((y) => y.threadId === th.id)) assert.ok(th.events[h.seq]!.stored, why(`Name${th.num} ${h.seq} is out, and shown`));
      if (th.hidden || a.more || a.unsure) continue;
      const c = a.computers.find((y) => y.runnerId === th.on);
      for (const e of th.events) {
        if (a.hits.some((h) => h.threadId === th.id && h.seq === e.seq)) {
          count.hits++;
          continue;
        }
        const said =
          !c || c.heard === undefined || c.cant || c.again || (c.to !== undefined && e.ts >= c.to) || c.gaps.some((g) => e.ts >= g.from && e.ts < g.to) || c.missing.some((m) => m.n > m.some.length || m.some.some((y) => y.id === th.id)) || Boolean(c.moved?.more || c.moved?.some.some((y) => y.id === th.id && e.ts < y.at));
        assert.ok(said, why(`Name${th.num} ${e.seq} isn't found, nor said to be missing`));
        count.covered++;
      }
    }
  }
  return count;
}

for (const seed of process.env.SEEDS?.split(',').map(Number) ?? [1, 2, 3, 4])
  test(`searches at random over what goes on meanwhile: nothing shown that may not be, and all that may be missing is said (${seed})`, async (t) => {
    const n = await searchesAtRandom(t, seed);
    assert.ok(n.hits > 40 && n.covered > 40 && n.during > 10, JSON.stringify(n));
  });
