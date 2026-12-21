// The archive's text in Convex (convex/archive.ts, archiveFiles.ts; API
// 151, docs/archive-search-plan.md stage 2), against the backend's own
// functions in the in-memory database (test/helpers/convex-memory.ts):
// uploads through their own route for every key, counted at their real size
// in an allowance of their own, never the pictures'; a runner's own threads
// only; marks; clearing, rewinding and moving; and nothing left behind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, claimAndFinish, load, memoryBackend, outcome, THREAD_BASICS } from '../helpers/convex-memory.ts';
import { ARCHIVE_FORMAT, MAX_PARTS } from '../../src/archive-format.ts';
import { PART_BYTES } from '../../src/archive-segment.ts';
import { boxBackend, BOX_RUNNER } from '../helpers/box-backend.ts';

const OWNER = 'owner-key';
const MINI_KEY = 'tbr_mac-mini';
const CLOUD_KEY = 'tbr_cloud';
const LAPTOP = 'laptop000001';
const MINI = 'cb921b2447ea';
const CLOUD = 'befe8df8975c';
const DAY = 24 * 60 * 60_000;
const SEAL = 'A'.repeat(43) + '=';
const SHA = (c: string) => c.repeat(64);
// Thread ids of a thread id's shape (runnerAccess.ts isThreadId).
const T = '11111111-aaaa-4000-8000-000000000001';
const M = '22222222-bbbb-4000-8000-000000000002';
const C = '33333333-cccc-4000-8000-000000000003';

const { sha256 } = load('lib') as { sha256: (s: string) => Promise<string> };
const sync = load('sync');
const moves = load('moves');
const archive = load('archive');
const { takeUpload } = load('uploads');
const access = load('runnerAccess');
const { countArchive } = load('archiveFiles') as { countArchive: (ctx: unknown, runnerId: string, kind: 'text' | 'index', bytes: number, files: number) => Promise<void> };
const { DEFAULT_TEXT_LIMIT: ARCHIVE_CAP_BYTES, MIN_TEXT_LIMIT, MAX_TEXT_LIMIT, RESEND_BYTES, RUNNER_ARCHIVE_BYTES, RUNNER_ARCHIVE_FILES, MIN_TEXT_CHARGE: MIN, withHole } = load('archiveFiles') as { DEFAULT_TEXT_LIMIT: number; MIN_TEXT_LIMIT: number; MAX_TEXT_LIMIT: number; RESEND_BYTES: number; RUNNER_ARCHIVE_BYTES: number; RUNNER_ARCHIVE_FILES: number; MIN_TEXT_CHARGE: number; withHole: (h: Hole[] | undefined, from: number, to: number) => Hole[] };
type Hole = { from: number; to: number; mixed?: boolean };

async function setup() {
  process.env.RUNNER_KEY = OWNER;
  delete process.env.RUNNER_KEY_NEXT;
  process.env.CONVEX_SITE_URL = 'https://site.example';
  const b = memoryBackend();
  await b.ctx.db.insert('runnerKeys', { runnerId: MINI, keyHash: await sha256(MINI_KEY), name: 'mac-mini', createdAt: 1 });
  await b.ctx.db.insert('runnerKeys', { runnerId: CLOUD, keyHash: await sha256(CLOUD_KEY), name: 'cloud', createdAt: 1 });
  await b.ctx.db.insert('backendMarks', { name: 'limits-2026-11-07' });
  await b.ctx.db.insert('backendMarks', { name: 'limits-2026-11-07-done' });
  for (const runnerId of [LAPTOP, MINI, CLOUD]) {
    await b.ctx.db.insert('runners', { runnerId, name: runnerId, version: '1', lastSeenAt: Date.now(), startedAt: new Date().toISOString(), draining: false, threadCount: 0 });
  }
  return b;
}
type B = Awaited<ReturnType<typeof setup>>;

const thread = (threadId: string, runnerId: string) => ({ threadId, runnerId, ...THREAD_BASICS, title: 'T', view: 'inbox', needsYou: false });
const upsert = (b: B, key: string, threadId: string, runnerId: string) => call(b.ctx, sync.upsertThreads, { key, threads: [thread(threadId, runnerId)] });

// One file through the archive's route, as the runner sends it: a ticket, then the claim and finish the route makes.
async function upload(b: B, key: string, runnerId: string, id: string, bytes: number): Promise<unknown> {
  const url = await call(b.ctx, archive.textUploadUrl, { key, runnerId });
  assert.match(url, /^https:\/\/site\.example\/archive\/upload\?ticket=[0-9a-f]{48}$/);
  const ticket = new URL(url).searchParams.get('ticket');
  return claimAndFinish(b.ctx, archive.claimTextUpload, archive.finishTextUpload, { ticket, storageId: b.file(id, bytes), bytes });
}

const add = (b: B, key: string, runnerId: string, threadId: string, fromSeq: number, toSeq: number, files: { storageId: string; sha256: string }[]) =>
  call(b.ctx, archive.addText, { key, runnerId, threadId, fromSeq, toSeq, rules: 1, format: ARCHIVE_FORMAT, events: toSeq - fromSeq + 1, files });

const usage = (b: B, runnerId: string) => b.rows('archiveUsage').find((u) => u.runnerId === runnerId) ?? { bytes: 0, files: 0 };
const mark = (b: B, threadId: string) => b.rows('archiveMarks').find((m) => m.threadId === threadId);

test('the main Mac uploads through the archive route too: recorded, counted at its real size, never against the pictures', async () => {
  const b = await setup();
  await upsert(b, OWNER, T, LAPTOP);
  assert.equal(await upload(b, OWNER, LAPTOP, 'f1', 1000), true);
  assert.deepEqual([usage(b, LAPTOP).bytes, usage(b, LAPTOP).files], [MIN, 1], 'at least 4 KiB, not the pictures\' 64 KiB');
  assert.equal(await upload(b, OWNER, LAPTOP, 'big', 50_000), true);
  assert.deepEqual([usage(b, LAPTOP).bytes, usage(b, LAPTOP).files], [MIN + 50_000, 2], 'its real size past that');
  const a = await add(b, OWNER, LAPTOP, T, 0, 9, [{ storageId: 'f1', sha256: SHA('a') }]);
  assert.equal(a.ok, true);
  assert.equal(a.throughSeq, 9);
  assert.deepEqual([a.usage.total, a.usage.cap], [MIN + 50_000, ARCHIVE_CAP_BYTES]);
  assert.equal(mark(b, T)!.throughSeq, 9);
  assert.equal(b.rows('archiveText').length, 1);
  assert.equal(b.rows('runnerStorage').length, 0, 'the pictures allowance untouched');
  assert.equal(b.rows('storageOwners').length, 0);
  // The file is in use: nothing deletes it from under its row.
  assert.equal(await call(b.ctx, { handler: (ctx: unknown) => sync.storageInUse(ctx, 'f1') }, {}), true);
  // A stretch with nothing in it moves the mark alone; the next must start past it.
  assert.equal((await add(b, OWNER, LAPTOP, T, 10, 12, [])).throughSeq, 12);
  assert.equal(b.rows('archiveText').length, 1);
  // Its marks, a page at a time, with the deployment's count. `high` is
  // where stored files reach: the empty stretch didn't raise it.
  const m = await call(b.ctx, archive.textMarks, { key: OWNER, runnerId: LAPTOP });
  assert.deepEqual(m.marks, [{ threadId: T, throughSeq: 12, rules: 1, high: 9, holes: [], rev: 2, num: 1 }]);
  assert.equal(m.usage.total, MIN + 50_000);
  // An empty upload is no file at all.
  assert.equal(await upload(b, OWNER, LAPTOP, 'empty', 0), false);
});

test('an upload never named is deleted after a day and given back, the main Mac\'s too, by pruneFiles', async () => {
  const b = await setup();
  await upsert(b, OWNER, T, LAPTOP);
  assert.equal(await upload(b, OWNER, LAPTOP, 'orphan', 2000), true);
  assert.equal(await upload(b, OWNER, LAPTOP, 'kept', 3000), true);
  await add(b, OWNER, LAPTOP, T, 0, 3, [{ storageId: 'kept', sha256: SHA('b') }]);
  assert.equal(usage(b, LAPTOP).bytes, 2 * MIN);
  const realNow = Date.now;
  Date.now = () => realNow() + 2 * DAY;
  try {
    await call(b.ctx, sync.pruneFiles, {});
  } finally {
    Date.now = realNow;
  }
  assert.equal(b.hasFile('orphan'), false);
  assert.equal(b.hasFile('kept'), true, 'a named one stays');
  assert.deepEqual([usage(b, LAPTOP).bytes, usage(b, LAPTOP).files], [MIN, 1]);
  assert.equal(b.rows('archiveUploads').length, 0, 'their tickets a day old go too');
});

test("a runner key uploads only once the owner allows it, a box key never, and each only its own runner's threads", async () => {
  const b = await setup();
  await upsert(b, MINI_KEY, M, MINI);
  await upsert(b, CLOUD_KEY, C, CLOUD);
  assert.equal(await outcome(call(b.ctx, archive.textUploadUrl, { key: MINI_KEY, runnerId: MINI })), 'forbidden');
  assert.equal(await outcome(call(b.ctx, archive.allowTextUploads, { key: MINI_KEY, runnerId: MINI, allowed: true })), 'forbidden', 'the owner\'s call');
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: true });
  assert.equal(await upload(b, MINI_KEY, MINI, 'm1', 1000), true);
  // Not for another runner, nor its thread: refused, and the file goes.
  assert.equal(await outcome(call(b.ctx, archive.textUploadUrl, { key: MINI_KEY, runnerId: CLOUD })), 'forbidden');
  const r = await add(b, MINI_KEY, MINI, C, 0, 1, [{ storageId: 'm1', sha256: SHA('c') }]);
  assert.deepEqual(r, { refused: "not this runner's thread" });
  assert.equal(b.hasFile('m1'), false);
  assert.equal(usage(b, MINI).bytes, 0);
  // The owner key is fenced off a runner key's thread, as for its messages.
  assert.equal(await upload(b, OWNER, LAPTOP, 'o1', 1000), true);
  assert.deepEqual(await add(b, OWNER, LAPTOP, M, 0, 1, [{ storageId: 'o1', sha256: SHA('d') }]), { refused: "not this runner's thread" });
  // Nor may one runner name another's upload.
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: CLOUD, allowed: true });
  assert.equal(await upload(b, CLOUD_KEY, CLOUD, 'c1', 1000), true);
  assert.equal(await outcome(add(b, MINI_KEY, MINI, M, 0, 1, [{ storageId: 'c1', sha256: SHA('e') }])), 'forbidden');
  assert.equal(b.hasFile('c1'), true);
  // A box's key calls none of it.
  const box = { owner: false, runnerId: 'box1', box: { id: 'b', threadId: T, keyHash: 'h' } };
  for (const fn of ['textUploadUrl', 'addText', 'dropText', 'textMarks', 'textThread', 'discardText', 'allowTextUploads']) assert.equal(access.mayCall(box, fn), false, fn);
});

test('a stretch must start past the mark; the same one again is answered ok and its new files deleted; a closed thread takes nothing', async () => {
  const b = await setup();
  await upsert(b, OWNER, T, LAPTOP);
  await upload(b, OWNER, LAPTOP, 'a', 100);
  await add(b, OWNER, LAPTOP, T, 0, 5, [{ storageId: 'a', sha256: SHA('a') }]);
  // An answer lost: the same stretch again.
  await upload(b, OWNER, LAPTOP, 'a2', 100);
  const again = await add(b, OWNER, LAPTOP, T, 0, 5, [{ storageId: 'a2', sha256: SHA('a') }]);
  assert.deepEqual([again.ok, again.throughSeq], [true, 5]);
  assert.equal(b.hasFile('a2'), false);
  // Overlapping, and not the same: stale, with the backend's mark.
  await upload(b, OWNER, LAPTOP, 'a3', 100);
  assert.deepEqual(await add(b, OWNER, LAPTOP, T, 3, 8, [{ storageId: 'a3', sha256: SHA('f') }]), { stale: true, throughSeq: 5, high: 5, holes: [], rev: 1, num: 1 }, 'about its own mark: rev and holes say so');
  assert.equal(b.hasFile('a3'), false);
  assert.equal(usage(b, LAPTOP).bytes, MIN);
  // Nothing after it claimed where a file still runs on (3..5 is in 0..5): stale, not ok.
  assert.deepEqual(await add(b, OWNER, LAPTOP, T, 3, 10, []), { stale: true, throughSeq: 5, high: 5, holes: [], rev: 1, num: 1 });
  assert.equal(mark(b, T)!.throughSeq, 5);
  // Past the mark only by saying so (a gap before a move-in note), and then it's a hole.
  await upload(b, OWNER, LAPTOP, 'a4', 100);
  assert.deepEqual(await add(b, OWNER, LAPTOP, T, 9, 9, [{ storageId: 'a4', sha256: SHA('9') }]), { stale: true, throughSeq: 5, high: 5, holes: [], rev: 1, num: 1 });
  assert.equal(b.hasFile('a4'), false);
  await upload(b, OWNER, LAPTOP, 'a6', 100);
  const gap = await call(b.ctx, archive.addText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 9, toSeq: 9, rules: 1, format: ARCHIVE_FORMAT, events: 1, files: [{ storageId: 'a6', sha256: SHA('9') }], gap: true });
  assert.equal(gap.throughSeq, 9);
  assert.deepEqual(mark(b, T)!.holes, [{ from: 6, to: 8 }]);
  // Out of bounds, a format it doesn't know, too many parts, or no thread's id: refused, and its files go.
  assert.deepEqual(await add(b, OWNER, LAPTOP, T, 12, 11, []), { refused: 'a stretch of archive text out of bounds' });
  assert.match((await call(b.ctx, archive.addText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 20, toSeq: 21, rules: 1, format: 99, events: 1, files: [] })).refused, /format 99/);
  const many = [];
  for (let i = 0; i < 17; i++) {
    await upload(b, OWNER, LAPTOP, `p${i}`, 100);
    many.push({ storageId: `p${i}`, sha256: SHA('b') });
  }
  assert.equal(many.length, MAX_PARTS + 1);
  assert.ok('refused' in (await add(b, OWNER, LAPTOP, T, 10, 10, many)));
  assert.equal(many.some((f) => b.hasFile(f.storageId)), false, 'the files of a refused stretch go');
  // As many as the runner's packFiles ever makes: taken.
  const most = [];
  for (let i = 0; i < MAX_PARTS; i++) {
    await upload(b, OWNER, LAPTOP, `q${i}`, 100);
    most.push({ storageId: `q${i}`, sha256: SHA('d') });
  }
  assert.deepEqual([(await add(b, OWNER, LAPTOP, T, 10, 10, most)).throughSeq, b.rows('archiveText').filter((r) => r.fromSeq === 10).length], [10, MAX_PARTS]);
  await upload(b, OWNER, LAPTOP, 'nt', 100);
  assert.ok('refused' in (await add(b, OWNER, LAPTOP, 'not a thread!', 0, 0, [{ storageId: 'nt', sha256: SHA('c') }])));
  assert.equal(b.hasFile('nt'), false);
  assert.equal(await outcome(call(b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: 'not a thread!', fromSeq: 0 })), 'badArgs');
  // The owner key too: no text for an id with no thread.
  await upload(b, OWNER, LAPTOP, 'nothread', 100);
  assert.deepEqual(await add(b, OWNER, LAPTOP, M, 0, 0, [{ storageId: 'nothread', sha256: SHA('a') }]), { refused: "not this runner's thread" });
  assert.equal(b.hasFile('nothread'), false);
  // Its rows going (a takeover's clear): nothing goes in meanwhile.
  await b.ctx.db.insert('threadClears', { threadId: T, runnerId: LAPTOP, clearState: { kind: 'clearing', moving: false, retryAt: Date.now() + 60_000 }, clearStateTimers: [] });
  await upload(b, OWNER, LAPTOP, 'a5', 100);
  assert.deepEqual(await add(b, OWNER, LAPTOP, T, 11, 12, [{ storageId: 'a5', sha256: SHA('5') }]), { closed: true });
  assert.equal(b.hasFile('a5'), false);
});

