// Text taken out of the archive is never shown again, however many runs the
// taking takes (convex/archiveGuard.ts, piece C's rule 1): each way out is
// asked about between every two of its batches, and again with whoever
// started it gone half way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimMove as claim } from '../helpers/move-claim.ts';
import { call, claimAndFinish, load, memoryBackend, THREAD_BASICS } from '../helpers/convex-memory.ts';
import { ARCHIVE_FORMAT } from '../../src/archive-format.ts';

const OWNER = 'owner-key';
const MINI_KEY = 'tbr_mac-mini';
const LAPTOP = 'laptop000001';
const STUDIO = 'studio000001';
const MINI = 'cb921b2447ea';
const T = '11111111-aaaa-4000-8000-000000000001';
const U = '22222222-bbbb-4000-8000-000000000002';
const MIN = 4096;
const SHA = 'a'.repeat(64);

const { sha256 } = load('lib') as { sha256: (s: string) => Promise<string> };
const sync = load('sync');
const moves = load('moves');
const archive = load('archive');
const { noteTaken, takenSince } = load('archiveFiles') as unknown as { takenSince: (ctx: unknown, runnerId: string, taken: number) => Promise<{ threads: unknown[]; spans: unknown[]; many?: number } | undefined>; noteTaken: (ctx: unknown, runnerId: string, what: { from: number; to: number } | { id: string }) => Promise<number> };
const guard = load('archiveGuard') as { placesShown: (ctx: unknown, places: unknown[], now: number) => Promise<({ threadId: string; files: { part: number }[] } | null)[]> };

async function setup() {
  process.env.RUNNER_KEY = OWNER;
  delete process.env.RUNNER_KEY_NEXT;
  process.env.CONVEX_SITE_URL = 'https://site.example';
  const b = memoryBackend();
  await b.ctx.db.insert('runnerKeys', { runnerId: MINI, keyHash: await sha256(MINI_KEY), name: 'mac-mini', createdAt: 1 });
  await b.ctx.db.insert('backendMarks', { name: 'limits-2026-11-07' });
  await b.ctx.db.insert('backendMarks', { name: 'limits-2026-11-07-done' });
  for (const runnerId of [LAPTOP, STUDIO, MINI]) await b.ctx.db.insert('runners', { runnerId, name: runnerId, version: '1', lastSeenAt: Date.now(), startedAt: new Date().toISOString(), draining: false, threadCount: 0 });
  await b.ctx.db.insert('archiveCounters', { name: 'rev', value: 5 });
  return b;
}
type B = Awaited<ReturnType<typeof setup>>;

// A thread of `n` seqs, a file each, all uploaded by `runnerId`, and its number.
async function threadOf(b: B, threadId: string, runnerId: string, num: number, n: number, key = OWNER): Promise<void> {
  await call(b.ctx, sync.upsertThreads, { key, threads: [{ threadId, runnerId, ...THREAD_BASICS, title: 'T', view: 'inbox', needsYou: false }] });
  for (let seq = 0; seq < n; seq++) await b.ctx.db.insert('archiveText', { threadId, runnerId, uploadedBy: runnerId, rev: 1, fromSeq: seq, toSeq: seq, part: 0, parts: 1, storageId: b.file(`${num}t${seq}`, 100), bytes: 100, events: 1, sha256: SHA, rules: 1, format: ARCHIVE_FORMAT, at: 1 });
  await b.ctx.db.insert('archiveMarks', { threadId, runnerId, throughSeq: n - 1, rules: 1, rev: 1, updatedAt: 1 });
  await b.ctx.db.insert('archiveNums', { threadId, num });
  const u = b.rows('archiveUsage').find((x) => x.runnerId === runnerId);
  if (u) await b.ctx.db.patch(u._id, { bytes: u.bytes + n * MIN, files: u.files + n });
  else await b.ctx.db.insert('archiveUsage', { runnerId, bytes: n * MIN, files: n, allowed: true });
}
const FRONT = { format: 1, tokenizer: 't', rules: 1, seed: 0, docs: 1, tokens: 1, slots: 1, postingsStart: 0, bytes: 100 };
const segment = async (b: B, runnerId: string, builtRev = 3, o: { retireAt?: number } = {}) => (await b.ctx.db.insert('archiveSegments', { runnerId, put: 'seeded', replaces: [], t0: 0, t1: null, builtRev, buildSeq: 1, parts: 1, bytes: 100, at: 1, front: FRONT, ...o })) as string;
// Which of these seqs of a thread number may be shown, by what the segment says.
async function shown(b: B, seg: string, num: number, seqs: number[], now = Date.now()): Promise<number[]> {
  const got = await call(b.ctx, { handler: (ctx: unknown) => guard.placesShown(ctx, seqs.map((seq) => ({ segment: seg, num, seq })), now) }, {});
  return seqs.filter((_, i) => got[i] !== null);
}
type Job = { fn: string; args: Record<string, unknown> };
// The next scheduled run of one of these, run; false once none waits.
async function step(b: B, names: Record<string, { [fn: string]: unknown }>): Promise<boolean> {
  const jobs = b.scheduled as Job[];
  const i = jobs.findIndex((j) => Object.keys(names).some((n) => j.fn.endsWith(n)));
  if (i < 0) return false;
  const [job] = jobs.splice(i, 1);
  const name = Object.keys(names).find((n) => job!.fn.endsWith(n))!;
  await call(b.ctx, names[name]![name] as never, job!.args);
  return true;
}
const mark = (b: B, threadId: string) => b.rows('archiveMarks').find((m) => m.threadId === threadId);
const text = (b: B, threadId: string) => b.rows('archiveText').filter((r) => r.threadId === threadId);
const usage = (b: B, runnerId: string) => b.rows('archiveUsage').find((u) => u.runnerId === runnerId)?.bytes ?? 0;
async function add(b: B, runnerId: string, threadId: string, fromSeq: number, toSeq: number, o: { gap?: true } = {}) {
  const url = await call(b.ctx, archive.textUploadUrl, { key: OWNER, runnerId });
  const id = b.file(`up${fromSeq}-${toSeq}-${b.rows('archiveUploads').length}`, 100);
  assert.equal(await claimAndFinish(b.ctx, archive.claimTextUpload, archive.finishTextUpload, { ticket: new URL(url).searchParams.get('ticket'), storageId: id, bytes: 100 }), true);
  return call(b.ctx, archive.addText, { key: OWNER, runnerId, threadId, fromSeq, toSeq, rules: 1, format: ARCHIVE_FORMAT, events: 1, files: [{ storageId: id, sha256: SHA }], ...o });
}
const drop = (b: B, threadId: string, fromSeq: number, keep?: true) => call(b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId, fromSeq, ...(keep ? { keep } : {}) });

