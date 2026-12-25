// archive:readText (convex/archiveRead.ts, API 181) as the deployment runs
// it: what an agent reads of a thread on another computer. Whatever a search
// hides, this hides: one table of cases for both.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { packFiles } from '../../src/archive-format.ts';
import { readEvents } from '../../src/archive-texts.ts';
import { call } from '../helpers/convex-memory.ts';
import { archive, bruce, events, fine, LAPTOP, MIB, MINI, MINI_KEY, OWNER, report, segment, setup, simple, STUDIO, sync, T, T0, thread, U, type Doc, type Read, type S } from '../helpers/archive-memory.ts';

const seqs = (r: Read) => r && r.events.map((e) => e.seq);
const drop = (s: S, fromSeq: number, more: Record<string, unknown> = {}) => call(s.b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq, ...more });
const clearing = (s: S) => s.b.ctx.db.insert('threadClears', { threadId: T, runnerId: LAPTOP, clearState: { kind: 'clearing', moving: true, retryAt: 1 }, clearStateTimers: [] });
const purge = (s: S) => call(s.b.ctx, { handler: (ctx: unknown) => (sync.purgeRunnerRows as (c: unknown, id: string) => Promise<boolean>)(ctx, LAPTOP) }, {});
const toMini = async (s: S, sharing: 'yes' | 'off' | 'unsaid') => {
  await s.b.ctx.db.patch(s.b.rows('threads').find((x) => x.threadId === T)!._id, { runnerId: MINI });
  await s.b.ctx.db.patch(s.b.rows('archiveMarks').find((x) => x.threadId === T)!._id, { runnerId: MINI, movedTo: MINI, movedAt: 1 });
  if (sharing !== 'off') await call(s.b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: true });
  if (sharing === 'yes') assert.ok('at' in (await call(s.b.ctx, archive.indexReport, { key: MINI_KEY, runnerId: MINI, report: fine() })));
};

// What's done to T (events 0 to 2, on the Laptop), and which of them may be seen then: by a search, and by a read.
const CASES: [what: string, does: (s: S) => Promise<unknown>, left: number[]][] = [
  ['nothing', async () => {}, [0, 1, 2]],
  ['its computer said what it holds', (s) => report(s, LAPTOP, fine()), [0, 1, 2]],
  ['a drop from the middle', (s) => drop(s, 1), [0]],
  ['a drop to send it again', (s) => drop(s, 1, { keep: true }), [0]],
  ['all of it dropped to send again', (s) => drop(s, 0, { keep: true }), []],
  ['the same, of a computer that shares', async (s) => { await report(s, LAPTOP, fine()); await drop(s, 0, { keep: true }); }, []],
  ['made private: all of it dropped', (s) => drop(s, 0), []],
  ['its mark lowered, its files still there', (s) => s.b.ctx.db.patch(s.b.rows('archiveMarks')[0]!._id, { throughSeq: 1 }), [0, 1]],
  ['no mark', (s) => s.b.ctx.db.delete(s.b.rows('archiveMarks')[0]!._id), []],
  ['being cleared', clearing, []],
  ['its row gone', (s) => s.b.ctx.db.delete(s.b.rows('threads')[0]!._id), []],
  ['its computer purged', purge, []],
  ['thread search off there', (s) => report(s, LAPTOP, null), []],
  ['moved to a computer that shares', (s) => toMini(s, 'yes'), [0, 1, 2]],
  ["moved to one that isn't let share", (s) => toMini(s, 'off'), []],
  ["moved to one that hasn't said whether it shares", (s) => toMini(s, 'unsaid'), []],
  ['a computer that has yet to say, and has no index', async (s) => { for (const x of s.b.rows('archiveSegments')) await s.b.ctx.db.delete(x._id); }, []],
  ['one that has yet to say, its text sent since its index was built', async (s) => { for (const x of s.b.rows('archiveText')) await s.b.ctx.db.patch(x._id, { rev: 4 }); }, []],
  ["one that has yet to say, some of its text another computer's", async (s) => { await s.b.ctx.db.patch(s.b.rows('archiveText')[1]!._id, { uploadedBy: MINI }); }, [0, 2]],
];