test('the cap and the allowance: past them the URL and the route say later (429), and nothing is charged', async () => {
  const b = await setup();
  await upsert(b, OWNER, T, LAPTOP);
  // Most of the cap in use already (another runner's).
  await b.ctx.db.insert('archiveUsage', { runnerId: MINI, bytes: ARCHIVE_CAP_BYTES - 10_000, files: 1, allowed: true });
  assert.equal(await upload(b, OWNER, LAPTOP, 'fits', 1500), true);
  // Past the cap with this one: refused at the finish, as the route stores first.
  const url = await call(b.ctx, archive.textUploadUrl, { key: OWNER, runnerId: LAPTOP });
  const ctx = {
    runMutation: (ref: unknown, args: Record<string, unknown>) => call(b.ctx, archive[String(ref).split('.')[2]!], args),
    storage: { store: (blob: Blob) => b.ctx.storage.store(blob), delete: (id: string) => b.ctx.storage.delete(id) },
  };
  const req = { url, method: 'POST', body: new Blob([new Uint8Array(30_000)]).stream(), headers: new Headers({ 'Content-Type': 'application/octet-stream' }) } as unknown as Request;
  const res = (await takeUpload(ctx, req, { maxBytes: 10 * 1024 * 1024, claim: 'internal.archive.claimTextUpload', finish: 'internal.archive.finishTextUpload', refused: 'refused' })) as Response;
  assert.equal(res.status, 429);
  assert.equal(usage(b, LAPTOP).bytes, MIN, 'nothing charged for it');
  assert.equal(b.rows('archiveUploads').filter((u) => u.storageId).length, 1, 'and nothing kept');
  // At the cap: no URL at all, said as "later" for the runner's pause.
  await b.ctx.db.patch(b.rows('archiveUsage').find((u) => u.runnerId === MINI)!._id, { bytes: ARCHIVE_CAP_BYTES });
  assert.equal(await outcome(call(b.ctx, archive.textUploadUrl, { key: OWNER, runnerId: LAPTOP })), 'retryLater');
  // A runner key past its own allowance, the deployment well under its cap.
  await b.ctx.db.patch(b.rows('archiveUsage').find((u) => u.runnerId === MINI)!._id, { bytes: 300 * 1024 * 1024 });
  assert.equal(await outcome(call(b.ctx, archive.textUploadUrl, { key: MINI_KEY, runnerId: MINI })), 'retryLater');
});

test('dropText takes out every file reaching a seq, gives their bytes back and lowers the mark; from 0 nothing of the thread stays', async () => {
  const b = await setup();
  await upsert(b, OWNER, T, LAPTOP);
  for (const [i, [from, to]] of [
    [0, 4],
    [5, 9],
    [10, 14],
  ].entries()) {
    await upload(b, OWNER, LAPTOP, `t${i}`, 1000);
    await add(b, OWNER, LAPTOP, T, from!, to!, [{ storageId: `t${i}`, sha256: SHA(String(i)) }]);
  }
  // A rewind from seq 7: the file holding 5-9 and the one after go.
  assert.deepEqual(await call(b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 7 }), { throughSeq: 4, more: false, high: 14, holes: [], rev: 3, num: 1 });
  assert.deepEqual([b.hasFile('t0'), b.hasFile('t1'), b.hasFile('t2')], [true, false, false]);
  assert.equal(usage(b, LAPTOP).bytes, MIN);
  assert.equal(mark(b, T)!.throughSeq, 4);
  // A rewind to the start (`keep`): everything, the mark kept at -1 with how far it had been (API 152).
  assert.deepEqual(await call(b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 0, keep: true }), { throughSeq: -1, more: false, high: 14, holes: [], rev: 3, num: 1 });
  assert.deepEqual([mark(b, T)!.throughSeq, mark(b, T)!.high, mark(b, T)!.holes], [-1, 14, undefined]);
  // Private now (no `keep`, as an older runner's drop too): the mark goes.
  assert.deepEqual(await call(b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 0 }), { throughSeq: -1, more: false });
  assert.equal(mark(b, T), undefined);
  assert.equal(b.rows('archiveText').length, 0);
  assert.deepEqual([usage(b, LAPTOP).bytes, usage(b, LAPTOP).files], [0, 0]);
});

// The runs of a thread's clear still to go (dropThreadRows), one at a time: how many there were.
async function drainClear(b: B): Promise<number> {
  let runs = 0;
  for (; runs < 500; runs++) {
    const jobs = b.scheduled as { fn: string; args: Record<string, unknown> }[];
    const i = jobs.findIndex((j) => j.fn.endsWith('dropThreadRows'));
    if (i < 0) return runs;
    const [next] = jobs.splice(i, 1);
    await call(b.ctx, sync.dropThreadRows, next!.args);
  }
  throw new Error('the clear never finished');
}

test("S2: a thread removed in runs loses its archive text in the first, before its messages; its mark and number go last", async () => {
  const b = await setup();
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: true });
  await upsert(b, MINI_KEY, M, MINI);
  await upload(b, MINI_KEY, MINI, 'x1', 4000);
  await upload(b, MINI_KEY, MINI, 'x2', 2000);
  await add(b, MINI_KEY, MINI, M, 0, 3, [{ storageId: 'x1', sha256: SHA('1') }]);
  await add(b, MINI_KEY, MINI, M, 4, 9, [{ storageId: 'x2', sha256: SHA('2') }]);
  // More messages than one run may read (4 MiB a run).
  for (let seq = 1; seq <= 600; seq++) await b.ctx.db.insert('messages', { threadId: M, seq, role: 'assistant', text: 'm'.repeat(9_000), at: 'now', runnerId: MINI });
  await call(b.ctx, sync.removeThreads, { key: MINI_KEY, threadIds: [M], runnerId: MINI });
  assert.equal(b.rows('threadClears').length, 1, 'more to go');
  assert.equal(b.rows('archiveText').length, 0, 'its text went first');
  assert.deepEqual([b.hasFile('x1'), b.hasFile('x2')], [false, false]);
  assert.deepEqual([usage(b, MINI).bytes, usage(b, MINI).files], [0, 0]);
  assert.ok(b.rows('messages').filter((m) => m.threadId === M).length > 0, 'its messages go in the runs after');
  assert.ok(mark(b, M) && b.rows('archiveNums').length === 1, 'its mark and number wait for the rest');
  assert.ok((await drainClear(b)) >= 1);
  assert.equal(b.rows('messages').filter((m) => m.threadId === M).length, 0);
  assert.equal(mark(b, M), undefined);
  assert.equal(b.rows('archiveNums').length, 0);
  assert.equal(b.rows('threadClears').length, 0);
});

test('S2: archive text bigger than one run goes over several, its mark and number kept until the last of it, its usage counted down as it goes', async () => {
  const b = await setup();
  await upsert(b, MINI_KEY, M, MINI);
  const now = Date.now();
  const n = 300;
  for (let seq = 0; seq < n; seq++) {
    await b.ctx.db.insert('archiveText', { threadId: M, runnerId: MINI, uploadedBy: MINI, rev: 1, fromSeq: seq, toSeq: seq, part: 0, parts: 1, storageId: b.file(`t${seq}`, 100), bytes: 100, events: 1, sha256: SHA('t'), rules: 1, format: ARCHIVE_FORMAT, at: now });
  }
  await b.ctx.db.insert('archiveUsage', { runnerId: MINI, bytes: n * MIN, files: n });
  await b.ctx.db.insert('archiveMarks', { threadId: M, runnerId: MINI, throughSeq: n - 1, rules: 1, rev: 1, updatedAt: now });
  await b.ctx.db.insert('archiveNums', { threadId: M, num: 7 });
  await b.ctx.db.insert('messages', { threadId: M, seq: 1, role: 'user', text: 'hello', at: 'now', runnerId: MINI });
  await call(b.ctx, sync.removeThreads, { key: MINI_KEY, threadIds: [M], runnerId: MINI });
  const left = b.rows('archiveText').length;
  assert.ok(left > 0 && left < n, `some went, some wait (${left})`);
  assert.equal(b.rows('messages').length, 1, 'nothing else before the text is all gone');
  assert.ok(mark(b, M) && b.rows('archiveNums').length === 1);
  assert.deepEqual([usage(b, MINI).bytes, usage(b, MINI).files], [left * MIN, left], 'counted down with each file');
  await drainClear(b);
  assert.equal(b.rows('archiveText').length, 0);
  assert.equal(b.rows('messages').length, 0);
  assert.deepEqual([mark(b, M), b.rows('archiveNums').length], [undefined, 0]);
  assert.deepEqual([usage(b, MINI).bytes, usage(b, MINI).files], [0, 0]);
});

test('a thread removed takes its files, their bytes and its mark with it', async () => {
  const b = await setup();
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: true });
  await upsert(b, MINI_KEY, M, MINI);
  await upload(b, MINI_KEY, MINI, 'x1', 4000);
  await upload(b, MINI_KEY, MINI, 'x2', 2000);
  await add(b, MINI_KEY, MINI, M, 0, 3, [
    { storageId: 'x1', sha256: SHA('1') },
    { storageId: 'x2', sha256: SHA('2') },
  ]);
  assert.deepEqual(b.rows('archiveText').map((r) => [r.part, r.parts]), [[0, 2], [1, 2]]);
  assert.equal(b.rows('archiveNums').length, 1);
  await call(b.ctx, sync.removeThreads, { key: MINI_KEY, threadIds: [M], runnerId: MINI });
  assert.equal(b.rows('archiveNums').length, 0, 'its number goes with its rows');
  assert.deepEqual([b.hasFile('x1'), b.hasFile('x2')], [false, false]);
  assert.equal(b.rows('archiveText').length, 0);
  assert.equal(mark(b, M), undefined);
  assert.deepEqual([usage(b, MINI).bytes, usage(b, MINI).files], [0, 0]);
  assert.equal(b.rows('runnerStorage').find((u) => u.runnerId === MINI)?.bytes ?? 0, 0);
});

// A whole move, S's and T's steps by their keys (as move-quota-backend.test.ts), its pages run.
async function move(b: B, threadId: string, to: string, fromKey: string, toKey: string): Promise<void> {
  const fn = (f: unknown, args: Record<string, unknown>) => call(b.ctx, f as never, args);
  const { moveId } = await fn(moves.startMove, { key: OWNER, threadId, to });
  await fn(moves.moveInfo, { key: fromKey, moveId, info: { cwd: '/x' } });
  await fn(moves.moveReady, { key: toKey, moveId, plan: { cwd: '/x' }, sealKey: SEAL });
  await fn(moves.moveFrozen, { key: fromKey, moveId });
  const ticket = new URL(await fn(moves.moveChunkUrl, { key: fromKey, moveId })).searchParams.get('ticket');
  const id = b.file(`chunk-${moveId}`);
  if (ticket) assert.equal(await claimAndFinish(b.ctx, sync.claimUpload, sync.finishUpload, { ticket, storageId: id, bytes: 1000 }), true);
  await fn(moves.movePacked, { key: fromKey, moveId, chunks: [id], sha256: 'a'.repeat(64), bytes: 1000 });
  await fn(moves.moveClaim, { key: toKey, moveId });
  await fn(moves.moveDone, { key: toKey, moveId });
  for (let round = 0; round < 100; round++) {
    const next = (b.scheduled as { fn: string; args: Record<string, unknown> }[]).filter((j) => j.fn.endsWith('rehomeRows'));
    b.scheduled.splice(0, b.scheduled.length, ...b.scheduled.filter((j) => !next.includes(j as never)));
    if (!next.length) return;
    for (const j of next) await fn(moves.rehomeRows, j.args);
  }
}

test("a moved thread's files go with it, charged to the new runner, the mark too; one with no room for them drops them and keeps the mark", async () => {
  const b = await setup();
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: true });
  await upsert(b, MINI_KEY, M, MINI);
  await upload(b, MINI_KEY, MINI, 'y1', 3000);
  await add(b, MINI_KEY, MINI, M, 0, 7, [{ storageId: 'y1', sha256: SHA('1') }]);
  // To the main Mac (the owner key: no allowance of its own to fit in).
  await move(b, M, LAPTOP, MINI_KEY, OWNER);
  assert.deepEqual(b.rows('archiveText').map((r) => r.runnerId), [LAPTOP]);
  assert.equal(b.hasFile('y1'), true);
  assert.deepEqual([usage(b, MINI).bytes, usage(b, LAPTOP).bytes], [0, MIN]);
  assert.deepEqual([mark(b, M)!.runnerId, mark(b, M)!.throughSeq], [LAPTOP, 7]);
  // The new runner goes on past the mark, and finds it in its marks; not
  // the other's `high`: none of the other's text is a re-send of its own.
  assert.deepEqual((await call(b.ctx, archive.textMarks, { key: OWNER, runnerId: LAPTOP })).marks, [{ threadId: M, throughSeq: 7, rules: 1, holes: [], rev: 1, num: 1 }], 'the num and rev stay with the thread');
  // On to a runner key the owner hasn't allowed: no room, so the file goes,
  // and the mark stays (nothing re-uploads it) saying that stretch is a hole.
  await move(b, M, CLOUD, OWNER, CLOUD_KEY);
  assert.equal(b.rows('archiveText').length, 0);
  assert.equal(b.hasFile('y1'), false);
  assert.deepEqual([usage(b, LAPTOP).bytes, usage(b, CLOUD).bytes], [0, 0]);
  assert.deepEqual([mark(b, M)!.runnerId, mark(b, M)!.throughSeq], [CLOUD, 7]);
  assert.deepEqual(mark(b, M)!.holes, [{ from: 0, to: 7 }]);
});

test('with the experiment off nothing calls it: a thread cleared or moved, and a file checked, find empty tables and write nothing', async () => {
  const b = await setup();
  await upsert(b, MINI_KEY, M, MINI);
  await move(b, M, LAPTOP, MINI_KEY, OWNER);
  await call(b.ctx, sync.removeThreads, { key: OWNER, threadIds: [M], runnerId: LAPTOP });
  for (const t of ['archiveUploads', 'archiveText', 'archiveMarks', 'archiveUsage']) assert.equal(b.rows(t).length, 0, t);
});

test("dropText takes out a page a call, a stretch's parts never split, and says there is more until there is none", async () => {
  const b = await setup();
  await upsert(b, OWNER, T, LAPTOP);
  // Stretches of two parts at seqs 0 to 9, then 199 of one: the page's end falls inside seq 9's two.
  const now = Date.now();
  const rows: [number, number, number][] = [];
  for (let seq = 0; seq < 10; seq++) rows.push([seq, 0, 2], [seq, 1, 2]);
  for (let seq = 10; seq < 209; seq++) rows.push([seq, 0, 1]);
  for (const [i, [seq, part, parts]] of rows.entries()) {
    await b.ctx.db.insert('archiveText', { threadId: T, runnerId: LAPTOP, fromSeq: seq, toSeq: seq, part, parts, storageId: b.file(`d${i}`, 100), bytes: 100, events: 1, sha256: SHA('d'), rules: 1, format: ARCHIVE_FORMAT, at: now });
  }
  await b.ctx.db.insert('archiveUsage', { runnerId: LAPTOP, bytes: rows.length * MIN, files: rows.length });
  await b.ctx.db.insert('archiveMarks', { threadId: T, runnerId: LAPTOP, throughSeq: 208, rules: 1, updatedAt: now });
  const first = await call(b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 0 });
  assert.deepEqual(first, { throughSeq: 8, more: true, high: 208, holes: [], rev: 0 }, 'the mark kept below what went');
  // Never half a stretch: seq 9 went whole, past the page's 200.
  const left = b.rows('archiveText');
  assert.equal(left.length, 18);
  assert.ok(left.every((r) => r.fromSeq <= 8));
  const second = await call(b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 0 });
  assert.deepEqual(second, { throughSeq: -1, more: false });
  assert.equal(b.rows('archiveText').length, 0);
  assert.equal(mark(b, T), undefined, 'without keep (a private thread, an older runner) the mark goes, as in 151');
  assert.deepEqual([usage(b, LAPTOP).bytes, usage(b, LAPTOP).files], [0, 0]);
});

