// The archive's text in Convex (convex/archive.ts, archiveFiles.ts; API
// 151, docs/archive-search-plan.md stage 2), against the backend's own
// functions in the in-memory database (test/helpers/convex-memory.ts):
// uploads through their own route for every key, counted at their real size
// in an allowance of their own, never the pictures'; a runner's own threads
// only; marks; clearing, rewinding and moving; and nothing left behind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, claimAndFinish, load, memoryBackend, outcome, THREAD_BASICS } from '../helpers/convex-memory.ts';
import { ARCHIVE_FORMAT } from '../../src/archive-format.ts';

const OWNER = 'owner-key';
const MINI_KEY = 'tbr_mac-mini';
const CLOUD_KEY = 'tbr_cloud';
const LAPTOP = 'laptop000001';
const MINI = 'cb921b2447ea';
const CLOUD = 'befe8df8975c';
const DAY = 24 * 60 * 60_000;
const SEAL = 'A'.repeat(43) + '=';
const SHA = (c: string) => c.repeat(64);

const { sha256 } = load('lib') as { sha256: (s: string) => Promise<string> };
const sync = load('sync');
const moves = load('moves');
const archive = load('archive');
const { takeUpload } = load('uploads');
const access = load('runnerAccess');
const { ARCHIVE_CAP_BYTES } = load('archiveFiles') as { ARCHIVE_CAP_BYTES: number };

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
  await upsert(b, OWNER, 'T', LAPTOP);
  assert.equal(await upload(b, OWNER, LAPTOP, 'f1', 5000), true);
  assert.deepEqual([usage(b, LAPTOP).bytes, usage(b, LAPTOP).files], [5000, 1], 'its real size, not 64 KiB');
  const a = await add(b, OWNER, LAPTOP, 'T', 0, 9, [{ storageId: 'f1', sha256: SHA('a') }]);
  assert.equal(a.ok, true);
  assert.equal(a.throughSeq, 9);
  assert.deepEqual([a.usage.total, a.usage.cap], [5000, ARCHIVE_CAP_BYTES]);
  assert.equal(mark(b, 'T')!.throughSeq, 9);
  assert.equal(b.rows('archiveText').length, 1);
  assert.equal(b.rows('runnerStorage').length, 0, 'the pictures allowance untouched');
  assert.equal(b.rows('storageOwners').length, 0);
  // The file is in use: nothing deletes it from under its row.
  assert.equal(await call(b.ctx, { handler: (ctx: unknown) => sync.storageInUse(ctx, 'f1') }, {}), true);
  // A stretch with nothing in it moves the mark alone; the next must start past it.
  assert.equal((await add(b, OWNER, LAPTOP, 'T', 10, 12, [])).throughSeq, 12);
  assert.equal(b.rows('archiveText').length, 1);
  // Its marks, a page at a time, with the deployment's count.
  const m = await call(b.ctx, archive.textMarks, { key: OWNER, runnerId: LAPTOP });
  assert.deepEqual(m.marks, [{ threadId: 'T', throughSeq: 12, rules: 1 }]);
  assert.equal(m.usage.total, 5000);
});

test('an upload never named is deleted after a day and given back, the main Mac\'s too, by pruneFiles', async () => {
  const b = await setup();
  await upsert(b, OWNER, 'T', LAPTOP);
  assert.equal(await upload(b, OWNER, LAPTOP, 'orphan', 7000), true);
  assert.equal(await upload(b, OWNER, LAPTOP, 'kept', 3000), true);
  await add(b, OWNER, LAPTOP, 'T', 0, 3, [{ storageId: 'kept', sha256: SHA('b') }]);
  assert.equal(usage(b, LAPTOP).bytes, 10_000);
  const realNow = Date.now;
  Date.now = () => realNow() + 2 * DAY;
  try {
    await call(b.ctx, sync.pruneFiles, {});
  } finally {
    Date.now = realNow;
  }
  assert.equal(b.hasFile('orphan'), false);
  assert.equal(b.hasFile('kept'), true, 'a named one stays');
  assert.deepEqual([usage(b, LAPTOP).bytes, usage(b, LAPTOP).files], [3000, 1]);
  assert.equal(b.rows('archiveUploads').length, 0);
});

