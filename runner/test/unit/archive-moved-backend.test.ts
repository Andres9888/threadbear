// What a thread had before it moved to another computer, found by a search of
// the archive in the files Convex kept of it (convex/archiveSearch.ts olderOf,
// runner/src/archive-texts.ts searchOlder): moved and sent as the runners do
// it, on the in-memory backend.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { claimMove } from '../helpers/move-claim.ts';
import { call } from '../helpers/convex-memory.ts';
import { ARCHIVE_FORMAT, packFiles } from '../../src/archive-format.ts';
import { OLDER_LIMITS } from '../../src/archive-texts.ts';
import { OWNER, LAPTOP, STUDIO, MINI, MINI_KEY, T, U, MIB, T0, ASKER, moves, archive, setup, type S, type Doc, segment, thread, fine, report, where, events, simple } from '../helpers/archive-memory.ts';

const keyOf = (runnerId: string) => (runnerId === MINI ? MINI_KEY : OWNER);
const markOf = (s: S, id = T) => s.b.rows('archiveMarks').find((m) => m.threadId === id)!;
// A stretch sent by the runner a thread is with, as its uploader does.
async function send(s: S, runnerId: string, docs: Doc[], o: { id?: string; gap?: true } = {}): Promise<void> {
  const threadId = o.id ?? T;
  const [fromSeq, toSeq] = [docs[0]!.seq, docs.at(-1)!.seq];
  const data = packFiles({ rules: 1, threadId, fromSeq, toSeq }, docs.map((d) => ({ seq: d.seq, piece: 0, ts: d.ts ?? T0 + d.seq * 60_000, kind: 'user', z: new Uint8Array(zlib.deflateRawSync(d.text)), len: d.text.length })), MIB)[0]!;
  const storageId = s.b.file(`sent-${threadId}-${runnerId}-${fromSeq}-${s.blobs.size}`, data.length);
  s.blobs.set(storageId, data);
  await s.b.ctx.db.insert('archiveUploads', { ticketHash: storageId, runnerId, issuedAt: Date.now(), storageId, bytes: data.length });
  const got = await call(s.b.ctx, archive.addText, { key: keyOf(runnerId), runnerId, threadId, fromSeq, toSeq, rules: 1, format: ARCHIVE_FORMAT, events: docs.length, files: [{ storageId, sha256: crypto.createHash('sha256').update(data).digest('hex'), first: fromSeq, last: toSeq }], ...(o.gap ? { gap: true } : {}) });
  assert.ok('ok' in got, JSON.stringify(got));
}
// Its rows gone over too, or still to follow.
async function move(s: S, to: string, o: { id?: string; from?: string; private?: true; rows?: false } = {}): Promise<void> {
  for (const m of s.b.rows('threadMoves')) await s.b.ctx.db.delete(m._id);
  await claimMove(s.b, o.id ?? T, to, { fromKey: keyOf(o.from ?? LAPTOP), toKey: keyOf(to), ...(o.private ? { private: true } : {}) });
  if (o.rows !== false) await rows(s);
}
async function rows(s: S): Promise<void> {
  const jobs = s.b.scheduled as { fn: string; args: Record<string, unknown> }[];
  for (let i; (i = jobs.findIndex((j) => j.fn.endsWith('rehomeRows'))) >= 0; ) await call(s.b.ctx, moves.rehomeRows, jobs.splice(i, 1)[0]!.args);
}
const retire = async (s: S, ...ids: string[]) => {
  for (const id of ids) await s.b.ctx.db.patch(id, { retireAt: 1 });
};
const note = (seq: number, text = 'Moved from elsewhere'): Doc => ({ num: 7, seq, text });
// A thread of three events on the Laptop, moved to the Studio, the Laptop's index without it.
async function moved(t: TestContext): Promise<S> {
  const s = await setup(t);
  const seg = await simple(s);
  await s.b.ctx.db.insert('archiveUsage', { runnerId: STUDIO, bytes: 0, files: 0, allowed: true });
  for (const r of [LAPTOP, STUDIO]) await report(s, r, fine());
  await move(s, STUDIO);
  await retire(s, seg);
  return s;
}
const lines = (a: Awaited<ReturnType<S['search']>>) => a.computers.flatMap((c) => (c.moved ? [`${c.name} ${c.moved.n}${c.moved.more ? '+' : ''}`] : []));
const logged = (s: S) => (JSON.parse(s.logs.findLast((l) => l.startsWith('{"archiveSearch"'))!) as { archiveSearch: { older?: Record<string, number> } }).archiveSearch.older;