test('a place is shown only while the text it was built from is what Convex holds', async () => {
  const b = await setup();
  await threadOf(b, T, LAPTOP, 7, 5);
  const seg = await segment(b, LAPTOP);
  assert.deepEqual(await shown(b, seg, 7, [0, 4, 5]), [0, 4], 'past its text: nothing');
  assert.deepEqual(await shown(b, seg, 8, [0]), [], 'a number no thread has');
  assert.deepEqual(await shown(b, await segment(b, STUDIO), 7, [0]), [], "another runner's segment");
  assert.deepEqual(await shown(b, await segment(b, LAPTOP, 0), 7, [0]), [], 'sent again since the segment was built');
  // Stage 2's rows say neither who uploaded them nor when: the runner's own.
  await b.ctx.db.patch(text(b, T)[1]!._id, { uploadedBy: undefined, rev: undefined });
  assert.deepEqual(await shown(b, await segment(b, LAPTOP, 0), 7, [1, 2]), [1]);
  // Nothing stored where it says there was (a stretch of nothing kept).
  await b.ctx.db.patch(mark(b, T)!._id, { throughSeq: 6 });
  assert.deepEqual(await shown(b, seg, 7, [4, 5, 6]), [4]);
  // A stretch in parts: all of them, in order.
  for (const part of [0, 1, 2]) await b.ctx.db.insert('archiveText', { ...bare(text(b, T)[4]!), fromSeq: 5, toSeq: 9, part, parts: 3, storageId: b.file(`p${part}`, 100) });
  await b.ctx.db.patch(mark(b, T)!._id, { throughSeq: 9 });
  const [place] = await call(b.ctx, { handler: (ctx: unknown) => guard.placesShown(ctx, [{ segment: seg, num: 7, seq: 8 }], Date.now()) }, {});
  assert.deepEqual(place.files.map((f: { part: number }) => f.part), [0, 1, 2]);
  // Being cleared for another to take over, its rows all still there.
  const clearing = await b.ctx.db.insert('threadClears', { threadId: T, runnerId: LAPTOP, clearState: { kind: 'clearing', moving: true, retryAt: 1 }, clearStateTimers: [] });
  assert.deepEqual(await shown(b, seg, 7, [0]), []);
  await b.ctx.db.delete(clearing);
  // Replaced by a put: read for its 30 s, not after.
  const now = Date.now();
  const old = await segment(b, LAPTOP, 3, { retireAt: now + 30_000 });
  assert.deepEqual([await shown(b, old, 7, [0], now), await shown(b, old, 7, [0], now + 30_000)], [[0], []]);
  // A runner on its own key: only while the owner lets it.
  await threadOf(b, U, MINI, 9, 1, MINI_KEY);
  const its = await segment(b, MINI);
  assert.deepEqual(await shown(b, its, 9, [0]), [0]);
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: false });
  assert.deepEqual(await shown(b, its, 9, [0]), []);
});

test("a runner whose search is off shares nothing, and one that has said nothing only what its own segments hold", async () => {
  const b = await setup();
  await threadOf(b, T, LAPTOP, 7, 2);
  await threadOf(b, U, STUDIO, 8, 2);
  const [laptops, studios] = [await segment(b, LAPTOP), await segment(b, STUDIO)];
  // T's text is the laptop's, its thread the studio's now; the studio has said nothing (a version from before this).
  await b.ctx.db.patch(b.rows('threads').find((t) => t.threadId === T)!._id, { runnerId: STUDIO });
  const both = async () => [await shown(b, laptops, 7, [0]), await shown(b, studios, 8, [0])];
  assert.deepEqual(await both(), [[], [0]], 'a thread that came to it: not known to be shared there');
  await report(b, STUDIO, FINE);
  assert.deepEqual(await both(), [[0], [0]]);
  await report(b, STUDIO, null);
  assert.deepEqual(await both(), [[], []]);
});

const FINE = { to: 5, gaps: [], threads: [] };
// What a runner says, after what it said last (`after`: another word it takes for that one).
const lastAt = (b: B, runnerId: string) => b.rows('archiveReports').find((r) => r.runnerId === runnerId)?.at as number | undefined;
const word = (b: B, runnerId: string, r: unknown, o: { key?: string; taken?: number; after?: number } = {}): Promise<{ at: number } | { stale: number | null } | null> => call(b.ctx, archive.indexReport, { key: OWNER, runnerId, report: r, ...o });
const report = async (b: B, runnerId: string, r: unknown, key = OWNER, taken?: number) => {
  const got = await word(b, runnerId, r, { key, ...(lastAt(b, runnerId) === undefined ? {} : { after: lastAt(b, runnerId) }), ...(taken === undefined ? {} : { taken }) });
  assert.ok(!got || 'at' in got);
};
const reports = (b: B) => b.rows('archiveReports').map(({ _id, _creationTime, at, ...r }) => r);

