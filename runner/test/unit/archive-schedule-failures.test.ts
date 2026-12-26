// The archive's index segments put by themselves: Convex or a build failing, and
// what tb status says of it (S8).
// How they run it: archive-schedule-rig.ts. In several files as they take minutes
// between them, and a file has 20 at most, however busy the machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { tmpDir } from '../helpers/tmp.ts';
import { call, load } from '../helpers/convex-memory.ts';
import { formatArchiveSearch, type IndexState } from '../../src/archive-search.ts';
import { periodSpan, type Period } from '../../src/archive-periods.ts';
import { formatIndex, formatRecheck, progressOf, type Behind, type IndexStatus } from '../../src/archive-progress.ts';
import type { PeriodState } from '../../src/archive-schedule.ts';
import type { Live } from '../../src/archive-put.ts';
import type { UploadStatus } from '../../src/archive-upload.ts';
import { MIN, HOUR, DAY, A, B, span, NOW, MIB, put, quiet, at, TODAY, BLOCK, NOV, OCT, user, turnEnd, meta, until, type Runner, using, spanOf, cutFirst, indexFree, reasons, refusal, SMALL, hundred, fifty, word, takeOut, gone, sized, clockAt, noAnswer, worker, cutAtEach, tryOf, inZone, status, said } from '../helpers/archive-schedule-rig.ts';

test('S9: cuts not sent at any try of any build keep no new text out: the last try goes without their thread, which is built in again', () =>
  using({}, async (c) => {
    await c.say(A, 'morning');
    await c.pass(20 * MIN);
    let on = true;
    cutAtEach(c, () => on);
    for (let i = 0; i < 4; i++) {
      await c.say(B, `new${i}x`);
      await c.pass(12 * MIN, 2 * MIN);
      assert.equal((await c.find(`new${i}x`)).length, 1, `new${i}x`);
    }
    assert.deepEqual(await c.find('morning'), []);
    on = false;
    await c.pass(30 * MIN);
    assert.equal((await c.find('morning')).length, 1);
  }));

test('S9: a removal whose early put fails is tried again as any failure is, 15 minutes on, then 30 and 60; the one that works counts for the hour', () =>
  using({ start: clockAt(12, 10) }, async (c) => {
    const first = await word(c, A, 'secretone', clockAt(7));
    const second = await word(c, A, 'secrettwo', clockAt(8));
    c.advance(6 * MIN);
    await c.pass();
    const at = c.now();
    sized(c, () => 28);
    c.advance(MIN);
    c.cs.hooks.ticket = () => refusal('tooMany');
    await takeOut(c, A, first);
    const tries: number[] = [];
    for (let m = 1; m < 65; m++) {
      const n = c.builds();
      await c.pass();
      if (c.builds() > n) tries.push(Math.round((c.now() - at) / MIN));
      c.advance(MIN);
    }
    assert.deepEqual(tries.slice(0, 3).map((t, i) => t - (tries[i - 1] ?? 0)), [15, 15, 30]);
    assert.equal(tryOf(c, clockAt(6))!.early, null, 'none of them counts');
    // Another out ends the wait: put at once, and that one counts.
    c.cs.hooks.ticket = undefined;
    c.advance(15 * MIN);
    await takeOut(c, A, second);
    assert.ok((await gone(c, 'secrettwo')) <= 11);
    assert.deepEqual(await c.find('secretone'), []);
  }));

test('S9: a put that went in, its answer lost, then no answer at all: what is taken out of it as Convex answers again hurries the shared wait', () =>
  using({ start: clockAt(6, 5) }, async (c) => {
    await c.say(A, 'before', clockAt(5));
    c.advance(11 * MIN);
    await c.pass();
    assert.deepEqual(await c.exactly(), ['2026-12-22..2026-12-22T06:00']);
    const seq = await word(c, A, 'secretone');
    const count = c.cs.hooks.put!;
    c.cs.hooks.put = (a, n) => (void count(a, n), (c.cs.hooks.live = c.cs.hooks.ticket = noAnswer), (c.cs.hooks.put = noAnswer), { lose: true });
    for (let i = 0; i < 260 && (tryOf(c, -1)?.fails ?? 0) < 5; i++) await c.pass(MIN, MIN);
    assert.equal((await c.find('secretone')).length, 1);
    c.cs.hooks.live = c.cs.hooks.ticket = undefined;
    c.cs.hooks.put = count;
    await takeOut(c, A, seq);
    const took = await gone(c, 'secretone');
    assert.ok(took <= 11, `${took}`);
  }));

for (const read of ['every thread read in', 'none read in yet'] as const)
  test(`S9: the index made again, ${read}, before Convex has said what it holds: nothing is put, asked for or not, and nothing is lost there`, () =>
    using({}, async (c) => {
      c.threads[A]!.add(Date.UTC(2026, 10, 5), user('november'));
      await c.say(A, 'today');
      await c.pass(20 * MIN);
      await c.s.close();
      fs.rmSync(path.join(c.home, 'archive-search'), { recursive: true });
      c.slowly(read === 'none read in yet');
      // The day over: laid out otherwise than what's live.
      c.advance(DAY);
      await c.restart();
      if (read === 'every thread read in') await until(async () => ((x) => x.threads === 1 && !x.pending)(await c.inner.index.call<{ pending: number; threads: number }>({ kind: 'status' }, 60_000)), 'read');
      for (const at of [undefined, Date.UTC(2026, 10, 5)]) {
        const r = await c.s.build({ upload: true, ...(at ? { at } : {}) });
        assert.match(JSON.stringify(r), /nothing is put/);
      }
      assert.deepEqual(await c.pass(2 * HOUR), []);
      assert.deepEqual([(await c.find('november')).length, (await c.find('today')).length], [1, 1]);
      if (read === 'every thread read in') assert.match(formatIndex({ ...(await status(c)), progress: undefined } as never), /starts once Convex has said what it holds/);
      c.slowly(false);
      await c.uploaded(A);
      await c.pass(2 * HOUR);
      assert.deepEqual([(await c.find('november')).length, (await c.find('today')).length], [1, 1]);
    }));

test('S9: an hour too big for one segment, the old open one still live in its place: what is taken out of hours begun since does not build it again; what is taken out of it does', () =>
  using({ start: clockAt(1, 50), maxSegment: SMALL }, async (c) => {
    fifty(c, 'x', 22);
    await c.uploaded(A);
    await c.pass();
    assert.equal((await c.cs.live()).segments[0]!.t1, null);
    fifty(c, 'y', 22);
    await c.uploaded(A);
    c.advance(2 * HOUR);
    await c.pass(HOUR);
    const tries = () => tryOf(c, clockAt(1))!.at;
    const was = tries();
    for (let i = 0; i < 6; i++) {
      const seq = await word(c, B, `later${i}`);
      await c.pass(16 * MIN);
      await takeOut(c, B, seq);
      await c.pass(16 * MIN);
      assert.deepEqual(await c.find(`later${i}`), []);
    }
    assert.equal(tries(), was, 'not once');
    await cutFirst(c, 1);
    await c.pass(20 * MIN);
    assert.ok(tries() > was);
  }));

test('S7: nothing is due before the threads are listed, however empty the queue; once they are, it is', () =>
  using({}, async (c) => {
    await c.say(A, 'today');
    await c.s.close();
    const { call, close } = worker();
    try {
      await call({ kind: 'values', values: [] });
      await call({ kind: 'init', dbFile: path.join(c.home, 'archive-search', 'index.db'), threadsDir: path.join(c.home, 'threads') });
      assert.deepEqual(await call({ kind: 'buildDue' }), {});
      await call({ kind: 'threads', threads: [A, B].map((x) => ({ id: x, cuts: [] })) });
      await until(async () => Boolean(((await call({ kind: 'buildDue' })) as { look?: true }).look), 'due once listed');
    } finally {
      await close();
    }
  }));

test('S7: segments gone from Convex some other way are put again, once it is next asked what it holds', () =>
  using({}, async (c) => {
    await c.say(A, 'today');
    await c.pass();
    assert.deepEqual(await c.live(), [TODAY]);
    for (const s of c.cs.b.rows('archiveSegments')) await c.cs.b.ctx.db.delete(s._id);
    assert.deepEqual(await c.live(), []);
    assert.deepEqual(spanOf(await c.pass(7 * HOUR, HOUR)), [TODAY]);
    assert.deepEqual(await c.find('today'), [TODAY]);
  }));

