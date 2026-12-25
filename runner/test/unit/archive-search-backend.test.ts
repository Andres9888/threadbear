// archive:search (convex/archiveSearch.ts, API 178) as the deployment runs
// it: its queries and mutations one at a time on the in-memory backend, the
// stored files read by range over a faked fetch. What a snippet may show is
// archiveGuard.ts's to say, asked here through a whole search.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { claimMove } from '../helpers/move-claim.ts';
import { call, THREAD_BASICS } from '../helpers/convex-memory.ts';
import { ARCHIVE_FORMAT, packFiles } from '../../src/archive-format.ts';
import { saidLines, type Computer } from '../../src/archive-said.ts';
import { ElsewhereSearch, writeElsewhere, type FarBackend } from '../../src/archive-elsewhere.ts';
import { nullLogger } from '../../src/log.ts';
import { OWNER, MINI_KEY, LAPTOP, STUDIO, MINI, T, U, HOUR, MIB, ASKER, T0, sync, moves, archive, archiveSearch, noteTaken, SEARCH_BUDGET, type Answer, setup, type S, segment, thread, fine, report, where, events, simple, bruce } from '../helpers/archive-memory.ts';

test('it finds the text of every computer that has any, says which, and never the thread that asks', async (t) => {
  const s = await setup(t);
  await simple(s);
  await simple(s, U, STUDIO, 8, 2);
  await report(s, LAPTOP, fine());
  const a = await s.search('apple');
  assert.deepEqual(where(a), ['10', '11', '12', '20', '21']);
  assert.deepEqual([a.hits.find((h) => h.threadId === U)?.title, a.words, a.unread, a.more, a.unsure], ['Thread 8', ['apple'], [], false, 0]);
  assert.match(a.hits[0]!.snippet, /^apple e\dx$/);
  assert.deepEqual(a.computers.map((c) => [c.name, c.segments, c.searched, c.heard !== undefined]), [['Laptop', 1, 1, true], ['Studio', 1, 1, false], ['Mini', 0, 0, true]]);
  assert.match(saidLines(a, Date.now()).join('\n'), /^Searched: Laptop to .*\nNot known what may be missing: Studio\.\nNot searched, as thread search is off or not allowed there: Mini\.$/);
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

test("it's the owner's, or a runner key's the owner lets, with its bounds", async (t) => {
  const s = await setup(t);
  const kind = (p: Promise<unknown>) => p.then(() => 'ok', (e: { data?: { kind?: string } }) => e.data?.kind);
  assert.equal(await kind(s.search('apple', { key: MINI_KEY, runnerId: MINI })), 'searchOff');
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
  assert.equal((await s.search('apple')).computers[0]!.segments, 0, 'not live any more');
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
    return [where(a), a.computers.filter((c) => c.off && c.name !== 'Studio').map((c) => c.name), s.fetched.some((f) => !laptops.has(f))];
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
  assert.deepEqual([used(s, 'owner'), used(s, 'owner', 'day')], [least, { ...least, searches: 1 }]);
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
  let as: Record<string, unknown> = {};
  const why = () => s.search('apple', as).then(() => 'ok', (e: { data: { kind: string; message: string } }) => `${e.data.kind}: ${e.data.message}`);
  const its = await bruce(s);
  for (const [key, most] of [['owner', SEARCH_BUDGET.owner], [`key:${s.b.rows('runnerKeys').at(-1)!._id}`, SEARCH_BUDGET.key], ['keys', SEARCH_BUDGET.keys]] as const) {
    as = key === 'owner' ? {} : its.as;
    for (const w of ['hour', 'day'] as const) {
      for (const what of ['reads', 'bytes'] as const) {
        const over = { [what]: most[w][what] - MOST[what] + 1 };
        await seed(key, w === 'hour' ? over : {}, w === 'day' ? over : {});
        s.fetched.length = 0;
        const said = await why();
        assert.match(said, new RegExp(`^rateLimited: .* this ${w}${key === 'keys' ? ", all the other computers' together" : ''}; again from 202\\d-`), said);
        assert.deepEqual([s.fetched, s.b.rows('archiveSearchUse').length], [[], 1]);
        // Just room for one.
        await seed(key, w === 'hour' ? { [what]: over[what]! - 1 } : {}, w === 'day' ? { [what]: over[what]! - 1 } : {});
        assert.equal(await why(), 'ok', `${key} ${w} ${what}`);
      }
    }
  }
  as = {};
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
  await assert.rejects(s.search('apple'), (e: { data?: { kind?: string; message?: string } }) => e.data?.kind === 'failed' && !/the query/.test(e.data.message!));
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
  const NONE = ['Mini', undefined, undefined, undefined];
  const moved = async (more = {}) => (await s.search('apple', more)).computers.map((c) => [c.name, c.moved?.n, c.moved?.more, c.moved?.some.map((x) => [x.id, x.title])]);
  assert.deepEqual(await moved(), [['Laptop', undefined, undefined, undefined], ['Studio', undefined, undefined, undefined], NONE]);
  // The switch alone, its rows still the Laptop's.
  await s.b.ctx.db.patch(s.b.rows('threads')[0]!._id, { runnerId: STUDIO });
  await s.b.ctx.db.patch(s.b.rows('archiveMarks')[0]!._id, { movedTo: STUDIO, movedAt: start });
  assert.deepEqual(await moved(), [['Laptop', undefined, undefined, undefined], ['Studio', 1, undefined, [[T, 'Thread 7']]], NONE]);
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
  assert.deepEqual(await of(), [undefined, undefined, undefined], '512 of them');
  await more(LAPTOP, 511);
  // The first, with its text to now, starts before all of them: dropped, and it would have been searched.
  const late = await s.search('apple', { since: T0 + 500 * HOUR });
  assert.deepEqual([late.computers[0]!.over, late.computers[0]!.from], [true, undefined]);
  assert.match(saidLines(late, Date.now()).join('\n'), /Laptop's index is in more pieces than one search looks in/);
  // All together: a share each, what one doesn't need left to the rest.
  for (const id of ['aaaaaaaaaaa1', 'aaaaaaaaaaa2', 'aaaaaaaaaaa3']) for (let i = 0; i < 520; i++) await more(id, i);
  const all = (await s.search('apple')).computers;
  assert.deepEqual(all.filter((c) => !c.off).map((c) => [c.over, c.segments]), Array.from({ length: 4 }, () => [true, 500]));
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
    // What was out as it moved is never sent: past the mark, a hole (addText).
    const next = (mark?.throughSeq ?? -1) + 1;
    if (mark) await ctx.db.patch(mark._id, { throughSeq: e.seq, rev: e.rev, runnerId: th.on, ...(e.seq > next ? { holes: [...(mark.holes ?? []), { from: next, to: e.seq - 1 }] } : {}) });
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

// ---- What an agent asks (API 181)

const kindOf = (p: Promise<unknown>) => p.then(() => 'ok', (e: { data?: { kind?: string } }) => e.data?.kind);
const agents = (s: S, query: string, more: Record<string, unknown> = {}) => s.search(query, { runnerId: STUDIO, elsewhere: true, asker: { threadId: ASKER }, ...more });

test("an agent's search reads nothing of the computer it's on, nor lists it, nor finds its own thread", async (t) => {
  const s = await setup(t);
  await simple(s);
  const laptops = new Set(s.blobs.keys());
  await simple(s, U, STUDIO, 8, 2);
  const a = await agents(s, 'apple');
  assert.deepEqual([where(a), a.computers.map((c) => c.name)], [['10', '11', '12'], ['Laptop', 'Mini']]);
  assert.ok(s.fetched.length && s.fetched.every((f) => laptops.has(f)), 'none of its files');
  assert.deepEqual((await agents(s, 'apple', { asker: { threadId: T } })).hits, []);
  assert.deepEqual((await agents(s, 'apple', { runners: [STUDIO] })).computers, []);
});

test("a thread outside content holds back is refused in Convex too, by its runner's word or by who its row says started it, with nothing read or counted", async (t) => {
  const s = await setup(t);
  await simple(s);
  const row = (startedBy: unknown) => call(s.b.ctx, sync.upsertThreads, { key: OWNER, threads: [{ threadId: ASKER, runnerId: STUDIO, ...THREAD_BASICS, title: 'Asks', view: 'inbox', needsYou: false, ...(startedBy ? { startedBy } : {}) }] });
  const both = async (asker: Record<string, unknown> = {}) => [await kindOf(agents(s, 'apple', { asker: { threadId: ASKER, ...asker } })), await kindOf(s.read(T, 0, { asker: { threadId: ASKER, ...asker } }))];
  assert.deepEqual(await both({ outside: 'email' }), ['outside', 'outside']);
  assert.deepEqual(await both({ outside: '' }), ['outside', 'outside'], 'whatever it says holds it');
  for (const by of [{ kind: 'runner', label: 'Email' }, { kind: 'tool', label: 'GitHub' }]) {
    await row(by);
    assert.deepEqual(await both(), ['outside', 'outside'], by.label);
  }
  assert.equal(await kindOf(s.search('apple', { runnerId: STUDIO, elsewhere: true })), 'badArgs', 'one that does not say who asks');
  assert.deepEqual([s.b.rows('archiveSearchUse'), s.fetched], [[], []]);
  for (const by of [undefined, { kind: 'thread', label: 'Another' }, { kind: 'runner', label: 'Recipes' }]) {
    await row(by);
    assert.deepEqual(await both(), ['ok', 'ok']);
  }
});

test("every active computer is named, one that never sent anything too; not a box, nor one whose key was revoked", async (t) => {
  const s = await setup(t);
  await simple(s);
  const add = (runnerId: string, more: Record<string, unknown> = {}) => s.b.ctx.db.insert('runners', { runnerId, name: runnerId, version: '1', lastSeenAt: 1, startedAt: new Date().toISOString(), draining: false, threadCount: 0, ...more });
  const key = (runnerId: string, name: string, more: Record<string, unknown> = {}) => s.b.ctx.db.insert('runnerKeys', { runnerId, keyHash: runnerId, name, createdAt: 1, ...more });
  await add('owners');
  await add('box', { box: { serviceId: 'x' } });
  await add('oldbox');
  await s.b.ctx.db.insert('boxes', { runnerId: 'oldbox', threadId: 'b', boxState: { kind: 'gone' } });
  await add('revoked');
  await key('revoked', 'Revoked', { revokedAt: 1 });
  await add('again');
  await key('again', 'x', { revokedAt: 1 });
  await key('again', 'x');
  await key('neverhere', 'Never here');
  const a = await agents(s, 'apple');
  assert.deepEqual(a.computers.map((c) => [c.name, c.off]), [['Laptop', undefined], ['again', true], ['Mini', true], ['Never here', true], ['owners', true]]);
  // The same ones, for the runner to know whether any shares.
  const others = async () => ((await call(s.b.ctx, archive.others, { key: OWNER, runnerId: STUDIO })) as { computers: { name: string; shares: boolean }[] }).computers;
  assert.deepEqual((await others()).map((c) => [c.name, c.shares]), a.computers.map((c) => [c.name, !c.off]));
  assert.deepEqual(await call(s.b.ctx, archive.others, { key: MINI_KEY, runnerId: MINI }), { computers: [], notLet: true });
  // None shares: one that says so, and one with nothing but marks.
  await report(s, LAPTOP, null);
  assert.ok((await others()).every((c) => !c.shares));
});

test("a thread that has moved is found by the computer it's on, and not at all by the one that asks, nor its text read", async (t) => {
  const s = await setup(t);
  await simple(s);
  await simple(s, U, LAPTOP, 8);
  // One row a computer.
  await s.b.ctx.db.delete(s.b.rows('archiveUsage').at(-1)!._id);
  await report(s, LAPTOP, fine());
  const its = new Set(s.b.rows('archiveText').filter((f) => f.threadId === T).map((f) => f.storageId));
  await call(s.b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: true });
  for (const id of [STUDIO, MINI]) assert.ok('at' in (await call(s.b.ctx, archive.indexReport, { key: id === MINI ? MINI_KEY : OWNER, runnerId: id, report: fine() })));
  const move = async (threadId: string, to: string) => {
    await s.b.ctx.db.patch(s.b.rows('threads').find((x) => x.threadId === threadId)!._id, { runnerId: to });
    await s.b.ctx.db.patch(s.b.rows('archiveMarks').find((x) => x.threadId === threadId)!._id, { runnerId: to, movedTo: to, movedAt: 1 });
  };
  await move(T, STUDIO);
  await move(U, MINI);
  s.fetched.length = 0;
  const a = await agents(s, 'apple');
  assert.deepEqual([...new Set(a.hits.map((h) => `${h.threadId[0]} ${h.runnerId}`))], [`2 ${MINI}`]);
  assert.ok(s.fetched.length && !s.fetched.some((f) => its.has(f)), s.fetched.join());
  // By the computers asked for, it's the one it's on that counts, though another's index had it.
  assert.deepEqual((await s.search('apple', { runnerId: STUDIO, runners: [LAPTOP] })).hits, []);
  assert.ok(!s.fetched.some((f) => its.has(f)));
  const both = (await s.search('apple', { runnerId: STUDIO, runners: [LAPTOP, MINI] })).hits;
  assert.deepEqual([...new Set(both.map((h) => `${h.threadId[0]} ${h.runnerId}`))], [`2 ${MINI}`]);
  // A search that's not an agent's finds it still.
  assert.ok((await s.search('apple', { runnerId: STUDIO })).hits.some((h) => h.threadId === T && h.runnerId === STUDIO));
});

test("however many boxes there have been, a computer after them is named; more rows than are looked at is said", async (t) => {
  const s = await setup(t);
  await simple(s);
  const add = (runnerId: string, more: Record<string, unknown> = {}) => s.b.ctx.db.insert('runners', { runnerId, name: runnerId, version: '1', lastSeenAt: 1, startedAt: 'x', draining: false, threadCount: 0, ...more });
  for (let i = 0; i < 600; i++) await add(`box${i}`, { box: { serviceId: 'x' } });
  await add('newmac');
  const others = async () => (await call(s.b.ctx, archive.others, { key: OWNER, runnerId: STUDIO })) as { computers: { name: string }[]; more?: true };
  const got = await others();
  assert.ok(got.computers.some((c) => c.name === 'newmac') && !got.more);
  const a = await agents(s, 'apple');
  assert.ok(a.computers.some((c) => c.name === 'newmac') && !a.others);
  // Boxes are never read; one from before their rows said so isn't named.
  for (let i = 0; i < 4500; i++) await add(`more${i}`, { box: { serviceId: 'x' } });
  await add('oldbox');
  await s.b.ctx.db.insert('boxes', { runnerId: 'oldbox', threadId: 'b', boxState: { kind: 'gone' } });
  assert.deepEqual(await others(), got);
  // So many of those that the computers after them aren't got to.
  for (let i = 0; i < 500; i++) {
    await add(`older${i}`);
    await s.b.ctx.db.insert('boxes', { runnerId: `older${i}`, threadId: 'b', boxState: { kind: 'gone' } });
  }
  assert.equal((await others()).more, true);
  assert.equal((await agents(s, 'apple')).others, true);
});

test('storage too slow: what it has within the time asked for, and nothing read after', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: T0 + 40 * 24 * HOUR });
  const s = await setup(t);
  await simple(s);
  let slow = 0;
  // Each file takes three seconds.
  s.on.read = () => void ((slow += 1), t.mock.timers.tick(3000));
  const a = await agents(s, 'apple', { withinMs: 8000 });
  assert.equal(a.capped, 'time');
  assert.ok(slow <= 4, `${slow} files`);
  assert.match(saidLines(a, Date.now()).join('\n'), /in time/);
  // As it was before, it has 20 s; and no caller gets more, or none at all.
  slow = 0;
  await s.search('apple', { runnerId: STUDIO });
  const usual = slow;
  slow = 0;
  await agents(s, 'apple', { withinMs: 1e9 });
  assert.equal(slow, usual);
  slow = 0;
  assert.equal((await agents(s, 'apple', { withinMs: -5 })).capped, 'time');
});

test('no read outlasts the time asked for', async (t) => {
  const s = await setup(t);
  await simple(s);
  const limits: number[] = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', (ms: number) => (limits.push(ms), timeout(ms)));
  await agents(s, 'apple', { withinMs: 3000 });
  assert.ok(limits.length && limits.every((ms) => ms > 0 && ms <= 3000), limits.join());
});

test('no word of a query in any log or error, for a good answer and each way it fails; nor of a read, or which thread', async (t) => {
  const WORD = 'zanzibarquux';
  const run = async (s: S, what: string, f: () => Promise<unknown>, kind: string) => {
    let error = '';
    const got = await f().then(() => 'ok', (e: Error & { data?: { kind?: string } }) => ((error = `${e.message} ${JSON.stringify(e.data)}`), e.data?.kind));
    assert.equal(got, kind, what);
    assert.doesNotMatch(s.logs.join('\n') + error, /zanzibar|quux|11111111|99999999|Thread 7|apple/i, what);
  };
  const s = await setup(t);
  await simple(s);
  const over = Array.from({ length: 40 }, (_, i) => `${WORD}${i}`).join(' ');
  await run(s, 'good', () => agents(s, `${WORD} apple`), 'ok');
  await run(s, 'too many words', () => agents(s, over, { mode: 'exact' }), 'tooManyWords');
  await run(s, 'outside', () => agents(s, WORD, { asker: { threadId: ASKER, outside: 'email' } }), 'outside');
  await run(s, 'bad dates', () => agents(s, WORD, { since: Infinity }), 'badArgs');
  await run(s, 'a good read', () => s.read(T, 0), 'ok');
  await run(s, 'a read of nothing', () => s.read(U, 0), 'ok');
  s.on.read = () => Promise.reject(new Error(`${WORD} apple`));
  await run(s, 'storage that throws', () => agents(s, `${WORD} apple`), 'ok');
  await run(s, 'a read, too', () => s.read(T, 0), 'ok');
  s.on.read = undefined;
  // A query of its own that throws the words back.
  for (const name of ['searchStart', 'searchLast']) {
    const was = archiveSearch[name]!.handler;
    archiveSearch[name]!.handler = () => Promise.reject(new Error(`no ${WORD} in apple`));
    await run(s, name, () => agents(s, `${WORD} apple`), 'failed');
    archiveSearch[name]!.handler = was;
  }
  await s.b.ctx.db.patch(s.b.rows('archiveSearchUse').find((r) => r.key === 'owner')!._id, { hour: { from: Date.now() - (Date.now() % HOUR), reads: 1e9, bytes: 0 } });
  await run(s, 'over what it may read', () => agents(s, WORD), 'rateLimited');
});

test('a read and a search counted together, whichever ends first, leave the budget at what was really read', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: T0 + 30 * 24 * HOUR + 5 * 60_000 });
  for (const [first, whose] of [['text', 'owner'], ['seg', 'owner'], ['text', 'key'], ['seg', 'key']] as const) {
    const s = await setup(t);
    await simple(s);
    const its = whose === 'key' ? await bruce(s) : undefined;
    // One starts and is held at its first file till the other is done.
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    let holding = true;
    s.on.read = async (id) => {
      if (holding && id.startsWith(first)) {
        holding = false;
        await held;
      }
    };
    const search = () => (its ? s.search('apple', its.as) : agents(s, 'apple'));
    const read = () => s.read(T, 0, its?.reads);
    const [slow, fast] = first === 'text' ? [read, search] : [search, read];
    const p = slow();
    while (holding) await new Promise((r) => setImmediate(r));
    await fast();
    release();
    await p;
    const lines = s.logs.flatMap((l) => Object.entries(JSON.parse(l) as Record<string, { reads: number; bytes: number }>));
    assert.deepEqual(lines.map(([k]) => k).sort(), ['archiveRead', 'archiveSearch']);
    const bytes = lines.reduce((n, [, l]) => n + l.bytes, 0);
    const reads = lines.reduce((n, [k, l]) => n + Math.max(k === 'archiveRead' ? 5 : 50, l.reads), 0);
    for (const key of its ? [`key:${s.b.rows('runnerKeys').at(-1)!._id}`, 'keys'] : ['owner']) assert.deepEqual([used(s, key).reads, used(s, key).bytes], [reads, bytes], `${first} ${key}`);
    assert.equal(s.b.rows('archiveSearchUse').length, its ? 2 : 1, 'the main computer and the others never write one row');
    t.mock.restoreAll();
  }
});