test('a runner says what its index holds in one row of its own, bounded; off, only if it has anything here', async () => {
  const b = await setup();
  await report(b, LAPTOP, null);
  assert.deepEqual(reports(b), [], 'its search never on: nothing to say');
  await segment(b, LAPTOP);
  await report(b, LAPTOP, null);
  assert.deepEqual(reports(b), [{ runnerId: LAPTOP, off: true }]);
  await b.ctx.db.patch(b.rows('archiveReports')[0]!._id, { at: 5 });
  await report(b, LAPTOP, null);
  assert.equal(b.rows('archiveReports')[0]!.at, 5, 'off already: not written again');
  const some = [{ id: T, from: 3 }];
  const full = { to: 9, gaps: [{ from: 1, to: 2 }], threads: [{ why: 'sending', n: 4, from: 3, some }] };
  await report(b, LAPTOP, full);
  await report(b, STUDIO, FINE);
  assert.deepEqual(reports(b), [{ runnerId: LAPTOP, ...full }, { runnerId: STUDIO, ...FINE }], 'in place of what it said last');
  const refused = async (r: unknown, key = OWNER) => report(b, LAPTOP, r, key).then(() => 'taken', (e: { data?: { kind?: string } }) => e.data?.kind);
  const with_ = (o: object) => ({ ...full, ...o });
  const many = (n: number) => Array.from({ length: n }, () => ({ id: T, from: 1 }));
  for (const bad of [with_({ to: -1 }), with_({ to: Infinity }), with_({ gaps: Array.from({ length: 21 }, () => ({ from: 1, to: 2 })) }), with_({ threads: [{ why: 'sending', n: 21, from: 1, some: many(21) }] }), with_({ threads: [{ why: 'two words', n: 1, from: 1, some }] }), with_({ threads: [{ why: 'new', n: 1, from: 1, some: [{ id: '../x', from: 1 }] }] })]) assert.equal(await refused(bad), 'badArgs');
  assert.equal(await refused(FINE, MINI_KEY), 'forbidden', "another runner's");
  for (const bad of [with_({ lost: -1 })]) assert.equal(await refused(bad), 'badArgs');
  assert.equal(b.rows('archiveReports').length, 2);
});

const bare = ({ _id, _creationTime, ...row }: Record<string, unknown>) => row;

test('a drop of many files: nothing from its seq on is shown from its first call, whatever is still stored', async () => {
  const b = await setup();
  await threadOf(b, T, LAPTOP, 7, 500);
  const seg = await segment(b, LAPTOP);
  const seqs = [0, 49, 50, 51, 299, 300, 499];
  assert.deepEqual(await shown(b, seg, 7, seqs), seqs);
  let calls = 0;
  for (let more = true; more; calls++) {
    const r = await drop(b, T, 50, true);
    more = r.more;
    assert.equal(r.throughSeq, 49, 'the mark says so at once');
    assert.deepEqual(await shown(b, seg, 7, seqs), [0, 49], `after call ${calls + 1}, ${text(b, T).length} files left`);
  }
  assert.ok(calls >= 3);
  assert.equal(text(b, T).length, 50);
  assert.equal(mark(b, T)!.high, 499);
});

test('a runner that dies after the first call of a drop: Convex finishes it, and nothing goes over what is left meanwhile', async () => {
  const b = await setup();
  await threadOf(b, T, LAPTOP, 7, 500);
  const seg = await segment(b, LAPTOP);
  assert.equal((await drop(b, T, 50, true)).more, true);
  assert.equal(text(b, T).length, 300);
  b.scheduled.length = 0;
  // Back with its index lost, so it no longer knows of the drop: it goes on
  // from the mark, or past everything left, and is told to ask again.
  assert.deepEqual([(await add(b, LAPTOP, T, 50, 60)).stale, (await add(b, LAPTOP, T, 600, 610, { gap: true })).stale], [true, true]);
  assert.deepEqual(await shown(b, seg, 7, [49, 50, 299]), [49]);
  while (await step(b, { finishDrop: archive })) assert.deepEqual(await shown(b, seg, 7, [49, 50, 299]), [49]);
  assert.equal(text(b, T).length, 50);
  assert.deepEqual([mark(b, T)!.throughSeq, mark(b, T)!.high, usage(b, LAPTOP)], [49, 499, 50 * MIN]);
  assert.equal((await add(b, LAPTOP, T, 50, 60)).ok, true);
  assert.deepEqual(await shown(b, seg, 7, [49, 50]), [49], 'sent again: only for a segment built since');
  assert.deepEqual(await shown(b, await segment(b, LAPTOP, 6), 7, [49, 50]), [49, 50]);
});

test("a drop the runner finished itself: Convex's own go at it, a minute on, takes nothing that went up again since", async () => {
  const b = await setup();
  await threadOf(b, T, LAPTOP, 7, 500);
  while ((await drop(b, T, 50, true)).more);
  assert.equal((await add(b, LAPTOP, T, 50, 60)).ok, true);
  assert.equal((b.scheduled as Job[]).filter((j) => j.fn.endsWith('finishDrop')).length, 1, 'one go for the whole drop, not one a call');
  while (await step(b, { finishDrop: archive }));
  assert.deepEqual([text(b, T).length, mark(b, T)!.throughSeq], [51, 60]);
});

test('a second drop from further on, the first one half way: it finishes both', async () => {
  const b = await setup();
  await threadOf(b, T, LAPTOP, 7, 300);
  assert.equal((await drop(b, T, 50, true)).more, true);
  assert.equal((await drop(b, T, 200, true)).more, false);
  assert.deepEqual([text(b, T).length, mark(b, T)!.throughSeq], [50, 49]);
});