test('S7: while the index still reads threads in (built again, say), no period is built short of them, a drop pending or not; once read, it goes, and nothing is lost from Convex meanwhile', () =>
  using({}, async (c) => {
    const nov = Date.UTC(2026, 10, 5);
    c.threads[B]!.add(nov, ...Array.from({ length: 4000 }, (_, i) => user(`${'long words here '.repeat(40)}n${i}`)));
    await c.uploaded(B);
    c.threads[A]!.add(nov, user('secretword'), user('november'));
    await c.say(A, 'today');
    await c.pass(20 * MIN);
    assert.deepEqual(await c.find('n3999'), [NOV]);
    await cutFirst(c);
    await c.s.close();
    // As a new index format has it: every row to be read again, the drop still pending.
    const db = new DatabaseSync(path.join(c.home, 'archive-search', 'index.db'), { timeout: 10_000 });
    assert.equal((db.prepare("SELECT count(*) AS n FROM dirt WHERE kind = 'drop'").get() as { n: number }).n > 0, true);
    db.exec("UPDATE meta SET value = 'older' WHERE key = 'format'");
    db.close();
    c.slowly(true);
    await c.restart();
    c.advance(HOUR);
    const pending = async () => (await c.inner.index.call<{ pending: number }>({ kind: 'status' }, 60_000)).pending;
    assert.deepEqual(await c.pass(), []);
    // Nor when asked for.
    assert.match(JSON.stringify(await c.s.build({ upload: true })), /still reads threads in/);
    const { wait } = await status(c);
    assert.ok((await pending()) > 0, 'read too soon to tell');
    assert.ok(typeof wait === 'object' && wait.reading > 0, 'and tb status says so (S8)');
    c.slowly(false);
    for (let i = 0; i < 4000 && (await pending()); i++) await new Promise((r) => setTimeout(r, 25));
    assert.equal(await pending(), 0);
    await c.pass(15 * MIN);
    assert.deepEqual(await c.find('n3999'), [NOV]);
    assert.deepEqual(await c.find('secretword'), []);
  }));

test('S7: more live segments than Convex lists: as the oldest go, it is asked again at once, so today is put in the same pass', () =>
  using({}, async (c) => {
    // A year and a half of old todays, on days with no text here.
    for (let i = 520; i > 0; i--) await c.cs.b.ctx.db.insert('archiveSegments', { runnerId: 'laptop000001', put: `o${i}`, replaces: [], t0: Date.UTC(2026, 11, 22) - i * DAY, t1: null, builtRev: 1, buildSeq: 1, parts: 1, bytes: 1, at: 1, front: { format: 1, tokenizer: '', rules: 1, seed: 1, docs: 1, tokens: 1, slots: 1, postingsStart: 1, bytes: 1 } });
    await c.say(A, 'today');
    assert.ok((await c.cs.live()).more);
    const puts = await c.pass();
    assert.ok(spanOf(puts).includes(TODAY), spanOf(puts).join());
    assert.deepEqual(await c.live(), [TODAY]);
  }));

test('S9: more live segments in a month than one put may replace: put in pieces, then as one, all of its text findable all along', () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('november'));
    await c.say(A, 'today');
    await c.pass(HOUR);
    assert.deepEqual(await c.find('november'), [NOV]);
    const [was] = c.cs.b.rows('archiveSegments').filter((s) => s.t0 === Date.UTC(2026, 10, 1) && !s.retireAt);
    // As one that never joined them would leave it: an hour each, over four days in each of its weeks.
    const { _id, _creationTime, ...row } = was as unknown as { _id: string; _creationTime: number } & Record<string, unknown>;
    for (const day of [2, 9, 16, 23]) for (let h = 0; h < 20; h++) await c.cs.b.ctx.db.insert('archiveSegments', { ...row, put: `x${day}-${h}`, t0: Date.UTC(2026, 10, day, h), t1: Date.UTC(2026, 10, day, h + 1), bytes: 1 });
    assert.ok((await c.cs.live()).segments.filter((s) => span(s) !== TODAY && s.t0 < Date.UTC(2026, 11, 1)).length > 64);
    const nov = async () => (await c.exactly()).filter((x) => x < '2026-12');
    // Something new in it, in another of its weeks, so that it's put.
    await c.say(A, 'late', Date.UTC(2026, 10, 20));
    for (let h = 0; h < 80 && (await nov()).join() !== NOV; h++) {
      await c.pass(HOUR);
      assert.ok((await c.find('november')).length >= 1, `hour ${h}`);
    }
    assert.deepEqual(await nov(), [NOV]);
    assert.deepEqual([await c.find('november'), await c.find('late')], [[NOV], [NOV]]);
    assert.ok(c.cs.b.rows('archiveSegments').every((s) => (s.replaces as unknown[]).length <= 64));
    assert.deepEqual(c.said, []);
  }));

test('S9: more live segments than Convex gives at once: the newest are given, so today goes first, and tb status says older text may not be found', () =>
  using({}, async (c) => {
    const { liveSegments } = c.cs.api;
    c.cs.api.liveSegments = async () => (await liveSegments(), call(c.cs.b.ctx, load('archive').liveSegments, { key: 'owner-key', runnerId: 'laptop000001', newest: true }) as Promise<Live>);
    const front = { format: 1, tokenizer: '', rules: 1, seed: 1, docs: 1, tokens: 1, slots: 1, postingsStart: 1, bytes: 1 };
    for (let i = 520; i > 0; i--) await c.cs.b.ctx.db.insert('archiveSegments', { runnerId: 'laptop000001', put: `o${i}`, replaces: [], t0: Date.UTC(2026, 11, 22) - i * DAY, t1: Date.UTC(2026, 11, 22) - (i - 1) * DAY, builtRev: 1, buildSeq: 1, parts: 1, bytes: 1, at: 1, front });
    await c.say(A, 'today');
    const live = await c.cs.api.liveSegments();
    assert.deepEqual([live.more, live.newest, live.segments.length], [true, true, 512]);
    assert.ok(live.segments.every((s, i) => !i || s.t0 > live.segments[i - 1]!.t0), 'in order');
    let first: string | undefined;
    c.cs.hooks.ticket = () => ((first ??= periodSpan((c.s as unknown as { going: Period }).going)), undefined);
    await c.s.scheduleNow();
    assert.equal(first, '2026-12-22..now');
    assert.ok((await c.cs.api.liveSegments()).segments.some((s) => span(s) === TODAY && s.at !== 1), 'put');
    assert.match(formatIndex({ sent: { since: 0, puts: 0, bytes: 0 }, leftOut: { held: { n: 0, names: [] }, part: { n: 0, names: [] }, again: { n: 0, names: [] }, refused: { n: 0, names: [] }, unread: { n: 0, names: [] }, stuck: { n: 0, names: [] }, noNum: 0 }, many: 512 }, c.now()), /in more than 512 pieces, and a search looks only in the newest/);
    // Joined month by month, it's soon all given again.
    await c.pass(12 * HOUR, 15 * MIN);
    assert.equal((await c.cs.api.liveSegments()).more, false);
  }));

// The newest 512 as Convex gives them, those of a month among them in an hour each from its start.
const hourly = async (c: Runner, from: number, n: number) => {
  const { liveSegments } = c.cs.api;
  c.cs.api.liveSegments = async () => (await liveSegments(), call(c.cs.b.ctx, load('archive').liveSegments, { key: 'owner-key', runnerId: 'laptop000001', newest: true }) as Promise<Live>);
  const [was] = c.cs.b.rows('archiveSegments').filter((s) => s.t0 === from && !s.retireAt);
  const { _id, _creationTime, ...row } = was as unknown as { _id: string; _creationTime: number } & Record<string, unknown>;
  await c.cs.b.ctx.db.delete(_id as never);
  for (let h = 0; h < n; h++) await c.cs.b.ctx.db.insert('archiveSegments', { ...row, put: `h${h}`, t0: from + h * HOUR, t1: from + (h + 1) * HOUR, bytes: 1 });
};

test('S9: a closed month the 512 newest reach only part of, all after it as it should be: joined all the same, whichever hour of it they reach', () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('november'));
    c.threads[A]!.add(Date.UTC(2026, 11, 2), user('first'));
    c.threads[A]!.add(Date.UTC(2026, 11, 9), user('second'));
    await c.say(A, 'today');
    await c.pass(3 * HOUR);
    const others = (await c.exactly()).filter((x) => x !== NOV);
    assert.equal(others.length, 3);
    await hourly(c, Date.UTC(2026, 10, 1), 510);
    const live = await c.cs.api.liveSegments();
    assert.deepEqual([live.more, live.segments.length, live.segments[0]!.t0], [true, 512, Date.UTC(2026, 10, 1, 1)]);
    for (let h = 0; h < 48 && !(await c.exactly()).includes(NOV); h++) await c.pass(HOUR);
    assert.deepEqual((await c.exactly()).filter((x) => x < '2026-12'), [NOV]);
    assert.deepEqual([(await c.cs.api.liveSegments()).more, await c.find('november')], [false, [NOV]]);
    assert.deepEqual(c.said, []);
  }));

test("S7: Convex's own count of revisions gone back (another deployment): its marks read again put it right, and segments go", () =>
  using({}, async (c) => {
    await c.say(A, 'today');
    await c.inner.index.call({ kind: 'confirm', marks: [{ id: B, through: 1, rev: 2_000_000, holes: [] }] }, 10_000);
    await c.pass(30 * MIN);
    assert.deepEqual(await c.live(), [], 'a revision past any it gave');
    // Its marks, whole: none of B's.
    await c.inner.index.call({ kind: 'confirm', marks: [{ id: A, through: 2, rev: 1, holes: [] }], complete: true }, 10_000);
    await c.pass(HOUR);
    assert.deepEqual(await c.live(), [TODAY]);
  }));