test("what a thread had before it moved is found, on the computer it's on now; that it may be missing is said till that computer has sent some of its own", async (t) => {
  const s = await moved(t);
  assert.deepEqual([markOf(s).movedRev, markOf(s).movedSeq], [1, 2]);
  for (const mode of ['ranked', 'exact'] as const) {
    const a = await s.search('apple', { mode });
    assert.deepEqual([where(a), a.hits[0]!.runnerId, a.hits[0]!.title, lines(a)], [['10', '11', '12'], STUDIO, 'Thread 7', ['Studio 1']], mode);
  }
  assert.deepEqual((await s.search('apple', { mode: 'exact' })).hits.map((h) => h.seq), [2, 1, 0], 'newest first');
  await send(s, STUDIO, [note(3)]);
  await segment(s, STUDIO, [note(3)], { builtRev: 9 });
  s.fetched.length = 0;
  const a = await s.search('apple e1x');
  assert.deepEqual([where(a), a.hits[0]!.seq, a.hits[0]!.snippet, lines(a), a.unsure, a.more], [['10', '11', '12'], 1, 'apple e1x', [], 0, false]);
  // Each file once, whole; and how much it took, with no word of what, or whose.
  const l = logged(s)!;
  assert.deepEqual([Object.keys(l), l.threads, l.whole, l.reads, s.fetched.filter((f) => f.startsWith('text')).length], [['threads', 'whole', 'reads', 'bytes', 'ms'], 1, 1, 3, 3]);
  assert.equal(l.bytes, s.b.rows('archiveText').filter((f) => f.toSeq < 3).reduce((n, f) => n + (f.bytes as number), 0));
  assert.doesNotMatch(s.logs.join(), /apple|Thread|11111111|e1x/);
  assert.deepEqual([a.cost.reads, s.b.rows('archiveSearchUse')[0]!.hour.reads >= a.cost.reads], [s.fetched.length, true]);
  // The dates asked for, by each event's own; and never the thread that asks, or one left out.
  assert.deepEqual(where(await s.search('apple', { since: T0 + 60_000, until: T0 + 120_000 })), ['11']);
  for (const more of [{ exclude: [T] }, { asker: { threadId: T } }, { runners: [LAPTOP] }, { elsewhere: true, runnerId: STUDIO, asker: { threadId: ASKER } }]) {
    s.fetched.length = 0;
    assert.deepEqual([(await s.search('apple', more)).hits, s.fetched.filter((f) => f.startsWith('text')), logged(s)], [[], [], undefined], JSON.stringify(more));
  }
});