test('a private thread whose runner dies half way: all of it goes, and its mark at the next drop', async () => {
  const b = await setup();
  await threadOf(b, T, LAPTOP, 7, 300);
  const seg = await segment(b, LAPTOP);
  assert.equal((await drop(b, T, 0)).more, true);
  assert.deepEqual(await shown(b, seg, 7, [0, 299]), []);
  while (await step(b, { finishDrop: archive }));
  assert.deepEqual([text(b, T).length, mark(b, T)!.throughSeq, usage(b, LAPTOP)], [0, -1, 0]);
  assert.deepEqual(await drop(b, T, 0), { throughSeq: -1, more: false, taken: 2 });
  assert.equal(mark(b, T), undefined);
});

test('a thread removed over several runs: nothing of it is shown from the first', async () => {
  const b = await setup();
  await threadOf(b, T, LAPTOP, 7, 300);
  const seg = await segment(b, LAPTOP);
  await call(b.ctx, sync.removeThreads, { key: OWNER, threadIds: [T], runnerId: LAPTOP });
  assert.ok(text(b, T).length > 0, 'more to go');
  do assert.deepEqual(await shown(b, seg, 7, [0, 100, 299]), []);
  while (await step(b, { dropThreadRows: sync }));
  assert.equal(text(b, T).length, 0);
});

test("a runner purged: its segments end in the first call, before any of its rows goes, and the sweep takes them if no other call comes", async () => {
  const b = await setup();
  await threadOf(b, T, MINI, 7, 300, MINI_KEY);
  await threadOf(b, U, MINI, 8, 3, MINI_KEY);
  // Messages enough that each thread's go over a call of their own.
  for (const threadId of [T, U]) for (let seq = 1; seq <= 250; seq++) await b.ctx.db.insert('messages', { threadId, seq, role: 'user', text: 'm', at: 'now', runnerId: MINI });
  const segs = [await segment(b, MINI), await segment(b, MINI, 3, { retireAt: Date.now() + 30_000 })];
  const other = await segment(b, LAPTOP);
  await b.ctx.db.insert('archiveReports', { runnerId: MINI, at: 1, ...FINE });
  const all = async () => [...(await shown(b, segs[0]!, 7, [0, 299])), ...(await shown(b, segs[1]!, 7, [0])), ...(await shown(b, segs[0]!, 8, [0, 2]))];
  assert.deepEqual(await all(), [0, 299, 0, 0, 2]);
  await call(b.ctx, sync.revokeRunnerKey, { key: OWNER, runnerId: MINI });
  const purge = async () => (await call(b.ctx, sync.purgeRunner, { key: OWNER, runnerId: MINI })).done;
  assert.equal(await purge(), false);
  assert.deepEqual([text(b, T).length, b.rows('messages').length, reports(b)], [300, 500, [{ runnerId: MINI, off: true }]], 'nothing else went yet, and it shares nothing');
  assert.deepEqual(await all(), []);
  assert.equal((await call(b.ctx, archive.liveSegments, { key: OWNER, runnerId: MINI })).segments.length, 0);
  // Its caller gone: pruneFiles takes the segments.
  await call(b.ctx, sync.pruneFiles, {});
  assert.deepEqual(b.rows('archiveSegments').map((s) => s._id), [other]);
  // Called again: on to the end.
  let calls = 0;
  for (; !(await purge()); calls++) assert.deepEqual(await all(), []);
  assert.ok(calls >= 4);
  assert.deepEqual([b.rows('archiveText').length, b.rows('archiveMarks').length, b.rows('archiveSegments').map((s) => s._id), reports(b)], [0, 0, [other], []]);
});

test("switched off, cleared or its key revoked, a runner's threads are hidden in the same call, and a new key starts off", async () => {
  for (const how of ['off', 'cleared', 'revoked'] as const) {
    const b = await setup();
    await threadOf(b, U, MINI, 9, 2, MINI_KEY);
    const seg = await segment(b, MINI);
    await report(b, MINI, FINE, MINI_KEY);
    assert.deepEqual(await shown(b, seg, 9, [0]), [0]);
    if (how === 'off') await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: false });
    else if (how === 'cleared') assert.equal((await call(b.ctx, archive.clearRunnerArchive, { key: OWNER, runnerId: MINI })).done, false);
    else await call(b.ctx, sync.revokeRunnerKey, { key: OWNER, runnerId: MINI });
    assert.deepEqual(await shown(b, seg, 9, [0]), [], how);
    // As if its report and its index were live again: the owner's word is still no.
    await b.ctx.db.patch(b.rows('archiveSegments').find((s) => s._id === seg)!._id, { retireAt: undefined });
    const key = how === 'revoked' ? (await call(b.ctx, sync.addRunnerKey, { key: OWNER, runnerId: MINI, name: 'mini', ownerRunnerId: LAPTOP, replace: true })).key : MINI_KEY;
    await report(b, MINI, FINE, key);
    assert.deepEqual(await shown(b, seg, 9, [0]), [], `${how}, and nobody has said yes since`);
    if (how === 'cleared') continue;
    await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: true });
    assert.deepEqual(await shown(b, seg, 9, [0]), [0], how);
  }
});