for (const [what, does, left] of CASES) {
  // By an agent on the main computer's key, and by one on a computer with a key of its own: the main computer's threads are hidden from that one alike.
  for (const who of ['owner', 'key'] as const) test(`what a search shows of a thread is what can be read of it, on the ${who}'s: ${what}`, async (t) => {
    const s = await setup(t);
    const its = who === 'key' ? await bruce(s) : undefined;
    const read = (id: string, from: number) => s.read(id, from, its?.reads);
    await simple(s);
    await does(s);
    const found = (await s.search('apple', its?.as ?? { runnerId: STUDIO })).hits.filter((h) => h.threadId === T).map((h) => h.seq).sort();
    assert.deepEqual(found, left, 'found');
    const r = await read(T, 0);
    assert.deepEqual(seqs(r) ?? [], left, 'read');
    // Nothing of it: as if there were no such thread.
    if (!left.length) assert.equal(r, null);
    // Asked for by a later event, no more is said.
    for (const seq of [1, 2]) assert.deepEqual(seqs(await read(T, seq)) ?? [], left.filter((x) => x >= seq));
    assert.ok(!JSON.stringify(r).includes('https://'), 'never a link');
  });
  test(`the same, done while its text is being read: ${what}`, async (t) => {
    const s = await setup(t);
    await simple(s);
    let done: Promise<unknown> | undefined;
    s.on.read = async (id) => {
      const bytes = s.blobs.get(id)!;
      await (done ??= s.alone(() => does(s)));
      // A file stays readable for a moment.
      return s.b.hasFile(id) ? undefined : new Response(bytes.slice(0), { status: 206 });
    };
    const r = await s.read(T, 0);
    assert.ok(done);
    // From the first that may not be shown on, none is.
    assert.deepEqual(seqs(r) ?? [], left.filter((x, i) => x === i));
    if (!left.length) assert.equal(r, null);
  });
}

test("a thread there isn't, and one of the computer that asks: the same nothing", async (t) => {
  const s = await setup(t);
  await simple(s);
  assert.equal(await s.read(U, 0), null);
  assert.equal(await s.read(T, 0, { runnerId: LAPTOP }), null);
});

test("the owner's, or a runner key's the owner lets, with its bounds", async (t) => {
  const s = await setup(t);
  await simple(s);
  const kind = (p: Promise<unknown>) => p.then(() => 'ok', (e: { data?: { kind?: string } }) => e.data?.kind);
  assert.equal(await kind(s.read(T, 0, { key: MINI_KEY, runnerId: MINI })), 'searchOff');
  assert.equal(await kind(s.read(T, 0, { key: 'wrong' })), 'auth');
  for (const [id, seq, more] of [['x y', 0, {}], [T, -1, {}], [T, 1.5, {}], [T, 0, { toSeq: Infinity }], [T, 0, { charOffset: -1 }], [T, 0, { asker: { threadId: 'x y' } }]] as const) assert.equal(await kind(s.read(id, seq, more)), 'badArgs', JSON.stringify([id, seq, more]));
  assert.deepEqual([s.b.rows('archiveSearchUse'), s.fetched], [[], []]);
});

test('events it holds no text for are said, in the middle and at the end', async (t) => {
  const s = await setup(t);
  const docs = events(7, 6).filter((d) => d.seq < 2 || d.seq > 3);
  await thread(s, T, LAPTOP, 7, docs.map((d) => [[d]]));
  await segment(s, LAPTOP, docs);
  const mark = s.b.rows('archiveMarks')[0]!._id;
  await s.b.ctx.db.patch(mark, { holes: [{ from: 2, to: 3 }, { from: 5, to: 5, mixed: true }] });
  const r = (await s.read(T, 0))!;
  assert.deepEqual([seqs(r), r.holes, r.through, r.next, r.title, r.computer], [[0, 1, 4, 5], [{ from: 2, to: 3 }, { from: 5, to: 5, some: true }], 5, undefined, 'Thread 7', 'Laptop']);
  assert.deepEqual((await s.read(T, 0, { toSeq: 1 }))!.holes, []);
  assert.deepEqual((await s.read(T, 3, { toSeq: 3 }))!.holes, [{ from: 2, to: 3 }]);
  const past = (await s.read(T, 9))!;
  assert.deepEqual([past.events, past.through, past.holes], [[], 5, []]);
});