test("once a thread has moved, its old computer's late text is refused, on the main key too; and so is its taking any out", async (t) => {
  const s = await moved(t);
  const had = [markOf(s), s.b.rows('archiveText').length];
  for (const rowsFrom of [STUDIO, LAPTOP]) {
    // The mark and its files with the new computer, or still to follow.
    await s.b.ctx.db.patch(markOf(s)._id, { runnerId: rowsFrom });
    await assert.rejects(send(s, LAPTOP, [note(3, 'apple late')]), /not this runner's thread/);
    for (const [fn, more] of [[archive.dropText, { fromSeq: 0 }], [archive.dropText, { fromSeq: 1, keep: true }], [archive.textThread, {}]] as const) {
      assert.deepEqual(await call(s.b.ctx, fn, { key: OWNER, runnerId: LAPTOP, threadId: T, ...more }), { refused: "not this runner's thread" });
    }
  }
  await s.b.ctx.db.patch(markOf(s)._id, { runnerId: STUDIO });
  assert.deepEqual([markOf(s), s.b.rows('archiveText').length], had);
  assert.deepEqual(lines(await s.search('apple')), ['Studio 1']);
  // The new one's go on.
  assert.equal((await call(s.b.ctx, archive.textThread, { key: OWNER, runnerId: STUDIO, threadId: T })).throughSeq, 2);
  await send(s, STUDIO, [note(3)]);
});

test('the old computer still has it in its index: each event once', async (t) => {
  const s = await setup(t);
  await simple(s, T, LAPTOP, 7, 6);
  await s.b.ctx.db.insert('archiveUsage', { runnerId: STUDIO, bytes: 0, files: 0, allowed: true });
  for (const r of [LAPTOP, STUDIO]) await report(s, r, fine());
  await move(s, STUDIO, { rows: false });
  for (const [mode, n] of [['ranked', 4], ['exact', 6]] as const) {
    const a = await s.search('apple', { mode });
    assert.deepEqual([a.hits.length, new Set(a.hits.map((h) => h.seq)).size, a.more], [n, n, mode === 'ranked'], mode);
  }
});

test("the end the old computer never sent: said to be missing, before the new one sends and after", async (t) => {
  // Sent to 2, and the note is at 5.
  const s = await moved(t);
  assert.deepEqual(lines(await s.search('apple')), ['Studio 1'], 'no hole yet');
  await send(s, STUDIO, [note(5), note(6)], { gap: true });
  assert.deepEqual(markOf(s).holes, [{ from: 3, to: 4 }]);
  const a = await s.search('apple');
  assert.deepEqual([where(a), lines(a)], [['10', '11', '12'], ['Studio 1']]);
});

test('taken out to be sent again as it moved, and never sent: said to be missing', async (t) => {
  const s = await setup(t);
  const seg = await simple(s, T, LAPTOP, 7, 5);
  await s.b.ctx.db.insert('archiveUsage', { runnerId: STUDIO, bytes: 0, files: 0, allowed: true });
  for (const r of [LAPTOP, STUDIO]) await report(s, r, fine());
  await call(s.b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 2, keep: true });
  await move(s, STUDIO);
  await retire(s, seg);
  assert.equal(markOf(s).movedSeq, 1);
  await send(s, STUDIO, [note(5)], { gap: true });
  const a = await s.search('apple');
  assert.deepEqual([where(a), lines(a)], [['10', '11'], ['Studio 1']]);
});

test('a hole the new computer has later, in its own text, says nothing of what was before', async (t) => {
  const s = await moved(t);
  await send(s, STUDIO, [note(3)]);
  await send(s, STUDIO, [note(6)], { gap: true });
  assert.deepEqual([markOf(s).holes, lines(await s.search('apple'))], [[{ from: 4, to: 5 }], []]);
});

test('on to a third computer, and back to the first: all of it from before the last move is found', async (t) => {
  const s = await moved(t);
  await send(s, STUDIO, [note(3, 'apple moved from the Laptop')]);
  await call(s.b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: true });
  assert.ok('at' in (await call(s.b.ctx, archive.indexReport, { key: MINI_KEY, runnerId: MINI, report: fine() })));
  await move(s, MINI, { from: STUDIO });
  await send(s, MINI, [note(4, 'apple moved from the Studio')]);
  const c = await s.search('apple', { mode: 'exact', runners: [MINI] });
  assert.deepEqual([where(c), lines(c), c.hits[0]!.runnerId], [['10', '11', '12', '13'], [], MINI]);
  // Its own old text is no more in its index than the others': by who sent it, it would be passed over.
  await move(s, LAPTOP, { from: MINI });
  await send(s, LAPTOP, [note(5, 'apple moved from the Mini')]);
  await segment(s, LAPTOP, [note(5, 'apple moved from the Mini')], { builtRev: 9 });
  const a = await s.search('apple', { mode: 'exact' });
  assert.deepEqual([where(a), lines(a), new Set(a.hits.map((h) => h.runnerId)).size], [['10', '11', '12', '13', '14', '15'], [], 1]);
});