test("a runner key uploads only once the owner allows it, a box key never, and each only its own runner's threads", async () => {
  const b = await setup();
  await upsert(b, MINI_KEY, 'M', MINI);
  await upsert(b, CLOUD_KEY, 'C', CLOUD);
  assert.equal(await outcome(call(b.ctx, archive.textUploadUrl, { key: MINI_KEY, runnerId: MINI })), 'forbidden');
  assert.equal(await outcome(call(b.ctx, archive.allowTextUploads, { key: MINI_KEY, runnerId: MINI, allowed: true })), 'forbidden', 'the owner\'s call');
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: true });
  assert.equal(await upload(b, MINI_KEY, MINI, 'm1', 1000), true);
  // Not for another runner, nor its thread: refused, and the file goes.
  assert.equal(await outcome(call(b.ctx, archive.textUploadUrl, { key: MINI_KEY, runnerId: CLOUD })), 'forbidden');
  const r = await add(b, MINI_KEY, MINI, 'C', 0, 1, [{ storageId: 'm1', sha256: SHA('c') }]);
  assert.deepEqual(r, { refused: "not this runner's thread" });
  assert.equal(b.hasFile('m1'), false);
  assert.equal(usage(b, MINI).bytes, 0);
  // The owner key is fenced off a runner key's thread, as for its messages.
  assert.equal(await upload(b, OWNER, LAPTOP, 'o1', 1000), true);
  assert.deepEqual(await add(b, OWNER, LAPTOP, 'M', 0, 1, [{ storageId: 'o1', sha256: SHA('d') }]), { refused: "not this runner's thread" });
  // Nor may one runner name another's upload.
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: CLOUD, allowed: true });
  assert.equal(await upload(b, CLOUD_KEY, CLOUD, 'c1', 1000), true);
  assert.equal(await outcome(add(b, MINI_KEY, MINI, 'M', 0, 1, [{ storageId: 'c1', sha256: SHA('e') }])), 'forbidden');
  assert.equal(b.hasFile('c1'), true);
  // A box's key calls none of it.
  const box = { owner: false, runnerId: 'box1', box: { id: 'b', threadId: 'X', keyHash: 'h' } };
  for (const fn of ['textUploadUrl', 'addText', 'dropText', 'textMarks', 'allowTextUploads']) assert.equal(access.mayCall(box, fn), false, fn);
});

test('a stretch must start past the mark; the same one again is answered ok and its new files deleted; a closed thread takes nothing', async () => {
  const b = await setup();
  await upsert(b, OWNER, 'T', LAPTOP);
  await upload(b, OWNER, LAPTOP, 'a', 100);
  await add(b, OWNER, LAPTOP, 'T', 0, 5, [{ storageId: 'a', sha256: SHA('a') }]);
  // An answer lost: the same stretch again.
  await upload(b, OWNER, LAPTOP, 'a2', 100);
  const again = await add(b, OWNER, LAPTOP, 'T', 0, 5, [{ storageId: 'a2', sha256: SHA('a') }]);
  assert.deepEqual([again.ok, again.throughSeq], [true, 5]);
  assert.equal(b.hasFile('a2'), false);
  // Overlapping, and not the same: stale, with the backend's mark.
  await upload(b, OWNER, LAPTOP, 'a3', 100);
  assert.deepEqual(await add(b, OWNER, LAPTOP, 'T', 3, 8, [{ storageId: 'a3', sha256: SHA('f') }]), { stale: true, throughSeq: 5 });
  assert.equal(b.hasFile('a3'), false);
  assert.equal(usage(b, LAPTOP).bytes, 100);
  // A gap is fine: another runner's stretch before a move.
  await upload(b, OWNER, LAPTOP, 'a4', 100);
  assert.equal((await add(b, OWNER, LAPTOP, 'T', 9, 9, [{ storageId: 'a4', sha256: SHA('9') }])).throughSeq, 9);
  // Out of bounds, or a format it doesn't know.
  assert.equal(await outcome(add(b, OWNER, LAPTOP, 'T', 12, 11, [])), 'badArgs');
  assert.equal(await outcome(call(b.ctx, archive.addText, { key: OWNER, runnerId: LAPTOP, threadId: 'T', fromSeq: 20, toSeq: 21, rules: 1, format: 99, events: 1, files: [] })), 'badArgs');
  // Its rows going (a takeover's clear): nothing goes in meanwhile.
  await b.ctx.db.insert('threadClears', { threadId: 'T', runnerId: LAPTOP, clearState: { kind: 'clearing', moving: false, retryAt: Date.now() + 60_000 }, clearStateTimers: [] });
  await upload(b, OWNER, LAPTOP, 'a5', 100);
  assert.deepEqual(await add(b, OWNER, LAPTOP, 'T', 10, 12, [{ storageId: 'a5', sha256: SHA('5') }]), { closed: true });
  assert.equal(b.hasFile('a5'), false);
});