test('S7: Convex out twice: said each time; and a pass that puts nothing says nothing was put', () =>
  using({}, async (c) => {
    c.cs.hooks.live = () => ({ throw: new Error('fetch failed') });
    await c.say(A, 'today');
    const out = () => c.said.filter((m) => m.includes('every period')).length;
    await c.pass(3 * HOUR);
    assert.equal(out(), 1);
    c.cs.hooks.live = undefined;
    await c.pass(65 * MIN);
    assert.deepEqual(await c.live(), [TODAY]);
    assert.equal(c.told.length, 1, c.told.join());
    c.advance(7 * HOUR);
    c.cs.hooks.live = () => ({ throw: new Error('fetch failed') });
    await c.say(A, 'more');
    await c.pass(HOUR);
    assert.equal(out(), 2);
    // Refused: built, and nothing put.
    c.cs.hooks.live = undefined;
    c.cs.hooks.put = () => ({ answer: { refused: 'front', message: 'no' } });
    await c.pass(65 * MIN);
    assert.equal(c.told.length, 1);
  }));

test('S7: a period whose build fails every time, or whose upload never gets an answer: the others go first next time', () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('november'));
    c.threads[A]!.add(Date.UTC(2026, 9, 5), user('october'));
    c.threads[A]!.add(Date.UTC(2026, 11, 16), user('block'));
    await c.uploaded(A);
    c.advance(20 * MIN);
    c.cs.hooks.put = (a) => (span(a.span) === NOV ? { throw: new Error('timed out') } : undefined);
    await c.pass();
    assert.deepEqual(await c.live(), [BLOCK]);
    await c.pass(12 * MIN);
    assert.deepEqual(await c.live(), [OCT, BLOCK]);
    c.cs.hooks.put = undefined;
    const inner = c.inner.index;
    const call = inner.call;
    const [oct, nov] = [Date.UTC(2026, 9, 1), Date.UTC(2026, 10, 1)];
    const begun: number[] = [];
    inner.call = async (ask, ms) => {
      const a = ask as { kind: string; t0: number };
      if (a.kind === 'buildStart') begun.push(a.t0);
      if (a.kind === 'buildStart' && a.t0 === nov) throw new Error('some fault');
      return call(ask, ms);
    };
    await c.say(A, 'more', Date.UTC(2026, 9, 6));
    c.advance(65 * MIN);
    await c.pass();
    assert.deepEqual(begun, [oct, nov], 'the one that did not go last');
    assert.deepEqual(await c.live(), [OCT, BLOCK]);
    assert.equal(tryOf(c, -1), undefined, 'no other waits for it');
  }));

test('S7: Convex giving no thread numbers: every period waits, and it counts against none', () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('november'));
    await c.say(A, 'today');
    c.sw.nums = false;
    c.advance(20 * MIN);
    await c.pass();
    assert.equal(c.builds(), 1);
    assert.deepEqual([tryOf(c, -1)?.fails, tryOf(c, Date.UTC(2026, 11, 22))?.fails], [1, 0]);
    c.sw.nums = true;
    assert.deepEqual(spanOf(await c.pass(10 * MIN)), [NOV, TODAY]);
    assert.equal(tryOf(c, -1), undefined);
    // Refused altogether: the same.
    c.cs.hooks.ticket = () => refusal('forbidden');
    await c.say(A, 'more');
    c.advance(20 * MIN);
    await c.pass();
    assert.deepEqual([tryOf(c, -1)?.fails, tryOf(c, Date.UTC(2026, 11, 22))?.fails], [1, 0]);
  }));

test('S7: Convex not answering, and something taken out: only of what Convex has does it try again sooner; one put, and the next failure is the first again', () =>
  using({}, async (c) => {
    await c.say(B, 'today');
    await c.say(B, 'secretword');
    await c.pass();
    assert.deepEqual(await c.live(), [TODAY]);
    let down = true;
    c.cs.hooks.ticket = () => (down ? { throw: new Error('fetch failed') } : undefined);
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('november'), user('stays'));
    await c.uploaded(A);
    // Tried after 15 quiet minutes, 10 more and 20 more; then not for 40.
    await c.pass(52 * MIN, 4 * MIN);
    assert.equal(tryOf(c, -1)?.fails, 3);
    const built = c.builds();
    await cutFirst(c);
    await c.pass(16 * MIN, 4 * MIN);
    assert.equal(c.builds(), built);
    c.recs.set(B, { ...c.recs.get(B)!, rewinds: [{ from: 1, to: 1 }] });
    await c.s.range(B, { fromSeq: 2 });
    await c.uploaded(B);
    await c.pass(8 * MIN, 4 * MIN);
    assert.equal(c.builds() - built, 1);
    down = false;
    await c.pass(85 * MIN);
    assert.deepEqual(await c.live(), [NOV, TODAY]);
    assert.equal(tryOf(c, -1), undefined);
  }));

test('S7: switched off while it builds: no failure, and nothing is said', () =>
  using({}, async (c) => {
    await c.say(A, 'today');
    const { index } = c.inner;
    const call = index.call;
    index.call = async (ask, ms) => {
      if ((ask as { kind: string }).kind === 'buildRun') await c.s.close();
      return call(ask, ms);
    };
    await c.pass();
    assert.deepEqual([c.said, c.puts], [[], []]);
  }));

test("S7: a try's note: begun, a failure that stands; excused, all as it was before; its size kept when its build ended", async () => {
  const home = tmpDir();
  const w = worker();
  try {
    await w.call({ kind: 'values', values: [] });
    let up = await w.call({ kind: 'init', dbFile: path.join(home, 'archive-search', 'index.db'), threadsDir: path.join(home, 'threads') });
    while ((up as { more?: true } | undefined)?.more) up = await w.call({ kind: 'initMore' });
    const period = { t0: Date.UTC(2026, 11, 22), t1: null };
    const note = (n: object) => w.call({ kind: 'buildNote', period, ...n });
    const row = () => ({ ...tryOf({ home }, period.t0)! });
    // One before any: nothing of it left but that there was one.
    await note({ how: 'begun' });
    assert.deepEqual([row().fails, row().needs], [1, null]);
    for (const how of ['begun', 'begun', 'excused']) await note({ how });
    assert.equal(row().fails, 2, 'back to the one before it');
    const db0 = new DatabaseSync(path.join(home, 'archive-search', 'index.db'), { timeout: 10_000 });
    await note({ how: 'begun' });
    assert.doesNotMatch((db0.prepare('SELECT was FROM seg_tries').get() as { was: string }).was, /"was"/, 'only the one before');
    db0.exec('DELETE FROM seg_tries');
    db0.close();
    await note({ how: 'begun' });
    await note({ how: 'excused' });
    assert.deepEqual(row(), { at: 0, fails: 0, dseq: -1, needs: null, put: null, early: null, lost: null });
    // Four failures, a size, a put and an early drop, all from before.
    const before = { at: Date.now() - DAY, fails: 4, dseq: -1, needs: 9, put: 3, early: 2, lost: 5 };
    const set = () => {
      const db = new DatabaseSync(path.join(home, 'archive-search', 'index.db'), { timeout: 10_000 });
      db.prepare('UPDATE seg_tries SET at = ?, fails = ?, dseq = ?, needs = ?, put = ?, early = ?, lost = ?, was = NULL WHERE t0 = ?').run(before.at, before.fails, before.dseq, before.needs, before.put, before.early, before.lost, period.t0);
      db.close();
    };
    set();
    await note({ how: 'begun' });
    const begun = row();
    assert.ok(begun.at > before.at && begun.dseq >= 0);
    assert.deepEqual([begun.fails, begun.needs, begun.put, begun.early, begun.lost], [5, null, 3, 2, 5]);
    await note({ how: 'excused' });
    assert.deepEqual(row(), before);
    await note({ how: 'begun' });
    const { at, dseq } = row();
    await note({ how: 'sized', needs: 7 });
    assert.deepEqual(row(), { ...before, at, dseq, fails: 0, needs: 7 });
    // Convex had no room after all: a failure, its size known.
    set();
    await note({ how: 'begun' });
    await note({ how: 'refused', needs: 8 });
    assert.deepEqual([row().fails, row().needs, row().dseq >= 0], [5, 8, true]);
    const was = () => {
      const db = new DatabaseSync(path.join(home, 'archive-search', 'index.db'), { timeout: 10_000 });
      const r = db.prepare('SELECT was FROM seg_tries WHERE t0 = ?').get(period.t0) as { was: string | null };
      db.close();
      return r.was;
    };
    assert.equal(was(), null, 'nothing left to go back to');
    // No answer: as it was, but for when.
    set();
    await note({ how: 'begun' });
    assert.equal(await note({ how: 'lost' }), false);
    assert.ok(row().lost! > 5);
    assert.deepEqual({ ...row(), lost: 5 }, before);
  } finally {
    await w.close();
  }
});