test("a move from before how far it went was kept: said as before, nothing of it read", async (t) => {
  const s = await moved(t);
  await send(s, STUDIO, [note(3)]);
  await s.b.ctx.db.patch(markOf(s)._id, { movedRev: undefined, movedSeq: undefined });
  s.fetched.length = 0;
  const a = await s.search('apple');
  assert.deepEqual([a.hits, lines(a), s.fetched, logged(s)], [[], ['Studio 1'], [], undefined]);
});

test('only what was sent by the move is read, by revision and by seq, and nothing past how far its text goes now', async (t) => {
  const s = await moved(t);
  const file = (seq: number) => s.b.rows('archiveText').find((f) => f.fromSeq === seq)!;
  await s.b.ctx.db.patch(file(1)._id, { rev: 2 });
  await send(s, STUDIO, [note(3)]);
  const a = await s.search('apple');
  assert.deepEqual([where(a), lines(a)], [['10', '12'], ['Studio 1']], 'and one passed over may be missing');
  // Half way through being taken out: the mark is down, its files still to go.
  await s.b.ctx.db.patch(markOf(s)._id, { throughSeq: 1 });
  s.fetched.length = 0;
  assert.deepEqual([where(await s.search('apple')), s.fetched], [['10'], [file(0).storageId]]);
  // A thread that isn't where its mark says it moved: none of it.
  await s.b.ctx.db.patch(s.b.rows('threads').find((x) => x.threadId === T)!._id, { runnerId: LAPTOP });
  assert.deepEqual((await s.search('apple')).hits, []);
});

test('how far it went goes with the rest of what the mark says of a move', async (t) => {
  const had = (s: S) => ['movedTo', 'movedAt', 'movedRev', 'movedSeq'].filter((k) => markOf(s)[k] !== undefined);
  const s = await moved(t);
  assert.equal(had(s).length, 4);
  await call(s.b.ctx, archive.dropText, { key: OWNER, runnerId: STUDIO, threadId: T, fromSeq: 2 });
  assert.deepEqual(had(s), []);
  t.mock.restoreAll();
  const p = await moved(t);
  await move(p, LAPTOP, { from: STUDIO, private: true });
  assert.deepEqual(had(p), []);
  // One its computer says came to it before, where the mark has another's.
  t.mock.restoreAll();
  const q = await moved(t);
  await q.b.ctx.db.patch(markOf(q)._id, { movedTo: LAPTOP });
  await call(q.b.ctx, archive.movedIn, { key: OWNER, runnerId: STUDIO, threads: [{ threadId: T, at: 5 }] });
  assert.deepEqual(had(q), ['movedTo', 'movedAt']);
});

test("nothing of it is shown once it's private, being cleared, taken out, or its computer shares nothing or has yet to say; nor when that comes as it's read", async (t) => {
  const ways: Record<string, (s: S) => Promise<unknown>> = {
    'being cleared': (s) => s.b.ctx.db.insert('threadClears', { threadId: T, at: 1 }),
    'made private': (s) => call(s.b.ctx, archive.dropText, { key: OWNER, runnerId: STUDIO, threadId: T, fromSeq: 0 }),
    'on to a private folder': (s) => move(s, LAPTOP, { from: STUDIO, private: true }),
    'rewound to its start': (s) => call(s.b.ctx, archive.dropText, { key: OWNER, runnerId: STUDIO, threadId: T, fromSeq: 0, keep: true }),
    'sharing off': (s) => report(s, STUDIO, null),
    'yet to say what it shares': (s) => s.b.ctx.db.delete(s.b.rows('archiveReports').find((r) => r.runnerId === STUDIO)!._id),
    'its files gone, others in their place': async (s) => {
      for (const f of s.b.rows('archiveText')) await s.b.ctx.db.patch(f._id, { storageId: s.b.file(`new-${f.fromSeq}`) });
    },
  };
  for (const [name, way] of Object.entries(ways)) {
    for (const when of ['searchStart', 'read', 'searchLast']) {
      t.mock.restoreAll();
      const s = await moved(t);
      await send(s, STUDIO, [note(3)]);
      let done = false;
      const once = async () => {
        if (!done) await ((done = true), way(s));
      };
      if (when === 'searchStart') await once();
      else if (when === 'read') s.on.read = () => s.alone(once);
      // The first query of all is over by then: only the last word is left.
      const fetch = globalThis.fetch;
      if (when === 'searchLast') {
        let n = 0;
        t.mock.method(globalThis, 'fetch', async (...a: Parameters<typeof fetch>) => {
          const got = await fetch(...a);
          const bytes = await got.arrayBuffer();
          if (++n === 3) await s.alone(once);
          return new Response(bytes, { status: got.status });
        });
      }
      const a = await s.search('apple');
      assert.ok(done && !a.hits.length, `${name}, by ${when}: ${where(a)}`);
      assert.deepEqual(lines(a).filter((l) => l.startsWith('Mini')), []);
    }
  }
});