test('a long thread, and events longer than a page, are read on with nothing lost or said twice', async (t) => {
  const s = await setup(t);
  const long = (seq: number, piece: number, n: number): Doc => ({ num: 7, seq, piece, text: Array.from({ length: n }, (_, i) => `${seq}.${piece}.${i}😀`).join(' ') });
  // An event in two files, some small ones, a withheld one, and stretches of their own.
  const stretches: Doc[][][] = [
    [[{ num: 7, seq: 0, text: 'first' }, long(1, 0, 3000)], [long(1, 1, 2500), { num: 7, seq: 2, text: '', kind: 'withheld:secret', tool: 'Bash' }]],
    [[long(3, 0, 10), long(4, 0, 4000), long(4, 1, 1)]],
    ...Array.from({ length: 60 }, (_, i) => [[{ num: 7, seq: 5 + i, text: `small ${i}` }]]),
  ];
  for (const known of [true, false]) {
    if (!known) for (const f of s.b.rows('archiveText')) await s.b.ctx.db.patch(f._id, { first: undefined, last: undefined });
    else await thread(s, T, LAPTOP, 7, stretches);
    if (known) await segment(s, LAPTOP, [{ num: 7, seq: 0, text: 'first' }]);
    for (const maxChars of [undefined, 5001]) {
      const got = new Map<number, string>();
      let at: { seq: number; more: Record<string, unknown> } | undefined = { seq: 0, more: {} };
      for (let i = 0; at; i++) {
        assert.ok(i < 60, 'it always gets further');
        const r: NonNullable<Read> = (await s.read(T, at.seq, { ...at.more, ...(maxChars ? { maxChars } : {}) }))!;
        assert.ok(r.events.reduce((n, e) => n + e.text.length, 0) <= (maxChars ?? 24_000));
        for (const e of r.events) {
          assert.equal((got.get(e.seq) ?? '').length, e.from ?? 0, `event ${e.seq} goes on where it left off`);
          got.set(e.seq, (got.get(e.seq) ?? '') + e.text);
          assert.doesNotMatch(e.text, /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/, 'no half emoji');
        }
        at = r.next === undefined ? undefined : { seq: r.next, more: r.nextOffset ? { charOffset: r.nextOffset } : {} };
      }
      const want = new Map<number, string>();
      for (const d of stretches.flat(2)) want.set(d.seq, (want.get(d.seq) ?? '') + d.text);
      assert.deepEqual([...got], [...want]);
    }
  }
  const r = (await s.read(T, 2, { toSeq: 2 }))!;
  assert.deepEqual(r.events.map((e) => [e.kind, e.tool, e.text]), [['withheld:secret', 'Bash', '']]);
});

test('an event with more text than a read takes is said, and passed by', async (t) => {
  const s = await setup(t);
  await simple(s);
  const row = s.b.rows('archiveText').find((f) => f.fromSeq === 1)!;
  // As the header has it: 9 MiB of it, compressed.
  const data = s.blobs.get(row.storageId)!;
  const text = new TextDecoder().decode(data.subarray(12, 12 + new DataView(data.buffer, data.byteOffset).getUint32(8)));
  const h = JSON.parse(text) as { rows: number[][] };
  h.rows[0]![5] = 9 * MIB;
  const header = new TextEncoder().encode(JSON.stringify(h));
  const front = new Uint8Array(70_000);
  front.set(data.subarray(0, 8));
  new DataView(front.buffer).setUint32(8, header.length);
  front.set(header, 12);
  s.blobs.set(row.storageId, front);
  await s.b.ctx.db.patch(row._id, { bytes: 12 + header.length + 9 * MIB });
  const r = (await s.read(T, 1))!;
  assert.deepEqual([r.events.map((e) => [e.seq, e.big, e.text]), r.next, r.stopped], [[[1, true, '']], 2, 'text']);
  // Not said of it as something else is read first: that's given, and it's next.
  const from0 = (await s.read(T, 0))!;
  assert.deepEqual([seqs(from0), from0.next, from0.stopped], [[0], 1, 'text']);
});