test("mid-move, the new runner's drop takes out the files and mark still the old runner's; another runner's is refused", async () => {
  const b = await setup();
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: true });
  await upsert(b, MINI_KEY, M, MINI);
  await upload(b, MINI_KEY, MINI, 'mm', 1000);
  assert.equal((await add(b, MINI_KEY, MINI, M, 0, 4, [{ storageId: 'mm', sha256: SHA('a') }])).ok, true);
  // switchThread has made it the main Mac's; rehomeRows hasn't run yet.
  const row = b.rows('threads').find((t) => t.threadId === M)!;
  await b.ctx.db.patch(row._id, { runnerId: LAPTOP });
  assert.deepEqual(await call(b.ctx, archive.dropText, { key: MINI_KEY, runnerId: MINI, threadId: M, fromSeq: 0 }), { refused: "not this runner's thread" });
  assert.equal(b.hasFile('mm'), true);
  assert.deepEqual(await call(b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: M, fromSeq: 0 }), { throughSeq: -1, more: false });
  assert.equal(b.hasFile('mm'), false);
  assert.equal(mark(b, M), undefined);
  assert.equal(usage(b, MINI).bytes, 0, 'given back to the runner it was charged to');
});

test('a stretch never goes over a file still there: no second row at the same place', async () => {
  const b = await setup();
  await upsert(b, OWNER, T, LAPTOP);
  await upload(b, OWNER, LAPTOP, 'k1', 100);
  await add(b, OWNER, LAPTOP, T, 0, 4, [{ storageId: 'k1', sha256: SHA('1') }]);
  // A mark gone with its file still there (a drop part done).
  await b.ctx.db.delete(mark(b, T)!._id);
  await upload(b, OWNER, LAPTOP, 'k2', 100);
  assert.deepEqual(await add(b, OWNER, LAPTOP, T, 0, 4, [{ storageId: 'k2', sha256: SHA('2') }]), { stale: true, throughSeq: -1 });
  assert.equal(b.rows('archiveText').length, 1);
  assert.equal(b.hasFile('k2'), false);
});

test('the cap is looked at again when a stretch is named: an upload made before it filled is given back', async () => {
  const b = await setup();
  await upsert(b, OWNER, T, LAPTOP);
  assert.equal(await upload(b, OWNER, LAPTOP, 'early', 1000), true);
  // Meanwhile the deployment went past its cap (another runner's moves in).
  await b.ctx.db.insert('archiveUsage', { runnerId: MINI, bytes: ARCHIVE_CAP_BYTES, files: 1, allowed: true });
  assert.deepEqual(await add(b, OWNER, LAPTOP, T, 0, 1, [{ storageId: 'early', sha256: SHA('e') }]), { over: true });
  assert.equal(b.hasFile('early'), false);
  assert.equal(usage(b, LAPTOP).bytes, 0);
  assert.equal(b.rows('archiveText').length, 0);
});

test('a runner key not allowed can write no mark, and is shown no deployment total; files count against a limit of their own', async () => {
  const b = await setup();
  await upsert(b, MINI_KEY, M, MINI);
  assert.deepEqual(await add(b, MINI_KEY, MINI, M, 0, 50, []), { notAllowed: true });
  assert.equal(mark(b, M), undefined);
  await b.ctx.db.insert('archiveUsage', { runnerId: LAPTOP, bytes: 12345, files: 1 });
  const m = await call(b.ctx, archive.textMarks, { key: MINI_KEY, runnerId: MINI });
  assert.equal(m.usage.total, undefined);
  assert.equal(m.usage.allowance, 0);
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: true });
  assert.equal((await call(b.ctx, archive.textMarks, { key: MINI_KEY, runnerId: MINI })).usage.total, 12345);
  // At its count of files, however few bytes: no more.
  await b.ctx.db.patch(b.rows('archiveUsage').find((u) => u.runnerId === MINI)!._id, { files: RUNNER_ARCHIVE_FILES });
  assert.equal(await outcome(call(b.ctx, archive.textUploadUrl, { key: MINI_KEY, runnerId: MINI })), 'retryLater');
});

test('a replaced, revoked or audited-away key loses its archive upload switch', async () => {
  const b = await setup();
  const allowed = () => b.rows('archiveUsage').find((u) => u.runnerId === MINI)?.allowed;
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: true });
  const made = await call(b.ctx, sync.addRunnerKey, { key: OWNER, runnerId: MINI, name: 'mac-mini', ownerRunnerId: 'm5m5m5m5m5m5', replace: true });
  assert.equal(allowed(), undefined, 'replaced');
  assert.equal(await outcome(call(b.ctx, archive.textUploadUrl, { key: made.key, runnerId: MINI })), 'forbidden');
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: true });
  await call(b.ctx, sync.revokeRunnerKey, { key: OWNER, runnerId: MINI });
  assert.equal(allowed(), undefined, 'revoked');
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: CLOUD, allowed: true });
  const listed = (await call(b.ctx, sync.audit, { key: OWNER, section: 'runnerKeys' })).rows as { kind: string; id: string; version: string; runnerId: string }[];
  const row = listed.find((r) => r.runnerId === CLOUD)!;
  assert.equal(await call(b.ctx, sync.auditRemove, { key: OWNER, rows: [{ kind: row.kind, id: row.id, version: row.version }] }), 1);
  assert.equal(b.rows('archiveUsage').find((u) => u.runnerId === CLOUD)?.allowed, undefined, 'audited away');
});

test('throwing away an upload gives back its bytes, never its place in the hourly count of URLs', async () => {
  const b = await setup();
  await upsert(b, OWNER, T, LAPTOP);
  await upload(b, OWNER, LAPTOP, 'r0', 100);
  await add(b, OWNER, LAPTOP, T, 0, 0, [{ storageId: 'r0', sha256: SHA('0') }]);
  await upload(b, OWNER, LAPTOP, 'r1', 100);
  // A repeat (discarded), then a drop: both files go, both tickets stay.
  await add(b, OWNER, LAPTOP, T, 0, 0, [{ storageId: 'r1', sha256: SHA('1') }]);
  await call(b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 0 });
  assert.deepEqual([b.hasFile('r0'), b.hasFile('r1')], [false, false]);
  assert.equal(b.rows('archiveUploads').length, 2);
  assert.equal(usage(b, LAPTOP).bytes, 0);
  // 598 more in the hour: the 601st URL is refused.
  for (let i = 0; i < 598; i++) await call(b.ctx, archive.textUploadUrl, { key: OWNER, runnerId: LAPTOP });
  assert.equal(await outcome(call(b.ctx, archive.textUploadUrl, { key: OWNER, runnerId: LAPTOP })), 'rateLimited');
  assert.equal(b.rows('archiveUploads').length, 600, 'the refused one made no ticket');
  // Counted in one row, not by reading back the hour's tickets.
  assert.deepEqual(b.componentRows('writeLimits').filter((r) => String(r.key).endsWith(LAPTOP)).map((r) => r.count), [600]);
  // Another runner's hour is its own.
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: true });
  assert.match(await call(b.ctx, archive.textUploadUrl, { key: MINI_KEY, runnerId: MINI }), /ticket=/);
  // An hour on, it may ask again.
  const realNow = Date.now;
  Date.now = () => realNow() + 61 * 60_000;
  try {
    assert.match(await call(b.ctx, archive.textUploadUrl, { key: OWNER, runnerId: LAPTOP }), /ticket=/);
  } finally {
    Date.now = realNow;
  }
});

test("a runner purged takes its archive with it: files of threads already gone, marks, tickets, counts; and a thread id with text left is no other runner's to claim", async () => {
  const b = await setup();
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: CLOUD, allowed: true });
  await upsert(b, CLOUD_KEY, C, CLOUD);
  await upload(b, CLOUD_KEY, CLOUD, 'c1', 1000);
  await add(b, CLOUD_KEY, CLOUD, C, 0, 2, [{ storageId: 'c1', sha256: SHA('c') }]);
  await upload(b, CLOUD_KEY, CLOUD, 'c2', 1000);
  // Another of its threads now the mini's, a move stuck before its text reached the mark: the number is the thread's, and stays.
  const D = '55555555-eeee-4000-8000-000000000001';
  await upsert(b, CLOUD_KEY, D, CLOUD);
  await upload(b, CLOUD_KEY, CLOUD, 'd1', 1000);
  await add(b, CLOUD_KEY, CLOUD, D, 0, 1, [{ storageId: 'd1', sha256: SHA('d') }]);
  await b.ctx.db.patch(b.rows('threads').find((t) => t.threadId === D)!._id, { runnerId: MINI });
  const dNum = b.rows('archiveNums').find((r) => r.threadId === D)!.num;
  // Its thread row gone some other way: the text is left over.
  await b.ctx.db.delete(b.rows('threads').find((t) => t.threadId === C)!._id);
  // Not another runner's id to take up meanwhile.
  await call(b.ctx, sync.upsertThreads, { key: MINI_KEY, threads: [thread(C, MINI)] }).catch(() => undefined);
  assert.equal(b.rows('threads').some((t) => t.threadId === C), false);
  await call(b.ctx, sync.revokeRunnerKey, { key: OWNER, runnerId: CLOUD });
  for (let i = 0; i < 20; i++) if ((await call(b.ctx, sync.purgeRunner, { key: OWNER, runnerId: CLOUD })).done) break;
  for (const t of ['archiveText', 'archiveMarks', 'archiveUploads', 'archiveUsage']) assert.equal(b.rows(t).filter((r) => r.runnerId === CLOUD).length, 0, t);
  assert.deepEqual(b.rows('archiveNums').map((r) => [r.threadId, r.num]), [[D, dNum]], "its own threads' numbers go, the moved one's stays");
  assert.deepEqual([b.hasFile('c1'), b.hasFile('c2')], [false, false]);
});

// ---- the stage 2 review, round 2

test("a thread's mark, or why it won't take any, asked before anything of it is uploaded", async () => {
  const b = await setup();
  await upsert(b, OWNER, T, LAPTOP);
  await upsert(b, CLOUD_KEY, C, CLOUD);
  assert.deepEqual(await call(b.ctx, archive.textThread, { key: OWNER, runnerId: LAPTOP, threadId: T }), { throughSeq: -1 });
  await upload(b, OWNER, LAPTOP, 'a', 100);
  await add(b, OWNER, LAPTOP, T, 0, 4, [{ storageId: 'a', sha256: SHA('a') }]);
  assert.deepEqual(await call(b.ctx, archive.textThread, { key: OWNER, runnerId: LAPTOP, threadId: T }), { throughSeq: 4, rules: 1, high: 4, holes: [], rev: 1, num: 1 });
  // Another runner's, one that isn't there, and a closed id.
  assert.deepEqual(await call(b.ctx, archive.textThread, { key: MINI_KEY, runnerId: MINI, threadId: C }), { refused: "not this runner's thread" });
  assert.deepEqual(await call(b.ctx, archive.textThread, { key: MINI_KEY, runnerId: MINI, threadId: M }), { refused: "not this runner's thread" });
  assert.deepEqual(await call(b.ctx, archive.textThread, { key: OWNER, runnerId: LAPTOP, threadId: M }), { refused: "not this runner's thread" });
  assert.equal(await outcome(call(b.ctx, archive.textThread, { key: MINI_KEY, runnerId: CLOUD, threadId: C })), 'forbidden');
  // A closed id: said so to the owner key, whose thread it still is; a runner
  // key's is no longer its own once it's going, and another's closed id is
  // refused like any other of another's (whether it's closed isn't told).
  for (const [threadId, runnerId] of [[T, LAPTOP], [C, CLOUD]] as const) {
    await b.ctx.db.insert('threadClears', { threadId, runnerId, clearState: { kind: 'clearing', moving: false, retryAt: Date.now() + 60_000 }, clearStateTimers: [] });
  }
  assert.deepEqual(await call(b.ctx, archive.textThread, { key: OWNER, runnerId: LAPTOP, threadId: T }), { closed: true });
  assert.deepEqual(await call(b.ctx, archive.textThread, { key: MINI_KEY, runnerId: MINI, threadId: C }), { refused: "not this runner's thread" });
  assert.deepEqual(await call(b.ctx, archive.textThread, { key: CLOUD_KEY, runnerId: CLOUD, threadId: C }), { refused: "not this runner's thread" });
});

test("a stretch half uploaded is deleted at once and given back; one a stretch names, or another runner's, is left", async () => {
  const b = await setup();
  await upsert(b, OWNER, T, LAPTOP);
  await upload(b, OWNER, LAPTOP, 'named', 100);
  await add(b, OWNER, LAPTOP, T, 0, 0, [{ storageId: 'named', sha256: SHA('a') }]);
  await upload(b, OWNER, LAPTOP, 'half', 100);
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: true });
  await upload(b, MINI_KEY, MINI, 'theirs', 100);
  assert.equal(usage(b, LAPTOP).bytes, 2 * MIN);
  await call(b.ctx, archive.discardText, { key: OWNER, runnerId: LAPTOP, storageIds: ['named', 'half', 'theirs'] });
  assert.deepEqual([b.hasFile('named'), b.hasFile('half'), b.hasFile('theirs')], [true, false, true]);
  assert.deepEqual([usage(b, LAPTOP).bytes, usage(b, LAPTOP).files], [MIN, 1]);
  assert.equal(usage(b, MINI).bytes, MIN);
  assert.equal(b.rows('archiveUploads').length, 3, 'its ticket kept for the hourly count');
});

test('past 100 holes the closest two are joined and said to be mixed, so stored text inside is never taken for missing', () => {
  let holes: Hole[] | undefined;
  for (let i = 0; i < 101; i++) holes = withHole(holes, i * 10, i * 10 + 2);
  assert.equal(holes!.length, 100);
  const joined = holes!.filter((h) => h.mixed);
  assert.equal(joined.length, 1);
  assert.equal(joined[0]!.to - joined[0]!.from, 12, 'two holes and the stored seqs between');
  assert.ok(holes!.filter((h) => !h.mixed).every((h) => h.to - h.from === 2), 'the rest exactly as they were');
  // Joined again with its neighbour: still said.
  holes = withHole(holes, joined[0]!.to + 1, joined[0]!.to + 1);
  assert.equal(holes.find((h) => h.from === joined[0]!.from)!.mixed, true);
});

// ---- stage 3: the archive's limits and re-sends (API 152)

// A file through the route, its ticket asked as a re-send of the thread up to `toSeq`.
async function uploadAgain(b: B, key: string, runnerId: string, id: string, bytes: number, threadId: string, toSeq: number): Promise<unknown> {
  const url = await call(b.ctx, archive.textUploadUrl, { key, runnerId, resend: { threadId, toSeq } });
  return claimAndFinish(b.ctx, archive.claimTextUpload, archive.finishTextUpload, { ticket: new URL(url).searchParams.get('ticket'), storageId: b.file(id, bytes), bytes });
}
const setLimit = (b: B, key: string, text: number | null) => call(b.ctx, archive.setLimits, { key, text });
const MiB = 1024 * 1024;