test('moved again, or some of it taken out, as it was searched: said to be missing', async (t) => {
  for (const way of [(s: S) => move(s, LAPTOP, { from: STUDIO }), (s: S) => call(s.b.ctx, archive.dropText, { key: OWNER, runnerId: STUDIO, threadId: T, fromSeq: 2, keep: true })]) {
    t.mock.restoreAll();
    const s = await moved(t);
    await send(s, STUDIO, [note(3)]);
    assert.deepEqual(lines(await s.search('apple')), []);
    let done = false;
    s.on.read = () => s.alone(async () => void (done || ((done = true), await way(s))));
    assert.equal(lines(await s.search('apple')).length, 1);
  }
  // On to a computer that wasn't asked for: not shown either.
  t.mock.restoreAll();
  const o = await moved(t);
  let gone = false;
  o.on.read = () => o.alone(async () => void (gone || ((gone = true), await move(o, LAPTOP, { from: STUDIO }))));
  assert.deepEqual((await o.search('apple', { runners: [STUDIO] })).hits, []);
  assert.ok(gone);
  // There and back with nothing sent: as far as it was, on the computer it was on.
  t.mock.restoreAll();
  const s = await moved(t);
  await send(s, STUDIO, [note(3)]);
  let done = false;
  s.on.read = () =>
    s.alone(async () => {
      if (done) return;
      done = true;
      await s.b.ctx.db.patch(markOf(s)._id, { movedAt: markOf(s).movedAt + 5 });
    });
  assert.deepEqual(lines(await s.search('apple')), ['Studio 1']);
});

test("a file that can't be read, or no time for it: said, and every other hit is as it was", async (t) => {
  const s = await moved(t);
  await send(s, STUDIO, [note(3)]);
  await thread(s, U, LAPTOP, 8, events(8, 3).map((d) => [[d]]));
  await s.b.ctx.db.delete(s.b.rows('archiveUsage').at(-1)!._id);
  await segment(s, LAPTOP, events(8, 3), { builtRev: 9 });
  const lost = (s.b.rows('archiveText').find((f) => f.threadId === T && f.fromSeq === 1)!.storageId as string);
  s.on.read = (id) => (id === lost ? new Response(null, { status: 404 }) : undefined);
  const a = await s.search('apple');
  assert.deepEqual([where(a), lines(a), a.unsure, a.capped], [['10', '12', '20', '21', '22'], ['Studio 1'], 0, undefined]);
  // Its files slower than the time there is: what the index had is answered in time.
  const its = new Set(s.b.rows('archiveText').filter((f) => f.threadId === T).map((f) => f.storageId));
  const before = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => (its.has(url.split('/').at(-1)!) ? new Promise((_, no) => init.signal!.addEventListener('abort', () => no(init.signal!.reason))) : before(url, init)));
  const began = Date.now();
  const b = await s.search('apple', { withinMs: 1000 });
  assert.deepEqual([where(b), lines(b), b.capped], [['20', '21', '22'], ['Studio 1'], undefined]);
  assert.ok(Date.now() - began < 1000);
});