test('a runner purged with more segments than a call ends: none is shown between two of them, whatever it had said', async () => {
  for (const said of [undefined, null, FINE]) {
    const b = await setup();
    await threadOf(b, T, MINI, 7, 3, MINI_KEY);
    const segs: string[] = [];
    for (let i = 0; i < 60; i++) segs.push(await segment(b, MINI));
    if (said !== undefined) await report(b, MINI, said, MINI_KEY);
    await call(b.ctx, sync.revokeRunnerKey, { key: OWNER, runnerId: MINI });
    const purge = async () => (await call(b.ctx, sync.purgeRunner, { key: OWNER, runnerId: MINI })).done;
    // Its leave given again by hand: what the purge says of it is enough.
    await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: true });
    assert.equal(await purge(), false);
    assert.ok(b.rows('archiveSegments').some((s) => s.retireAt === undefined), 'some not ended yet');
    do for (const seg of segs) assert.deepEqual(await shown(b, seg, 7, [0]), []);
    while (!(await purge()));
    assert.deepEqual(reports(b), []);
  }
});

test("a cloud box, whose key is no runner key, shares only with the owner's leave", async () => {
  const b = await setup();
  await threadOf(b, T, STUDIO, 7, 1);
  const seg = await segment(b, STUDIO);
  await report(b, STUDIO, FINE);
  await b.ctx.db.patch(b.rows('archiveUsage').find((u) => u.runnerId === STUDIO)!._id, { allowed: undefined });
  assert.deepEqual(await shown(b, seg, 7, [0]), [0]);
  await b.ctx.db.insert('boxes', { serviceId: 's', threadId: T, runnerId: STUDIO, provider: 'fly', boxState: 'running', boxStateTimers: [], sealedThreadKey: 's', repo: { origin: 'o', subfolder: '', baseBranch: 'main' }, login: 'claude-main', createdAt: 1 });
  assert.deepEqual(await shown(b, seg, 7, [0]), []);
});

test("a runner whose key is revoked shares no more than before, its thread or another's segment", async () => {
  const b = await setup();
  await threadOf(b, T, LAPTOP, 7, 1);
  await threadOf(b, U, MINI, 8, 1, MINI_KEY);
  const [laptops, minis] = [await segment(b, LAPTOP), await segment(b, MINI)];
  await b.ctx.db.patch(b.rows('threads').find((t) => t.threadId === T)!._id, { runnerId: MINI });
  const both = async () => [await shown(b, laptops, 7, [0]), await shown(b, minis, 8, [0])];
  await report(b, MINI, { cant: 'unsure' }, MINI_KEY);
  assert.deepEqual(await both(), [[0], [0]]);
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: false });
  assert.deepEqual(await both(), [[], []]);
  await call(b.ctx, sync.revokeRunnerKey, { key: OWNER, runnerId: MINI });
  assert.deepEqual(await both(), [[], []]);
});

test('a thread moved to a runner on its own key that has not said it shares: hidden till it does, which it says for itself alone', async () => {
  const b = await setup();
  await threadOf(b, T, LAPTOP, 7, 3);
  await b.ctx.db.insert('archiveUsage', { runnerId: MINI, bytes: 0, files: 0, allowed: true });
  const seg = await segment(b, LAPTOP);
  // By a version that doesn't say the folder is private.
  await claim(b, T, MINI, { toKey: MINI_KEY });
  do assert.deepEqual(await shown(b, seg, 7, [0]), []);
  while (await step(b, { rehomeRows: moves }));
  assert.equal(text(b, T).length, 3);
  await report(b, MINI, { cant: 'unsure' }, MINI_KEY);
  assert.deepEqual(await shown(b, seg, 7, [0]), [0]);
  await report(b, MINI, null, MINI_KEY);
  assert.deepEqual(await shown(b, seg, 7, [0]), []);
});

test("a thread moved between the owner's Macs is found all the way over by the segment of the one it left", async () => {
  const b = await setup();
  await threadOf(b, T, LAPTOP, 7, 300);
  const seg = await segment(b, LAPTOP);
  await report(b, STUDIO, FINE);
  await claim(b, T, STUDIO);
  do assert.deepEqual(await shown(b, seg, 7, [0, 299]), [0, 299]);
  while (await step(b, { rehomeRows: moves }));
  assert.equal(text(b, T)[0]!.runnerId, STUDIO);
});

test("rows from before they said who uploaded them are found by its segment after a move, as before it", async () => {
  const b = await setup();
  await threadOf(b, T, LAPTOP, 7, 3);
  for (const r of text(b, T)) await b.ctx.db.patch(r._id, { uploadedBy: undefined, rev: undefined });
  const seg = await segment(b, LAPTOP);
  await report(b, STUDIO, FINE);
  await claim(b, T, STUDIO);
  do assert.deepEqual(await shown(b, seg, 7, [0, 1, 2]), [0, 1, 2]);
  while (await step(b, { rehomeRows: moves }));
  assert.deepEqual(text(b, T).map((r) => [r.runnerId, r.uploadedBy]), Array.from({ length: 3 }, () => [STUDIO, LAPTOP]));
  // And back again: still whose it was.
  for (const m of b.rows('threadMoves')) await b.ctx.db.delete(m._id);
  await claim(b, T, LAPTOP);
  while (await step(b, { rehomeRows: moves }));
  assert.deepEqual(text(b, T).map((r) => [r.runnerId, r.uploadedBy]), Array.from({ length: 3 }, () => [LAPTOP, LAPTOP]));
});