test("only the owner key sees and sets the archive's text limit, within bounds, and back to the default", async () => {
  const b = await setup();
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: true });
  assert.equal(await outcome(setLimit(b, MINI_KEY, 10 * 1024 * MiB)), 'forbidden');
  assert.equal(await outcome(call(b.ctx, archive.textLimits, { key: MINI_KEY })), 'forbidden');
  assert.equal(b.rows('archiveSettings').length, 0);
  const l = await call(b.ctx, archive.textLimits, { key: OWNER });
  assert.deepEqual([l.text, l.isDefault, l.textTotal], [ARCHIVE_CAP_BYTES, true, 0]);
  // Under Free's 1 GB with the re-send margin, two runners' pictures and a move's room.
  assert.equal(ARCHIVE_CAP_BYTES, 450 * MiB);
  assert.ok(ARCHIVE_CAP_BYTES + RESEND_BYTES + 2 * 150 * MiB + 120 * MiB < 1e9);
  const set = await setLimit(b, OWNER, 10 * 1024 * MiB);
  assert.deepEqual([set.text, set.isDefault], [10 * 1024 * MiB, false]);
  for (const bad of [MIN_TEXT_LIMIT - 1, MAX_TEXT_LIMIT + 1, 100.5, -1, 0]) assert.equal(await outcome(setLimit(b, OWNER, bad)), 'badArgs', String(bad));
  assert.equal((await call(b.ctx, archive.textLimits, { key: OWNER })).text, 10 * 1024 * MiB, 'a bad value changes nothing');
  // A runner key's usage says the limit too, once it's allowed; the unallowed see no totals.
  await upsert(b, MINI_KEY, M, MINI);
  const marks = await call(b.ctx, archive.textMarks, { key: MINI_KEY, runnerId: MINI });
  assert.deepEqual([marks.usage.limit, marks.usage.cap, marks.usage.textTotal], [10 * 1024 * MiB, 10 * 1024 * MiB, 0]);
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: false });
  const hidden = await call(b.ctx, archive.textMarks, { key: MINI_KEY, runnerId: MINI });
  assert.deepEqual([hidden.usage.total, hidden.usage.textTotal, hidden.usage.limit], [undefined, undefined, undefined]);
  // Nor the owner's setting under its old name: the default there.
  assert.equal(hidden.usage.cap, ARCHIVE_CAP_BYTES);
  // The usage alone says the same as the marks' (152).
  assert.deepEqual(await call(b.ctx, archive.textUsage, { key: MINI_KEY, runnerId: MINI }), hidden.usage);
  assert.equal((await setLimit(b, OWNER, null)).isDefault, true);
  assert.equal(b.rows('archiveSettings').length, 0);
});

test('at the limit new text is refused while a drop and its re-send up to the mark\'s high go through; past high is new text; the re-send ceiling holds', async () => {
  const b = await setup();
  await upsert(b, OWNER, T, LAPTOP);
  assert.equal(await upload(b, OWNER, LAPTOP, 't0', 1000), true);
  await add(b, OWNER, LAPTOP, T, 0, 4, [{ storageId: 't0', sha256: SHA('0') }]);
  assert.equal(await upload(b, OWNER, LAPTOP, 't1', 1000), true);
  await add(b, OWNER, LAPTOP, T, 5, 9, [{ storageId: 't1', sha256: SHA('9') }]);
  // The rest of the deployment's text fills the limit.
  await setLimit(b, OWNER, MIN_TEXT_LIMIT);
  await b.ctx.db.insert('archiveUsage', { runnerId: CLOUD, bytes: MIN_TEXT_LIMIT, files: 1 });
  assert.equal(await outcome(upload(b, OWNER, LAPTOP, 'new', 1000)), 'retryLater', 'new text waits');
  // A redo: the drop is never checked against the limit...
  assert.deepEqual(await call(b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 5 }), { throughSeq: 4, more: false, high: 9, holes: [], rev: 2, num: 1 });
  // ...and its re-send up to `high` goes, by Convex's own mark.
  assert.equal(await uploadAgain(b, OWNER, LAPTOP, 'again', 1000, T, 9), true);
  assert.equal(await uploadAgain(b, OWNER, LAPTOP, 'sneak', 1000, T, 9), true);
  const ok = await add(b, OWNER, LAPTOP, T, 5, 9, [{ storageId: 'again', sha256: SHA('1') }]);
  assert.deepEqual([ok.ok, ok.throughSeq, ok.high], [true, 9, 9]);
  // Held again, it's no re-send: only a stretch past what Convex holds and up to `high` is.
  assert.equal(await outcome(uploadAgain(b, OWNER, LAPTOP, 'held', 1000, T, 9)), 'retryLater');
  // Past `high` is new text, whatever the caller says: its ticket is an ordinary one...
  assert.equal(await outcome(uploadAgain(b, OWNER, LAPTOP, 'past', 1000, T, 12)), 'retryLater');
  // ...and a re-send's upload named in a stretch past `high` is refused as over, and deleted.
  assert.deepEqual(await add(b, OWNER, LAPTOP, T, 10, 12, [{ storageId: 'sneak', sha256: SHA('2') }]), { over: true });
  assert.equal(b.hasFile('sneak'), false);
  // Another runner's thread's mark doesn't make this runner's upload a re-send.
  await upsert(b, MINI_KEY, M, MINI);
  await b.ctx.db.insert('archiveMarks', { threadId: M, runnerId: MINI, throughSeq: 50, high: 50, updatedAt: 1 });
  assert.equal(await outcome(uploadAgain(b, OWNER, LAPTOP, 'theirs', 1000, M, 10)), 'retryLater');
  // Repeated re-sends never climb past the limit and RESEND_BYTES: 8 MiB files, as many as fit.
  await call(b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 5, keep: true });
  let n = 0;
  for (; n < 20; n++) if ((await outcome(uploadAgain(b, OWNER, LAPTOP, `r${n}`, 8 * MiB, T, 9).then((r) => (r === true ? undefined : Promise.reject(Object.assign(new Error('later'), { data: { kind: 'refused' } })))))) !== 'ok') break;
  const total = b.rows('archiveUsage').reduce((x, u) => x + u.bytes, 0);
  assert.ok(n > 0 && n < 20 && total <= MIN_TEXT_LIMIT + RESEND_BYTES, `${n} re-sends, ${total} bytes`);
  // A file that won't fit, its size said with the ticket (152), is refused before its body goes; a small one still fits.
  const ticket = (bytes: number) => call(b.ctx, archive.textUploadUrl, { key: OWNER, runnerId: LAPTOP, resend: { threadId: T, toSeq: 9 }, bytes });
  assert.equal(await outcome(ticket(8 * MiB)), 'retryLater');
  assert.equal(await outcome(ticket(1000)), 'ok');
  assert.equal(await outcome(ticket(11 * MiB)), 'badArgs', 'no file is that big');
  // Never named, they aren't parked past the limit for a day: each goes an hour after it came.
  const expiring = (b.scheduled as { fn: string; args: Record<string, unknown> }[]).filter((j) => j.fn.includes('expireResend'));
  assert.ok(expiring.length >= n, `${expiring.length} expiries for ${n} re-sends`);
  for (const j of expiring) await call(b.ctx, archive.expireResend, j.args);
  assert.equal(b.rows('archiveUsage').reduce((x, u) => x + u.bytes, 0), total - n * 8 * MiB);
  assert.equal(b.hasFile('r0'), false);
  // One named in time stays: its expiry finds it attached.
  assert.equal(b.hasFile('t0'), true);
});

test('the re-send margin is minted by nothing but stored text: no empty stretch, another runner, or a move gives it', async () => {
  const b = await setup();
  await upsert(b, OWNER, T, LAPTOP);
  // An empty stretch reaching far: the mark moves, `high` doesn't, and a drop to 0 keeps no mark.
  assert.equal((await call(b.ctx, archive.addText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 0, toSeq: 2 ** 40, rules: 1, format: ARCHIVE_FORMAT, events: 1, files: [] })).ok, true);
  assert.equal(mark(b, T)!.high, undefined);
  assert.deepEqual(await call(b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 0, keep: true }), { throughSeq: -1, more: false });
  assert.equal(mark(b, T), undefined);
  // So at the limit nothing of it is a re-send.
  await setLimit(b, OWNER, MIN_TEXT_LIMIT);
  await b.ctx.db.insert('archiveUsage', { runnerId: CLOUD, bytes: MIN_TEXT_LIMIT, files: 1 });
  assert.equal(await outcome(uploadAgain(b, OWNER, LAPTOP, 'forged', 1000, T, 10)), 'retryLater');
  // addText checks the mark's runner as the ticket does: a mark of another
  // runner's (mid-move) makes no upload of this one's a re-send.
  await setLimit(b, OWNER, null);
  assert.equal(await upload(b, OWNER, LAPTOP, 'early', 1000), true);
  await setLimit(b, OWNER, MIN_TEXT_LIMIT);
  await b.ctx.db.insert('archiveMarks', { threadId: T, runnerId: MINI, throughSeq: -1, high: 50, updatedAt: 1 });
  assert.deepEqual(await add(b, OWNER, LAPTOP, T, 0, 9, [{ storageId: 'early', sha256: SHA('e') }]), { over: true });
});

test('a limit lowered under what is stored deletes nothing and holds back no drop; raised, new text goes at once', async () => {
  const b = await setup();
  await upsert(b, OWNER, T, LAPTOP);
  for (let i = 0; i < 3; i++) {
    assert.equal(await upload(b, OWNER, LAPTOP, `f${i}`, 1000), true);
    await add(b, OWNER, LAPTOP, T, i * 10, i * 10 + 9, [{ storageId: `f${i}`, sha256: SHA(String(i)) }]);
  }
  // Another runner's text: past the limit about to be set.
  await b.ctx.db.insert('archiveUsage', { runnerId: CLOUD, bytes: 100 * MiB, files: 100 });
  await setLimit(b, OWNER, MIN_TEXT_LIMIT);
  assert.equal(b.rows('archiveText').length, 3, 'nothing deleted');
  assert.equal(await outcome(upload(b, OWNER, LAPTOP, 'new', 1000)), 'retryLater');
  assert.deepEqual(await call(b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 20 }), { throughSeq: 19, more: false, high: 29, holes: [], rev: 3, num: 1 });
  await setLimit(b, OWNER, 1024 * MiB);
  assert.equal(await upload(b, OWNER, LAPTOP, 'new2', 1000), true);
  assert.equal((await add(b, OWNER, LAPTOP, T, 20, 35, [{ storageId: 'new2', sha256: SHA('e') }])).high, 35);
});

test("a drop to the start keeps the mark at -1 with its high; textThread, textMarks and addText take it as nothing held", async () => {
  const b = await setup();
  await upsert(b, OWNER, T, LAPTOP);
  assert.equal(await upload(b, OWNER, LAPTOP, 'a', 1000), true);
  await add(b, OWNER, LAPTOP, T, 0, 9, [{ storageId: 'a', sha256: SHA('a') }]);
  await call(b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 0, keep: true });
  // textThread and textMarks: -1, with high.
  assert.deepEqual(await call(b.ctx, archive.textThread, { key: OWNER, runnerId: LAPTOP, threadId: T }), { throughSeq: -1, rules: 1, high: 9, holes: [], rev: 1, num: 1 });
  assert.deepEqual((await call(b.ctx, archive.textMarks, { key: OWNER, runnerId: LAPTOP })).marks, [{ threadId: T, throughSeq: -1, rules: 1, high: 9, holes: [], rev: 1, num: 1 }]);
  // addText: the next stretch starts at 0, a re-send; one starting past 0 needs `gap`.
  assert.equal(await upload(b, OWNER, LAPTOP, 'b', 1000), true);
  assert.deepEqual(await add(b, OWNER, LAPTOP, T, 3, 5, [{ storageId: 'b', sha256: SHA('b') }]), { stale: true, throughSeq: -1, high: 9, holes: [], rev: 1, num: 1 });
  assert.equal(await upload(b, OWNER, LAPTOP, 'c', 1000), true);
  const ok = await add(b, OWNER, LAPTOP, T, 0, 5, [{ storageId: 'c', sha256: SHA('c') }]);
  assert.deepEqual([ok.ok, ok.throughSeq, ok.high], [true, 5, 9]);
  // An answer lost of a drop to -1, asked again: the same answer.
  await call(b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 0, keep: true });
  assert.deepEqual(await call(b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 0, keep: true }), { throughSeq: -1, more: false, high: 9, holes: [], rev: 2, num: 1 });
  // A thread removed takes its kept mark with it.
  await call(b.ctx, sync.removeThreads, { key: OWNER, threadIds: [T], runnerId: LAPTOP });
  assert.equal(mark(b, T), undefined);
});

test("mid-move, an empty stretch from the thread's new runner doesn't carry the old runner's high over", async () => {
  const b = await setup();
  // The thread is the main Mac's now; the move hasn't reached its mark, still the mini's with high 1000.
  await upsert(b, OWNER, T, LAPTOP);
  await b.ctx.db.insert('archiveMarks', { threadId: T, runnerId: MINI, throughSeq: 1000, high: 1000, updatedAt: 1 });
  assert.equal((await add(b, OWNER, LAPTOP, T, 1001, 1001, [])).ok, true);
  assert.deepEqual([mark(b, T)!.runnerId, mark(b, T)!.high], [LAPTOP, undefined]);
  // So its drop to nothing keeps no mark, and nothing of it is a re-send.
  await call(b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 0, keep: true });
  assert.equal(mark(b, T), undefined);
});


// ---- stage 3 A2: rev, nums, uploadedBy, kind, and what A1's last review left

test("mid-move, textThread and dropText tell the caller nothing of the other runner's mark but how far it holds", async () => {
  const b = await setup();
  await upsert(b, OWNER, T, LAPTOP);
  await b.ctx.db.insert('archiveMarks', { threadId: T, runnerId: MINI, throughSeq: 5, rules: 1, high: 50, rev: 7, updatedAt: 1 });
  assert.deepEqual(await call(b.ctx, archive.textThread, { key: OWNER, runnerId: LAPTOP, threadId: T }), { throughSeq: 5, rules: 1 });
  assert.deepEqual(await call(b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 3, keep: true }), { throughSeq: 2, more: false });
});

test('rev rises with every stretch recorded, across threads and runners; on its rows and mark; kept through a drop to -1', async () => {
  const b = await setup();
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: true });
  await upsert(b, OWNER, T, LAPTOP);
  await upsert(b, MINI_KEY, M, MINI);
  const revs: number[] = [];
  for (const [key, runnerId, threadId, from, id] of [
    [OWNER, LAPTOP, T, 0, 'r1'],
    [MINI_KEY, MINI, M, 0, 'r2'],
    [OWNER, LAPTOP, T, 5, 'r3'],
    [MINI_KEY, MINI, M, 5, 'r4'],
  ] as const) {
    assert.equal(await upload(b, key, runnerId, id, 1000), true);
    const a = await add(b, key, runnerId, threadId, from, from + 4, [{ storageId: id, sha256: SHA('a') }]);
    revs.push(a.rev);
    assert.equal(b.rows('archiveText').find((r) => r.storageId === id)!.rev, a.rev);
    assert.equal(b.rows('archiveText').find((r) => r.storageId === id)!.uploadedBy, runnerId);
    assert.equal(mark(b, threadId)!.rev, a.rev);
  }
  assert.deepEqual(revs, [1, 2, 3, 4]);
  // An empty stretch moves the mark, and takes one too.
  assert.equal((await add(b, OWNER, LAPTOP, T, 10, 12, [])).rev, 5);
  // A drop to -1 keeps the mark's rev (and high); what goes again takes a new one.
  const d = await call(b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: T, fromSeq: 0, keep: true });
  assert.deepEqual([d.throughSeq, d.rev, d.high], [-1, 5, 9]);
  assert.equal(await upload(b, OWNER, LAPTOP, 'r5', 1000), true);
  assert.equal((await add(b, OWNER, LAPTOP, T, 0, 4, [{ storageId: 'r5', sha256: SHA('a') }])).rev, 6);
});