for (const how of ['stopped', 'no more uploads', 'no answer', 'no thread numbers', 'refused altogether', 'values still being read', 'stale', 'no room', 'refused for room', 'a worker lost'] as const)
  test(`S7: a drop in a period that failed before, its build or put ending as ${how}: it goes as soon as that's over`, async () => {
    let handing: string | undefined;
    await using({ handingOver: () => handing }, async (c) => {
      const nov = Date.UTC(2026, 10, 1);
      c.threads[A]!.add(Date.UTC(2026, 10, 5), user('secretword'), user('november'));
      await c.say(A, 'today');
      await c.pass(20 * MIN);
      assert.deepEqual(await c.live(), [NOV, TODAY]);
      const db = new DatabaseSync(path.join(c.home, 'archive-search', 'index.db'), { timeout: 10_000 });
      db.prepare('UPDATE seg_tries SET fails = 6, at = ?1, put = ?1 WHERE t0 = ?2').run(c.now() - 20 * MIN, nov);
      db.close();
      // More text too, of a thread with no number yet: it needs one, and more room than it had.
      for (let i = 0; i < 50; i++) c.threads[B]!.add(Date.UTC(2026, 10, 6), user(hundred('more')));
      await c.uploaded(B);
      await cutFirst(c);
      const before = tryOf(c, nov);
      const { index } = c.inner;
      const call = index.call;
      const settled = c.known.now.settled.bind(c.known.now);
      if (how === 'stopped') c.cs.hooks.upload = () => ((handing = 'handing over'), undefined);
      if (how === 'no more uploads') c.cs.hooks.ticket = () => refusal('rateLimited');
      if (how === 'refused altogether') c.cs.hooks.ticket = () => refusal('forbidden');
      if (how === 'no answer') c.cs.hooks.ticket = () => ({ throw: new Error('fetch failed') });
      if (how === 'no thread numbers') c.sw.nums = false;
      if (how === 'values still being read') c.known.now.settled = async () => false;
      if (how === 'stale') index.call = async (ask, ms) => ((ask as { kind: string }).kind === 'buildStart' ? { stale: true } : call(ask, ms)) as never;
      if (how === 'a worker lost') index.call = async (ask, ms) => ((ask as { kind: string }).kind === 'buildRun' ? Promise.reject(new Error('no answer')) : call(ask, ms));
      // What Convex last said is gone by for an hour: past that it's known before the put.
      if (how.includes('room')) await indexFree(c, -40 * MIB);
      if (how === 'no room') c.advance(HOUR);
      const from = c.kinds.length;
      c.advance(3 * MIN);
      const puts = c.puts.length;
      if (how !== 'stale') await c.pass();
      else {
        // Once: it isn't laid out again as it was, in production.
        const scheduled = c.s.scheduleNow();
        await until(() => c.kinds.slice(from).filter((k) => k === 'buildNote').length >= 2, 'noted');
        index.call = call;
        await scheduled;
      }
      if (how !== 'stale') assert.ok(!spanOf(c.puts.slice(puts)).includes(NOV));
      const after = tryOf(c, nov)!;
      if (how.includes('room')) assert.deepEqual([after.fails, after.needs! > 30_000, after.early], [how === 'no room' ? 0 : 1, true, null]);
      else if (how === 'a worker lost') assert.equal(after.fails, 1, 'its own, the first since the drop');
      else if (how !== 'stale') assert.deepEqual({ ...after, lost: null }, { ...before });
      if (how !== 'stale') assert.equal(after.lost !== null, how === 'no answer' || how === 'no thread numbers');
      const shared = ['no more uploads', 'refused altogether', 'no answer', 'no thread numbers', 'values still being read'].includes(how);
      assert.equal(tryOf(c, -1)?.fails, shared ? 1 : undefined);
      if (how === 'a worker lost') {
        // The same drop, failing on: the waits double again.
        await c.pass(15 * MIN);
        assert.equal(tryOf(c, nov)!.fails, 2);
      }
      handing = undefined;
      c.cs.hooks.upload = c.cs.hooks.ticket = undefined;
      c.sw.nums = true;
      c.known.now.settled = settled;
      index.call = call;
      if (how.includes('room')) await indexFree(c, 40 * MIB);
      await c.pass(how.includes('room') ? 65 * MIN : how === 'a worker lost' ? 30 * MIN : shared ? 10 * MIN : 0);
      assert.deepEqual(await c.find('secretword'), []);
      assert.deepEqual(await c.find('moreword0'), [NOV]);
    });
  });

test('S7: a handover in the middle of a drop, 25 older months waiting: the drop goes first after it', async () => {
  let handing: string | undefined;
  await using({ handingOver: () => handing }, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('secretword'), user('november'));
    await c.say(A, 'today');
    await c.pass(20 * MIN);
    for (let m = 1; m <= 25; m++) c.threads[B]!.add(Date.UTC(2026, 10 - m, 5), user(`month${m}`));
    await c.uploaded(B);
    c.advance(20 * MIN);
    await cutFirst(c);
    c.advance(3 * MIN);
    c.cs.hooks.upload = () => ((handing = 'handing over'), undefined);
    const from = c.puts.length;
    await c.pass();
    assert.equal(c.puts.length, from);
    handing = undefined;
    c.cs.hooks.upload = undefined;
    // Today too: the same thread's text there was sent again.
    const puts = spanOf(await c.pass());
    assert.deepEqual(puts.slice(0, 3), [NOV, TODAY, OCT]);
    assert.equal(puts.length, 27);
  });
});

test("S7: a period no put of which is ever answered, while others' are: it backs off as one that fails, not sent again and again", () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('november'));
    await c.say(A, 'today');
    const count = c.cs.hooks.put!;
    const slow = new Set([NOV]);
    c.cs.hooks.put = (a, n) => (slow.has(span(a.span)) ? { throw: new Error('timed out') } : (count(a, n), undefined));
    const inner = c.inner.index;
    const call = inner.call;
    let tries = 0;
    inner.call = (ask, ms) => {
      const a = ask as { kind: string; t0?: number };
      if (a.kind === 'buildStart' && a.t0 === Date.UTC(2026, 10, 1)) tries++;
      return call(ask, ms);
    };
    for (let i = 0; i < 40; i++) {
      await c.say(A, `busy${i}`);
      await c.pass(15 * MIN);
    }
    assert.ok(c.puts.length >= 35, `${c.puts.length} of today`);
    assert.ok(tries >= 4 && tries <= 8, `${tries} tries in 10 hours`);
    slow.clear();
    await c.pass(6 * HOUR);
    assert.equal((await c.live())[0], NOV);
  }));


test('S7: the runner looks for itself, each tick', () =>
  using({ tickMs: 50 }, async (c) => {
    await c.say(A, 'today');
    await until(async () => (await c.live()).length === 1, 'put with nothing asked');
  }));

test('S7: a build that ends the worker each time is not begun again at every start: it waits as a failure does', () =>
  using({}, async (c) => {
    await c.say(A, 'today');
    const { index } = c.inner as unknown as { index: { stop(why: string): Promise<void>; call: (ask: { kind: string }, ms: number) => Promise<unknown> } };
    const call = index.call;
    index.call = async (ask, ms) => {
      if (ask.kind !== 'buildRun') return call(ask, ms);
      await index.stop('out of memory');
      throw new Error('The thread index stopped (out of memory).');
    };
    await c.pass();
    await c.restart();
    const built = c.builds();
    await c.pass(13 * MIN, MIN);
    assert.equal(c.builds(), built);
    assert.equal((await c.pass(4 * MIN, MIN)).length, 1);
  }));

// ---- what tb status says (S8)

const past = (p: Period, x: object = {}) => ({ t0: p.t0, t1: p.t1, ...x });

