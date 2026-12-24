// `tb archive search` (runner/src/archive-compare.ts): which of this
// computer's best threads Convex has, what it has that this one hasn't, and why.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { compare, type CloudAnswer, type Compare } from '../../src/archive-compare.ts';
import type { Computer } from '../../src/archive-said.ts';
import { tmpDir } from '../helpers/tmp.ts';

const ME = 'laptop';
const MINI = 'mini';
const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const NOW = Date.UTC(2026, 11, 24, 12);
const HOUR = 3_600_000;
const at = (h: number) => NOW - h * HOUR;
const computer = (runnerId: string, o: Partial<Computer> = {}): Computer => ({ runnerId, name: runnerId === ME ? 'Laptop' : 'Mini', heard: NOW, to: NOW, gaps: [], missing: [], segments: 4, searched: 4, ...o });
const hit = (n: number, ts = at(5), o: Partial<CloudAnswer['hits'][number]> = {}): CloudAnswer['hits'][number] => ({ runnerId: ME, threadId: id(n), title: `Thread ${n}`, seq: 3, ts, kind: 'agent', snippet: `words of ${n}`, ...o });
const answer = (hits: CloudAnswer['hits'], o: Partial<CloudAnswer> = {}): CloudAnswer => ({ hits, computers: [computer(ME), computer(MINI)], unread: [], leftOut: [], more: false, unsure: 0, cost: { reads: 100, bytes: 2 * 1024 ** 2, ms: 1234 }, ...o });
const local = (...ns: number[]): Compare['local'] => ({ threads: ns.map((n) => ({ threadId: id(n), hits: [{ seq: 3, ts: at(5) }] })) });

function ask(o: Partial<Compare> = {}): { run: () => Promise<string>; moments: number[]; among: string[][] } {
  const moments: number[] = [];
  const among: string[][] = [];
  const whole: Compare = {
    query: 'words',
    now: NOW,
    runnerId: ME,
    local: local(1),
    cloud: answer([]),
    proof: { to: at(1), gaps: [], threads: [] },
    thread: (x) => ({ title: `Thread ${x[0]}` }),
    brief: (text, n) => text.replaceAll('hunter2', '•••').slice(0, n),
    ...o,
    moment: async (ts) => {
      moments.push(ts);
      return (await o.moment?.(ts)) ?? answer([]);
    },
    among: async (ids) => {
      among.push(ids);
      return (await o.among?.(ids)) ?? { threads: [] };
    },
  };
  return { run: () => compare(whole), moments, among };
}
const line = (text: string, n: number) => text.split('\n').find((l) => l.includes(id(n).slice(0, 8))) ?? '';