test("a drop not finished has one run of the rest of it at a time, however often it's asked for; and the runner is told to leave it", async () => {
  const b = await setup();
  await threadOf(b, T, LAPTOP, 7, 900);
  assert.equal((await drop(b, T, 50, true)).more, true);
  const jobs = () => (b.scheduled as Job[]).filter((j) => j.fn.endsWith('finishDrop'));
  // Sooner than the one a minute on, which then finds it isn't its turn.
  for (let i = 0; i < 3; i++) assert.deepEqual([(await add(b, LAPTOP, T, 50, 60)).going, jobs().length], [true, 2]);
  await call(b.ctx, archive.finishDrop, jobs()[0]!.args);
  assert.deepEqual([text(b, T).length, jobs().length], [700, 2], "the minute's: another has it");
  b.scheduled.splice(0, 1);
  for (let n = 700; n > 50; n = text(b, T).length) {
    assert.equal(await step(b, { finishDrop: archive }), true);
    assert.ok(text(b, T).length < n && jobs().length <= 1);
  }
  while (await step(b, { finishDrop: archive }));
  assert.deepEqual([mark(b, T)!.finishAt, (await add(b, LAPTOP, T, 50, 60)).ok, (await add(b, LAPTOP, T, 70, 80)).going], [undefined, true, undefined], 'any other stale: asked again as ever');
  // A run that never came: another is made in its place, once it's long past due.
  await threadOf(b, U, LAPTOP, 8, 900);
  await drop(b, U, 50, true);
  b.scheduled.length = 0;
  await add(b, LAPTOP, U, 50, 60);
  assert.equal(jobs().length, 1);
  b.scheduled.length = 0;
  await add(b, LAPTOP, U, 50, 60);
  assert.equal(jobs().length, 0);
  await b.ctx.db.patch(mark(b, U)!._id, { finishAt: Date.now() - 61_000 });
  await add(b, LAPTOP, U, 50, 60);
  assert.equal(jobs().length, 1);
});

test("a drop the runner finished itself: the run a minute on finds nothing, and the next drop has one of its own", async () => {
  const b = await setup();
  await threadOf(b, T, LAPTOP, 7, 900);
  await drop(b, T, 500, true);
  while ((await drop(b, T, 500, true)).more);
  assert.equal(text(b, T).length, 500);
  assert.equal(await step(b, { finishDrop: archive }), true);
  assert.deepEqual([mark(b, T)!.finishAt, b.scheduled.length], [undefined, 0]);
  await drop(b, T, 50, true);
  while (await step(b, { finishDrop: archive }));
  assert.equal(text(b, T).length, 50);
});

const taken = async (b: B) => (await call(b.ctx, archive.textMarks, { key: OWNER, runnerId: LAPTOP })).taken;
const again = (b: B) => b.rows('archiveReports').find((r) => r.runnerId === LAPTOP)?.again;

test("what a runner said can be found, taken out to be sent again: its row says so in the same mutation, till a report made after it", async () => {
  const b = await setup();
  await threadOf(b, T, LAPTOP, 7, 300);
  await threadOf(b, U, LAPTOP, 8, 3);
  const tell = (r: unknown, known: number) => report(b, LAPTOP, r, OWNER, known);
  await tell(FINE, await taken(b));
  assert.deepEqual([await taken(b), again(b)], [0, undefined]);
  // Its first page counts, not the rest.
  const first = await drop(b, T, 50, true);
  assert.deepEqual([first.more, first.taken, again(b)], [true, 1, { threads: [{ id: T, n: 1 }], spans: [] }]);
  assert.deepEqual([(await drop(b, T, 50, true)).taken, await taken(b)], [undefined, 1]);
  // Nothing past there: nothing more taken.
  assert.equal((await drop(b, T, 50, true)).taken, undefined);
  // A report made before the second: only that one still stands.
  await drop(b, U, 1, true);
  await tell(FINE, 1);
  assert.deepEqual(again(b), { threads: [{ id: U, n: 2 }], spans: [] });
  await tell(FINE, 2);
  assert.equal(again(b), undefined);
  // It said it can't: a report made before what went meanwhile, of which the row has no list.
  await tell({ cant: 'reading' }, 2);
  assert.deepEqual(reports(b), [{ runnerId: LAPTOP, cant: 'reading' }]);
  await drop(b, U, 0, true);
  await tell(FINE, 2);
  assert.deepEqual(again(b), { threads: [], spans: [], many: 3 });
  await tell(FINE, 3);
  assert.equal(again(b), undefined);
});

test('more taken out than a row lists: anything may be missing, till a report made after the last of them', async () => {
  const b = await setup();
  await b.ctx.db.insert('archiveUsage', { runnerId: LAPTOP, bytes: 0, files: 0 });
  await report(b, LAPTOP, FINE);
  for (let i = 0; i < 23; i++) {
    const id = `33333333-cccc-4000-8000-0000000000${String(i).padStart(2, '0')}`;
    await threadOf(b, id, LAPTOP, 100 + i, 2);
    await drop(b, id, 0, true);
  }
  assert.deepEqual([again(b).threads.length, again(b).many], [20, 23]);
  await report(b, LAPTOP, FINE, OWNER, 22);
  assert.deepEqual(again(b), { threads: [], spans: [], many: 23 });
  await threadOf(b, T, LAPTOP, 7, 2);
  await drop(b, T, 0, true);
  assert.deepEqual(again(b), { threads: [{ id: T, n: 24 }], spans: [], many: 23 }, 'one listed since says nothing of the rest');
  await report(b, LAPTOP, FINE, OWNER, 24);
  assert.equal(again(b), undefined);
});

test('a report leaves standing the spans built again since the last it knows of, and no older ones', async () => {
  const b = await setup();
  await b.ctx.db.insert('archiveUsage', { runnerId: LAPTOP, bytes: 0, files: 0 });
  await report(b, LAPTOP, FINE);
  for (const from of [100, 200, 300]) await noteTaken(b.ctx, LAPTOP, { from, to: from + 50 });
  await report(b, LAPTOP, FINE, OWNER, 2);
  assert.deepEqual(again(b), { threads: [], spans: [{ from: 300, to: 350, n: 3 }] });
});