test('S8: which periods are behind, and why: no room and a day too big before a wait or a failure, a newer one first, or only its turn; and when what Convex has of today was built', () => {
  const q = quiet();
  const got = () => progressOf(q.periods, q, NOW, { now: NOW - 9 * MIN });
  const behind = () => got().behind;
  q.live.segments.at(-1)!.id = 'now';
  const [today, nov, oct, block] = [TODAY, NOV, OCT, BLOCK].map((x) => at(q, x)) as [PeriodState, PeriodState, PeriodState, PeriodState];
  assert.deepEqual(got(), { open: today.t0, built: NOW - 9 * MIN, behind: [] });
  assert.equal(progressOf(q.periods, q, NOW).built, true, 'put before its time was kept');
  assert.equal(progressOf(q.periods, q, NOW, { then: NOW }).built, true, "another segment's time isn't its");
  Object.assign(today, { dirt: { since: NOW - 5 * MIN, at: NOW }, last: put(NOW - 6 * MIN) });
  assert.deepEqual(behind(), [], 'not for its usual wait');
  // Newer text: due 10 minutes after its last put, by its size when bigger.
  assert.equal(got().next, NOW + 4 * MIN);
  today.last!.needs = 20 * MIB;
  assert.equal(got().next, NOW + 54 * MIN);
  assert.equal(progressOf(q.periods, q, NOW, undefined, today).next, undefined, 'going now');
  // Convex holds none of today: nothing uploaded, whatever a build of it came to (0: empty).
  const live = q.live.segments;
  q.live.segments = live.filter((x) => x.t1 !== null);
  Object.assign(today, { dirt: undefined, last: { ...put(NOW), needs: 0 } });
  assert.deepEqual(got(), { open: today.t0, behind: [] });
  // No room: said at once, not after the wait its try began, nor as a failure when Convex refused it.
  q.free = { recent: 5 * MIB, older: 0 };
  for (const fails of [0, 3]) {
    Object.assign(today, { covered: false, last: { at: NOW - MIN, fails, dseq: 0, needs: 7 * MIB } });
    assert.deepEqual(behind(), [past(today, { why: 'room' })], `${fails}`);
  }
  q.live.segments = live;
  Object.assign(today, { covered: true, last: put(0) });
  // Put a week ago, text since.
  const week = NOW - 7 * DAY;
  nov.dirt = { since: NOW - MIN, at: NOW - MIN };
  assert.deepEqual(behind(), [past(nov, { put: week })]);
  nov.last!.needs = 3 * MIB;
  assert.deepEqual(behind(), [past(nov, { put: week, why: 'room' })]);
  // Something dropped since: it may be any size, so it's tried.
  nov.dirt.drop = { since: NOW - MIN, seq: 3 };
  assert.deepEqual(behind(), [past(nov, { put: week })]);
  nov.dirt = undefined;
  q.live.segments = live.filter((x) => x.t0 !== oct.t0);
  q.free = { recent: 5 * MIB, older: 5 * MIB };
  // A try still going is no failure: as it was before it.
  Object.assign(oct, { covered: false, last: { at: NOW - MIN, fails: 1, dseq: 0, was: { at: 0, fails: 0, dseq: -1 } } });
  assert.deepEqual(progressOf(q.periods, q, NOW, undefined, oct).behind, [past(oct)]);
  assert.deepEqual(behind(), [past(oct, { why: 'failed' })]);
  // Put once, and gone from Convex since.
  oct.last = put(week);
  assert.deepEqual(behind(), [past(oct)]);
  oct.last = { at: NOW - MIN, fails: 2, dseq: 0 };
  assert.deepEqual(behind(), [past(oct, { why: 'failed' })]);
  Object.assign(oct.last, { fails: 0, needs: 65 * MIB });
  assert.deepEqual(behind(), [past(oct, { why: 'tooBig' })]);
  Object.assign(oct, { covered: true });
  // An old today reaches out of the block, so today goes first, and there's no room for that.
  q.live.segments = [...live.filter((x) => x.t1 !== null), { id: 'old', t0: Date.UTC(2026, 11, 16), t1: null, bytes: MIB }].sort((x, y) => x.t0 - y.t0);
  q.free = { recent: MIB, older: 0 };
  Object.assign(block, { covered: false });
  Object.assign(today, { last: { at: 0, fails: 0, dseq: 0, needs: 3 * MIB } });
  assert.deepEqual(behind(), [past(block, { put: week, why: 'room', on: past(today) })]);
  // Its own trouble is what's said, not the newer one's.
  Object.assign(block.last!, { at: NOW - MIN, fails: 1 });
  assert.deepEqual(behind(), [past(block, { put: week, why: 'failed' })]);
  block.last!.needs = 65 * MIB;
  assert.deepEqual(behind(), [past(block, { put: week, why: 'tooBig' })]);
});

test('S8: the lines of tb status: short, in local time, the first few of each kind, and none for what there is none of', () => {
  const NOW = Date.UTC(2026, 11, 22, 12);
  const none = { n: 0, names: [] };
  const open = Date.UTC(2026, 11, 22);
  const s: IndexStatus = { leftOut: { held: none, part: none, again: none, noNum: 0, refused: none, unread: none, stuck: none }, sent: { since: NOW - 3 * HOUR, puts: 1, bytes: 1.5 * MIB } };
  const is = (want: string | string[], zone = 'UTC') => inZone(zone, () => assert.deepEqual(formatIndex(s, NOW).split('\n'), [want].flat()));
  const head = (x: string) => `  search index in Convex: ${x}; 1.5 MiB sent since 09:00, 1 upload done`;
  is(head("Convex hasn't been asked what it holds yet"));
  s.wait = 'start';
  is(head('starts a few minutes after the runner does'));
  s.wait = 'failed';
  is(head("what it holds isn't known yet, as the last try failed (will try again)"));
  s.wait = 'marks';
  is(head("starts once Convex has said what it holds of your threads' text"));
  s.text = { state: 'up', sent: 0, bytes: 0, behind: 0, tooManyMarks: 200_000 };
  is(head("can't start: Convex holds text of more threads than are read here (200,000)"));
  // With something in it from before the index here was made again.
  s.progress = { open, built: NOW - HOUR, behind: [] };
  inZone('UTC', () => assert.match(formatIndex(s, NOW), /\n    nothing goes up: Convex holds text of more threads than are read here \(200,000\)$/m));
  s.wait = undefined;
  inZone('UTC', () => assert.match(formatIndex(s, NOW), /\n    Convex holds text of more threads than are read here \(200,000\), so it may miss some$/m));
  s.progress = undefined;
  s.text = undefined;
  s.leftOut.cut = { n: 2, names: ['One'] };
  s.wait = undefined;
  is([head("Convex hasn't been asked what it holds yet"), "    left out until what was removed from them is out of this computer's index too (tried again every 10 minutes): 2 threads: \"One\", and 1 more"]);
  s.leftOut.cut = undefined;
  s.wait = { reading: 12 };
  is(head("still reading your threads in (12 to go), nothing goes into it until that's done"));
  s.progress = { open, built: NOW - 4 * MIN, behind: [] };
  is([head("today's text last uploaded 11:56 (4 min ago)"), "    still reading your threads in (12 to go), nothing goes into it until that's done"]);
  s.wait = undefined;
  is(head("today's text last uploaded 11:56 (4 min ago)"));
  // Its day started at 08:00 and 16:00 there: the time, not "today".
  s.progress.next = NOW + 9 * MIN;
  is(head("today's text last uploaded 11:56 (4 min ago), newer text goes up next at about 12:09"));
  s.failing = 'x';
  is([head("today's text last uploaded 11:56 (4 min ago)"), '    the last try failed, will try again: x']);
  s.failing = undefined;
  // A wait is said whatever's known.
  s.wait = 'failed';
  is([head("today's text last uploaded 11:56 (4 min ago)"), '    the last try failed, will try again']);
  assert.match(formatRecheck(s), /: checked against the new limit once its wait is over/);
  s.wait = 'start';
  is([head("today's text last uploaded 11:56 (4 min ago)"), '    nothing goes up in the first few minutes after the runner starts']);
  s.wait = undefined;
  assert.equal(formatRecheck(s), '  search index in Convex: checked against the new limit within a minute');
  s.progress.next = undefined;
  is('  search index in Convex: text since 08:00 last uploaded 19:56 (4 min ago); 1.5 MiB sent since 17:00, 1 upload done', 'Asia/Shanghai');
  is('  search index in Convex: text since 2026-12-21 16:00 last uploaded 03:56 (4 min ago); 1.5 MiB sent since 01:00, 1 upload done', 'America/Los_Angeles');
  s.progress = { open, built: true, behind: [] };
  is(head("today's text uploaded, at a time not kept"));
  s.progress = { open, next: NOW - 1, behind: [] };
  is(head('nothing of today uploaded yet, goes up next at about 12:00'));
  s.progress = { open, behind: [] };
  is(head('nothing of today uploaded yet'));
  is('  search index in Convex: nothing since 08:00 uploaded yet; 1.5 MiB sent since 17:00, 1 upload done', 'Asia/Shanghai');
  s.failing = 'fetch failed';
  const day = (d: number, x: Partial<Behind> = {}): Behind => ({ t0: Date.UTC(2026, 10, d), t1: Date.UTC(2026, 10, d + 1), ...x });
  const today = { t0: open, t1: null };
  s.progress.behind = [
    { ...today, why: 'now' },
    ...[1, 2, 3, 4, 5].map((d) => day(d, { why: 'room' })),
    day(6, { put: NOW - 72 * HOUR, why: 'tooBig' }),
    day(7, { put: NOW - 90 * MIN, why: 'failed', reason: 'busy' }),
    day(8, { put: true }),
    day(9, { why: 'room', on: today }),
  ];
  s.leftOut = { held: { n: 5, names: ['One', 'Two', 'Three'] }, part: { n: 1, names: ['Six'] }, again: { n: 1, names: ['Four'] }, noNum: 2, refused: { n: 1, names: ['Seven'] }, unread: { n: 1, names: ['Eight'] }, stuck: { n: 1, names: ['Five'] } };
  is([
    head('nothing of today uploaded yet'),
    '    the last try failed, will try again: fetch failed',
    '    uploading now: today',
    '    no room (tb archive limits raises the limit): 2026-11-01..2026-11-02 (not uploaded yet); 2026-11-02..2026-11-03 (not uploaded yet); 2026-11-03..2026-11-04 (not uploaded yet); 2026-11-04..2026-11-05 (not uploaded yet); and 2 more',
    "    too much text in one hour, so what's new in it can't be searched from other computers: 2026-11-06..2026-11-07 (uploaded 3 days ago)",
    '    failed, will try again: 2026-11-07..2026-11-08 (uploaded 1 h ago, busy)',
    '    waiting for its turn: 2026-11-08..2026-11-09 (uploaded before)',
    '    left out until their folder can be read: 5 threads: "One", "Two", "Three", and 2 more',
    '    still being read: 1 thread: "Six"',
    '    left out until their text is uploaded again: 1 thread: "Four"',
    "    Convex won't take their text yet, asked again later: 1 thread: \"Seven\"",
    "    their file couldn't be read, tried again later: 1 thread: \"Eight\"",
    '    couldn\'t be opened after an update (restarting the runner tries again): 1 thread: "Five"',
    '    not in the search index yet, goes in by itself: 2 threads',
  ]);
  s.progress.behind = [day(9, { why: 'room', on: today })];
  inZone('Asia/Shanghai', () => assert.match(formatIndex(s, NOW), /no room .*: 2026-11-09\.\.2026-11-10 \(not uploaded yet, needs since 08:00 first\)/));
  assert.equal(formatIndex({ none: 'tooOld' }), '  search index in Convex: none from this computer: the Convex backend is too old for it (it deploys with the next update)');
  assert.equal(formatIndex({ none: 'notOwner' }), "  search index in Convex: none from this computer: the Convex backend takes only the main Mac's until its next update");
});