test('the cap and the allowance: past them the URL and the route say later (429), and nothing is charged', async () => {
  const b = await setup();
  await upsert(b, OWNER, 'T', LAPTOP);
  // Most of the cap in use already (another runner's).
  await b.ctx.db.insert('archiveUsage', { runnerId: MINI, bytes: ARCHIVE_CAP_BYTES - 2000, files: 1, allowed: true });
  assert.equal(await upload(b, OWNER, LAPTOP, 'fits', 1500), true);
  // Past the cap with this one: refused at the finish, as the route stores first.
  const url = await call(b.ctx, archive.textUploadUrl, { key: OWNER, runnerId: LAPTOP });
  const ctx = {
    runMutation: (ref: unknown, args: Record<string, unknown>) => call(b.ctx, archive[String(ref).split('.')[2]!], args),
    storage: { store: (blob: Blob) => b.ctx.storage.store(blob), delete: (id: string) => b.ctx.storage.delete(id) },
  };
  const req = { url, method: 'POST', body: new Blob([new Uint8Array(4000)]).stream(), headers: new Headers({ 'Content-Type': 'application/octet-stream' }) } as unknown as Request;
  const res = (await takeUpload(ctx, req, { maxBytes: 10 * 1024 * 1024, claim: 'internal.archive.claimTextUpload', finish: 'internal.archive.finishTextUpload', refused: 'refused' })) as Response;
  assert.equal(res.status, 429);
  assert.equal(usage(b, LAPTOP).bytes, 1500, 'nothing charged for it');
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
  await upsert(b, OWNER, 'T', LAPTOP);
  for (const [i, [from, to]] of [
    [0, 4],
    [5, 9],
    [10, 14],
  ].entries()) {
    await upload(b, OWNER, LAPTOP, `t${i}`, 1000);
    await add(b, OWNER, LAPTOP, 'T', from!, to!, [{ storageId: `t${i}`, sha256: SHA(String(i)) }]);
  }
  // A rewind from seq 7: the file holding 5-9 and the one after go.
  assert.deepEqual(await call(b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: 'T', fromSeq: 7 }), { throughSeq: 4 });
  assert.deepEqual([b.hasFile('t0'), b.hasFile('t1'), b.hasFile('t2')], [true, false, false]);
  assert.equal(usage(b, LAPTOP).bytes, 1000);
  assert.equal(mark(b, 'T')!.throughSeq, 4);
  // Private now: everything, the mark too.
  assert.deepEqual(await call(b.ctx, archive.dropText, { key: OWNER, runnerId: LAPTOP, threadId: 'T', fromSeq: 0 }), { throughSeq: -1 });
  assert.equal(mark(b, 'T'), undefined);
  assert.equal(b.rows('archiveText').length, 0);
  assert.deepEqual([usage(b, LAPTOP).bytes, usage(b, LAPTOP).files], [0, 0]);
});

test('a thread removed takes its files, their bytes and its mark with it', async () => {
  const b = await setup();
  await call(b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: true });
  await upsert(b, MINI_KEY, 'M', MINI);
  await upload(b, MINI_KEY, MINI, 'x1', 4000);
  await upload(b, MINI_KEY, MINI, 'x2', 2000);
  await add(b, MINI_KEY, MINI, 'M', 0, 3, [
    { storageId: 'x1', sha256: SHA('1') },
    { storageId: 'x2', sha256: SHA('2') },
  ]);
  assert.deepEqual(b.rows('archiveText').map((r) => [r.part, r.parts]), [[0, 2], [1, 2]]);
  await call(b.ctx, sync.removeThreads, { key: MINI_KEY, threadIds: ['M'], runnerId: MINI });
  assert.deepEqual([b.hasFile('x1'), b.hasFile('x2')], [false, false]);
  assert.equal(b.rows('archiveText').length, 0);
  assert.equal(mark(b, 'M'), undefined);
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
  await upsert(b, MINI_KEY, 'M', MINI);
  await upload(b, MINI_KEY, MINI, 'y1', 3000);
  await add(b, MINI_KEY, MINI, 'M', 0, 7, [{ storageId: 'y1', sha256: SHA('1') }]);
  // To the main Mac (the owner key: no allowance of its own to fit in).
  await move(b, 'M', LAPTOP, MINI_KEY, OWNER);
  assert.deepEqual(b.rows('archiveText').map((r) => r.runnerId), [LAPTOP]);
  assert.equal(b.hasFile('y1'), true);
  assert.deepEqual([usage(b, MINI).bytes, usage(b, LAPTOP).bytes], [0, 3000]);
  assert.deepEqual([mark(b, 'M')!.runnerId, mark(b, 'M')!.throughSeq], [LAPTOP, 7]);
  // The new runner goes on past the mark, and finds it in its marks.
  assert.deepEqual((await call(b.ctx, archive.textMarks, { key: OWNER, runnerId: LAPTOP })).marks, [{ threadId: 'M', throughSeq: 7, rules: 1 }]);
  // On to a runner key the owner hasn't allowed: no room, so the file goes, and the mark stays (nothing re-uploads it).
  await move(b, 'M', CLOUD, OWNER, CLOUD_KEY);
  assert.equal(b.rows('archiveText').length, 0);
  assert.equal(b.hasFile('y1'), false);
  assert.deepEqual([usage(b, LAPTOP).bytes, usage(b, CLOUD).bytes], [0, 0]);
  assert.deepEqual([mark(b, 'M')!.runnerId, mark(b, 'M')!.throughSeq], [CLOUD, 7]);
});

test('with the experiment off nothing calls it: a thread cleared or moved, and a file checked, find empty tables and write nothing', async () => {
  const b = await setup();
  await upsert(b, MINI_KEY, 'M', MINI);
  await move(b, 'M', LAPTOP, MINI_KEY, OWNER);
  await call(b.ctx, sync.removeThreads, { key: OWNER, threadIds: ['M'], runnerId: LAPTOP });
  for (const t of ['archiveUploads', 'archiveText', 'archiveMarks', 'archiveUsage']) assert.equal(b.rows(t).length, 0, t);
});