test("the runner's side of it on what Convex really answers: a hit, its thread opened, each refusal by its name", async (t) => {
  const s = await setup(t);
  await simple(s);
  await report(s, LAPTOP, fine());
  const asker = { threadId: ASKER };
  const backend = {
    search: ({ query, ...a }: { query: string }) => s.search(query, { runnerId: STUDIO, ...a }),
    read: ({ threadId, fromSeq, ...a }: { threadId: string; fromSeq: number }) => s.read(threadId, fromSeq, a),
    others: () => call(s.b.ctx, archive.others, { key: OWNER, runnerId: STUDIO }),
  } as unknown as FarBackend;
  const far = new ElsewhereSearch({ backend: () => backend, log: nullLogger, now: () => Date.now() });
  const say = async (query = 'apple', mode: 'ranked' | 'exact' = 'ranked') => {
    const w = writeElsewhere(await far.search(asker.threadId, { query, mode }), { mode, now: Date.now(), here: () => false, brief: (x) => x, label: (k) => k });
    return [w.list(10, 8000).text, ...w.lines].join('\n');
  };
  assert.match(await say(), new RegExp(`^${T}  Thread 7  \\[on Laptop; 2026-12-01\\]\\n   #\\d user, 2026-12-01 .*: apple e\\dx\\n[^]*\\nSearched: Laptop to .*Z\\.\\nNot searched, as thread search is off or not allowed there: Mini\\.$`));
  assert.deepEqual((await far.read(ASKER, { threadId: T, fromSeq: 1 }))!.events.map((e) => e.text), ['apple e1x', 'apple e2x']);
  assert.equal(await far.read(ASKER, { threadId: U, fromSeq: 1 }), null);
  assert.match(await say(Array.from({ length: 33 }, (_, i) => `w${i}`).join(' '), 'exact'), /the query has too many words for them/);
  await s.b.ctx.db.patch(s.b.rows('archiveSearchUse').find((r) => r.key === 'owner')!._id, { hour: { from: Date.now() - (Date.now() % HOUR), reads: 1e9, bytes: 0 } });
  assert.match(await say(), /searches there have read all they may this hour; again from (\d{4}-\d\d-\d\d )?\d\d:00Z\./);
  await assert.rejects(far.read(ASKER, { threadId: T, fromSeq: 1 }), /read all they may this hour; again from/);
  // Switched off there: known, and nothing asked for the next.
  await s.b.ctx.db.patch(s.b.rows('archiveSearchUse').find((r) => r.key === 'owner')!._id, { hour: { from: 0, reads: 0, bytes: 0 } });
  await report(s, LAPTOP, null);
  far.forget();
  await far.look();
  s.calls.length = 0;
  assert.match(await say(), /No other computer shares its threads for search \(as of .*Z\), so these weren't searched: Laptop, Mini\./);
  assert.deepEqual(s.calls, []);
});