test("S8: a text upload that's paused, failing or behind is said beside the index, as what isn't up can't be in it", () => {
  const NOW = Date.UTC(2026, 11, 22, 12);
  const none = { n: 0, names: [] };
  const line = (x: Partial<UploadStatus>) => {
    let out = '';
    inZone('UTC', () => (out = formatIndex({ leftOut: { held: none, part: none, again: none, noNum: 0, refused: none, unread: none, stuck: none }, sent: { since: NOW, puts: 0, bytes: 0 }, text: { state: 'up', sent: 9, bytes: 9, behind: 0, ...x } }, NOW)));
    return out.split('\n').slice(1).map((l) => l.replace("    text upload, which it's built from: ", '')).join('|');
  };
  const retryAt = new Date(NOW + 30 * MIN).toISOString();
  assert.equal(line({}), '');
  assert.equal(line({ behind: 1 }), '1 thread with text not uploaded yet');
  assert.equal(line({ state: 'error', error: 'fetch failed', retryAt, behind: 3 }), 'failing, will try again at 12:30 (fetch failed); 3 threads with text not uploaded yet');
  assert.equal(line({ state: 'over', retryAt }), "new text paused until 12:30 (at the archive storage limit or this computer's allowance)");
  assert.equal(line({ state: 'held', retryAt }), 'waiting until 12:30 for secret values still being read since the start');
  assert.equal(line({ state: 'stopped', skipped: 2, skipReason: 'no record' }), 'threads from before paused, near the archive storage limit; 2 threads left for an hour (no record)');
  for (const state of ['off', 'starting', 'tooOld', 'notAllowed'] as const) assert.notEqual(line({ state }), '', state);
});

test('S8: tb status end to end: when today last went up, what waits for room, and what was sent since midnight, a put that failed counted too', () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 9, 5), user('october'));
    await c.say(A, 'today');
    assert.equal((await status(c)).progress, undefined, 'Convex not asked yet');
    const began = c.now();
    await indexFree(c, 0);
    // Built, then a slow put: the time is the snapshot's.
    const count = c.cs.hooks.put!;
    c.cs.hooks.put = (a, n) => (c.advance(4 * MIN), count(a, n));
    await c.pass();
    c.cs.hooks.put = count;
    const first = await status(c);
    const built = first.progress!.built as number;
    assert.ok(built >= began && built <= c.now() - 4 * MIN, `${built - began}`);
    assert.deepEqual(first.progress!.behind.map((b) => [span(b), b.why, b.put]), [[OCT, 'room', undefined]]);
    const bytes = (await c.cs.live()).segments[0]!.bytes!;
    assert.deepEqual([first.sent.puts, first.sent.bytes], [1, bytes]);
    assert.ok(first.sent.since <= began && first.sent.since > began - HOUR, 'since the start');
    // Said long after and confirmed late: the time stays the build's, a restart after too.
    c.threads[A]!.add(c.now(), user('more'));
    c.advance(40 * MIN);
    await c.uploaded(A);
    assert.equal((await status(c)).progress!.built, built);
    assert.ok(Math.abs((await status(c)).progress!.next! - c.now()) < MIN, 'due');
    await c.restart();
    // Refused once uploaded: sent all the same, and what Convex has is as old as before.
    c.cs.hooks.put = (a, n) => (void count(a, n), { answer: { refused: 'front', message: 'no hunter2' } });
    await c.pass();
    assert.equal(said(c).sent.puts, 0, 'counted from the start');
    const after = await status(c);
    assert.equal(after.progress!.built, built);
    assert.deepEqual(after.progress!.behind.filter((b) => b.t1 === null).map((b) => [b.why, b.reason?.includes('no [masked]')]), [['failed', true]]);
    assert.ok(after.sent.bytes >= bytes, `${after.sent.bytes}`);
    assert.match(formatArchiveSearch(c.s.status()!), /\n {2}search index in Convex: .* last uploaded .*\n(.*\n)*.*2026-10-01\.\.2026-11-01 \(not uploaded yet\)/);
    c.advance(24 * HOUR);
    const next = await status(c);
    assert.deepEqual(next.sent, { since: Date.UTC(2026, 11, 23), puts: 0, bytes: 0 });
    assert.equal(next.progress!.built, undefined, 'a new day, nothing of it up');
    c.sw.sync = false;
    assert.equal(c.s.status()!.index, undefined, 'nothing said while it is off');
  }));

test('S8: a day whose build had no text to put is said as nothing uploaded', () =>
  using({}, async (c) => {
    // Its text isn't in Convex yet, so the build of today is empty.
    await c.s.uploadNow();
    c.threads[A]!.add(c.now(), user('today'));
    await c.s.range(A, { fromSeq: 1 });
    const r = await c.s.build({ upload: true, at: c.now() });
    assert.ok('periods' in r && r.periods[0]!.empty, JSON.stringify(r));
    await c.pass();
    const p = (await status(c)).progress!;
    assert.deepEqual([p.built, p.behind], [undefined, []]);
    const db = new DatabaseSync(path.join(c.home, 'archive-search', 'index.db'), { timeout: 10_000 });
    assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'builtAt'").get(), undefined, 'no time kept for a put that may come after');
    db.close();
  }));

test("S8: what tb archive build put is known to tb status; how much room there is isn't, till the schedule asks", () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 9, 5), user('october'));
    await c.say(A, 'today');
    await c.s.build({ upload: true, at: c.now() });
    assert.equal((await status(c)).progress, undefined, 'the room not asked: nothing said to wait for its turn');
    await indexFree(c, 0);
    await c.pass();
    const before = (await status(c)).progress!;
    assert.deepEqual(before.behind.map((b) => b.why), ['room']);
    // The next day, which the schedule hasn't seen.
    c.advance(13 * HOUR);
    await c.say(A, 'more');
    await c.s.build({ upload: true, at: c.now() });
    const after = (await status(c)).progress!;
    assert.ok((after.built as number) >= (before.built as number) + 13 * HOUR);
    assert.equal(after.behind.find((b) => span(b) === OCT)!.why, 'room');
  }));

test("S8: a period being built and put is said as uploading now, not as failed; tb archive build's too", () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 9, 5), user('october'));
    await c.say(A, 'today');
    const during: string[][] = [];
    let failed = false;
    const count = c.cs.hooks.put!;
    const indexState = () => (c.s as unknown as { indexState: IndexState }).indexState;
    c.cs.hooks.put = async (a, n) => {
      during.push((await status(c)).progress?.behind.map((b) => `${span(b)} ${b.why}`) ?? []);
      failed ||= Boolean(indexState().progress?.behind.some((b) => b.why === 'failed'));
      return count(a, n);
    };
    await c.pass();
    // Said once it's put, not at the next minute's look.
    await until(() => typeof said(c).progress?.built === 'number', 'said');
    await c.pass(20 * MIN);
    assert.deepEqual(during, [[`${TODAY} now`, `${OCT} undefined`], [`${OCT} now`]]);
    assert.equal(failed, false, 'nor by the worker, of what an older one waits for');
    const done = (await status(c)).progress!;
    assert.deepEqual([done.behind, typeof done.built], [[], 'number'], "an older one put since leaves today's time");
    await c.say(A, 'more');
    during.length = 0;
    await c.s.build({ upload: true });
    assert.deepEqual(during, [[`${TODAY} now`]]);
    assert.deepEqual((await status(c)).progress!.behind, []);
  }));

