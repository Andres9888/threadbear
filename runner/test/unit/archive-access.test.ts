// Which computers share their threads for search, and one's archive cleared,
// from the main Mac (archive-access.ts; `tb runner archive`), over the real
// Convex functions in memory. That no thread may is rpc-gate.test.ts's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, load, memoryBackend } from '../helpers/convex-memory.ts';
import { accessInTime, archiveAccessLines, clearArchiveOf, formatArchiveAccess, listArchiveAccess, runnerArchive, setArchiveAccess, setArchiveSearch, type ArchiveAccess, type ArchiveAccessRow, type ArchiveAccessDeps } from '../../src/archive-access.ts';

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
    apiVersion: () => 182,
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
    'runners.setArchiveSearch': (p) => setArchiveSearch(deps, p.runnerId, p.on),
    'runners.clearArchive': (p) => clearArchiveOf(deps, p.runnerId),
    'archive.limits': async () => ({ limits: await call(b.ctx, archive.textLimits, { key: OWNER }) }),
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
  const searches = (runnerId: string) => b.rows('archiveUsage').find((u) => u.runnerId === runnerId)?.searches;
  return { b, deps, calls, asked, tb, allowed, searches, hold };
}

test('letting a computer share says what goes where and stops there, until --yes', async () => {
  const w = await world();
  const said = await w.tb(`${BRUCE} share on`);
  assert.equal(said.code, 2);
  assert.match(said.out, /every thread on it that isn't in a private folder to your own Convex, with the secrets it knows of masked/);
  assert.match(said.out, /Private folders are set on each computer/);
  assert.match(said.err, new RegExp(`Nothing has changed yet.*tb runner archive ${BRUCE} share on --yes`));
  assert.equal(w.allowed(BRUCE), undefined);
  assert.deepEqual(w.asked, ['runners.archiveAccess', 'archive.limits'], 'nothing asked for but the list and the limit');
  assert.match(said.out, /up to 300\.0 MiB for this computer, out of the one limit all your computers share: 0\.0 MiB of 450\.0 MiB is in use now \(tb archive limits/);
  await w.hold(CLOUD);
  assert.match((await w.tb(`${BRUCE} share on`)).out, /share: 5\.0 MiB of 450\.0 MiB is in use now/);
  assert.equal((await w.tb(`${BRUCE} share on --yes`)).code, 0);
  assert.deepEqual([w.allowed(BRUCE), w.allowed(CLOUD)], [true, undefined], 'that one alone');
  // Off is at once.
  await w.hold(BRUCE);
  const off = await w.tb(`${BRUCE} share off`);
  assert.equal(off.code, 0);
  assert.match(off.out, /nothing it sent is found any more\. The 5\.0 MiB it sent is still in your Convex/);
  assert.equal(w.allowed(BRUCE), false);
});

test("letting a computer's agents search the others says what they can read and stops there, until --yes; it's apart from sharing", async () => {
  const w = await world();
  const said = await w.tb(`${BRUCE} search on`);
  assert.equal(said.code, 2);
  assert.match(said.out, /^Agents on bruce \(bruce0000001\) can read full tool output from every other computer that shares, without asking you\.\nThat includes this Mac's own threads, all but those in a private folder here\./);
  assert.match(said.out, /It doesn't make that computer share: tb runner archive bruce0000001 share on does\./);
  assert.match(said.err, new RegExp(`Nothing has changed yet.*tb runner archive ${BRUCE} search on --yes`));
  assert.deepEqual([w.searches(BRUCE), w.asked], [undefined, ['runners.archiveAccess']]);
  const on = await w.tb(`${BRUCE} search on --yes`);
  assert.deepEqual([on.code, w.searches(BRUCE), w.allowed(BRUCE), w.searches(CLOUD)], [0, true, undefined, undefined]);
  // tb status has it, though it shares nothing, with what its agents did today.
  const now = Date.now();
  const lines = async () => archiveAccessLines(await listArchiveAccess(w.deps), now);
  assert.equal((await lines())[1], "  bruce (bruce0000001): isn't allowed to share its threads; its agents search the others: none yet today (UTC)");
  const key = w.b.rows('runnerKeys').find((k) => k.runnerId === BRUCE)!._id;
  const use = (over: Record<string, unknown>) => ({ from: now - (now % 3_600_000), reads: 0, bytes: 0, ...over });
  await w.b.ctx.db.insert('archiveSearchUse', { key: `key:${key}`, hour: use({ reads: 14_500 }), day: use({ from: now - (now % 86_400_000), bytes: 3 * MIB, searches: 280, texts: 1 }) });
  assert.match((await lines())[1]!, /; its agents search the others: 280 searches and 1 read today \(UTC\), 3\.0 MiB read, and stopped at its limit for this hour$/);
  assert.match((await w.tb('')).out, /280 searches[^]*\ntb runner archive <runnerId> search on\|off chooses whether its agents may search/);
  await w.tb(`${BRUCE} share on --yes`);
  const off = await w.tb(`${BRUCE} search off`);
  assert.equal(off.code, 0);
  assert.match(off.out, /can't search or read any other computer's threads from now\. What they have read already is in their threads\. Its own threads are still shared\.$/);
  assert.deepEqual([w.searches(BRUCE), w.allowed(BRUCE)], [false, true]);
  assert.doesNotMatch((await lines())[1]!, /agents/);
  // Not one whose key is revoked.
  await w.hold(BRUCE);
  await call(w.b.ctx, sync.revokeRunnerKey, { key: OWNER, runnerId: BRUCE });
  assert.match(String(await w.tb(`${BRUCE} search on --yes`).catch((e: Error) => e.message)), /key is revoked, so its agents can't ask/);
  assert.equal(w.searches(BRUCE), undefined);
});

test('a backend from before that switch, or a runner that never heard of it: the list as it was, and the command says why not', async () => {
  const w = await world({ apiVersion: () => 181 });
  const { call: real } = w.deps;
  w.deps.call = async (kind, fn, args) => {
    const r = await real(kind, fn, args);
    return fn === 'archive:listRunnerArchives' ? (r as ArchiveAccessRow[]).map(({ searches: _s, used: _u, ...old }) => old) : r;
  };
  assert.doesNotMatch((await w.tb('')).out, /agents/);
  assert.equal((await w.tb(`${BRUCE} share on --yes`)).code, 0, 'sharing is as before');
  assert.match((await w.tb(`${BRUCE} search on --yes`)).err, /needs backend API 182/);
  await assert.rejects(setArchiveSearch(w.deps, BRUCE, true), /needs backend API 182; it's on 181/);
  assert.equal(w.searches(BRUCE), undefined);
});

test('clearing a computer says what it removes, and does nothing until --yes; then it goes on to the end', async () => {
  const w = await world();
  await w.tb(`${BRUCE} share on --yes`);
  await w.hold(BRUCE);
  await w.hold(CLOUD);
  const said = await w.tb(`${BRUCE} clear`);
  assert.equal(said.code, 2);
  assert.match(said.out, /3\.0 MiB of text and 2\.0 MiB of search index, in 42 files.*It also stops it sharing\./);
  assert.match(said.out, /Its threads, messages, schedules and key stay/);
  // What it leaves, and what doesn't come back.
  assert.match(said.out, /Text of threads that have moved off it to another computer stays/);
  assert.match(said.out, /not what a thread moved to it had before the move\. That part goes now and isn't sent again\./);
  assert.ok(!/everything from the start|nothing/i.test(said.out), said.out);
  assert.equal(w.allowed(BRUCE), true);
  assert.equal(w.b.rows('archiveMarks').length, 900);
  assert.ok(!w.calls.includes('archive:clearRunnerArchive'));
  const done = await w.tb(`${BRUCE} clear --yes`);
  assert.equal(done.code, 0);
  assert.match(done.out, /Text of threads that moved off it is their new computer's, and stays\.$/);
  assert.ok(w.calls.filter((c) => c === 'archive:clearRunnerArchive').length >= 3, 'a batch a call');
  assert.deepEqual([...new Set(w.b.rows('archiveMarks').map((m) => m.runnerId))], [CLOUD]);
  assert.equal(w.allowed(BRUCE), false);
  assert.match((await w.tb('')).out, /bruce \(bruce0000001\): isn't allowed to share its threads$/m);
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
  await w.tb(`${BRUCE} share on --yes`);
  await assert.rejects(w.tb(`${BRUCE} clear --yes`), /cut off part way \(fetch failed\)\. Its sharing is off now, .*run it again and it carries on\./);
  assert.equal(w.allowed(BRUCE), false);
  assert.ok(w.b.rows('archiveMarks').length > 0);
  // One that never got there says no more than that.
  left = 0;
  await assert.rejects(w.tb(`${BRUCE} clear --yes`), /didn't get an answer, so it may not have begun \(fetch failed\)/);
  assert.equal((await w.tb(`${BRUCE} clear --yes`)).code, 0);
  assert.equal(w.b.rows('archiveMarks').length, 0);
});

test("tb status doesn't wait for a list that never comes, nor fail with one refused", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const never = accessInTime({ call: () => new Promise(() => undefined) });
  t.mock.timers.tick(2000);
  assert.equal(await Promise.race([never, new Promise((r) => setImmediate(r, 'still waiting'))]), undefined);
  assert.equal(await accessInTime({ call: () => Promise.reject(new Error('refused')) }), undefined);
  assert.deepEqual(await accessInTime({ call: async () => ({ runners: [] }) }), { runners: [] });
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
    "  cloud [2J (cloud0000001): isn't allowed to share its threads; 5.0 MiB from before is still in Convex, and hidden (tb runner archive cloud0000001 clear removes it)",
  ]);
  const saying = (says: string, over: Partial<ArchiveAccessRow> = {}) => formatArchiveAccess({ runners: [{ runnerId: BRUCE, name: 'bruce', live: true, shares: true, textBytes: 0, indexBytes: 0, files: 0, allowance: MIB, movedIn: 0, said: says === 'none' ? null : { at: now, says: says as 'all', threads: 0, gaps: 0 }, ...over }] }, now).split('\n')[0]!;
  assert.match(saying('none'), /hasn't said yet/);
  assert.match(saying('all'), /all of it can be found/);
  // What moved in had text before it came, which this can't answer for.
  assert.match(saying('all', { movedIn: 1 }), /all it sent can be found \(said 0 min ago\); what 1 thread had before moving to it may not be found$/);
  assert.match(saying('all', { movedIn: 21 }), /what more than 20 threads had before/);
  // More is lacking than is counted.
  assert.match(saying('some', { said: { at: now, says: 'some', threads: 1, gaps: 0, more: true } }), /some may be missing, of 1 thread and maybe more \(said/);
  assert.match(saying('off'), /sharing is off there/);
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
    await assert.rejects(setArchiveSearch(w.deps, id, true), /main Mac|isn't another computer/);
    await assert.rejects(clearArchiveOf(w.deps, id), /main Mac|isn't another computer/);
  }
  for (const line of [`${BRUCE}`, `${BRUCE} share`, `${BRUCE} share yes`, `${BRUCE} search`, `${BRUCE} search yes`, `${BRUCE} search on now`, `${BRUCE} clear all`, `${BRUCE} on`, `${BRUCE} share on now`]) assert.match((await w.tb(`${line} --yes`)).err, /^usage: tb runner archive/);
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

test("allowed here and not turned on there, or the other way round, or thread search off there: each said as it is", async () => {
  const w = await world();
  const beat = async (threadSearch: 'off' | 'here' | 'shared') => {
    const row = w.b.rows('runners').find((r) => r.runnerId === BRUCE)!;
    await w.b.ctx.db.patch(row._id, { threadSearch });
  };
  const line = async () => (await w.tb('')).out.split('\n').find((l) => l.startsWith('bruce'))!;
  await beat('shared');
  assert.equal(await line(), "bruce (bruce0000001): isn't allowed to share its threads, though it is turned on there");
  await beat('here');
  assert.equal(await line(), "bruce (bruce0000001): isn't allowed to share its threads");
  const on = await w.tb(`${BRUCE} share on --yes`);
  assert.match(on.out, /"Share this computer's threads for search" isn't turned on there, so nothing goes until then\./);
  assert.match(on.out, /^On\. .* sends nothing yet: "Share this computer's threads for search" isn't turned on there;/m);
  assert.equal(await line(), "bruce (bruce0000001): allowed to share its threads, but \"Share this computer's threads for search\" isn't turned on there, so it sends nothing");
  await beat('off');
  assert.match(await line(), /allowed to share its threads, but thread search is off there, so it sends nothing$/);
  await beat('shared');
  assert.match(await line(), /: shares its threads; .*it hasn't said yet what can be found$/);
});