test('a thread is numbered once, by addText or nums, never two threads one number; nums is deduped, bounded and the runner\'s own', async () => {
  const b = await setup();
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: true });
  await upsert(b, OWNER, T, LAPTOP);
  await upsert(b, OWNER, C, LAPTOP);
  await upsert(b, MINI_KEY, M, MINI);
  // Stage 2's marks have no number: nums gives one, once.
  await b.ctx.db.insert('archiveMarks', { threadId: C, runnerId: LAPTOP, throughSeq: 3, updatedAt: 1 });
  const nums = (key: string, runnerId: string, threadIds: string[]) => call(b.ctx, archive.nums, { key, runnerId, threadIds });
  assert.deepEqual(await nums(OWNER, LAPTOP, [C, C, T, 'not-a-thread']), [{ threadId: C, num: 1 }], 'deduped; T has no mark yet');
  assert.deepEqual(await nums(OWNER, LAPTOP, [C]), [{ threadId: C, num: 1 }], 'never given again');
  assert.equal((await add(b, OWNER, LAPTOP, T, 0, 2, [])).num, 2);
  assert.deepEqual(await nums(OWNER, LAPTOP, [T]), [{ threadId: T, num: 2 }]);
  // Another runner's thread: nothing, and nothing given.
  assert.equal(await upload(b, MINI_KEY, MINI, 'm1', 1000), true);
  const am = await add(b, MINI_KEY, MINI, M, 0, 2, [{ storageId: "m1", sha256: SHA("d") }]);
  assert.equal(am.num, 3, JSON.stringify(am));
  assert.deepEqual(await nums(OWNER, LAPTOP, [M]), []);
  assert.deepEqual(await nums(MINI_KEY, LAPTOP, [T]).catch((e) => e.data?.kind), 'forbidden');
  assert.equal(await outcome(nums(OWNER, LAPTOP, Array.from({ length: 201 }, () => T))), 'badArgs');
  assert.equal(new Set(b.rows('archiveNums').map((r) => r.num)).size, b.rows('archiveNums').length);
  // A move keeps the number (it's the thread's), and uploadedBy.
  await move(b, M, LAPTOP, MINI_KEY, OWNER);
  assert.deepEqual(await nums(OWNER, LAPTOP, [M]), [{ threadId: M, num: 3 }]);
  assert.deepEqual(b.rows('archiveText').filter((r) => r.threadId === M).map((r) => [r.runnerId, r.uploadedBy]), [[LAPTOP, MINI]]);
});

test('kind: text counts as text, index as index, stage 2 uploads with none as text; totals sum both', async () => {
  const b = await setup();
  await upsert(b, OWNER, T, LAPTOP);
  assert.equal(await upload(b, OWNER, LAPTOP, 't1', 10_000), true);
  assert.equal(b.rows('archiveUploads')[0]!.kind, 'text');
  // An index part's upload row (piece B issues them) and a stage 2 one with no kind, both unnamed.
  await b.ctx.db.insert('archiveUploads', { ticketHash: 'h1', runnerId: LAPTOP, issuedAt: Date.now(), storageId: b.file('i1', 20_000), bytes: 20_000, kind: 'index' });
  await b.ctx.db.insert('archiveUploads', { ticketHash: 'h2', runnerId: LAPTOP, issuedAt: Date.now(), storageId: b.file('o1', 30_000), bytes: 30_000 });
  const row = usage(b, LAPTOP) as { bytes: number; files: number; _id: string };
  await b.ctx.db.patch(row._id, { bytes: 10_000 + 30_000, files: 2, indexBytes: 20_000, indexFiles: 1 });
  const u = (await call(b.ctx, archive.textUsage, { key: OWNER, runnerId: LAPTOP })) as Record<string, number>;
  assert.deepEqual([u.bytes, u.indexBytes, u.total, u.textTotal], [40_000, 20_000, 60_000, 40_000]);
  // No ceiling of its own for the index any more (S3: the room rule is indexRoom's).
  assert.equal('indexCeiling' in u, false);
  // Discarded: each counts its own kind down.
  await call(b.ctx, archive.discardText, { key: OWNER, runnerId: LAPTOP, storageIds: ['i1', 'o1', 't1'] });
  const after = usage(b, LAPTOP) as { bytes: number; files: number; indexBytes?: number; indexFiles?: number };
  assert.deepEqual([after.bytes, after.files, after.indexBytes, after.indexFiles], [0, 0, 0, 0]);
  // An index upload is never a stretch's text.
  await b.ctx.db.insert('archiveUploads', { ticketHash: 'h3', runnerId: LAPTOP, issuedAt: Date.now(), storageId: b.file('i2', 5000), bytes: 5000, kind: 'index' });
  const ai = await add(b, OWNER, LAPTOP, T, 0, 2, [{ storageId: "i2", sha256: SHA("e") }]).catch((e) => e.data?.kind);
  assert.equal(ai, 'forbidden', JSON.stringify(ai));
  // Refused before any exit that deletes what it names: a stretch out of
  // bounds, or a repeat of one already recorded, leaves the index upload be.
  assert.equal(await outcome(add(b, OWNER, LAPTOP, T, 2, 1, [{ storageId: 'i2', sha256: SHA('e') }])), 'forbidden');
  assert.equal(await upload(b, OWNER, LAPTOP, 't2', 4000), true);
  assert.ok('ok' in (await add(b, OWNER, LAPTOP, T, 0, 2, [{ storageId: 't2', sha256: SHA('d') }])));
  assert.equal(await outcome(add(b, OWNER, LAPTOP, T, 0, 2, [{ storageId: 'i2', sha256: SHA('d') }])), 'forbidden');
  assert.ok(b.hasFile('i2'), 'the index upload is still there');
  // The owner's limits say the text alone, as usage's textTotal does.
  const textRow = usage(b, LAPTOP) as { _id: string };
  await b.ctx.db.patch(textRow._id, { indexBytes: 50_000, indexFiles: 1 });
  assert.equal((await call(b.ctx, archive.textLimits, { key: OWNER })).textTotal, (usage(b, LAPTOP) as { bytes: number }).bytes);
});

// A seeded random number generator (mulberry32): the same run each time.
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

test('the counters are what is stored, per runner and per kind, after any mix of uploads, size corrections, discards, prunes, drops, moves (with room and without), numbers, clears and purges (seeded)', async () => {
  for (const seed of [1, 2, 3]) {
    const r = rng(seed);
    const pick = <X,>(xs: readonly X[]): X => xs[Math.floor(r() * xs.length)]!;
    const b = await setup();
    await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: true });
    // The cloud runner's key isn't allowed to upload: a move to it has no room, its files go.
    const keyOf: Record<string, string> = { [LAPTOP]: OWNER, [MINI]: MINI_KEY, [CLOUD]: CLOUD_KEY };
    // Live threads and whose they are; each clear retires an id for good.
    const owner = new Map<string, string>();
    let nextThread = 0;
    const newThread = async () => {
      const id = `44444444-dddd-4000-8000-${String(++nextThread).padStart(12, '0')}`;
      const runnerId = pick([LAPTOP, MINI]);
      await upsert(b, keyOf[runnerId]!, id, runnerId);
      owner.set(id, runnerId);
    };
    for (let i = 0; i < 3; i++) await newThread();
    const seen = { add: 0, drop: 0, moved: 0, noRoom: 0, pruned: 0, indexGone: 0, corrected: 0, nums: 0, cleared: 0 };
    let n = 0;
    const file = () => `f${seed}-${++n}`;
    const realNow = Date.now;
    let skew = 0;
    Date.now = () => realNow() + skew;
    const check = (step: string) => {
      for (const runnerId of [LAPTOP, MINI, CLOUD]) {
        const want = { bytes: 0, files: 0, indexBytes: 0, indexFiles: 0 };
        for (const t of b.rows('archiveText').filter((x) => x.runnerId === runnerId)) {
          want.bytes += Math.max(MIN, t.bytes);
          want.files++;
          assert.ok(b.hasFile(t.storageId), `${step}: a row's file is stored`);
        }
        for (const u of b.rows('archiveUploads').filter((x) => x.runnerId === runnerId && x.storageId && !x.attachedAt)) {
          if ((u.kind ?? 'text') === 'index') {
            want.indexBytes += Math.max(MIN, u.bytes ?? 0);
            want.indexFiles++;
          } else {
            want.bytes += Math.max(MIN, u.bytes ?? 0);
            want.files++;
          }
        }
        const row = b.rows('archiveUsage').find((x) => x.runnerId === runnerId);
        assert.deepEqual({ bytes: row?.bytes ?? 0, files: row?.files ?? 0, indexBytes: row?.indexBytes ?? 0, indexFiles: row?.indexFiles ?? 0 }, want, `seed ${seed}, ${step}, ${runnerId}`);
      }
      const nums = b.rows('archiveNums').map((x) => x.num);
      assert.equal(new Set(nums).size, nums.length, `${step}: one number one thread`);
      // A number only for a thread still here: a clear takes it.
      for (const x of b.rows('archiveNums')) assert.ok(owner.has(x.threadId), `${step}: a cleared thread's number is gone`);
    };
    try {
      for (let step = 0; step < 200; step++) {
        const op = pick(['upload', 'upload', 'mismatch', 'add', 'add', 'add', 'index', 'discard', 'drop', 'drop', 'drop', 'move', 'move', 'nums', 'clear', 'prune', 'thread'] as const);
        const live = [...owner.keys()];
        const threadId = live.length ? pick(live) : undefined;
        const runnerId = threadId ? owner.get(threadId)! : pick([LAPTOP, MINI]);
        const key = keyOf[runnerId]!;
        // The cloud runner uploads nothing (not allowed): its threads only drop, move, clear and number.
        const uploader = runnerId === CLOUD ? pick([LAPTOP, MINI]) : runnerId;
        const indexRows = () => b.rows('archiveUploads').filter((u) => u.kind === 'index').length;
        const indexBefore = indexRows();
        if (op === 'thread') await newThread();
        else if (op === 'upload') await upload(b, keyOf[uploader]!, uploader, file(), 1 + Math.floor(r() * 20_000));
        else if (op === 'mismatch') {
          // The route counted what it was told; the file is another size: addText puts it right.
          const url = await call(b.ctx, archive.textUploadUrl, { key: keyOf[uploader]!, runnerId: uploader });
          const ticket = new URL(url).searchParams.get('ticket');
          await claimAndFinish(b.ctx, archive.claimTextUpload, archive.finishTextUpload, { ticket, storageId: b.file(file(), 5000 + Math.floor(r() * 20_000)), bytes: 1 + Math.floor(r() * 3000) });
        } else if (op === 'index') {
          const size = 1 + Math.floor(r() * 20_000);
          const id = b.file(file(), size);
          await b.ctx.db.insert('archiveUploads', { ticketHash: `h${id}`, runnerId: uploader, issuedAt: Date.now(), storageId: id, bytes: size, kind: 'index' });
          await call(b.ctx, { handler: (ctx: unknown) => countArchive(ctx, uploader, 'index', Math.max(MIN, size), 1) }, {});
        } else if (op === 'nums' && threadId) {
          const ids = [threadId, ...live.slice(0, 3)];
          const out = (await call(b.ctx, archive.nums, { key, runnerId, threadIds: ids })) as { threadId: string; num: number }[];
          // Only threads with a mark of the caller's.
          for (const x of out) assert.equal(mark(b, x.threadId)?.runnerId, runnerId);
          if (out.length) seen.nums++;
        } else if (op === 'add' && threadId && runnerId !== CLOUD) {
          const mine = b.rows('archiveUploads').filter((u) => u.runnerId === runnerId && u.storageId && !u.attachedAt && (u.kind ?? 'text') === 'text');
          const files = mine.slice(0, 1 + Math.floor(r() * 2));
          const from = (mark(b, threadId)?.throughSeq ?? -1) + 1;
          const wrong = files.some((u) => b.rows('_storage').find((f) => f._id === u.storageId)?.size !== u.bytes);
          const out = await add(b, key, runnerId, threadId, from, from + Math.floor(r() * 5), files.map((u) => ({ storageId: u.storageId, sha256: SHA('a') })));
          if ('ok' in out && files.length) seen.add++;
          if ('ok' in out && wrong) seen.corrected++;
        } else if (op === 'discard') {
          const mine = b.rows('archiveUploads').filter((u) => u.runnerId === runnerId && u.storageId && !u.attachedAt);
          if (mine.length) await call(b.ctx, archive.discardText, { key, runnerId, storageIds: [pick(mine).storageId] });
        } else if (op === 'drop' && threadId) {
          const had = b.rows('archiveText').length;
          await call(b.ctx, archive.dropText, { key, runnerId, threadId, fromSeq: Math.floor(r() * 8), keep: r() < 0.5 });
          if (b.rows('archiveText').length < had) seen.drop++;
        } else if (op === 'move' && threadId) {
          const to = pick([LAPTOP, MINI, CLOUD].filter((x) => x !== runnerId));
          for (const row of b.rows('runners')) await b.ctx.db.patch('runners', row._id, { lastSeenAt: Date.now() });
          const had = b.rows('archiveText').filter((t) => t.threadId === threadId).length;
          await move(b, threadId, to, key, keyOf[to]!);
          owner.set(threadId, to);
          if (b.rows('archiveText').some((t) => t.threadId === threadId && t.runnerId === to)) seen.moved++;
          if (had && to === CLOUD) seen.noRoom++;
        } else if (op === 'clear' && threadId) {
          if (b.rows('archiveNums').some((x) => x.threadId === threadId)) seen.cleared++;
          await call(b.ctx, sync.removeThreads, { key, threadIds: [threadId], runnerId });
          owner.delete(threadId);
        } else if (op === 'prune') {
          skew += DAY / 2;
          const had = b.rows('archiveUploads').filter((u) => u.storageId && !u.attachedAt).length;
          await call(b.ctx, sync.pruneFiles, {});
          if (b.rows('archiveUploads').filter((u) => u.storageId && !u.attachedAt).length < had) seen.pruned++;
        }
        if (indexRows() < indexBefore) seen.indexGone++;
        check(`step ${step} (${op})`);
      }
      // Every kind of step happened, so the run checked something.
      for (const [what, count] of Object.entries(seen)) assert.ok(count > 0, `seed ${seed}: no ${what}`);
      // And the mini purged at the end: nothing of it counted or stored, its threads' numbers gone, the rest's kept.
      const minis = new Set(b.rows('archiveMarks').filter((m) => m.runnerId === MINI).map((m) => m.threadId));
      const kept = b.rows('archiveNums').filter((x) => !minis.has(x.threadId)).length;
      const files = b.rows('archiveText').filter((t) => t.runnerId === MINI).map((t) => t.storageId);
      await call(b.ctx, sync.revokeRunnerKey, { key: OWNER, runnerId: MINI });
      let done = false;
      for (let i = 0; i < 50 && !done; i++) done = (await call(b.ctx, sync.purgeRunner, { key: OWNER, runnerId: MINI })).done;
      assert.equal(done, true);
      for (const t of ['archiveText', 'archiveMarks', 'archiveUploads', 'archiveUsage']) assert.equal(b.rows(t).filter((x) => x.runnerId === MINI).length, 0, `seed ${seed}: purged ${t}`);
      assert.equal(files.some((f) => b.hasFile(f)), false, 'its files too');
      assert.equal(b.rows('archiveNums').filter((x) => minis.has(x.threadId)).length, 0);
      assert.equal(b.rows('archiveNums').length, kept);
      for (const id of minis) owner.delete(id);
      check('purge');
    } finally {
      Date.now = realNow;
    }
  }
});

// ---- stage 3, piece B's S3: index segments' tables, room and the part's ticket

const { ARCHIVE_CAP_FILES, RESEND_FILES, PUT_MAX_BYTES, PUT_MAX_PARTS, TEXT_TICKET_MS, attachIndexParts } = load('archiveFiles') as { ARCHIVE_CAP_FILES: number; RESEND_FILES: number; PUT_MAX_BYTES: number; PUT_MAX_PARTS: number; TEXT_TICKET_MS: number; attachIndexParts: (ctx: unknown, runnerId: string, put: string, uploads: string[], segmentId: string) => Promise<'ok' | 'gone'> };
const { UPLOAD_CLAIM_MS } = load('uploads') as { UPLOAD_CLAIM_MS: number };
const L = ARCHIVE_CAP_BYTES;
const FILL = 'fill00000001';

