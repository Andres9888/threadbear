// Which computers share their threads for search, and one's archive cleared,
// from the main Mac (archive-access.ts; `tb runner archive`), over the real
// Convex functions in memory. That no thread may is rpc-gate.test.ts's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, load, memoryBackend } from '../helpers/convex-memory.ts';
import { archiveAccessLines, clearArchiveOf, formatArchiveAccess, listArchiveAccess, runnerArchive, setArchiveAccess, type ArchiveAccess, type ArchiveAccessDeps } from '../../src/archive-access.ts';

const archive = load('archive');
const sync = load('sync');
const OWNER = 'o'.repeat(48);
const SELF = 'laptop000001';
const BRUCE = 'bruce0000001';
const CLOUD = 'cloud0000001';
const MIB = 1024 * 1024;

async function world(over: Partial<ArchiveAccessDeps> = {}) {
  process.env.RUNNER_KEY = OWNER;
  delete process.env.RUNNER_KEY_NEXT;
  const b = memoryBackend();
  for (const [runnerId, name] of [[BRUCE, 'bruce'], [CLOUD, 'cloud\u001b[2J']] as const) {
    await b.ctx.db.insert('runnerKeys', { runnerId, keyHash: runnerId, name, createdAt: 1 });
    await b.ctx.db.insert('runners', { runnerId, name, version: '1', lastSeenAt: 1, startedAt: new Date(0).toISOString(), draining: false, threadCount: 0 });
  }
  const calls: string[] = [];
  const deps: ArchiveAccessDeps = {
    apiVersion: () => 180,
    ownerKey: () => true,
    selfId: () => SELF,
    call: (_kind, fn, args) => {
      calls.push(fn);
      return call(b.ctx, archive[fn.split(':')[1]!], { key: OWNER, ...args });
    },
    ...over,
  };
  // The runner's methods as main.ts has them, and what the command says.
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
  const methods: Record<string, (p: { runnerId: string; on: boolean }) => Promise<unknown>> = {
    'runners.archiveAccess': () => listArchiveAccess(deps),
    'runners.setArchiveAccess': (p) => setArchiveAccess(deps, p.runnerId, p.on),
    'runners.clearArchive': (p) => clearArchiveOf(deps, p.runnerId),
  };
  const tb = async (line: string) => {
    out.length = err.length = 0;
    const words = line.split(' ').filter(Boolean);
    const args = words.filter((w) => !w.startsWith('--'));
    const client = { call: (m: string, p?: Record<string, unknown>) => (asked.push(m), methods[m]!(p as never)) };
    const code = await runnerArchive(client, args, { yes: words.includes('--yes'), json: words.includes('--json') }, (s) => out.push(s), (s) => (err.push(s), 2));
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  const allowed = (runnerId: string) => b.rows('archiveUsage').find((u) => u.runnerId === runnerId)?.allowed;
  const hold = async (runnerId: string) => {
    const usage = b.rows('archiveUsage').find((u) => u.runnerId === runnerId);
    if (usage) await b.ctx.db.patch(usage._id, { bytes: 3 * MIB, files: 40, indexBytes: 2 * MIB, indexFiles: 2 });
    else await b.ctx.db.insert('archiveUsage', { runnerId, bytes: 3 * MIB, files: 40, indexBytes: 2 * MIB, indexFiles: 2 });
    for (let i = 0; i < 450; i++) await b.ctx.db.insert('archiveMarks', { threadId: `${String(i).padStart(8, '0')}-0000-4000-8000-000000000001`, runnerId, throughSeq: 1, rules: 1, updatedAt: 1 });
  };
  return { b, deps, calls, asked, tb, allowed, hold };
}

test('letting a computer share says what goes where and stops there, until --yes', async () => {
  const w = await world();
  const said = await w.tb(`${BRUCE} share on`);
  assert.equal(said.code, 2);
  assert.match(said.out, /every thread on it that isn't in a private folder to your own Convex, with the secrets it knows of masked/);
  assert.match(said.out, /Private folders are set on each computer/);
  assert.match(said.err, new RegExp(`Nothing has changed yet.*tb runner archive ${BRUCE} share on --yes`));
  assert.equal(w.allowed(BRUCE), undefined);
  assert.deepEqual(w.asked, ['runners.archiveAccess'], 'nothing asked for but the list');
  assert.equal((await w.tb(`${BRUCE} share on --yes`)).code, 0);
  assert.deepEqual([w.allowed(BRUCE), w.allowed(CLOUD)], [true, undefined], 'that one alone');
  // Off is at once.
  await w.hold(BRUCE);
  const off = await w.tb(`${BRUCE} share off`);
  assert.equal(off.code, 0);
  assert.match(off.out, /nothing it sent is found any more\. The 5\.0 MiB it sent is still in your Convex/);
  assert.equal(w.allowed(BRUCE), false);
});

test('clearing a computer says what it removes, and does nothing until --yes; then it goes on to the end', async () => {
  const w = await world();
  await w.tb(`${BRUCE} share on --yes`);
  await w.hold(BRUCE);
  await w.hold(CLOUD);
  const said = await w.tb(`${BRUCE} clear`);
  assert.equal(said.code, 2);
  assert.match(said.out, /3\.0 MiB of text and 2\.0 MiB of search index, in 42 files.*It also stops it sharing\./);
  assert.match(said.out, /Nothing else goes: its threads, messages, schedules and key stay/);
  assert.equal(w.allowed(BRUCE), true);
  assert.equal(w.b.rows('archiveMarks').length, 900);
  assert.ok(!w.calls.includes('archive:clearRunnerArchive'));
  const done = await w.tb(`${BRUCE} clear --yes`);
  assert.equal(done.code, 0);
  assert.ok(w.calls.filter((c) => c === 'archive:clearRunnerArchive').length >= 3, 'a batch a call');
  assert.deepEqual([...new Set(w.b.rows('archiveMarks').map((m) => m.runnerId))], [CLOUD]);
  assert.equal(w.allowed(BRUCE), false);
  assert.match((await w.tb('')).out, /bruce \(bruce0000001\): doesn't share its threads$/m);
});

test('a clear Convex stops part way is an error, and run again it goes on', async () => {
  const w = await world();
  await w.hold(BRUCE);
  let left = 2;
  const { call: real } = w.deps;
  w.deps.call = async (kind, fn, args) => {
    if (fn === 'archive:clearRunnerArchive' && !left--) throw new Error('fetch failed');
    return real(kind, fn, args);
  };
  await assert.rejects(w.tb(`${BRUCE} clear --yes`), /fetch failed/);
  assert.ok(w.b.rows('archiveMarks').length > 0);
  assert.equal((await w.tb(`${BRUCE} clear --yes`)).code, 0);
  assert.equal(w.b.rows('archiveMarks').length, 0);
});

test('each computer in a line: whether it shares, what it holds, what may be missing; tb status has those with something there', async () => {
  const w = await world();
  const now = Date.now();
  const lines = async () => archiveAccessLines(await listArchiveAccess(w.deps), now);
  assert.deepEqual(await lines(), [], 'none shares: tb status says nothing');
  await w.tb(`${BRUCE} share on --yes`);
  await w.hold(BRUCE);
  await w.hold(CLOUD);
  await w.b.ctx.db.insert('archiveReports', { runnerId: BRUCE, at: now - 5 * 60_000, to: 1, gaps: [], threads: [{ why: 'sending', n: 3, from: 0, some: [] }] });
  assert.deepEqual(await lines(), [
    "Other computers' threads in search:",
    '  bruce (bruce0000001): shares its threads; 3.0 MiB of text and 2.0 MiB of search index, of the 300.0 MiB it may hold; some may be missing, of 3 threads (said 5 min ago)',
    // Its name, which that computer gives itself, can't move the cursor.
    "  cloud [2J (cloud0000001): doesn't share its threads; 5.0 MiB from before is still in Convex, and hidden (tb runner archive cloud0000001 clear removes it)",
  ]);
  const saying = (says: string) => formatArchiveAccess({ runners: [{ runnerId: BRUCE, name: 'bruce', live: true, shares: true, textBytes: 0, indexBytes: 0, files: 0, allowance: MIB, said: says === 'none' ? null : { at: now, says: says as 'all', threads: 0, gaps: 0 } }] }, now).split('\n')[0]!;
  assert.match(saying('none'), /hasn't said yet/);
  assert.match(saying('all'), /all of it can be found/);
  assert.match(saying('off'), /thread search is off there/);
  assert.match(saying('reading'), /still reading/);
  assert.match(saying('unsure'), /can't say/);
  await call(w.b.ctx, sync.revokeRunnerKey, { key: OWNER, runnerId: BRUCE });
  assert.match((await lines())[1]!, /its key is revoked, so it shares nothing; 5\.0 MiB from before/);
  const refused = await w.tb(`${BRUCE} share on --yes`).catch((e: Error) => e.message);
  assert.match(String(refused), /key is revoked/);
  assert.notEqual(w.allowed(BRUCE), true);
});

test('there is no switch for this Mac, a computer with no key, sync off, a runner key or an older backend; nor a command half typed', async () => {
  const w = await world();
  for (const id of [SELF, 'nobody000001']) {
    assert.match((await w.tb(`${id} share on --yes`)).err, /isn't another computer/);
    await assert.rejects(setArchiveAccess(w.deps, id, true), /main Mac|isn't another computer/);
    await assert.rejects(clearArchiveOf(w.deps, id), /main Mac|isn't another computer/);
  }
  for (const line of [`${BRUCE}`, `${BRUCE} share`, `${BRUCE} share yes`, `${BRUCE} clear all`, `${BRUCE} on`, `${BRUCE} share on now`]) assert.match((await w.tb(`${line} --yes`)).err, /^usage: tb runner archive/);
  assert.deepEqual([w.allowed(BRUCE), w.allowed(SELF)], [undefined, undefined]);
  const cases: [Partial<ArchiveAccessDeps>, RegExp][] = [
    [{ apiVersion: () => undefined }, /needs sync on/],
    [{ ownerKey: () => false }, /Only the main Mac's runner/],
    [{ apiVersion: () => 179 }, /needs backend API 180; it's on 179/],
  ];
  for (const [over, why] of cases) {
    const x = await world(over);
    assert.match(((await listArchiveAccess(x.deps)) as ArchiveAccess).blocked ?? '', why);
    assert.match((await x.tb('')).out, why);
    assert.match((await x.tb(`${BRUCE} clear --yes`)).err, why);
    await assert.rejects(setArchiveAccess(x.deps, BRUCE, true), why);
    await assert.rejects(clearArchiveOf(x.deps, BRUCE), why);
    assert.deepEqual(x.calls, [], 'nothing is asked of the backend');
  }
});