test("each of this computer's best ten is given its place in Convex's answer, by thread, and only those it lacks are asked for again", async () => {
  const a = ask({ local: local(1, 2, 3), cloud: answer([hit(3), hit(3), hit(1)]), moment: async () => answer([hit(2)]) });
  const text = await a.run();
  assert.match(line(text, 1), /^ {2}1\. 11111111 {2}Thread 1: 2nd$/);
  assert.match(line(text, 2), /there, but lower down than it shows$/);
  assert.match(line(text, 3), /^ {2}3\. .*: 1st$/);
  assert.deepEqual(a.moments, [at(5)]);
  assert.match(text, /Convex has 2 of this computer's best 3 in its own best 2 threads\./);
  assert.match(text, /1\.2 s, 100 reads and 2\.0 MB/);
  assert.match(text, /What Convex says of its answer:\n {2}Searched: /);
  const many = await ask({ local: { threads: Array.from({ length: 14 }, (_, i) => ({ threadId: `${String(i).padStart(8, 'a')}`, hits: [{ seq: 1, ts: at(5) }] })) } }).run();
  assert.match(many, /This computer's best 10,/);
  assert.ok(!many.includes(' 11. '));
});

test("why Convex hasn't one: what this computer's index says of that thread at that time, and only then what the search said of itself", async () => {
  const proof = { to: at(1), gaps: [], threads: [] };
  const why = async (o: Partial<Compare>) => line(await ask(o).run(), 1).split(': ').slice(1).join(': ');
  for (const [reason, says] of [['sending', 'still being sent'], ['refused', "Convex won't take yet"], ['left', 'not in the index yet'], ['held', "waiting for its folder's secret values"], ['number', 'still being sent']] as const) {
    assert.equal(await why({ proof: { ...proof, threads: [{ id: id(1), why: reason, from: at(5) }] } }), `not in Convex: ${says}`);
  }
  assert.match(await why({ proof: { ...proof, threads: [{ id: id(1), why: 'sending', from: at(5) + 1 }] } }), /^NOT EXPLAINED/, 'what it lacks is later');
  assert.match(await why({ proof: { ...proof, threads: [{ id: id(2), why: 'sending', from: 0 }] } }), /^NOT EXPLAINED/, "another thread's");
  assert.match(await why({ proof: { ...proof, gaps: [{ from: at(5), to: at(4) }] } }), /to be built again/);
  assert.match(await why({ proof: { ...proof, gaps: [{ from: at(6), to: at(5) }] } }), /^NOT EXPLAINED/, 'a gap ends before its end');
  assert.match(await why({ proof: { ...proof, gaps: [{ from: at(4), to: at(3) }] } }), /^NOT EXPLAINED/, 'a later gap');
  assert.match(await why({ proof: { ...proof, to: at(5) } }), /newer than its index/);
  assert.match(await why({ proof: undefined }), /can't say now/);
  for (const o of [{ unread: [ME] }, { unsure: 1 }, { capped: 'text' as const }, { computers: [computer(ME, { none: true })] }]) assert.match(await why({ moment: async () => answer([], o) }), /couldn't check all/);
  assert.match(await why({ moment: async () => answer([], { leftOut: ['the', 'a'] }) }), /didn't look up the, a$/);
  assert.match(await why({ moment: async () => answer([], { leftOutOn: [{ runnerId: ME, words: ['the'] }, { runnerId: ME, words: ['port'], big: true }] }) }), /didn't look up the, port$/);
  assert.match(await why({ moment: async () => Promise.reject(new Error('read all they may this hour hunter2')) }), /couldn't be asked for it alone \(read all they may this hour •••\)/);
  assert.match(await why({ moment: async () => answer([hit(1, at(5), { seq: 4 })]) }), /^NOT EXPLAINED/, 'another event of it, not the one');
  assert.match(await why({ moment: async () => answer([hit(2)]) }), /^NOT EXPLAINED/, "another thread's event of that moment and number");
  for (const o of [{ from: at(4) }, { none: true as const }]) {
    assert.match(await why({ cloud: answer([], { computers: [computer(ME, o)] }), moment: async () => answer([hit(1)]) }), /older than one search got to/);
  }
  const off = ask({ cloud: answer([], { computers: [computer(ME, { off: true })] }) });
  assert.match(line(await off.run(), 1), /off or not allowed there/);
  assert.deepEqual(off.moments, [], 'nothing asked for');
});

test("what only Convex has: another computer's by its name, this one's asked of its own index, with why", async () => {
  const cloud = answer([hit(1), hit(2, at(5), { runnerId: MINI, snippet: 'has hunter2 in it' }), hit(3), hit(4), hit(5), hit(6), hit(7)]);
  const a = ask({
    cloud,
    thread: (x) => (x === id(2) || x === id(7) ? undefined : { title: 'here' }),
    among: async () => ({ threads: [{ threadId: id(3), hits: [] }], behind: [id(4)], lost: [{ threadId: id(5) }] }),
  });
  const text = await a.run();
  assert.match(line(text, 2), /^ {2}2nd {2}22222222 {2}Thread 2: on Mini$/);
  assert.match(text, /#3 has ••• in it/, "masked with this computer's values");
  assert.match(line(text, 3), /here too, lower down/);
  assert.match(line(text, 4), /not all read into/);
  assert.match(line(text, 5), /only in part/);
  assert.match(line(text, 6), /NOT EXPLAINED/);
  assert.match(line(text, 7), /no longer one of this computer's/);
  assert.deepEqual(a.among, [[id(3), id(4), id(5), id(6)]]);
});

test("a thread that's private here, or may be, is told of with no name and no words", async () => {
  const cloud = answer([hit(2, at(5), { title: 'Secret plan', snippet: 'the plan' }), hit(3, at(5), { title: 'Other plan', snippet: 'the plan' })]);
  const a = ask({ local: local(1, 2, 3), cloud, thread: (x) => (x === id(2) ? 'private' : x === id(3) ? 'unreadable' : { title: 'One' }) });
  const text = await a.run();
  assert.ok(!/plan/.test(text));
  assert.match(line(text, 2), /PRIVATE on this computer/);
  assert.match(line(text, 3), /record can't be read/);
  assert.match(text, /best 1,/);
  assert.deepEqual(a.among, []);
});

test("nor in what Convex says of its answer: a private thread isn't counted, one that may be is", async () => {
  const some = [1, 2, 3].map((n) => ({ id: id(n), title: `Plan ${n}`, at: at(1) }));
  const thread = (x: string) => (x === id(2) ? 'private' : x === id(3) ? 'unreadable' : { title: 'One' });
  const said = async (list: typeof some) => (await ask({ local: { threads: [] }, thread, cloud: answer([], { computers: [computer(ME, { missing: [{ why: 'sending', n: list.length + 1, some: list }], moved: { n: list.length, some: list } })] }) }).run()).split('of its answer:')[1]!;
  const text = await said(some);
  assert.ok(text.includes('Plan 1') && !/Plan [23]/.test(text), text);
  assert.match(text, /3 threads on Laptop still being sent \(Plan 1, 2 more\)/);
  assert.match(text, /in 2 threads moved to Laptop from another computer \(Plan 1, 1 more\)/);
  assert.doesNotMatch(await said([some[1]!]), /moved to/);
});

test('one said before its thread moved here is explained', async () => {
  const why = async (when: number, more = false, n = 1) => line(await ask({ cloud: answer([], { computers: [computer(ME, { moved: { n: 1, ...(more ? { more } : {}), some: [{ id: id(n), at: when }] } })] }) }).run(), 1);
  assert.match(await why(at(4)), /said before it moved here/);
  assert.match(await why(at(5)), /NOT EXPLAINED: not in Convex, and it should be$/);
  assert.match(await why(at(4), false, 2), /it should be$/);
  assert.match(await why(at(4), true, 2), /unless it moved here/);
});

test('nothing found on either side is said', async () => {
  const text = await ask({ local: { threads: [] } }).run();
  assert.match(text, /^This computer found nothing\./);
  assert.match(text, /Convex has 0 threads\./);
});

test("tb takes the flags of archive search and archive build", () => {
  const home = tmpDir();
  const tb = (...args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(import.meta.dirname, '../../src/cli.ts'), 'archive', ...args], { env: { PATH: process.env.PATH, HOME: home, THREADBEAR_HOME: home, THREADBEAR_PORT: '1' }, encoding: 'utf8' });
    return r.stderr + r.stdout;
  };
  for (const args of [['search', 'words', '--exact', '--since', '2026-12-01', '--until', '2026-12-02'], ['build', '--upload']]) assert.match(tb(...args), /Couldn't reach the runner/, args.join(' '));
});