test('S8: "the last try failed" goes once the wait after it is over, with nothing to put, and not for a new limit', () =>
  using({}, async (c) => {
    await c.say(A, 'today');
    await c.pass();
    const live = c.cs.api.liveSegments;
    c.cs.api.liveSegments = () => Promise.reject(new Error('fetch failed for hunter2'));
    c.advance(2 * HOUR);
    await c.pass();
    assert.equal((await status(c)).failing, 'fetch failed for [masked]');
    c.cs.api.liveSegments = live;
    // Convex answers, but nothing goes until the wait is over: still said.
    c.s.limitSet();
    await c.pass();
    const waiting = await status(c);
    assert.deepEqual([waiting.failing, waiting.wait], ['fetch failed for [masked]', 'failed']);
    await c.pass(2 * HOUR);
    assert.deepEqual([(await status(c)).failing, said(c).wait], [undefined, undefined]);
    // Or once a put goes, asked for by hand.
    c.cs.api.liveSegments = () => Promise.reject(new Error('fetch failed'));
    c.advance(2 * HOUR);
    await c.pass();
    c.cs.api.liveSegments = live;
    await c.say(A, 'more');
    assert.equal((await status(c)).failing, 'fetch failed');
    await c.s.build({ upload: true });
    assert.equal(said(c).failing, undefined);
    c.advance(2 * HOUR);
    // Failing since the start: nothing is known, and that's what's said.
    c.cs.api.liveSegments = () => Promise.reject(new Error('fetch failed'));
    await c.restart();
    await c.pass();
    const s = await status(c);
    assert.deepEqual([s.progress, s.wait, s.failing], [undefined, 'failed', 'fetch failed']);
    await c.restart();
    assert.equal((await status(c)).wait, 'failed', 'known after a restart too');
    c.cs.api.liveSegments = live;
  }));

test('S8: a new limit is gone by at the next look, a minute later, and a look on its way as it was set is not kept', () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 9, 5), user('october'));
    await c.say(A, 'today');
    await indexFree(c, 0);
    await c.pass(20 * MIN);
    assert.deepEqual((await status(c)).progress!.behind.map((b) => b.why), ['room']);
    await indexFree(c, 100 * MIB);
    const asked = () => c.cs.calls.filter((x) => x === 'liveSegments').length;
    const from = asked();
    c.s.limitSet();
    assert.equal(asked(), from, 'nothing asked by the command');
    assert.deepEqual(spanOf(await c.pass()), [OCT], 'not an hour later');
  }));

test("S8: why there is no index at all: a key other than the main Mac's, or a backend too old", () =>
  using({}, async (c) => {
    await until(() => c.s.status()?.index !== undefined, "said at the start, not a minute after");
    c.sw.owner = false;
    assert.deepEqual(c.s.status()!.index, { none: 'notOwner' });
    c.sw.owner = true;
    c.sw.segments = false;
    assert.deepEqual(c.s.status()!.index, { none: 'tooOld' });
    assert.match(formatArchiveSearch(c.s.status()!), /\n {2}search index in Convex: none from this computer: the Convex backend is too old/);
    c.sw.segments = true;
    assert.equal((await status(c)).wait, 'marks');
    await c.s.uploadNow();
    assert.equal((await status(c)).wait, undefined);
  }));

test("S8: threads held as their folder can't be read are named at once, one never read in too, with no build since", () =>
  using({}, async (c) => {
    await c.say(A, 'today');
    await c.pass();
    assert.deepEqual((await status(c)).leftOut.held, { n: 0, names: [] });
    let answers = false;
    const read = c.known.now.folderRead.bind(c.known.now);
    c.known.now.folderRead = (cwd) => (cwd === '/tmp/gone' ? answers : read(cwd));
    // A's folder stops answering, and a new thread begins there.
    c.recs.set(A, { ...meta(A), title: 'Old one', cwd: '/tmp/gone' });
    c.recs.set(B, { ...meta(B), title: 'New one', cwd: '/tmp/gone' });
    c.threads[B]!.add(c.now(), user('new'));
    const built = c.builds();
    for (const id of [A, B]) c.s.notify({ method: 'thread.event', params: { threadId: id, event: { seq: 9, type: 'turn.completed' } } });
    await until(() => said(c).leftOut.held.n === 2, 'held');
    assert.deepEqual(said(c).leftOut.held.names.sort(), ['New one', 'Old one']);
    c.secret.add(B);
    assert.deepEqual(said(c).leftOut.held, { n: 2, names: ['Old one'] });
    c.secret.delete(B);
    assert.equal(c.builds(), built);
    answers = true;
    await c.s.scheduleNow();
    for (const id of [A, B]) c.s.notify({ method: 'thread.event', params: { threadId: id, event: { seq: 9, type: 'turn.completed' } } });
    await until(async () => (await status(c)).leftOut.held.n === 0, 'read again');
  }));

test("S8: what's kept of a period without room isn't given as why it failed later, and goes once it's put", () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 9, 5), user('october'));
    await c.say(A, 'today');
    await indexFree(c, 0);
    await c.pass(20 * MIN);
    // Room for some, so it's built before it's known not to fit.
    await indexFree(c, 10);
    c.s.limitSet();
    await c.pass();
    const kept = () => (c.s as unknown as { unputSaid: Map<string, { why?: string }> }).unputSaid;
    assert.ok(kept().has(OCT));
    assert.equal(kept().get(OCT)!.why, undefined);
    await indexFree(c, 100 * MIB);
    c.s.limitSet();
    await c.s.build({ upload: true, at: Date.UTC(2026, 9, 5) });
    assert.equal(kept().has(OCT), false);
  }));

test('S8: a look on its way as a limit is set is thrown away', () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 9, 5), user('october'));
    await c.say(A, 'today');
    await indexFree(c, 0);
    await c.pass(20 * MIN);
    c.advance(2 * HOUR);
    const live = c.cs.api.liveSegments;
    c.cs.api.liveSegments = async () => {
      c.cs.api.liveSegments = live;
      const got = await live();
      await new Promise((r) => setImmediate(r));
      await indexFree(c, 100 * MIB);
      c.s.limitSet();
      return got;
    };
    assert.deepEqual(await c.pass(), []);
    assert.deepEqual(spanOf(await c.pass()), [TODAY, OCT]);
  }));