test('more older text than one search reads: the threads moved last come first, one too big is passed over, and what was left is said', async (t) => {
  const s = await moved(t);
  await send(s, STUDIO, [note(3)]);
  await thread(s, U, STUDIO, 8, events(8, 2).map((d) => [[d]]));
  await s.b.ctx.db.delete(s.b.rows('archiveUsage').at(-1)!._id);
  await s.b.ctx.db.patch(markOf(s, U)._id, { movedTo: STUDIO, movedAt: Date.now() + 5, movedRev: 1, movedSeq: 0 });
  const big = s.b.rows('archiveText').find((f) => f.threadId === U && f.fromSeq === 0)!;
  await s.b.ctx.db.patch(big._id, { bytes: OLDER_LIMITS.bytes + 1 });
  let a = await s.search('apple');
  assert.deepEqual([where(a), a.computers.find((c) => c.moved)?.moved?.some.map((x) => x.title)], [['10', '11', '12'], ['Thread 8']]);
  // Its files take all there is: none is left for the one that moved before it.
  await s.b.ctx.db.patch(big._id, { bytes: OLDER_LIMITS.bytes });
  a = await s.search('apple');
  assert.deepEqual([where(a), lines(a)], [[], ['Studio 2']]);
});

test('more threads that moved than are looked at: said, however many of those were searched', async (t) => {
  const s = await moved(t);
  await send(s, STUDIO, [note(3)]);
  for (let i = 0; i < 20; i++) await s.b.ctx.db.insert('archiveMarks', { threadId: `x${i}`, runnerId: STUDIO, throughSeq: 1, movedTo: STUDIO, movedAt: 1 + i, updatedAt: 1 });
  assert.deepEqual(lines(await s.search('apple')), ['Studio 0+']);
});

test("no thread that moved in the dates asked for: the same queries, reads and answer as if none ever had", async (t) => {
  const s = await moved(t);
  await send(s, STUDIO, [note(3)]);
  await segment(s, STUDIO, [note(3, 'Moved from elsewhere')], { builtRev: 9 });
  await thread(s, U, LAPTOP, 8, events(8, 6).map((d) => [[{ ...d, ts: Date.now() + 60_000 + d.seq }]]));
  await s.b.ctx.db.delete(s.b.rows('archiveUsage').at(-1)!._id);
  await segment(s, LAPTOP, events(8, 6).map((d) => ({ ...d, ts: Date.now() + 60_000 + d.seq })), { builtRev: 9 });
  const run = async () => {
    s.calls.length = s.fetched.length = 0;
    const { cost, ...a } = await s.search('apple moved', { since: markOf(s).movedAt ?? Date.now() });
    return { a: { ...a, computers: a.computers.map(({ heard: _, to: _t, ...c }) => c) }, reads: cost.reads, bytes: cost.bytes, calls: [...s.calls], fetched: [...s.fetched], older: logged(s) };
  };
  const withIt = await run();
  assert.equal(withIt.a.hits.length, 4);
  await s.b.ctx.db.patch(markOf(s)._id, { movedTo: undefined, movedAt: undefined, movedRev: undefined, movedSeq: undefined });
  assert.deepEqual(await run(), withIt);
  assert.equal(withIt.older, undefined);
});

test("what was before is shown as the old computer sent it, whatever the new one has of it: a value taken out stays out", async (t) => {
  const s = await setup(t);
  // The thread itself, with the value in it, goes over with the move, and is never sent (archive-upload.ts firstToSend, with its own tests).
  await thread(s, T, LAPTOP, 7, [[[note(0, 'apple token [secret removed] pear')]]]);
  await s.b.ctx.db.insert('archiveUsage', { runnerId: STUDIO, bytes: 0, files: 0, allowed: true });
  for (const r of [LAPTOP, STUDIO]) await report(s, r, fine());
  await move(s, STUDIO);
  await send(s, STUDIO, [note(1)]);
  assert.deepEqual((await s.search('apple')).hits.map((h) => h.snippet), ['apple token [secret removed] pear']);
  assert.deepEqual(s.b.rows('archiveText').filter((f) => f.fromSeq === 0).map((f) => f.uploadedBy), [LAPTOP]);
});