// A segment of the runner's, as S4's put will write it (nothing writes one
// yet); `counted`: its bytes and files in the runner's index usage, as they
// are once its put is in.
async function segment(b: B, runnerId: string, bytes: number, parts: number, o: { retireAt?: number; counted?: boolean } = {}): Promise<string> {
  const id = (await b.ctx.db.insert('archiveSegments', { runnerId, t0: 0, t1: null, builtRev: 1, buildSeq: 1, parts, bytes, at: Date.now(), ...(o.retireAt ? { retireAt: o.retireAt } : {}) })) as string;
  if (o.counted) await call(b.ctx, { handler: (ctx: unknown) => countArchive(ctx, runnerId, 'index', bytes, parts) }, {});
  return id;
}
// The deployment's total brought to `bytes` and `files` by another runner's text.
async function fill(b: B, bytes: number, files = 1) {
  const row = b.rows('archiveUsage').find((u) => u.runnerId === FILL);
  if (row) await b.ctx.db.patch(row._id, { bytes, files });
  else await b.ctx.db.insert('archiveUsage', { runnerId: FILL, bytes, files });
}
const total = (b: B) => b.rows('archiveUsage').reduce((n, u) => n + u.bytes + (u.indexBytes ?? 0), 0);
const totalFiles = (b: B) => b.rows('archiveUsage').reduce((n, u) => n + u.files + (u.indexFiles ?? 0), 0);
const indexUrl = (b: B, key: string, runnerId: string, bytes: number, replaces: string[] = [], put = 'put1') => call(b.ctx, archive.indexUploadUrl, { key, runnerId, bytes, replaces, put });
const ticketOf = (url: string) => new URL(url).searchParams.get('ticket')!;
const kindOf = (e: unknown) => (e as { data?: { kind?: string } }).data?.kind ?? Promise.reject(e);
// One part through the route: its ticket (or why not), then the claim and finish.
async function part(b: B, runnerId: string, id: string, bytes: number, replaces: string[] = [], o: { key?: string; put?: string } = {}): Promise<unknown> {
  let url: string;
  try {
    url = await indexUrl(b, o.key ?? OWNER, runnerId, bytes, replaces, o.put);
  } catch (e) {
    return kindOf(e);
  }
  return claimAndFinish(b.ctx, archive.claimTextUpload, archive.finishTextUpload, { ticket: ticketOf(url), storageId: b.file(id, bytes), bytes });
}
const indexUsage = (b: B, runnerId: string) => {
  const u = usage(b, runnerId) as { indexBytes?: number; indexFiles?: number };
  return [u.indexBytes ?? 0, u.indexFiles ?? 0];
};
// A body through /archive/upload itself (uploads.ts takeUpload), as the route runs it: its status.
async function viaRoute(b: B, url: string, body: Uint8Array<ArrayBuffer>, type = 'application/octet-stream'): Promise<number> {
  const ctx = {
    runMutation: (ref: unknown, args: Record<string, unknown>) => call(b.ctx, archive[String(ref).split('.')[2]!], args),
    storage: { store: (blob: Blob) => b.ctx.storage.store(blob), delete: (id: string) => b.ctx.storage.delete(id) },
  };
  const req = { url, method: 'POST', body: new Blob([body]).stream(), headers: new Headers({ 'Content-Type': type }) } as unknown as Request;
  return ((await takeUpload(ctx, req, { maxBytes: 10 * MiB, claim: 'internal.archive.claimTextUpload', finish: 'internal.archive.finishTextUpload', refused: 'refused' })) as Response).status;
}
// Date.now moved `ms` on for `f`.
async function at<T>(ms: number, f: () => Promise<T>): Promise<T> {
  const realNow = Date.now;
  const t = realNow();
  Date.now = () => t + ms;
  try {
    return await f();
  } finally {
    Date.now = realNow;
  }
}

test('S3: only the owner key gets an index part ticket, for a runner with no key of its own; a part is 1 byte to PART_BYTES, counted at least MIN, and no more than its ticket asked', async () => {
  const b = await setup();
  assert.equal(await outcome(indexUrl(b, MINI_KEY, MINI, 1000)), 'forbidden', 'a runner key');
  assert.equal(await outcome(indexUrl(b, OWNER, MINI, 1000)), 'forbidden', 'the owner, for a runner with a key of its own');
  assert.equal(await outcome(indexUrl(b, OWNER, 'any', 1000)), 'badArgs', 'no such runner id');
  assert.equal(access.mayCall({ owner: false, runnerId: 'box1', box: { id: 'b', threadId: T, keyHash: 'h' } }, 'indexUploadUrl'), false);
  assert.equal(await outcome(indexUrl(b, 'wrong', LAPTOP, 1000)), 'auth');
  assert.equal(b.rows('archiveUploads').length, 0, 'nothing recorded for a refusal');
  for (const bytes of [0, -1, 1.5, PART_BYTES + 1]) assert.equal(await outcome(indexUrl(b, OWNER, LAPTOP, bytes)), 'badArgs', String(bytes));
  for (const put of ['', 'a b', 'x'.repeat(65)]) assert.equal(await outcome(indexUrl(b, OWNER, LAPTOP, 1000, [], put)), 'badArgs', put);
  assert.equal(await part(b, LAPTOP, 'p1', PART_BYTES), true);
  assert.deepEqual(indexUsage(b, LAPTOP), [PART_BYTES, 1]);
  assert.equal(b.rows('archiveUploads')[0]!.kind, 'index');
  assert.equal(await part(b, LAPTOP, 'p0', 1), true);
  assert.deepEqual(indexUsage(b, LAPTOP), [PART_BYTES + MIN, 2], 'a byte counts as MIN');
  // The route goes by what arrives: past what the ticket asked it's refused, nothing counted, and the ticket counts no more.
  const url = await indexUrl(b, OWNER, LAPTOP, 1000);
  assert.equal(await claimAndFinish(b.ctx, archive.claimTextUpload, archive.finishTextUpload, { ticket: ticketOf(url), storageId: b.file('big', 1001), bytes: 1001 }), false);
  assert.deepEqual(indexUsage(b, LAPTOP), [PART_BYTES + MIN, 2]);
  assert.deepEqual(b.rows('archiveStaging')[0]!.tickets, [], 'out of the staging');
});

test('S3: a box key gets no index part ticket', async () => {
  const s = await boxBackend();
  const got = await s.boot();
  assert.equal(await outcome(call(s.ctx, archive.indexUploadUrl, { key: got.boxKey, runnerId: BOX_RUNNER, bytes: 1000, replaces: [], put: 'p' })), 'forbidden');
  assert.equal(s.rows('archiveUploads').length, 0);
});

test("S3: replaces names live segments of the runner's only, the same answer for another's and a retired one; at most 64, stored once each, in order; every part of a put names the same", async () => {
  const b = await setup();
  const mine = await segment(b, LAPTOP, 1000, 1);
  const mine2 = await segment(b, LAPTOP, 1000, 1);
  const theirs = await segment(b, CLOUD, 1000, 1);
  const retired = await segment(b, LAPTOP, 1000, 1, { retireAt: Date.now() });
  const said = async (replaces: string[], put = 'put1') => indexUrl(b, OWNER, LAPTOP, 1000, replaces, put).catch((e) => `${e.data?.kind}: ${e.data?.message}`);
  const other = await said([mine, theirs]);
  assert.match(other, /^badArgs/);
  assert.equal(await said([retired]), other, "a retired one is answered as another runner's is");
  assert.match(await said(Array.from({ length: 65 }, () => mine)), /^badArgs: at most 64/);
  assert.equal(b.rows('archiveUploads').length, 0);
  await said([mine2, mine, mine2]);
  assert.deepEqual(b.rows('archiveUploads')[0]!.replaces, [mine, mine2].sort());
  assert.match(await said([mine]), /^badArgs: every part of a put/);
  assert.match(await said([mine]), /^badArgs/);
  assert.doesNotMatch(await said([mine], 'put2'), /^badArgs/, 'another put may');
});

test('S3: a segment where there is none fits under the limit, never the margin; a growing replacement may use the margin and no more; a put stages at most PUT_MAX_PARTS and PUT_MAX_BYTES', async () => {
  const b = await setup();
  await fill(b, L - MiB);
  assert.equal(await part(b, LAPTOP, 'n1', 2 * MiB, [], { put: 'new' }), 'retryLater', 'net-new past L');
  assert.equal(await part(b, LAPTOP, 'n2', MiB / 2, [], { put: 'new' }), true, 'net-new within L');
  assert.equal(await part(b, LAPTOP, 'n3', MiB / 2 + 1, [], { put: 'new' }), 'retryLater', "its put's parts so far count");
  // A replacement of a small segment grows: into the margin, up to L + RESEND_BYTES after the swap.
  const old = await segment(b, LAPTOP, MIN, 1, { counted: true });
  await fill(b, L + 20 * MiB);
  let n = 0;
  while ((await part(b, LAPTOP, `g${n}`, 8 * MiB, [old], { put: 'grow' })) === true) n++;
  assert.equal(n, 5, "five 8 MiB parts fill what's left of the margin (44 MiB); the put before is dropped");
  assert.equal(b.hasFile('n2'), false);
  assert.ok(total(b) - MIN <= L + RESEND_BYTES && total(b) - MIN + 8 * MiB > L + RESEND_BYTES);
  // Net-new can't go there at all.
  assert.equal(await part(b, LAPTOP, 'n4', MIN, [], { put: 'new2' }), 'retryLater');
  // The put's caps, whatever the room.
  await fill(b, 0);
  for (let i = 0; i < PUT_MAX_PARTS; i++) assert.equal(await part(b, LAPTOP, `c${i}`, MiB, [], { put: 'caps' }), true);
  assert.equal(await part(b, LAPTOP, 'c9', MIN, [], { put: 'caps' }), 'badArgs', 'one part too many');
  assert.equal(await part(b, LAPTOP, 'd0', PART_BYTES, [], { put: 'bytes' }), true);
  assert.equal(PUT_MAX_BYTES, 8 * PART_BYTES);
  for (let i = 1; i < 8; i++) assert.equal(await part(b, LAPTOP, `d${i}`, PART_BYTES, [], { put: 'bytes' }), true);
  assert.equal(await part(b, LAPTOP, 'd8', 1, [], { put: 'bytes' }), 'badArgs', 'past PUT_MAX_BYTES');
});

test("S3: a replacement that doesn't grow always goes, the total past the limit and the margin (a limit lowered), until its put's parts pass the old segments' bytes or files", async () => {
  const b = await setup();
  const a = await segment(b, LAPTOP, 10 * MiB, 2, { counted: true });
  const c = await segment(b, LAPTOP, 6 * MiB, 1, { counted: true });
  await fill(b, L + RESEND_BYTES);
  // The owner lowers the limit under what's stored.
  await call(b.ctx, archive.setLimits, { key: OWNER, text: MIN_TEXT_LIMIT });
  assert.equal(await part(b, LAPTOP, 'r1', 8 * MiB, [c, a]), true);
  assert.equal(await part(b, LAPTOP, 'r2', 7 * MiB, [a, c]), true, 'the same set, in any order');
  // 15 MiB of 16 so far: a third file past the bytes is refused, one within them goes, a fourth file never.
  assert.equal(await part(b, LAPTOP, 'r3', MiB + 1, [a, c]), 'retryLater', 'past the old bytes');
  assert.equal(await part(b, LAPTOP, 'r4', MIN, [a, c]), true);
  assert.equal(await part(b, LAPTOP, 'r5', MIN, [a, c]), 'retryLater', 'one more file than the old ones');
  assert.deepEqual(indexUsage(b, LAPTOP), [16 * MiB + 15 * MiB + MIN, 6]);
});

test("S3: one put staged at a time: another put's ticket drops what the one before staged, so overlapping sets, a put tried again and tickets never used are never counted twice", async () => {
  const b = await setup();
  const a = await segment(b, LAPTOP, 8 * MiB, 1, { counted: true });
  const c = await segment(b, LAPTOP, 8 * MiB, 1, { counted: true });
  await fill(b, L + RESEND_BYTES - 16 * MiB);
  const base = total(b);
  assert.equal(await part(b, LAPTOP, 'x1', 8 * MiB, [a], { put: 'one' }), true);
  // Overlapping sets: each put drops the one before, so only one is ever stored.
  assert.equal(await part(b, LAPTOP, 'x2', 8 * MiB, [a, c], { put: 'two' }), true);
  assert.equal(await part(b, LAPTOP, 'x3', 8 * MiB, [a, c], { put: 'two' }), true);
  assert.equal(b.hasFile('x1'), false);
  assert.equal(await part(b, LAPTOP, 'x4', 8 * MiB, [c], { put: 'three' }), true);
  assert.deepEqual([b.hasFile('x2'), b.hasFile('x3'), total(b)], [false, false, base + 8 * MiB]);
  // The same set again after a crash, under a new name: the same.
  assert.equal(await part(b, LAPTOP, 'x5', 8 * MiB, [c], { put: 'four' }), true);
  assert.deepEqual([b.hasFile('x4'), total(b)], [false, base + 8 * MiB]);
  // A ticket counts at the size it asked for until it's used: a second for the same put finds no room.
  const t1 = await indexUrl(b, OWNER, LAPTOP, 8 * MiB, [c], 'five');
  assert.equal(b.hasFile('x5'), false);
  assert.equal(await outcome(indexUrl(b, OWNER, LAPTOP, 8 * MiB, [c], 'five')), 'retryLater');
  // Its claim and finish count the same, so it goes; once it's spent without a file it counts no more.
  const claimed = await call(b.ctx, archive.claimTextUpload, { ticket: ticketOf(t1) });
  assert.equal(claimed.raw, true);
  assert.equal(await call(b.ctx, archive.finishTextUpload, { ticket: ticketOf(t1), claim: claimed.claim, bytes: 0 }), false);
  assert.equal(await part(b, LAPTOP, 'x6', 8 * MiB, [c], { put: 'five' }), true);
  // A ticket of an older put, used after a newer put's ticket dropped it: refused.
  const old = await indexUrl(b, OWNER, LAPTOP, MiB, [c], 'six');
  await indexUrl(b, OWNER, LAPTOP, MiB, [c], 'seven');
  assert.equal(await call(b.ctx, archive.claimTextUpload, { ticket: ticketOf(old) }), false);
});