test("S8: threads Convex won't take, being sent again, or whose file can't be read are said, with names", () =>
  using({}, async (c) => {
    c.recs.set(B, { ...meta(B), title: 'Refused one' });
    await c.say(A, 'today');
    await c.pass();
    c.be.notMine.add(B);
    c.threads[B]!.add(c.now(), user('mine'), turnEnd);
    const refusal = () => (db.prepare('SELECT tries FROM refusals WHERE id = ?').get(B) as { tries: number } | undefined)?.tries;
    const db = new DatabaseSync(path.join(c.home, 'archive-search', 'index.db'), { timeout: 10_000 });
    const ask = (tries: number) => until(async () => (await c.s.range(B, { fromSeq: 1 }), await c.s.uploadNow(), refusal() === tries), `refused ${tries}`);
    await ask(1);
    assert.equal((await status(c)).leftOut.refused.n, 0, "a new thread's first wait isn't said");
    c.advance(10 * MIN);
    await ask(2);
    assert.deepEqual((await status(c)).leftOut.refused, { n: 1, names: ['Refused one'] });
    assert.match(formatArchiveSearch(c.s.status()!), /won't take their text yet, asked again later: 1 thread: "Refused one"/);
    // Read to go up once (`sent` raised), though Convex took none of it: still said. One it holds all of isn't.
    db.prepare('UPDATE threads SET sent = settled WHERE id = ?').run(B);
    db.prepare('INSERT INTO refusals(id, seq, tries, at, until, fordrop) VALUES (?, 1, 2, 0, 0, 0)').run(A);
    assert.deepEqual((await status(c)).leftOut.refused, { n: 1, names: ['Refused one'] });
    db.prepare('UPDATE threads SET sent = -1 WHERE id = ?').run(B);
    db.prepare('DELETE FROM refusals WHERE id = ?').run(A);
    // A drop of A's text to come, then refused: said once, under one or the other.
    db.prepare('UPDATE threads SET redo = 1 WHERE id = ?').run(A);
    const two = async () => ((x) => [x.again.n, x.refused.n])((await status(c)).leftOut);
    assert.deepEqual(await two(), [1, 1]);
    db.prepare('INSERT INTO refusals(id, seq, tries, at, until, fordrop) VALUES (?, 1, 1, 0, 0, 1)').run(A);
    assert.deepEqual(await two(), [0, 2]);
    db.prepare('UPDATE threads SET redo = 99 WHERE id = ?').run(A);
    db.exec('DELETE FROM refusals');
    assert.deepEqual(await two(), [0, 0], 'nothing sent from there on');
    db.prepare('UPDATE threads SET redo = NULL WHERE id = ?').run(A);
    db.close();
    // Its file can't be read.
    const file = path.join(c.home, 'threads', B, 'events.ndjson');
    fs.renameSync(file, `${file}.was`);
    fs.mkdirSync(file);
    c.s.notify({ method: 'thread.event', params: { threadId: B, event: { seq: 9, type: 'turn.completed' } } });
    await until(async () => (await status(c)).leftOut.unread.n === 1, 'unread');
    assert.deepEqual(said(c).leftOut.unread.names, ['Refused one']);
  }));

test('S8: an older period that waits for the one going up is only waiting its turn', () => {
  const q = quiet();
  const [today, block] = [at(q, TODAY), at(q, BLOCK)];
  q.live.segments = [...q.live.segments.filter((x) => x.t1 !== null), { id: 'old', t0: Date.UTC(2026, 11, 16), t1: null, bytes: MIB }].sort((x, y) => x.t0 - y.t0);
  Object.assign(block, { covered: false, last: undefined });
  Object.assign(today, { covered: false, last: { at: NOW - MIN, fails: 1, dseq: 0, was: { at: 0, fails: 0, dseq: -1 } } });
  assert.equal(progressOf(q.periods, q, NOW, undefined, today).behind[0]!.why, undefined);
  assert.deepEqual(progressOf(q.periods, q, NOW).behind.map((b) => b.why), ['failed', 'failed']);
});

test("S8: threads left out are named, never one that's private: its number only", () =>
  using({}, async (c) => {
    c.recs.set(A, { ...meta(A), title: 'Open  one\nhere hunter2' });
    c.recs.set(B, { ...meta(B), title: 'Hidden one' });
    await c.say(A, 'today');
    await c.say(B, 'today too');
    const db = new DatabaseSync(path.join(c.home, 'archive-search', 'index.db'), { timeout: 10_000 });
    // Their numbers not given yet: in no segment, and only counted. One moved here, with nothing of its own but its move-in note, too.
    assert.equal((await status(c)).leftOut.noNum, 2);
    db.prepare('UPDATE threads SET moved_in = sent WHERE id = ?').run(A);
    assert.equal((await status(c)).leftOut.noNum, 2);
    db.prepare('UPDATE threads SET moved_in = -1 WHERE id = ?').run(A);
    // Private since the worker was asked: gone from the next answer, before any sweep.
    c.secret.add(B);
    c.stuck.add(B).add(A);
    const now = c.s.status()!;
    assert.deepEqual(said(c).leftOut.stuck, { n: 2, names: ['Open one here [masked]'] });
    assert.doesNotMatch(JSON.stringify(now) + formatArchiveSearch(now), /Hidden/);
    c.secret.delete(B);
    await c.pass();
    assert.equal((await status(c)).leftOut.noNum, 0, 'numbered by the build');
    // Stuck and held for having no record: said once.
    (c.s as unknown as { held: Set<string> }).held.add(A);
    assert.equal(said(c).leftOut.held.n, 0);
    (c.s as unknown as { held: Set<string> }).held.clear();
    c.stuck.clear();
    db.prepare('UPDATE threads SET again = 1 WHERE id = ?').run(A);
    db.prepare('INSERT INTO left_out(id, t0, t1, why) VALUES (?, 0, 1, 3)').run(A);
    const out = (await status(c)).leftOut;
    assert.deepEqual([out.again, out.part, out.held], [{ n: 1, names: ['Open one here [masked]'] }, { n: 1, names: ['Open one here [masked]'] }, { n: 1, names: ['Open one here [masked]'] }]);
    db.close();
    // The first three of many, and no more records read than that; one with no title.
    c.stuck.clear();
    for (let i = 0; i < 50; i++) {
      c.recs.set(`t${i}`, { ...meta(`t${i}`), title: i ? `T${i}` : ' ' });
      c.stuck.add(`t${i}`);
    }
    const get = c.recs.get.bind(c.recs);
    let reads = 0;
    c.recs.get = (id) => (reads++, get(id));
    assert.deepEqual(said(c).leftOut.stuck, { n: 50, names: ['(untitled)', 'T1', 'T2'] });
    assert.equal(reads, 6, 'three of these, and one each of the three above');
  }));

test("S8: a period not put for another reason than last time is said again; the same reason with other numbers isn't", () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('november'));
    await c.uploaded(A);
    let message = 'busy [Request ID: 1f2a] at 10';
    c.cs.hooks.put = () => ({ answer: { refused: 'front', message } });
    await c.pass(20 * MIN);
    assert.equal(reasons(c, NOV), 1);
    message = 'busy [Request ID: a93bc] at 2222';
    c.advance(HOUR);
    await c.pass();
    assert.equal(reasons(c, NOV), 1);
    message = 'its first part is damaged';
    c.advance(3 * HOUR);
    await c.pass();
    assert.equal(reasons(c, NOV), 2, c.said.join('\n'));
    assert.equal(reasons(c, 'damaged'), 1);
  }));

test('S8: the read-out is asked for each minute, with nothing else to do', () =>
  using({ tickMs: 20 }, async (c) => {
    await c.say(A, 'today');
    // The pass that puts it over, and one more that finds nothing due.
    await until(async () => (await c.live()).length === 1, 'put');
    await c.s.scheduleNow();
    await c.s.scheduleNow();
    const built = c.builds();
    const asked = () => c.kinds.filter((k) => k === 'indexState').length;
    const from = asked();
    await until(() => asked() > from + 5, 'asked');
    assert.equal(typeof said(c).progress!.built, 'number');
    assert.equal(c.builds(), built);
  }));

test("the last of a moving thread's text is read and sent before it goes, in the time there is; and none of one that's private or not here", () =>
  using({}, async (c) => {
    await c.say(A, 'before');
    // Read a line a go, so the index has only some of it for a while.
    c.threads[A]!.add(c.now(), ...Array.from({ length: 12 }, (_, i) => user(`part ${i} ${'of the last of it '.repeat(30)}`)));
    c.slowly(true);
    const told: unknown[] = [];
    const { log } = (c.s as unknown as { deps: { log: { info: (m: string, x?: object) => void } } }).deps;
    log.info = (m, x) => void (m.startsWith('what was left') && told.push((x as { sent: boolean }).sent));
    assert.equal(await c.s.sendThread(A, 30_000, 1e9), true);
    assert.equal(c.be.stored.get(A)!.throughSeq, c.threads[A]!.seq);
    c.slowly(false);
    // Convex not answering: given up when the time is up, and sent as ever once it does.
    c.threads[A]!.add(c.now(), user('one more'));
    const { addText } = c.be;
    let answer!: () => void;
    const held = new Promise<void>((r) => (answer = r));
    c.be.addText = async (a) => (await held, addText.call(c.be, a));
    const began = Date.now();
    assert.equal(await c.s.sendThread(A, 300, 1e9), false);
    assert.ok(Date.now() - began < 5000);
    assert.deepEqual(told, [true, false]);
    c.be.addText = addText;
    // Its move over meanwhile (cancelled): given up at once; and nothing done for one that's over already.
    const over = new AbortController();
    const { leaving } = (c.s as unknown as { uploader: { leaving: Map<string, unknown> } }).uploader;
    const before = leaving.get(A);
    const waiting = c.s.sendThread(A, 600_000, 1e9, over.signal);
    await until(() => leaving.get(A) !== before, 'waiting on Convex');
    over.abort();
    assert.equal(await waiting, false);
    const flushed = c.be.calls.length;
    assert.equal(await c.s.sendThread(A, 600_000, 1e9, over.signal), false);
    assert.deepEqual([c.be.calls.length, told.splice(2)], [flushed, [false, false]]);
    // Packed, and no move's wait on: an ordinary look leaves it.
    const { deps } = c.s as unknown as { deps: { packed?: () => boolean } };
    answer();
    await c.uploaded(A);
    c.threads[A]!.add(c.now(), user('and one after it was packed'));
    deps.packed = () => true;
    await c.s.range(A, { fromSeq: c.threads[A]!.seq });
    await c.s.uploadNow();
    await c.s.uploadNow();
    assert.ok(c.be.stored.get(A)!.throughSeq < c.threads[A]!.seq);
    delete deps.packed;
    await c.uploaded(A);
    // Its log can't be read to the end: not said to be all there, though what's known of it is.
    const { call } = c.inner.index;
    c.inner.index.call = async <R>(ask: unknown, ms: number) => ((ask as { kind: string }).kind === 'catchUp' ? ({ done: false, error: 'EIO' } as R) : call<R>(ask, ms));
    assert.equal(await c.s.sendThread(A, 30_000, 1e9), false);
    c.inner.index.call = call;
    const calls = c.be.calls.length;
    c.secret.add(B);
    for (const id of [B, 'none']) assert.equal(await c.s.sendThread(id, 30_000, 1e9), false);
    c.sw.on = false;
    assert.equal(await c.s.sendThread(A, 30_000, 1e9), false);
    assert.deepEqual([c.be.calls.length, told.length], [calls, 3]);
  }));