test('a file that cannot be read: what came before it, where to go on, and that it failed', async (t) => {
  const s = await setup(t);
  await simple(s);
  const file = s.b.rows('archiveText').find((f) => f.fromSeq === 1)!.storageId;
  s.on.read = (id) => (id === file ? new Response(null, { status: 503 }) : undefined);
  const r = (await s.read(T, 0))!;
  assert.deepEqual([seqs(r), r.next, r.stopped], [[0], 1, 'fault']);
  const on = (await s.read(T, 1))!;
  assert.deepEqual([on.events, on.next, on.stopped], [[], 1, 'fault']);
  assert.match(s.logs.at(-1)!, /"unread":"a stored file's read answered N"/);
  // Its row there, its file gone.
  s.on.read = undefined;
  s.blobs.delete(file);
  assert.equal((await s.read(T, 1))!.stopped, 'fault');
});

test('read on from exactly where an event ended: nothing empty in between, and nothing called too big', async () => {
  const file = (first: number, docs: { seq: number; text: string }[]) => {
    const data = packFiles({ rules: 1, threadId: T, fromSeq: first, toSeq: docs.at(-1)!.seq }, docs.map((d) => ({ seq: d.seq, piece: 0, ts: T0, kind: 'user', z: new Uint8Array(zlib.deflateRawSync(d.text)), len: d.text.length })), MIB)[0]!;
    return { id: `f${first}`, first, bytes: data.length, data };
  };
  const files = [file(0, [{ seq: 0, text: 'its words' }]), file(1, [{ seq: 1, text: 'the next' }])];
  const read = (o: Partial<Parameters<typeof readEvents>[1]>, fails?: string) =>
    readEvents(files, { fromSeq: 0, toSeq: 99, charOffset: 0, maxChars: 1000, reads: 40, bytes: MIB, ...o }, { late: () => false, read: async (f, a, b) => (f.id === fails ? Promise.reject(new Error('503')) : f.data.slice(a, b)) });
  // The next file fails: on from it, the event before it being all there.
  const first = await read({}, 'f1');
  assert.deepEqual([first.events.map((e) => e.seq), first.next, first.nextOffset, first.stopped], [[0], 1, undefined, 'fault']);
  // Asked for from the event's very end, as an answer from before this gave it.
  assert.deepEqual((await read({ charOffset: 9 })).events.map((e) => [e.seq, e.text]), [[1, 'the next']]);
  assert.deepEqual((await read({ charOffset: 9, toSeq: 0 })).events, []);
  for (let reads = 1; reads < 4; reads++) {
    const r = await read({ charOffset: 9, reads });
    assert.ok(r.events.every((e) => !e.big && e.text), JSON.stringify(r));
  }
});

test('storage too slow: what it has in its time, and nothing read after', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: T0 });
  const s = await setup(t);
  await simple(s);
  s.on.read = () => void t.mock.timers.tick(5000);
  const r = (await s.read(T, 0))!;
  assert.deepEqual([seqs(r), r.stopped, s.fetched.length], [[0, 1], 'time', 2]);
});

test('its log line says who, when, how much and how long, and neither what was read nor of which thread', async (t) => {
  const s = await setup(t);
  await simple(s);
  await s.read(T, 0);
  await s.read(U, 0);
  assert.equal(s.logs.length, 2);
  const [good, none] = s.logs.map((l) => (JSON.parse(l) as { archiveRead: Record<string, unknown> }).archiveRead);
  assert.deepEqual(Object.keys(good!).sort(), ['at', 'bytes', 'events', 'ms', 'reads', 'runnerId', 'who']);
  assert.deepEqual([good!.who, good!.runnerId, good!.reads, good!.events, none!.reads, none!.events], ['owner', STUDIO, 3, '3', 0, 'none']);
});