test('S3: a random run of tickets, claims, finishes and retirements never takes the total past L + RESEND_BYTES, nor the files past the cap and theirs, but by what the one put in flight replaces', async () => {
  let seed = 11;
  const r = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const b = await setup();
  const segs: string[] = [];
  const sizes = new Map<string, [number, number]>();
  for (let i = 0; i < 6; i++) {
    const parts = 1 + Math.floor(r() * 3);
    const bytes = Math.floor(parts * PART_BYTES * (0.5 + r() / 2));
    const id = await segment(b, LAPTOP, bytes, parts, { counted: true });
    segs.push(id);
    sizes.set(id, [bytes, parts]);
  }
  await fill(b, L - total(b) + Math.floor(r() * 20 * MiB), ARCHIVE_CAP_FILES - 40);
  // Time goes on as it runs: tickets lapse, claims time out, parts' hours come.
  const realNow = Date.now;
  let off = 0;
  Date.now = () => realNow() + off;
  try {
  const pending: { ticket: string; asked: number; claim?: string }[] = [];
  const why = new Map<string, number>();
  let files = 0;
  let put = 'p';
  let closest = -Infinity;
  const live = (id: string) => b.rows('archiveSegments').find((s) => s._id === id)!.retireAt === undefined;
  for (let step = 0; step < 600; step++) {
    off += Math.floor(r() * r() * 20 * 60_000);
    const x = r();
    if (x < 0.4) {
      // Mostly the put under way; now and then another (a crash, a new build).
      if (r() < 0.1) put = `p${step}`;
      let had = b.rows('archiveStaging').find((s) => s.put === put);
      if (had && !(had.replaces ?? []).every(live)) {
        put = `p${step}`;
        had = undefined;
      }
      const set = had?.replaces ?? segs.filter((id) => live(id) && r() < 0.4);
      const asked = 1 + Math.floor(r() * PART_BYTES);
      try {
        pending.push({ ticket: ticketOf(await indexUrl(b, OWNER, LAPTOP, asked, set, put)), asked });
      } catch (e) {
        const k = await kindOf(e);
        const m = `${k}: ${(e as { data?: { message?: string } }).data?.message?.slice(0, 30)}`;
        why.set(m, (why.get(m) ?? 0) + 1);
        // A put that's full (S4 would put it): the next one.
        if (k === 'badArgs') put = `p${step}`;
        assert.ok(['retryLater', 'badArgs'].includes(k), k);
      }
    } else if (x < 0.6 && pending.length) {
      // Mostly one of the latest; now and then an old one (of a put dropped since).
      const p = pending[r() < 0.8 ? Math.max(0, pending.length - 1 - Math.floor(r() * 3)) : Math.floor(r() * pending.length)]!;
      const c = await call(b.ctx, archive.claimTextUpload, { ticket: p.ticket });
      if (c && c !== 'later') p.claim = c.claim;
    } else if (x < 0.9 && pending.some((p) => p.claim)) {
      const k = pending.findLastIndex((p) => p.claim);
      const p = pending.splice(k, 1)[0]!;
      const bytes = r() < 0.9 ? 1 + Math.floor(r() * p.asked) : p.asked + 1;
      const id = `f${files++}`;
      const done = await call(b.ctx, archive.finishTextUpload, { ticket: p.ticket, claim: p.claim, storageId: b.file(id, bytes), bytes });
      if (done !== true) await b.ctx.storage.delete(id);
    } else if (x < 0.91) {
      // The sweep: parts whose hour is up go.
      await call(b.ctx, sync.pruneFiles, {});
    } else if (x < 0.93) {
      // A segment retired (another put took it, S4): its files go, counted down; a new one in its place.
      const id = segs.find(live);
      if (id) {
        const fresh = await segment(b, LAPTOP, sizes.get(id)![0], sizes.get(id)![1], { counted: true });
        segs.push(fresh);
        sizes.set(fresh, sizes.get(id)!);
        await b.ctx.db.patch(id as never, { retireAt: Date.now() });
        await call(b.ctx, { handler: (ctx: unknown) => countArchive(ctx, LAPTOP, 'index', -sizes.get(id)![0], -sizes.get(id)![1]) }, {});
      }
    }
    // What the one put in flight replaces, live: all it may be past by.
    const inFlight = b.rows('archiveUploads').filter((u) => u.kind === 'index' && u.storageId && !u.attachedAt);
    const puts = new Set(inFlight.map((u) => u.put));
    assert.ok(puts.size <= 1, `step ${step}: one put staged at a time`);
    const staging = b.rows('archiveStaging');
    assert.ok(staging.length <= 1);
    assert.deepEqual(inFlight.map((u) => u._id).sort(), (staging[0]?.parts ?? []).map((p: { upload: string }) => p.upload).sort(), `step ${step}: the record is the parts stored`);
    const replaced = [...new Set(inFlight.flatMap((u) => u.replaces ?? []))].filter(live);
    const exempt = replaced.reduce((n, id) => n + sizes.get(id)![0], 0);
    const exemptFiles = replaced.reduce((n, id) => n + sizes.get(id)![1], 0);
    assert.ok(total(b) <= L + RESEND_BYTES + exempt, `step ${step}: ${total(b) - L - RESEND_BYTES - exempt} bytes past`);
    closest = Math.max(closest, total(b) - L);
    assert.ok(totalFiles(b) <= ARCHIVE_CAP_FILES + RESEND_FILES + exemptFiles, `step ${step}: files`);
    assert.ok(inFlight.length <= PUT_MAX_PARTS && inFlight.reduce((n, u) => n + Math.max(MIN, u.bytes ?? 0), 0) <= PUT_MAX_BYTES);
  }
  assert.ok(files > 40, `${files} parts tried`);
  // It went past the limit, into the margin and the exemption.
  assert.ok(closest > RESEND_BYTES / 4, `${closest / MiB} MiB past L at most`);
  } finally {
    Date.now = realNow;
  }
});

test('S3: an index part goes through the route whatever its first bytes, never looked at as a picture; a text file still is', async () => {
  const b = await setup();
  const starts: Record<string, number[]> = { bmp: [0x42, 0x4d], jpeg: [0xff, 0xd8, 0xff], gif: [...Buffer.from('GIF89a')], ico: [0, 0, 1, 0], png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] };
  for (const [name, start] of Object.entries(starts)) {
    const body = new Uint8Array(4096);
    body.set(start);
    const url = await indexUrl(b, OWNER, LAPTOP, body.length, [], `put-${name}`);
    assert.equal(await viaRoute(b, url, body, name === 'png' ? 'image/png' : 'application/octet-stream'), 200, name);
  }
  assert.deepEqual(indexUsage(b, LAPTOP), [4096, 1], 'each put dropping the one before');
  // A text file that begins like a picture is still checked as one.
  const png = new Uint8Array(4096);
  png.set(starts.png!);
  assert.equal(await viaRoute(b, await call(b.ctx, archive.textUploadUrl, { key: OWNER, runnerId: LAPTOP }), png), 415);
  assert.equal(usage(b, LAPTOP).bytes, 0);
});

test('S3: a segment a put replaces retired after its ticket: no exemption and no margin, so nothing of the doomed put is stored', async () => {
  const b = await setup();
  const old = await segment(b, LAPTOP, 8 * MiB, 1, { counted: true });
  await fill(b, L - total(b));
  // At the claim.
  const t1 = ticketOf(await indexUrl(b, OWNER, LAPTOP, MiB, [old]));
  await b.ctx.db.patch(old as never, { retireAt: Date.now() });
  assert.equal(await call(b.ctx, archive.claimTextUpload, { ticket: t1 }), false);
  // At the finish.
  const old2 = await segment(b, LAPTOP, 8 * MiB, 1);
  const t2 = ticketOf(await indexUrl(b, OWNER, LAPTOP, MiB, [old2], 'put2'));
  const c = await call(b.ctx, archive.claimTextUpload, { ticket: t2 });
  await b.ctx.db.patch(old2 as never, { retireAt: Date.now() });
  assert.equal(await call(b.ctx, archive.finishTextUpload, { ticket: t2, claim: c.claim, storageId: b.file('late', MiB), bytes: MiB }), false);
  assert.deepEqual(indexUsage(b, LAPTOP), [8 * MiB, 1], 'only the old segment');
  assert.deepEqual(b.rows('archiveStaging'), [], 'nothing left in the staging');
});

test('S3: the route checks the room again as the part comes, whatever its ticket found', async () => {
  const b = await setup();
  const ticket = async (put: string) => ticketOf(await indexUrl(b, OWNER, LAPTOP, MiB, [], put));
  const t1 = await ticket('a');
  await fill(b, L - MiB / 2);
  assert.equal(await call(b.ctx, archive.claimTextUpload, { ticket: t1 }), 'later', 'the claim counts the bytes its ticket asked for');
  assert.deepEqual(b.rows('archiveStaging'), [], 'a refused ticket counts no more');
  await fill(b, 0);
  const t2 = await ticket('b');
  const c = await call(b.ctx, archive.claimTextUpload, { ticket: t2 });
  await fill(b, L - MiB / 2);
  assert.equal(await call(b.ctx, archive.finishTextUpload, { ticket: t2, claim: c.claim, storageId: b.file('late', MiB), bytes: MiB }), 'later');
  assert.deepEqual(indexUsage(b, LAPTOP), [0, 0]);
});

test('S3: a part no segment names is deleted an hour on and given back, by its own call or by pruneFiles if that never ran; nothing else is touched', async () => {
  const b = await setup();
  await upsert(b, OWNER, T, LAPTOP);
  assert.equal(await part(b, LAPTOP, 'x1', MiB), true);
  assert.equal(await part(b, LAPTOP, 'x2', MiB), true);
  // A text upload never named, with no hour of its own, waits for its day.
  assert.equal(await upload(b, OWNER, LAPTOP, 'txt', 5000), true);
  const jobs = b.scheduled as { fn: string; args: Record<string, unknown> }[];
  const expiries = jobs.filter((j) => j.fn.endsWith('expireIndexUpload'));
  assert.equal(expiries.length, 2);
  // Before the hour, its call leaves it be.
  await at(30 * 60_000, () => call(b.ctx, archive.expireIndexUpload, expiries[0]!.args));
  assert.ok(b.hasFile('x1'));
  await at(61 * 60_000, () => call(b.ctx, archive.expireIndexUpload, expiries[0]!.args));
  assert.equal(b.hasFile('x1'), false);
  assert.deepEqual(indexUsage(b, LAPTOP), [MiB, 1]);
  // x2's call never runs: the sweep has it, and only it.
  await at(61 * 60_000, () => call(b.ctx, sync.pruneFiles, {}));
  assert.equal(b.hasFile('x2'), false);
  assert.deepEqual(indexUsage(b, LAPTOP), [0, 0]);
  assert.ok(b.hasFile('txt'), 'a text upload is no part of the sweep');
  assert.equal(usage(b, LAPTOP).bytes, 5000);
  // Its ticket row stays for the hourly count, and is never swept again.
  assert.equal(b.rows('archiveUploads').filter((u) => u.kind === 'index' && u.expireAt !== undefined).length, 0);
  assert.equal(b.rows('archiveUploads').length, 3);
  // A part whose hour isn't up is left too.
  assert.equal(await part(b, LAPTOP, 'x3', MiB), true);
  await at(30 * 60_000, () => call(b.ctx, sync.pruneFiles, {}));
  assert.ok(b.hasFile('x3'));
});

test("S3: a part a segment's file names is never deleted by an upload's path, whatever its `attachedAt`: its hour, the sweep, discardText, a day on", async () => {
  const b = await setup();
  assert.equal(await part(b, LAPTOP, 'kept', MiB), true);
  const seg = await segment(b, LAPTOP, MiB, 1);
  await b.ctx.db.insert('archiveSegmentFiles', { segmentId: seg, part: 0, storageId: 'kept', bytes: MiB });
  const job = (b.scheduled as { fn: string; args: Record<string, unknown> }[]).find((j) => j.fn.endsWith('expireIndexUpload'))!;
  await at(61 * 60_000, () => call(b.ctx, archive.expireIndexUpload, job.args));
  await at(61 * 60_000, () => call(b.ctx, sync.pruneFiles, {}));
  assert.equal(b.rows('archiveUploads')[0]!.expireAt, undefined, 'not looked at again');
  await call(b.ctx, archive.discardText, { key: OWNER, runnerId: LAPTOP, storageIds: ['kept'] });
  await at(DAY + 60_000, () => call(b.ctx, sync.pruneFiles, {}));
  assert.ok(b.hasFile('kept'));
  assert.deepEqual(indexUsage(b, LAPTOP), [MiB, 1]);
});

for (const order of [
  ['call', 'sweep', 'discard'],
  ['discard', 'sweep', 'call'],
  ['sweep', 'call', 'discard'],
] as const) {
  test(`S3: a part's own call, the sweep and discardText (${order.join(', ')}) count it down once, another part still counted`, async () => {
    const b = await setup();
    assert.equal(await part(b, LAPTOP, 'x1', MiB), true);
    const job = (b.scheduled as { fn: string; args: Record<string, unknown> }[]).find((j) => j.fn.endsWith('expireIndexUpload'))!;
    // Stored half an hour later (the same put): its hour isn't up when x1's is.
    await at(30 * 60_000, () => part(b, LAPTOP, 'x2', 2 * MiB));
    const run = { call: () => call(b.ctx, archive.expireIndexUpload, job.args), sweep: () => call(b.ctx, sync.pruneFiles, {}), discard: () => call(b.ctx, archive.discardText, { key: OWNER, runnerId: LAPTOP, storageIds: ['x1'] }) };
    for (const step of order) await at(61 * 60_000, run[step]);
    assert.deepEqual([b.hasFile('x1'), b.hasFile('x2')], [false, true]);
    assert.deepEqual(indexUsage(b, LAPTOP), [2 * MiB, 1]);
  });
}

test('S3: the sweep reads only parts with an hour set, so a day of uploads without one never crowds them out; past a run of them it goes on in another', async () => {
  const b = await setup();
  assert.equal(await part(b, LAPTOP, 'y1', MiB), true);
  // More tickets with no hour (text, and parts spent) than a sweep takes in one go.
  for (let i = 0; i < 250; i++) await b.ctx.db.insert('archiveUploads', { ticketHash: `t${i}`, runnerId: LAPTOP, issuedAt: Date.now(), kind: i % 2 ? 'text' : 'index' });
  await at(61 * 60_000, () => call(b.ctx, sync.pruneFiles, {}));
  assert.equal(b.hasFile('y1'), false);
  assert.deepEqual(indexUsage(b, LAPTOP), [0, 0]);
  // 250 parts whose hour is up: 200 a run, and the run says to go on.
  const c = await setup();
  for (let i = 0; i < 250; i++) {
    await c.ctx.db.insert('archiveUploads', { ticketHash: `u${i}`, runnerId: LAPTOP, issuedAt: Date.now(), kind: 'index', put: 'p', storageId: c.file(`z${i}`, MIN), bytes: MIN, expireAt: Date.now() + 60 * 60_000 });
    await call(c.ctx, { handler: (ctx: unknown) => countArchive(ctx, LAPTOP, 'index', MIN, 1) }, {});
  }
  await at(61 * 60_000, () => call(c.ctx, sync.pruneFiles, {}));
  assert.equal(indexUsage(c, LAPTOP)[1], 50);
  assert.ok((c.scheduled as { fn: string }[]).some((j) => j.fn.endsWith('pruneFiles')), 'another run');
  await at(61 * 60_000, () => call(c.ctx, sync.pruneFiles, {}));
  assert.deepEqual(indexUsage(c, LAPTOP), [0, 0]);
});

test("S3: a ticket for another put drops the put before it in the same call, every stored part counted down once; another runner's put is untouched", async () => {
  const b = await setup();
  const DESK = 'desk00000001';
  await b.ctx.db.insert('runners', { runnerId: DESK, name: DESK, version: '1', lastSeenAt: Date.now(), startedAt: new Date().toISOString(), draining: false, threadCount: 0 });
  for (let i = 0; i < PUT_MAX_PARTS - 1; i++) assert.equal(await part(b, LAPTOP, `a${i}`, MiB, [], { put: 'a' }), true);
  assert.equal(await part(b, DESK, 'd0', MiB, [], { put: 'a' }), true, "another runner's put of the same name");
  const pending = ticketOf(await indexUrl(b, OWNER, LAPTOP, MiB, [], 'a'));
  assert.deepEqual(indexUsage(b, LAPTOP), [7 * MiB, 7]);
  // One call: the seven go, and the new put's ticket is the record.
  assert.match(await indexUrl(b, OWNER, LAPTOP, MiB, [], 'b'), /ticket=/);
  assert.deepEqual(indexUsage(b, LAPTOP), [0, 0]);
  assert.equal(Array.from({ length: 7 }, (_, i) => b.hasFile(`a${i}`)).some(Boolean), false);
  const rec = b.rows('archiveStaging').find((x) => x.runnerId === LAPTOP)!;
  assert.deepEqual([rec.put, rec.parts.length, rec.tickets.length], ['b', 0, 1]);
  // The old put's ticket is refused, and its file never counted.
  assert.equal(await call(b.ctx, archive.claimTextUpload, { ticket: pending }), false);
  // The other runner's put is as it was.
  assert.ok(b.hasFile('d0'));
  assert.deepEqual(indexUsage(b, DESK), [MiB, 1]);
  assert.equal(b.rows('archiveStaging').find((x) => x.runnerId === DESK)!.parts.length, 1);
  // Each part's own expiry, later, counts nothing down again.
  for (const j of (b.scheduled as { fn: string; args: Record<string, unknown> }[]).filter((x) => x.fn.endsWith('expireIndexUpload'))) await at(61 * 60_000, () => call(b.ctx, archive.expireIndexUpload, j.args));
  assert.deepEqual(indexUsage(b, LAPTOP), [0, 0]);
  assert.deepEqual(indexUsage(b, DESK), [0, 0], 'its own hour came');
  assert.equal(b.rows('archiveStaging').find((x) => x.runnerId === DESK), undefined, 'gone with its last part');
});