test('a put that lacks something says so of its span, whether it replaces something or the next one does', async () => {
  const b = await setup();
  await report(b, LAPTOP, FINE);
  const put = (name: string, replaces: string[], more = {}) => call(b.ctx, archive.putCommit, { key: OWNER, runnerId: LAPTOP, put: name, span: { t0: 0, t1: null }, replaces, raw: 0, ...more }) as Promise<{ ok: boolean; taken?: number }>;
  assert.deepEqual([await put('p2', [await segment(b, LAPTOP)]), again(b)], [{ ok: true }, undefined], 'it lacks nothing');
  assert.deepEqual(await put('p3', [await segment(b, LAPTOP)], { lacks: true }), { ok: true, taken: 1 });
  assert.deepEqual([again(b).spans.length, again(b).spans[0].from, again(b).spans[0].n], [1, 0, 1]);
  assert.deepEqual([(await put('p4', [], { lacks: true })).taken, again(b).spans.length], [2, 2]);
  // One that ends sooner than what it replaces: all that had is said.
  const day = await segment(b, LAPTOP);
  await b.ctx.db.patch(day, { t1: 900 });
  await call(b.ctx, archive.putCommit, { key: OWNER, runnerId: LAPTOP, put: 'p5', span: { t0: 0, t1: 300 }, replaces: [day], raw: 0, lacks: true });
  assert.deepEqual([again(b).spans[2].from, again(b).spans[2].to], [0, 900]);
});

test("a thread made private goes from what its runner said, and is never said to be taken out", async () => {
  const b = await setup();
  await threadOf(b, T, LAPTOP, 7, 3);
  await threadOf(b, U, LAPTOP, 8, 3);
  const some = (id: string) => ({ id, from: 3 });
  await report(b, LAPTOP, { ...FINE, threads: [{ why: 'sending', n: 4, from: 3, some: [some(T), some(U)] }, { why: 'tool', n: 1, from: 3, some: [some(T)] }] });
  await drop(b, T, 2, true);
  await drop(b, U, 2, true);
  await drop(b, T, 0);
  assert.deepEqual(reports(b), [{ runnerId: LAPTOP, ...FINE, threads: [{ why: 'sending', n: 3, from: 3, some: [some(U)] }], again: { threads: [{ id: U, n: 2 }], spans: [] } }]);
});

test("a thread made private isn't named by a report made before that, however it comes; nor does its number say that anything is missing", async () => {
  const b = await setup();
  await threadOf(b, T, LAPTOP, 7, 3);
  await threadOf(b, U, LAPTOP, 8, 3);
  const both = { ...FINE, threads: [{ why: 'sending', n: 3, from: 3, some: [T, U].map((id) => ({ id, from: 3 })) }] };
  const names = () => reports(b)[0]!.threads.map((t: { n: number; some: { id: string }[] }) => [t.n, t.some.map((x) => x.id)]);
  // The first word of all on its way, the row not there yet.
  assert.equal((await drop(b, T, 0)).taken, 1);
  await report(b, LAPTOP, both, OWNER, 0);
  assert.deepEqual([names(), again(b)], [[[2, [U]]], undefined]);
  // Private, back, and private again, with a word made in between, when it was back, still on its way.
  assert.equal((await drop(b, T, 0)).taken, 2);
  await report(b, LAPTOP, both, OWNER, 1);
  assert.deepEqual([names(), again(b)], [[[2, [U]]], undefined]);
  // That it can't say doesn't end it; one made since does, and it's named if it says so.
  await report(b, LAPTOP, { cant: 'unsure' }, OWNER, 2);
  await report(b, LAPTOP, both, OWNER, 1);
  assert.deepEqual(names(), [[2, [U]]]);
  await report(b, LAPTOP, both, OWNER, 2);
  assert.deepEqual(names(), [[3, [T, U]]]);
  // One that knew of less than the last taken: too old to name anyone, whatever it says it's after.
  assert.deepEqual(await word(b, LAPTOP, both, { after: lastAt(b, LAPTOP)!, taken: 1 }), { stale: lastAt(b, LAPTOP) });
  await report(b, LAPTOP, null);
  assert.deepEqual(await word(b, LAPTOP, both, { after: lastAt(b, LAPTOP)!, taken: 1 }), { stale: lastAt(b, LAPTOP) });
  assert.equal(reports(b)[0]!.off, true);
  await report(b, LAPTOP, both, OWNER, 2);
  assert.equal(b.rows('archiveUsage')[0]!.unnamed, undefined, 'kept till the report after');
  // One taken out to be sent again, and one private: the first is all that's missing.
  const known = await taken(b);
  await noteTaken(b.ctx, LAPTOP, { id: U });
  await drop(b, T, 0);
  await report(b, LAPTOP, FINE, OWNER, known);
  assert.deepEqual(again(b), { threads: [{ id: U, n: known + 1 }], spans: [] });
  await report(b, LAPTOP, both, OWNER, known + 2);
  // A search that began before both, and one of a thread taken out and then private: neither is missing anything now.
  const since = (from: number) => call(b.ctx, { handler: (ctx: unknown) => takenSince(ctx, LAPTOP, from) }, {});
  assert.deepEqual(await since(known + 1), undefined);
  await noteTaken(b.ctx, LAPTOP, { id: T });
  await drop(b, T, 0);
  assert.equal(await since(known + 2), undefined);
  assert.ok((await since(known))!.many !== undefined, 'the one from before them is no longer listed');
  await report(b, LAPTOP, both, OWNER, known + 4);
  // More than are kept by name: none is named till a report made after them.
  const usage = b.rows('archiveUsage')[0]!;
  await b.ctx.db.patch(usage._id, { unnamed: { ids: Array.from({ length: 200 }, (_, i) => ({ id: `x${i}`, n: known + 5 })) } });
  await b.ctx.db.patch(usage._id, { taken: known + 5 });
  await drop(b, T, 0);
  await report(b, LAPTOP, both, OWNER, known + 5);
  assert.deepEqual(names(), [[3, []]]);
  await report(b, LAPTOP, both, OWNER, known + 6);
  assert.deepEqual(names(), [[3, [T, U]]]);
});

test("a runner's words are taken in the order it said them: one come late changes nothing", async () => {
  const b = await setup();
  await threadOf(b, T, LAPTOP, 7, 3);
  const at = async (r: unknown, after?: number) => ((x) => (x && 'at' in x ? x.at : assert.fail('not taken')))(await word(b, LAPTOP, r, after === undefined ? {} : { after }));
  const first = await at(FINE);
  const second = await at({ ...FINE, to: 7 }, first);
  assert.ok(second > first);
  // The first's answer lost, and it comes again; one from before the first; and one that thinks nothing was said yet.
  for (const after of [first, 5, undefined]) assert.deepEqual(await word(b, LAPTOP, { ...FINE, to: 3 }, after === undefined ? {} : { after }), { stale: second });
  assert.equal(reports(b)[0]!.to, 7);
  // Its search off, a report from before that doesn't turn it on; off again changes nothing.
  const off = await at(null, second);
  assert.deepEqual(await word(b, LAPTOP, FINE, { after: second }), { stale: off });
  assert.deepEqual([await at(null, off), reports(b)], [off, [{ runnerId: LAPTOP, off: true }]]);
  // Nothing of it here to have come after, and nothing to say.
  assert.deepEqual(await word(b, STUDIO, FINE, { after: 5 }), { stale: null });
  assert.equal(await word(b, STUDIO, null), null);
});

test("a thread's mark says it was moved here, from the switch on or by the runner's own word, till it's private", async () => {
  const b = await setup();
  await threadOf(b, T, LAPTOP, 7, 3);
  const says = async (runnerId: string) => (await call(b.ctx, archive.textMarks, { key: OWNER, runnerId })).marks.map((m: { moved?: true }) => m.moved);
  const tell = (runnerId: string, at: number, key = OWNER) => call(b.ctx, archive.movedIn, { key, runnerId, threads: [{ threadId: T, at }, { threadId: U, at }] });
  assert.deepEqual(await says(LAPTOP), [undefined]);
  await tell(STUDIO, 5);
  assert.equal(mark(b, T)!.movedTo, undefined, "not that one's");
  await assert.rejects(tell(LAPTOP, 5, MINI_KEY));
  await tell(LAPTOP, 5);
  assert.deepEqual([await says(LAPTOP), mark(b, T)!.movedAt], [[true], 5]);
  await tell(LAPTOP, 9);
  assert.equal(mark(b, T)!.movedAt, 5, 'said once');
  // By a clock that's ahead: a search from tomorrow on isn't told of it.
  await b.ctx.db.patch(mark(b, T)!._id, { movedTo: undefined });
  await tell(LAPTOP, Date.now() + 1e9);
  assert.ok(mark(b, T)!.movedAt! <= Date.now());
  // Private, with pages of it still to go.
  await drop(b, T, 2, true);
  assert.equal(mark(b, T)!.movedTo, LAPTOP);
  await b.ctx.db.patch(mark(b, T)!._id, { high: 2 });
  for (let i = 0; i < 250; i++) await b.ctx.db.insert('archiveText', { threadId: T, runnerId: LAPTOP, rev: 1, fromSeq: 10 + i, toSeq: 10 + i, part: 0, parts: 1, storageId: b.file(`more${i}`, 100), bytes: 100, events: 1, sha256: SHA, rules: 1, format: ARCHIVE_FORMAT, at: 1 });
  assert.equal((await drop(b, T, 0)).more, true);
  assert.deepEqual([mark(b, T)!.movedTo, mark(b, T)!.movedAt], [undefined, undefined]);
});

for (const order of ['finishDrop first', 'rehomeRows first'] as const) {
  test(`a thread moved into a private folder: hidden by the switch itself, its text gone by Convex's own runs, the Mac it went to asleep or its search off (${order})`, async () => {
    const b = await setup();
    await threadOf(b, T, LAPTOP, 7, 450);
    await b.ctx.db.patch(mark(b, T)!._id, { high: 449, holes: [{ from: 3, to: 4 }] });
    const seg = await segment(b, LAPTOP);
    await report(b, STUDIO, FINE);
    await claim(b, T, STUDIO, { private: true });
    assert.equal(mark(b, T)!.movedTo, undefined, 'nobody is told that it came');
    const turns: Record<string, { [fn: string]: unknown }>[] = order === 'finishDrop first' ? [{ finishDrop: archive }, { rehomeRows: moves }] : [{ rehomeRows: moves }, { finishDrop: archive }];
    for (let i = 0, idle = 0; idle < 2; i++) {
      assert.deepEqual(await shown(b, seg, 7, [0, 200, 449]), []);
      idle = (await step(b, turns[i % 2]!)) ? 0 : idle + 1;
    }
    assert.deepEqual([text(b, T).length, mark(b, T), usage(b, LAPTOP), usage(b, STUDIO)], [0, undefined, 0, 0]);
    assert.equal((b.scheduled as Job[]).length, 0);
  });
}

test('a thread moved to a runner the owner has not let share: hidden by the switch', async () => {
  const b = await setup();
  await threadOf(b, T, LAPTOP, 7, 3);
  const seg = await segment(b, LAPTOP);
  await claim(b, T, MINI, { toKey: MINI_KEY });
  do assert.deepEqual(await shown(b, seg, 7, [0]), []);
  while (await step(b, { rehomeRows: moves }));
  assert.equal(text(b, T).length, 0);
});