test('S3: a ticket refused for any reason writes nothing, so a refusal never drops the put in flight', async () => {
  const b = await setup();
  const old = await segment(b, LAPTOP, MiB, 1, { counted: true });
  assert.equal(await part(b, LAPTOP, 'kept', MiB, [old], { put: 'a' }), true);
  await fill(b, L);
  const retired = await segment(b, LAPTOP, MiB, 1, { retireAt: Date.now() });
  const before = JSON.stringify([b.rows('archiveUploads'), b.rows('archiveStaging'), b.rows('archiveUsage')]);
  for (const [why, replaces, put] of [
    ['no room for net-new', [], 'b'],
    ['a retired segment', [retired], 'b'],
    ['another set in the put', [], 'a'],
  ] as const) {
    assert.notEqual(await outcome(indexUrl(b, OWNER, LAPTOP, 2 * MiB, [...replaces], put)), 'ok', why);
    assert.equal(JSON.stringify([b.rows('archiveUploads'), b.rows('archiveStaging'), b.rows('archiveUsage')]), before, why);
  }
  assert.ok(b.hasFile('kept'));
});

test('S3: a ticket that lapses stops counting at once: one never claimed after its hour, one claimed after its claim window, so the part tried again goes', async () => {
  const b = await setup();
  for (let i = 0; i < PUT_MAX_PARTS - 1; i++) assert.equal(await part(b, LAPTOP, `s${i}`, MiB, [], { put: 'p' }), true);
  const unclaimed = ticketOf(await indexUrl(b, OWNER, LAPTOP, MiB, [], 'p'));
  // Full with a ticket in flight: later, not a bad request.
  assert.equal(await outcome(indexUrl(b, OWNER, LAPTOP, MiB, [], 'p')), 'retryLater');
  assert.match(await at(TEXT_TICKET_MS + 1, () => indexUrl(b, OWNER, LAPTOP, MiB, [], 'p')), /ticket=/, 'the unclaimed one lapsed');
  assert.equal(await at(TEXT_TICKET_MS + 2, () => call(b.ctx, archive.claimTextUpload, { ticket: unclaimed })), false);
  // A claimed one whose upload died: counted until its claim's time, then not.
  const b2 = await setup();
  for (let i = 0; i < PUT_MAX_PARTS - 1; i++) assert.equal(await part(b2, LAPTOP, `s${i}`, MiB, [], { put: 'p' }), true);
  const t = ticketOf(await indexUrl(b2, OWNER, LAPTOP, MiB, [], 'p'));
  const c = await call(b2.ctx, archive.claimTextUpload, { ticket: t });
  assert.equal(c.raw, true);
  assert.equal(await at(UPLOAD_CLAIM_MS - 1000, () => outcome(indexUrl(b2, OWNER, LAPTOP, MiB, [], 'p'))), 'retryLater');
  assert.match(await at(UPLOAD_CLAIM_MS + 1, () => indexUrl(b2, OWNER, LAPTOP, MiB, [], 'p')), /ticket=/);
  assert.equal(await at(UPLOAD_CLAIM_MS + 2, () => call(b2.ctx, archive.finishTextUpload, { ticket: t, claim: c.claim, storageId: b2.file('late', MiB), bytes: MiB })), false);
  assert.deepEqual(indexUsage(b2, LAPTOP), [7 * MiB, 7]);
  // With eight stored, a ninth is a bad request: no ticket will lapse to make room.
  const b3 = await setup();
  for (let i = 0; i < PUT_MAX_PARTS; i++) assert.equal(await part(b3, LAPTOP, `s${i}`, MiB, [], { put: 'p' }), true);
  assert.equal(await outcome(indexUrl(b3, OWNER, LAPTOP, MiB, [], 'p')), 'badArgs');
});

test("S3: a ticket of a put dropped after its claim is refused at the finish, its file never counted; a charged runner's allowance taken back between claim and finish: later", async () => {
  const b = await setup();
  const t = ticketOf(await indexUrl(b, OWNER, LAPTOP, MiB, [], 'p'));
  const c = await call(b.ctx, archive.claimTextUpload, { ticket: t });
  await indexUrl(b, OWNER, LAPTOP, MiB, [], 'q');
  assert.equal(await call(b.ctx, archive.finishTextUpload, { ticket: t, claim: c.claim, storageId: b.file('late', MiB), bytes: MiB }), false);
  assert.deepEqual(indexUsage(b, LAPTOP), [0, 0]);
  const BOXED = 'boxrun000002';
  await b.ctx.db.insert('runners', { runnerId: BOXED, name: BOXED, version: '1', lastSeenAt: Date.now(), startedAt: new Date().toISOString(), draining: false, threadCount: 0, box: { serviceId: 'svc' } });
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: BOXED, allowed: true });
  const t2 = ticketOf(await indexUrl(b, OWNER, BOXED, MiB, [], 'p'));
  const c2 = await call(b.ctx, archive.claimTextUpload, { ticket: t2 });
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: BOXED, allowed: false });
  assert.equal(await call(b.ctx, archive.finishTextUpload, { ticket: t2, claim: c2.claim, storageId: b.file('boxed', MiB), bytes: MiB }), 'later');
  assert.deepEqual(indexUsage(b, BOXED), [0, 0]);
});

test('S3: an attached part leaves the staging, and from then on nothing but its segment deletes it: not its hour, the sweep, discardText, a day on, nor a new put', async () => {
  const b = await setup();
  assert.equal(await part(b, LAPTOP, 'p0', PART_BYTES, [], { put: 'p' }), true);
  assert.equal(await part(b, LAPTOP, 'p1', MiB, [], { put: 'p' }), true);
  const ids = ['p0', 'p1'].map((f) => b.rows('archiveUploads').find((u) => u.storageId === f)!._id as string);
  const seg = await segment(b, LAPTOP, PART_BYTES + MiB, 2);
  const attach = (put: string, uploads: string[]) => call(b.ctx, { handler: (ctx: unknown) => attachIndexParts(ctx, LAPTOP, put, uploads, seg) }, {});
  // Refused, writing nothing: another put's, a part twice, or one not its own.
  const other = await segment(b, LAPTOP, MiB, 1);
  const stray = (await b.ctx.db.insert('archiveUploads', { ticketHash: 'x', runnerId: LAPTOP, issuedAt: Date.now(), kind: 'index', put: 'p', storageId: b.file('stray', MiB), bytes: MiB })) as string;
  await call(b.ctx, { handler: (ctx: unknown) => countArchive(ctx, LAPTOP, 'index', MiB, 1) }, {});
  const before = JSON.stringify([b.rows('archiveUploads'), b.rows('archiveStaging')]);
  assert.equal(await attach('q', ids), 'gone');
  assert.equal(await attach('p', [ids[0]!, ids[0]!]), 'gone');
  assert.equal(await attach('p', [ids[0]!, stray]), 'gone');
  assert.equal(JSON.stringify([b.rows('archiveUploads'), b.rows('archiveStaging')]), before);
  assert.deepEqual(b.rows('archiveSegmentFiles'), []);
  assert.ok(other);
  assert.equal(await attach('p', ids), 'ok');
  assert.deepEqual(
    b.rows('archiveSegmentFiles').map((f) => [f.part, f.storageId, f.bytes]),
    [
      [0, 'p0', PART_BYTES],
      [1, 'p1', MiB],
    ],
  );
  assert.deepEqual(b.rows('archiveStaging'), [], 'nothing left in flight');
  assert.ok(b.rows('archiveUploads').filter((u) => ids.includes(u._id)).every((u) => u.attachedAt && u.expireAt === undefined));
  // Every path that deletes uploads, at every time it might.
  for (const j of (b.scheduled as { fn: string; args: Record<string, unknown> }[]).filter((x) => x.fn.endsWith('expireIndexUpload'))) await at(61 * 60_000, () => call(b.ctx, archive.expireIndexUpload, j.args));
  await at(61 * 60_000, () => call(b.ctx, sync.pruneFiles, {}));
  await call(b.ctx, archive.discardText, { key: OWNER, runnerId: LAPTOP, storageIds: ['p0', 'p1'] });
  assert.equal(await part(b, LAPTOP, 'n0', MiB, [], { put: 'next' }), true);
  assert.match(await indexUrl(b, OWNER, LAPTOP, MiB, [], 'next2'), /ticket=/);
  await at(DAY + 60_000, () => call(b.ctx, sync.pruneFiles, {}));
  assert.deepEqual([b.hasFile('p0'), b.hasFile('p1')], [true, true]);
  assert.deepEqual(indexUsage(b, LAPTOP), [PART_BYTES + MiB, 2]);
});

test("S3: a runner's purge takes its staging record with its uploads", async () => {
  const b = await setup();
  const DESK = 'desk00000001';
  await b.ctx.db.insert('runners', { runnerId: DESK, name: DESK, version: '1', lastSeenAt: Date.now(), startedAt: new Date().toISOString(), draining: false, threadCount: 0 });
  assert.equal(await part(b, DESK, 'd0', MiB, [], { put: 'p' }), true);
  await indexUrl(b, OWNER, DESK, MiB, [], 'p');
  assert.equal(b.rows('archiveStaging').length, 1);
  // A key of its own later, then revoked: a runner the owner may purge.
  await b.ctx.db.insert('runnerKeys', { runnerId: DESK, keyHash: await sha256('tbr_desk'), name: 'desk', createdAt: 1 });
  await call(b.ctx, sync.revokeRunnerKey, { key: OWNER, runnerId: DESK });
  let done = false;
  for (let i = 0; i < 20 && !done; i++) done = (await call(b.ctx, sync.purgeRunner, { key: OWNER, runnerId: DESK })).done;
  assert.ok(done);
  assert.deepEqual([b.rows('archiveStaging').length, b.hasFile('d0')], [0, false]);
});

test('S3: text and index tickets share the 600 an hour, a refused ticket counting nothing', async () => {
  const b = await setup();
  for (let i = 0; i < 598; i++) await call(b.ctx, archive.textUploadUrl, { key: OWNER, runnerId: LAPTOP });
  assert.match(await indexUrl(b, OWNER, LAPTOP, 1000), /ticket=/);
  // Refused for room: no URL, no count.
  await fill(b, L);
  assert.equal(await outcome(indexUrl(b, OWNER, LAPTOP, 1000, [], 'q')), 'retryLater');
  await fill(b, 0);
  assert.match(await indexUrl(b, OWNER, LAPTOP, 1000), /ticket=/);
  assert.equal(await outcome(indexUrl(b, OWNER, LAPTOP, 1000)), 'rateLimited');
  assert.equal(await outcome(call(b.ctx, archive.textUploadUrl, { key: OWNER, runnerId: LAPTOP })), 'rateLimited');
  assert.deepEqual(b.componentRows('writeLimits').filter((r) => String(r.key).endsWith(LAPTOP)).map((r) => r.count), [600]);
});

test("S3: files count at every cap: the deployment's, the margin's, and a charged runner's allowance, to the last file", async () => {
  const b = await setup();
  await fill(b, MiB, ARCHIVE_CAP_FILES);
  assert.equal(await part(b, LAPTOP, 'f1', MIN, [], { put: 'n' }), 'retryLater', 'net-new at the files cap');
  const old = await segment(b, LAPTOP, 8 * MiB, 1);
  assert.equal(await part(b, LAPTOP, 'f2', MIN, [old], { put: 'r' }), true, 'a replacement within its old files');
  await fill(b, MiB, ARCHIVE_CAP_FILES + RESEND_FILES);
  const two = await segment(b, LAPTOP, 8 * MiB, 1);
  assert.equal(await part(b, LAPTOP, 'f3', MIN, [two], { put: 's' }), true, 'still within its own');
  assert.equal(await part(b, LAPTOP, 'f4', MIN, [two], { put: 's' }), 'retryLater', "growth past the margin's files");
  // A runner with an allowance of its own (a box's, the owner acting for
  // it until stage 4 lets its key) pays from it, once the owner allows it.
  await fill(b, 0, 0);
  const BOXED = 'boxrun000001';
  await b.ctx.db.insert('runners', { runnerId: BOXED, name: BOXED, version: '1', lastSeenAt: Date.now(), startedAt: new Date().toISOString(), draining: false, threadCount: 0, box: { serviceId: 'svc' } });
  assert.equal(await part(b, BOXED, 'k1', MIN), 'forbidden');
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: BOXED, allowed: true });
  const row = usage(b, BOXED) as { _id: string };
  await b.ctx.db.patch(row._id, { bytes: RUNNER_ARCHIVE_BYTES, files: 1 });
  assert.equal(await part(b, BOXED, 'k2', MIN, [], { put: 'k2' }), 'retryLater', 'net-new past its allowance');
  await b.ctx.db.patch(row._id, { bytes: RUNNER_ARCHIVE_BYTES - MIN, files: 1 });
  assert.equal(await part(b, BOXED, 'k3', 1, [], { put: 'k3' }), true, 'its last bytes, at the least charge');
  await b.ctx.db.patch(row._id, { bytes: MiB, files: RUNNER_ARCHIVE_FILES });
  assert.equal(await part(b, BOXED, 'k4', MIN, [], { put: 'k4' }), 'retryLater', 'net-new past its files');
  await b.ctx.db.patch(row._id, { bytes: MiB, files: RUNNER_ARCHIVE_FILES - 1 });
  assert.equal(await part(b, BOXED, 'k5', MIN, [], { put: 'k5' }), true, 'its last file');
  // A growing replacement may take its allowance into the margin, no further.
  const mine = await segment(b, BOXED, MIN, 1);
  await b.ctx.db.patch(row._id, { bytes: RUNNER_ARCHIVE_BYTES, files: 1 });
  assert.equal(await part(b, BOXED, 'k6', 8 * MiB, [mine], { put: 'k6' }), true);
  await b.ctx.db.patch(row._id, { bytes: RUNNER_ARCHIVE_BYTES + RESEND_BYTES, files: 1 });
  assert.equal(await part(b, BOXED, 'k7', 8 * MiB, [mine], { put: 'k7' }), 'retryLater');
  // Its allowance taken back: not even a replacement that doesn't grow, at
  // the ticket or, for a ticket given before, at the claim.
  await b.ctx.db.patch(row._id, { bytes: MiB, files: 1 });
  const t9 = ticketOf(await indexUrl(b, OWNER, BOXED, MIN, [mine], 'k9'));
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: BOXED, allowed: false });
  assert.equal(await part(b, BOXED, 'k8', MIN, [mine], { put: 'k8' }), 'forbidden');
  assert.equal(await call(b.ctx, archive.claimTextUpload, { ticket: t9 }), 'later');
});

test("S3: a segment's file is in use, so nothing deletes it from under its row", async () => {
  const b = await setup();
  const seg = await segment(b, LAPTOP, MiB, 1);
  await b.ctx.db.insert('archiveSegmentFiles', { segmentId: seg, part: 0, storageId: b.file('s0', MiB), bytes: MiB });
  assert.equal(await call(b.ctx, { handler: (ctx: unknown) => sync.storageInUse(ctx, 's0') }, {}), true);
});
