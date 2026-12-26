// The archive's index segments put by themselves: today, put in parts (S9), and
// what's taken out of it, at random too.
// How they run it: archive-schedule-rig.ts. In several files as they take minutes
// between them, and a file has 20 at most, however busy the machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { IndexState } from '../../src/archive-search.ts';
import { dayStart, periodOf, plan, type Period } from '../../src/archive-periods.ts';
import { progressOf } from '../../src/archive-progress.ts';
import type { LiveSegment } from '../../src/archive-put.ts';
import type { SaidRow } from '../../src/archive-said.ts';
import { MIN, HOUR, DAY, A, B, span, MIB, quiet, at, TODAY, AFTER, SIX, OPEN, user, turnEnd, Thread, openIndex, until, type Runner, using, spanOf, cutFirst, refusal, SMALL, fifty, cutOut, word, takeOut, gone, sized, clockAt, noAnswer, cutTo, heard, flushed, cutsNow, wholeNow, tryOf, status } from '../helpers/archive-schedule-rig.ts';

// ---- today in parts, end to end (S9)

// As each put is made, every word Convex had is still there.
const allThere = (c: Runner, had: string[]) => {
  const hook = c.cs.hooks.put!;
  c.cs.hooks.put = async (a, n) => {
    for (const w of had) assert.ok((await c.find(w)).length, `${w} as ${span(a.span)} goes`);
    return hook(a, n);
  };
};

test('S9: said all along over an hour, a block and midnight, a restart at each: each part is put once as it closes, all of it findable at every step, and the pieces go as they join', () =>
  using({ start: Date.UTC(2026, 11, 22, 4, 50) }, async (c) => {
    const had: string[] = [];
    let said: string[] = [];
    allThere(c, had);
    const talk = async (minutes: number, restarts: number[]) => {
      const from = c.puts.length;
      for (let m = 0; m < minutes; m += 5) {
        const w = `w${c.now()}x`;
        await c.say(m % 2 ? A : B, w);
        said.push(w);
        await c.pass(5 * MIN);
        const there = await Promise.all(said.map(async (x) => (await c.find(x)).length > 0));
        had.push(...said.filter((_, i) => there[i]));
        said = said.filter((_, i) => !there[i]);
        assert.ok(said.length <= 3, 'none waits more than 15 minutes');
        if (restarts.includes(m)) await c.restart();
      }
      return c.puts.slice(from).filter((p) => !p.exact.endsWith('..now')).map((p) => p.exact);
    };
    // To 07:20: 04:00, 05:00 and 06:00 over, and the six hours at 06:15.
    const closed = await talk(150, [25, 85]);
    assert.deepEqual(closed, ['2026-12-22T04:00..2026-12-22T05:00', '2026-12-22..2026-12-22T06:00', '2026-12-22T06:00..2026-12-22T07:00']);
    assert.deepEqual(await c.exactly(), ['2026-12-22..2026-12-22T06:00', '2026-12-22T06:00..2026-12-22T07:00', '2026-12-22T07:00..now']);
    // To midnight: the day as one, after what is newer.
    c.advance(Date.UTC(2026, 11, 22, 23, 50) - c.now());
    const over = await talk(40, [20]);
    assert.deepEqual(over.filter((x) => x === '2026-12-22..2026-12-23'), ['2026-12-22..2026-12-23']);
    assert.equal(over.at(-1), '2026-12-22..2026-12-23');
    assert.deepEqual(await c.exactly(), ['2026-12-22..2026-12-23', '2026-12-23..now']);
    await c.pass(10 * MIN);
    for (const w of [...had, ...said]) assert.equal((await c.find(w)).length, 1, w);
    assert.deepEqual(c.said, []);
  }));

test("S9: moving over from a day live as one segment, or waking after hours: the open hour first, then each part back to the first, which takes the day's old segment out; all at once, nothing unfindable, each built once", () =>
  using({}, async (c) => {
    // As a runner from before leaves it: all of today in one, open-ended, from midnight.
    await c.say(A, 'midnight');
    await c.pass();
    assert.deepEqual(await c.exactly(), [TODAY]);
    const had = ['midnight'];
    for (const h of [1, 2, 7, 8]) {
      c.advance(Date.UTC(2026, 11, 22, h, 30) - c.now());
      await c.say(A, `hour${h}`);
      had.push(`hour${h}`);
    }
    allThere(c, ['midnight']);
    const from = c.puts.length;
    await c.pass();
    assert.deepEqual(c.puts.slice(from).map((p) => [p.exact, p.replaced]), [['2026-12-22T08:00..now', 0], ['2026-12-22T07:00..2026-12-22T08:00', 0], ['2026-12-22..2026-12-22T06:00', 1]]);
    for (const w of had) assert.equal((await c.find(w)).length, 1, w);
    const built = c.builds();
    await c.pass(30 * MIN);
    assert.equal(c.builds(), built);
  }));

test("S9: today from an older runner, dirty as a whole: its hours to come are clean once the open one is put, those with no text are built once, and none is said to wait", () =>
  using({ start: Date.UTC(2026, 11, 22, 9, 30) }, async (c) => {
    await c.say(A, 'early', Date.UTC(2026, 11, 22, 6, 5));
    await c.say(A, 'today');
    await c.s.close();
    const db = new DatabaseSync(path.join(c.home, 'archive-search', 'index.db'), { timeout: 10_000 });
    db.exec("DELETE FROM dirt_hour; DELETE FROM seg_tries; DELETE FROM dirt; UPDATE meta SET value = '9' WHERE key = 'dseq'");
    db.prepare("INSERT INTO dirt(day, dseq, kind, since, at) VALUES (?, 9, 'grew', ?, ?)").run(Date.UTC(2026, 11, 22) / DAY, c.now() - 8 * HOUR, c.now());
    const dirty = () => (db.prepare('SELECT count(*) AS n FROM dirt_hour').get() as { n: number }).n;
    try {
      await c.restart();
      assert.equal(dirty(), 24);
      // Convex says what it holds, but takes nothing yet.
      c.cs.hooks.ticket = () => refusal('rateLimited');
      await c.pass();
      assert.deepEqual((await status(c)).progress!.behind.map(span), ['2026-12-22T06:00..2026-12-22T07:00']);
      c.cs.hooks.ticket = undefined;
      const from = c.builds();
      await c.pass(11 * MIN);
      assert.deepEqual(c.puts.map((p) => p.exact), ['2026-12-22T09:00..now', '2026-12-22T06:00..2026-12-22T07:00']);
      assert.equal(c.builds() - from, 5, 'the open hour, 08:00, 07:00, 06:00, and the six before');
      assert.equal(dirty(), 0);
      const built = c.builds();
      // Its hour over at 10:15, after the one begun; 11:00 has nothing to do.
      await c.pass(2 * HOUR);
      assert.equal(c.builds() - built, 2);
      assert.deepEqual((await status(c)).progress!.behind, []);
    } finally {
      db.close();
    }
  }));

test("S9: an hour whose only text is taken out in an outage: said to be behind until it goes, with nothing left to put; Convex taking it ends the wait of all the rest", () =>
  using({ start: Date.UTC(2026, 11, 22, 9, 30) }, async (c) => {
    await c.say(B, 'early', Date.UTC(2026, 11, 22, 7, 5));
    await c.say(A, 'today');
    await c.pass();
    assert.deepEqual(await c.find('early'), [TODAY]);
    c.advance(11 * MIN);
    c.cs.hooks.ticket = c.cs.hooks.put = noAnswer;
    await c.say(A, 'more');
    for (let i = 0; i < 100 && (tryOf(c, -1)?.fails ?? 0) < 4; i++) await c.pass(MIN, MIN);
    c.advance(5 * MIN);
    await cutOut(c, B);
    await c.pass();
    const down = await status(c);
    assert.ok(down.progress!.behind.map(span).includes('2026-12-22T07:00..2026-12-22T08:00'));
    assert.match(down.failing!, /fetch failed/);
    assert.equal(down.wait, 'failed');
    c.cs.hooks.ticket = c.cs.hooks.put = undefined;
    const took = await gone(c, 'early');
    assert.ok(took <= 6, `${took}`);
    // Nothing of it to upload, but Convex answered: the rest goes with it, and nothing's said to fail.
    assert.equal((await c.find('more')).length, 1);
    assert.equal(tryOf(c, -1), undefined);
    const { progress, failing, wait } = await status(c);
    assert.deepEqual([progress!.behind, failing, wait], [[], undefined, undefined]);
  }));

test('S9: today, when it was last uploaded: by whichever part has the newest of it, its hour over too', () =>
  using({}, async (c) => {
    await c.say(A, 'today');
    await c.pass();
    c.advance(70 * MIN);
    const from = c.now();
    await c.pass();
    assert.deepEqual(await c.exactly(), ['2026-12-22..2026-12-22T01:00']);
    const { built } = (await status(c)).progress!;
    assert.ok(typeof built === 'number' && built >= from, String(built));
    // An older part put again says nothing of the newest.
    await c.say(A, 'now');
    await c.pass();
    const newest = (await status(c)).progress!.built as number;
    c.advance(20 * MIN);
    await c.say(A, 'late', Date.UTC(2026, 11, 22, 0, 30));
    c.advance(16 * MIN);
    assert.deepEqual((await c.pass()).map((p) => p.exact), ['2026-12-22..2026-12-22T01:00']);
    assert.equal((await status(c)).progress!.built, newest);
  }));

test("S9: today, when it was last uploaded: known when the open hour's only text is taken out, or its hour ends with newer text not yet in Convex; kept for no more than what's live", () =>
  using({ start: clockAt(9, 20) }, async (c) => {
    await c.say(A, 'first', clockAt(8, 30));
    const seq = await word(c, B, 'now');
    await c.pass();
    const built = async () => {
      const { built } = (await status(c)).progress!;
      assert.ok(typeof built === 'number', String(built));
      return built;
    };
    const before = await built();
    c.advance(12 * MIN);
    await takeOut(c, B, seq);
    await gone(c, 'now');
    assert.deepEqual(await c.exactly(), ['2026-12-22T08:00..2026-12-22T09:00']);
    assert.ok((await built()) - before < MIN, 'when that hour was built');
    // Said at 10:12, still on this Mac only at 10:15.
    await c.say(A, 'last');
    await c.pass();
    c.advance(clockAt(10, 12) - c.now());
    c.threads[A]!.add(c.now(), user('later'));
    await c.s.range(A, { fromSeq: c.threads[A]!.seq });
    c.advance(4 * MIN);
    const from = c.now();
    await c.pass();
    assert.deepEqual((await c.exactly()).slice(1), ['2026-12-22T09:00..2026-12-22T10:00']);
    assert.ok((await built()) >= from);
    const db = new DatabaseSync(path.join(c.home, 'archive-search', 'index.db'), { readOnly: true });
    const kept = JSON.parse((db.prepare("SELECT value FROM meta WHERE key = 'builtAt'").get() as { value: string }).value) as object;
    db.close();
    assert.deepEqual(Object.keys(kept).sort(), (await c.cs.live()).segments.map((x) => x.id).sort());
  }));

test("S9: a part refused as the day moves over from one segment: said to be uploaded before if that one was built after it began, by when it was put if that isn't known", () => {
  const q = quiet(AFTER);
  const [six, open] = [at(q, SIX), at(q, OPEN)];
  const old: LiveSegment = { id: 'old', t0: dayStart(AFTER), t1: null, bytes: MIB };
  q.live.segments = [...q.live.segments.filter((x) => x.t0 < old.t0), old, { id: 'open', t0: open.t0, t1: null }];
  Object.assign(six, { covered: false, last: { at: AFTER, fails: 1, dseq: 0 } });
  const got = (built: Record<string, number>) => progressOf(q.periods, q, AFTER, built).behind.find((b) => b.t0 === six.t0)!.put;
  assert.equal(got({ old: six.t0 + MIN }), true);
  assert.equal(got({ old: six.t0 }), undefined);
  assert.equal(got({}), true);
  old.at = six.t0;
  assert.equal(got({}), undefined);
  assert.equal(got({ old: six.t0 + MIN }), true);
  // An end is where it ends, whenever it was built.
  Object.assign(old, { t1: six.t0 });
  assert.equal(got({ old: AFTER }), undefined);
});

test('S9: tb status, today not put yet but yesterday\'s open segment built since midnight: it has some of today, by when it was built', () => {
  const q = quiet(AFTER);
  const open = dayStart(AFTER);
  const old: LiveSegment = { id: 'old', t0: open - HOUR, t1: null, bytes: MIB };
  q.live.segments = [...q.live.segments.filter((x) => x.t0 < old.t0), old];
  const built = (at?: number) => progressOf(q.periods, q, AFTER, at === undefined ? {} : { old: at }).built;
  assert.equal(built(open + 5 * MIN), open + 5 * MIN);
  assert.equal(built(open), undefined);
  assert.equal(built(), undefined);
  old.at = open + MIN;
  assert.equal(built(), true);
  Object.assign(old, { t1: open });
  assert.equal(built(open + 5 * MIN), undefined);
});

test('S9: a build asked for, of a block too big with an hour too big in it: the hour before, which that one holds back, is said to wait on it by its name', () =>
  using({ start: Date.UTC(2026, 11, 22, 11), maxSegment: SMALL }, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 11, 22, 0, 10), user('first'));
    fifty(c, 'x', 22);
    await c.uploaded(A);
    await c.pass();
    fifty(c, 'y', 22);
    c.threads[A]!.add(Date.UTC(2026, 11, 22, 0, 20), user('second'));
    await c.uploaded(A);
    const r = await c.s.build({ upload: true });
    assert.ok('periods' in r, JSON.stringify(r));
    assert.deepEqual(r.gaveUp!.map((g) => [span(g), g.tooBig]), [['2026-12-22T01:00..2026-12-22T02:00', true], ['2026-12-22..2026-12-22T01:00', undefined]]);
    assert.match(r.gaveUp![1]!.why, /it waits on a newer period, 2026-12-22T01:00\.\.2026-12-22T02:00$/);
    for (const w of ['first', 'xword0']) assert.deepEqual(await c.find(w), [TODAY]);
  }));

test('S7: an hour too big for a segment, in a block that was put: each built once, the hour named, the block left as it was put until something is taken out of it', () =>
  using({ start: Date.UTC(2026, 11, 22, 11), maxSegment: SMALL }, async (c) => {
    fifty(c, 'x', 22);
    await c.uploaded(A);
    await c.pass();
    assert.deepEqual(await c.exactly(), ['2026-12-22..2026-12-22T06:00']);
    c.advance(HOUR);
    fifty(c, 'y', 22);
    await c.uploaded(A);
    const built = c.builds();
    assert.deepEqual(await c.pass(3 * HOUR), []);
    // It and its hours after the first two, those only to see there's nothing in them: the last first, as each needs those after it.
    assert.equal(c.builds() - built, 6);
    assert.equal(c.said.length, 1);
    assert.match(c.said[0]!, /an hour too big for one index segment.*2026-12-22T01:00\.\.2026-12-22T02:00/);
    // What was kept of the block's last put stands for its first hour's segment still.
    const { fails, needs, put: last } = tryOf(c, Date.UTC(2026, 11, 22))!;
    assert.ok(fails === 0 && needs! < SMALL && last! < c.now() - 3 * HOUR, JSON.stringify([fails, needs]));
    await c.say(A, 'more', Date.UTC(2026, 11, 22, 1, 55));
    await c.pass(3 * HOUR);
    assert.equal(c.builds() - built, 6);
    assert.deepEqual(await c.find('xword0'), [TODAY]);
    await cutFirst(c, 60);
    assert.deepEqual(spanOf(await c.pass(15 * MIN)), [TODAY]);
    for (const w of ['yword0', 'more']) assert.deepEqual(await c.find(w), [TODAY]);
    assert.deepEqual(await c.find('xword0'), []);
  }));
// The index has its thread's cuts as they are, whether or not its file can be read.
function tookOut(c: Runner, id: string): boolean {
  const d = new DatabaseSync(path.join(c.home, 'archive-search', 'index.db'), { timeout: 10_000 });
  const { cuts } = d.prepare('SELECT cuts FROM threads WHERE id = ?').get(id) as { cuts: string | null };
  d.close();
  const sorted = (x: { from: number }[]) => JSON.stringify(x.sort((a, b) => a.from - b.from));
  return sorted(JSON.parse(cuts || '[]')) === sorted(cutsNow(c, id));
}

test('S9: something taken out of a part of 20 MiB a minute after it was put: gone 15 minutes after that put, as from a whole day; the next within the hour waits for its pace', () =>
  using({ start: clockAt(12, 10) }, async (c) => {
    const first = await word(c, A, 'secretone', clockAt(7));
    const second = await word(c, A, 'secrettwo', clockAt(8));
    await c.say(A, 'stays', clockAt(9));
    c.advance(6 * MIN);
    await c.pass();
    assert.deepEqual(await c.exactly(), ['2026-12-22T06:00..2026-12-22T12:00']);
    sized(c, () => 20);
    c.advance(MIN);
    await takeOut(c, A, first);
    const took = await gone(c, 'secretone');
    assert.ok(took >= 13 && took <= 15, `${took}`);
    sized(c, () => 20);
    c.advance(MIN);
    await takeOut(c, A, second);
    const next = await gone(c, 'secrettwo');
    assert.ok(next >= 55 && next <= 60, `${next}`);
    assert.equal((await c.find('stays')).length, 1);
  }));
for (const how of ['no answer', 'no more uploads this hour', 'no answer, asleep over the end of six hours', 'no answer, the runner started again in it', 'no answer to anything, just after its first put'] as const)
  test(`S9: an outage begun as an hour ends (${how}), its text still in Convex as the open hour's: something taken out of it as Convex answers again is gone in 10 minutes`, () => {
    const asleep = how.endsWith('six hours');
    return using({ start: asleep ? clockAt(12, 25) : clockAt(4, 25) }, async (c) => {
      const seq = await word(c, A, 'secretone');
      await c.say(A, 'stays');
      if (how.includes('anything')) c.cs.hooks.upload = () => ((c.cs.hooks.live = noAnswer), undefined);
      await c.pass();
      assert.equal((await c.find('secretone')).length, 1);
      c.cs.hooks.ticket = how.startsWith('no more') ? () => refusal('rateLimited') : noAnswer;
      const wait = () => tryOf(c, -1)?.fails ?? 0;
      c.advance((asleep ? clockAt(19, 20) : clockAt(5, 15)) - c.now());
      for (let i = 0; i < 260 && wait() < 5; i++) await c.pass(MIN, MIN);
      assert.equal(wait(), 5);
      if (how.includes('started again')) await c.restart();
      c.cs.hooks.ticket = c.cs.hooks.live = undefined;
      await takeOut(c, A, seq);
      const took = await gone(c, 'secretone');
      assert.ok(took <= 11, `${took}`);
      assert.equal((await c.find('stays')).length, 1);
    });
  });

test('S9: something taken out in an outage of what no live segment ever had: the wait goes on as long as it would', () =>
  using({ start: clockAt(4, 25) }, async (c) => {
    const seq = await word(c, A, 'secretone');
    await c.say(A, 'stays');
    c.cs.hooks.ticket = noAnswer;
    const wait = () => tryOf(c, -1)?.fails ?? 0;
    for (let i = 0; i < 260 && wait() < 5; i++) await c.pass(MIN, MIN);
    c.cs.hooks.ticket = undefined;
    await takeOut(c, A, seq);
    assert.deepEqual(await c.pass(55 * MIN, 5 * MIN), []);
    await c.pass(10 * MIN, 5 * MIN);
    assert.equal((await c.find('stays')).length, 1);
  }));

test("S9: a drop in the newer hour, noted after the last look: the closed hour's too once the newer one is put, by when it was and which, never over a later one of its own; gone with the old segment", () => {
  const o = openIndex();
  const [H, next] = [
    { t0: clockAt(0), t1: clockAt(1) },
    { t0: clockAt(1), t1: null },
  ];
  o.clock.now = clockAt(1, 30);
  new Thread(o.threadsDir, A).add(clockAt(0, 30), user('one'));
  o.catchUp(A);
  const db = o.index.db;
  const hour = (h: number) => clockAt(h) / HOUR;
  const drop = (h: number, dseq: number, at: number) => db.prepare("INSERT OR REPLACE INTO dirt_hour(hour, dseq, kind, dropped, since, at, drop_at) VALUES (?, ?, 'drop', ?, ?, ?, ?)").run(hour(h), dseq, dseq, at, at, at);
  const day = () => (db.prepare('SELECT max(dropped) AS n FROM dirt WHERE day = ?').get(clockAt(0) / DAY) as { n: number | null }).n;
  const old = { id: 'old', ...next, t0: H.t0 };
  const live = [old, { id: 'new', ...next, buildSeq: 1 }];
  db.exec('DELETE FROM dirt_hour');
  drop(1, 7, clockAt(1, 20));
  o.index.buildDone([{ ...next, bytes: 1 }], 7, { buildSeq: 1, at: clockAt(1, 29) }, { live });
  assert.equal(o.state(span(next), live).dirt, undefined);
  assert.deepEqual(o.state(span(H), live).dirt, { since: clockAt(1, 20), at: clockAt(1, 20), drop: { since: clockAt(1, 20), seq: 7 } });
  // One of its own since, and an earlier one again.
  drop(0, 9, clockAt(1, 25));
  drop(1, 8, clockAt(1, 24));
  o.index.dropsReach(live);
  assert.deepEqual(o.state(span(H), live).dirt!.drop, { since: clockAt(1, 25), seq: 9 });
  // Only what the old one reaches into, and nothing once it's gone.
  o.index.buildDone([{ ...H, bytes: 1 }], 9, { buildSeq: 2, at: o.clock.now }, { live: [{ id: 'closed', ...H, buildSeq: 2 }, live[1]!] });
  o.index.dropsReach([{ ...H }, next]);
  assert.equal(o.state(span(H), live).dirt, undefined);
  assert.equal(o.state(span(next), live).dirt!.drop!.seq, 8);
  drop(1, 10, clockAt(1, 26));
  o.index.dropsReach(live);
  assert.equal(day(), 10, "an older runner's days have it too");
  o.index.close();
});

test("S9: a drop in an hour begun after an old open segment was built isn't its, but one of text it was built with, stamped ahead, is", () => {
  const o = openIndex();
  const [H, next] = [
    { t0: clockAt(0), t1: clockAt(1) },
    { t0: clockAt(1), t1: null },
  ];
  o.clock.now = clockAt(0, 50);
  const t = new Thread(o.threadsDir, A);
  t.add(clockAt(0, 30), user('one'));
  t.add(clockAt(2, 5), user('ahead'));
  o.catchUp(A);
  const db = o.index.db;
  // Taken out as its put went up: it's in what was put all the same.
  o.index.catchUp(A, [{ from: 2, to: 2 }]);
  const old = { id: 'old', t0: H.t0, t1: null, buildSeq: 1 };
  db.exec('DELETE FROM dirt_hour');
  o.index.buildDone([{ t0: H.t0, t1: null, bytes: 1 }], 1, { buildSeq: 1, at: clockAt(0, 50), last: clockAt(2, 5) }, { live: [old] });
  o.clock.now = clockAt(3, 30);
  const live = [old, { id: 'new', t0: next.t0, t1: null, buildSeq: 2 }];
  const drop = (h: number, dseq: number) => db.prepare("INSERT OR REPLACE INTO dirt_hour(hour, dseq, kind, dropped, since, at, drop_at) VALUES (?, ?, 'drop', ?, 1, 1, 1)").run(clockAt(h) / HOUR, dseq, dseq);
  const reached = () => (db.prepare('SELECT dropped FROM dirt_hour WHERE hour = ?').get(clockAt(0) / HOUR) as { dropped: number } | undefined)?.dropped;
  drop(3, 7);
  o.index.dropsReach(live);
  assert.equal(reached(), undefined);
  drop(2, 8);
  o.index.dropsReach(live);
  assert.equal(reached(), 8);
  // Another put keeps what was known of it, and forgets it with it.
  db.exec('DELETE FROM dirt_hour');
  o.index.buildDone([{ t0: clockAt(3), t1: null, bytes: 1 }], 9, { buildSeq: 3, at: clockAt(3, 30) }, { live: [old, { id: 'tail', t0: clockAt(3), t1: null, buildSeq: 3 }] });
  drop(2, 10);
  o.index.dropsReach(live);
  assert.equal(reached(), 10);
  // When it was built not known: all since may be its.
  db.exec("DELETE FROM dirt_hour; DELETE FROM meta WHERE key IN ('builtAt', 'heldTo')");
  drop(3, 11);
  o.index.dropsReach(live);
  assert.equal(reached(), 11);
  o.index.close();
});

test('S9: a put after a list cut short forgets nothing of the live segments that were not in it', () => {
  const o = openIndex();
  const [first, today] = [{ id: 'first', t0: Date.UTC(2026, 9, 1), t1: Date.UTC(2026, 10, 1) }, { id: 'today', t0: clockAt(0), t1: null }];
  o.index.buildDone([{ t0: today.t0, t1: null, bytes: 1 }], 1, { buildSeq: 1, at: clockAt(0, 50), last: clockAt(2, 5) }, { live: [first, { ...today, buildSeq: 1 }] });
  const kept = () => [o.index.builtAt(), JSON.parse((o.index.db.prepare("SELECT value FROM meta WHERE key = 'heldTo'").get() as { value: string }).value)];
  o.index.buildDone([{ t0: first.t0, t1: first.t1, bytes: 1 }], 2, { buildSeq: 2, at: clockAt(1) }, { live: [{ ...first, buildSeq: 2 }], more: true });
  assert.deepEqual(kept(), [{ first: clockAt(1), today: clockAt(0, 50) }, { today: clockAt(2, 5) }]);
  // All of them listed, and it isn't there: gone.
  o.index.buildDone([{ t0: first.t0, t1: first.t1, bytes: 1 }], 3, { buildSeq: 3, at: clockAt(2) }, { live: [{ ...first, buildSeq: 3 }] });
  assert.deepEqual(kept(), [{ first: clockAt(2) }, {}]);
  o.index.close();
});

test('S9: text stamped ahead that is taken out as its put goes up: what was put is known to have it', () =>
  using({ start: clockAt(0, 50) }, async (c) => {
    await c.say(B, 'stays');
    const seq = await word(c, A, 'secretone', clockAt(2, 30));
    c.cs.hooks.upload = async () => {
      c.cs.hooks.upload = undefined;
      await takeOut(c, A, seq);
      return undefined;
    };
    await c.pass();
    assert.deepEqual(await c.find('secretone'), [TODAY]);
    const db = new DatabaseSync(path.join(c.home, 'archive-search', 'index.db'), { timeout: 10_000 });
    const held = JSON.parse((db.prepare("SELECT value FROM meta WHERE key = 'heldTo'").get() as { value: string }).value) as Record<string, number>;
    db.close();
    assert.deepEqual(Object.values(held), [clockAt(2, 30)]);
    // The hour it starts in, over by now, isn't left waiting: gone in 15 minutes.
    c.advance(clockAt(1, 16) - c.now());
    const took = await gone(c, 'secretone');
    assert.ok(took <= 16, `${took}`);
  }));

for (const first of ['an hour', 'the whole day, from the version before', 'an hour, and once more after it,'] as const)
  test(`S9: ${first} refused time after time as its newer text goes up, the old open segment still live with some of that: what is taken out of it is gone in 15 minutes`, () =>
    using({ start: first.startsWith('an hour') ? clockAt(1, 2) : clockAt(0, 20) }, async (c) => {
      if (first.startsWith('an hour')) await c.say(A, 'stays', clockAt(0, 30));
      let seq = await word(c, A, 'secretone');
      let old = '';
      // The first part of the day, as it's closed, is refused.
      c.cs.hooks.ticket = (a) => (a.replaces.includes(old) ? refusal('tooMany') : undefined);
      if (first.startsWith('an hour')) {
        assert.deepEqual((await c.pass()).map((p) => p.exact), ['2026-12-22..now']);
      } else {
        // As that version leaves it: all to now in one, from midnight.
        await c.pass();
        c.advance(clockAt(1, 10) - c.now());
        await c.say(A, 'stays');
        seq = await word(c, A, 'secrettwo');
        c.cs.hooks.ticket = undefined;
        await c.pass();
        c.cs.hooks.ticket = (a) => (a.replaces.includes(old) ? refusal('tooMany') : undefined);
      }
      const w = first.startsWith('an hour') ? 'secretone' : 'secrettwo';
      assert.deepEqual(await c.exactly(), ['2026-12-22..now']);
      old = (await c.cs.live()).segments[0]!.id;
      const after = first.includes('once more');
      for (let i = 0; i < 40 && (tryOf(c, clockAt(0))?.fails ?? 0) < (after ? 3 : 4); i++) {
        if (i % 3 === 0) await c.say(B, `more${i}`);
        await c.pass(5 * MIN);
      }
      assert.equal(tryOf(c, clockAt(0))!.fails, after ? 3 : 4);
      assert.equal((await c.find(w)).length, 2, 'in the old one and its own');
      if (after) {
        // Its try comes before the newer hour's put, so what's taken out has to be known as its own by then.
        c.advance(tryOf(c, clockAt(0))!.at + 59 * MIN - c.now());
        await takeOut(c, A, seq);
        await c.pass(3 * MIN, MIN);
        assert.equal(tryOf(c, clockAt(0))!.fails, 1, 'counted from there');
      }
      c.cs.hooks.ticket = undefined;
      if (!after) await takeOut(c, A, seq);
      const took = await gone(c, w);
      assert.ok(took <= 16, `${took}`);
      assert.equal((await c.find('stays')).length, 1);
    }));

// A day at random, over ends of hours and of six, asleep, started again, with
// Convex not answering, taking no more uploads, or refusing all but the open
// hour, in parts up to 28 MiB, a thread's read stopped part way and its file
// not to be read for a while: each word taken out is gone as soon as the
// longest of the waits that may hold it (each run beside the others), by
// what is seen from outside, never by what the runner keeps of its tries. And
// one taken out while a period is being built is in nothing put from it.
//
// And every word once live and not taken out is still live after every step,
// but for what's after a cut in the same thread (it's sent again) and a
// thread whose folder can't be read (left out whole), till each is back; and
// at the end every one is. `more`: also messages held back as they're posted
// (some just before a snapshot), a folder that can't be read for a while,
// text stamped ahead, puts Convex took whose answer is lost, and nothing
// more heard from the runner just after its puts, so what it said last is
// held to those: a held thread's too, as its hour turns.
async function atRandom(seed: number, more = false): Promise<number[]> {
  let x = seed * 2654435761;
  const rnd = () => ((x = (Math.imul(x ^ (x >>> 15), 2246822519) + 0x9e3779b9) | 0), ((x ^ (x >>> 13)) >>> 0) / 2 ** 32);
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]!;
  const perHour = pick([1, 4.6, 20]);
  const out: number[] = [];
  const log: string[] = [];
  await using({ start: clockAt(0, 20) + Math.floor(rnd() * 13) * HOUR }, async (c) => {
    type Word = { id: string; w: string; seq: number; ts: number };
    const said: Word[] = [];
    const say = (t: Word) => `${t.w} (${t.id === A ? 'A' : 'B'} ${t.seq}, ${new Date(t.ts).toISOString().slice(11, 16)})`;
    // All said and not taken out, those live at the last look, and what each segment has.
    const words = new Map<string, Word>();
    const there = new Set<string>();
    // How many messages were held back: never in any segment.
    let backs = 0;
    const has = new Map<string, Map<string, boolean>>();
    const lookFor = async () => {
      const { segments } = await c.cs.live();
      for (const id of has.keys()) if (!segments.some((s) => s.id === id)) has.delete(id);
      const found = new Set<string>();
      for (const s of segments) {
        const known = has.get(s.id) ?? new Map<string, boolean>();
        has.set(s.id, known);
        const lacks = [...words.keys(), ...Array.from({ length: backs }, (_, k) => `held${k}back`)].filter((w) => !known.has(w));
        if (lacks.length) {
          const reader = await c.reader(s.id);
          for (const w of lacks) known.set(w, Boolean(await reader.lookup(w)));
        }
        for (const [w, yes] of known) if (yes) found.add(w);
      }
      assert.deepEqual([...found].filter((w) => w.startsWith('held')), [], `seed ${seed}: held back, and put\n${log.join('\n')}`);
      return found;
    };
    // Said, or gone from Convex with a cut (the stretch it's in, and all after
    // it in its thread): not to be found till it's sent (again), then from the
    // first put of its part after that, which must have it. So for each: what
    // Convex had of it when it went, then how many puts there were as it was sent.
    const again = new Map<string, object | undefined>();
    const due = new Map<string, number>();
    const checked = new Set<string>();
    const rowOf = (t: Word) => c.be.rows.find((r) => r.threadId === t.id && r.fromSeq <= t.seq && t.seq <= r.toSeq);
    const lost = (w: string) => (there.delete(w), due.delete(w), again.set(w, again.has(w) ? again.get(w) : rowOf(words.get(w)!)));
    const cutAt = (id: string, seq: number) => {
      // From the start of the stretch it's in.
      const from = Math.min(seq, ...c.be.rows.filter((r) => r.threadId === id && r.fromSeq <= seq && seq <= r.toSeq).map((r) => r.fromSeq));
      for (const [w, t] of words) if (t.id === id && t.seq >= from) lost(w);
    };
    const gone = (w: string) => (words.delete(w), there.delete(w), again.delete(w), due.delete(w));
    // One held, as the runner's tick tries it again.
    const tried = (id: string) => ((c.s as unknown as { mark: (id: string) => void }).mark(id), flushed(c));
    const sent = async (id: string) => {
      // Nothing said yet: nothing to upload.
      if (!c.threads[id]!.seq) return;
      await c.uploaded(id);
      const mine = [...again].filter(([w]) => words.get(w)?.id === id);
      const has = ([w, was]: (typeof mine)[number]) => ((row) => row && row !== was)(rowOf(words.get(w)!));
      await until(async () => mine.every(has) || (await c.s.uploadNow(), false), 'sent again');
      for (const [w] of mine) (again.delete(w), due.set(w, c.puts.length));
    };
    // Convex's revision for each stretch it holds, by where the stretch starts: a search trusts no segment built before it.
    const revs = new Map<string, number>();
    const add = c.be.addText.bind(c.be);
    c.be.addText = async (a) => {
      const r = await add(a);
      if ('rev' in r && 'ok' in r) revs.set(`${a.threadId} ${a.fromSeq}`, r.rev!);
      return r;
    };
    const findable = (segments: LiveSegment[], w: string, t: Word): boolean => {
      const row = c.be.rows.find((r) => r.threadId === t.id && r.fromSeq <= t.seq && t.seq <= r.toSeq);
      const rev = row && revs.get(`${t.id} ${row.fromSeq}`);
      return rev !== undefined && segments.some((s) => has.get(s.id)?.get(w) && (s.builtRev ?? -1) >= rev);
    };
    // What Convex's row says may be missing.
    const says = (row: SaidRow | undefined, t: Word): boolean =>
      !row || Boolean(row.cant) || t.ts >= row.to! || row.gaps!.some((g) => t.ts >= g.from && t.ts < g.to) || row.threads!.some((x) => x.some.some((y) => y.id === t.id && t.ts >= y.from)) || row.again?.many !== undefined || Boolean(row.again?.threads.some((x) => x.id === t.id)) || Boolean(row.again?.spans.some((g) => t.ts >= g.from && t.ts < g.to));
    // Whatever the row said could be found still can, or the row says otherwise by now, the runner having said nothing since.
    const claimed = new Set<string>();
    const stands = async () => {
      const { segments } = await c.cs.live();
      const row = c.cs.row();
      for (const w of claimed) {
        const t = words.get(w);
        if (!t || findable(segments, w, t)) continue;
        assert.ok(says(row, t), `seed ${seed}: ${say(t)} was to be found by the row, and isn't: ${JSON.stringify(row)}\n${log.join('\n')}`);
      }
    };
    // Every word said is found by the rules a search in Convex goes by, or covered by what the proof says may be missing.
    const proven = async (now = false) => {
      const s = c.s as unknown as { lookAtIndex: () => Promise<void>; indexState?: IndexState };
      await s.lookAtIndex();
      const proof = s.indexState?.proof;
      if (!proof) return;
      const { segments } = await c.cs.live();
      for (const [w, t] of words) {
        if (findable(segments, w, t)) continue;
        const covered: boolean = t.ts >= proof.to || proof.gaps.some((g) => t.ts >= g.from && t.ts < g.to) || proof.threads.some((x) => x.id === t.id && t.ts >= x.from);
        assert.ok(covered && !now, `seed ${seed}: ${say(t)} may be missing, and isn't said: ${JSON.stringify(proof)}\n${log.join('\n')}`);
        // Nor of what the other computers were last told, but in the minute after (reportDue), and till one started again has looked for private threads (ArchiveUploader.privateGone).
        if (!(c.s as unknown as { uploader: { privateGone: () => boolean } }).uploader.privateGone()) continue;
        const last = c.reports.at(-1)!;
        assert.ok(says(c.cs.row(), t) || (last.at < c.now() && c.now() - last.at < 55_000), `seed ${seed}: ${say(t)} may be missing, and the others aren't told: ${JSON.stringify(last)}\n${log.join('\n')}`);
      }
      claimed.clear();
      for (const [w, t] of words) if (findable(segments, w, t) && !says(c.cs.row(), t)) claimed.add(w);
      return proof;
    };
    // Until when A's or B's folder can't be read.
    let shut: { id: string; until: number } | undefined;
    const taken: { w: string; ts: number; at: number }[] = [];
    let down: { how: string; from: number; until: number } | undefined;
    // What Convex last wouldn't take, and since when it does again; when this Mac was last asleep.
    let last = { how: '', until: 0 };
    let woke = 0;
    // Puts sooner after the one before, of the same part, than its size allows: once an hour, for something taken out.
    const ahead: { t0: number; at: number }[] = [];
    const mib = (p: { t0: number; t1: number | null }, at: number) => Math.min(28, perHour * Math.max(0.1, ((p.t1 ?? at) - p.t0) / HOUR));
    let talk = 0.3;
    // A's file not to be read, part way through it, until then.
    let away = 0;
    c.cs.hooks.ticket = () => (down?.how === 'no answer' ? noAnswer() : down?.how === 'no more' ? refusal('rateLimited') : down?.how === 'refused' && (c.s as unknown as { going: Period }).going.t1 !== null ? refusal('tooMany') : undefined);
    const mark = (what: string) => log.push(`${new Date(c.now()).toISOString().slice(11, 16)} ${what}`);
    const { file } = c.threads[A]!;
    const mend = () => {
      if (!away) return;
      fs.rmdirSync(file);
      fs.renameSync(`${file}.was`, file);
      away = 0;
      mark('A read again');
    };
    // One taken out as a build has begun, or is about to end.
    let during: { t: Word; when: string; had: Set<string> } | undefined;
    // Nothing more goes wrong.
    let over = false;
    // How many tries in a row something was cut at.
    let inRow = 0;
    const hook = () => {
      const { index } = c.inner;
      const call = index.call;
      index.call = async (ask, ms) => {
        const { kind } = ask as { kind: string };
        const answer = kind === 'buildRun' && during?.when === 'built' ? await call<never>(ask, ms) : undefined;
        if (during && (kind === during.when || answer) && !taken.some((t) => t.w === during!.t.w)) {
          const { t } = during;
          during.had = new Set((await c.cs.live()).segments.map((s) => s.id));
          cutTo(c, t.id, t.seq, t.seq);
          heard(c, t.id);
          gone(t.w);
          cutAt(t.id, t.seq);
          taken.push({ w: t.w, ts: t.ts, at: c.now() });
          inRow++;
          mark(`out ${say(t)}, at ${during.when}`);
        }
        return answer ?? call(ask, ms);
      };
      if (!more) return;
      // One held back just before a snapshot, its thread not yet read that far.
      const s = c.s as unknown as { sweepForBuild: () => Promise<void> };
      const sweep = s.sweepForBuild.bind(c.s);
      s.sweepForBuild = async () => {
        await sweep();
        // A build is tried three times over: one at each would put it off as a failure does, a quarter of an hour.
        if (!over && rnd() < 0.15 && inRow < 2) (heldBack(), inRow++);
        else inRow = 0;
      };
      const real = c.known.now.folderRead.bind(c.known.now);
      c.known.now.folderRead = (cwd) => !(shut && cwd === `/tmp/${shut.id}`) && real(cwd);
    };
    const heldBack = () => {
      const id = away || shut?.id === A ? B : pick([A, B]);
      if (shut?.id === id) return;
      const t = c.threads[id]!;
      t.add(c.now(), user(`held${backs++}back`));
      cutTo(c, id, t.seq, t.seq);
      heard(c, id);
      mark(`held${backs - 1}back of ${id === A ? 'A' : 'B'} ${t.seq}`);
    };
    if (more) {
      for (const id of [A, B]) c.recs.set(id, { ...c.recs.get(id)!, cwd: `/tmp/${id}` });
      const put = c.cs.hooks.put!;
      c.cs.hooks.put = async (a, n) => {
        const r = await put(a, n);
        if (over || rnd() >= 0.05) return r;
        mark('its answer lost');
        return { lose: true };
      };
    }
    hook();
    let count = 0;
    for (let i = 0, end = c.now() + 6 * HOUR; c.now() < end || taken.length; i++) {
      // More likely when it's hardest: just after a put, or as Convex answers again.
      let likely = 0.03;
      let refused = Infinity;
      if (down && c.now() >= down.until) {
        mark('up');
        likely = 0.7;
        if (down.how === 'refused') refused = down.from;
        last = { how: down.how, until: c.now() };
        down = undefined;
      }
      if (shut && c.now() >= Math.min(shut.until, end)) {
        const { id } = shut;
        shut = undefined;
        mark(`${id === A ? 'A' : 'B'} can be read`);
        await tried(id);
        await sent(id);
        // What was put without it meanwhile is put with it.
        for (const [w, t] of words) if (t.id === id && !there.has(w)) due.set(w, c.puts.length);
      }
      if (away && c.now() >= Math.min(away, end)) {
        mend();
        await sent(A);
      }
      if (c.puts.at(-1) && c.now() - c.puts.at(-1)!.at < 4 * MIN) likely = 0.15;
      if (rnd() < 0.03) talk = pick([0, 0, 0.3]);
      if (c.now() < end) {
        if (rnd() < talk || i < 3) {
          const id = away || shut?.id === A ? B : shut ? A : pick([A, B]);
          const w = `w${i}x`;
          const ts = more && rnd() < 0.1 ? c.now() + Math.floor(rnd() * 3 * HOUR) : rnd() < 0.2 ? Math.max(dayStart(c.now()), c.now() - Math.floor(rnd() * 5 * HOUR)) : c.now();
          const t = { id, w, seq: await word(c, id, w, ts), ts };
          said.push(t);
          count++;
          words.set(w, t);
          due.set(w, c.puts.length);
        }
        if (said.length && rnd() < likely) {
          // After refusals, the first from just after an hour began: the segment of the hour before, still open, has it too.
          const t = said.find((x) => x.ts > refused && x.ts % HOUR < 15 * MIN) ?? pick(said);
          said.splice(said.indexOf(t), 1);
          if (t.id !== shut?.id && (await c.find(t.w)).length) {
            gone(t.w);
            cutAt(t.id, t.seq);
            if (away && t.id === A) {
              cutTo(c, A, t.seq, t.seq);
              // The worker may be at rest, or its folder's secrets read again first: seconds of real time, hours by this clock.
              await until(async () => (heard(c, A), await flushed(c), tookOut(c, A)), 'the cut in the index');
            } else {
              await takeOut(c, t.id, t.seq);
              await sent(t.id);
            }
            taken.push({ w: t.w, ts: t.ts, at: c.now() });
            mark(`out ${say(t)}`);
            // At times its first try is the one that fails.
            if (!down && rnd() < 0.3) {
              down = { how: pick(['no answer', 'no more']), from: c.now(), until: c.now() + (12 + rnd() * 15) * MIN };
              mark(down.how);
            }
          }
        } else if (said.length && rnd() < 0.1) {
          const t = pick(said);
          if (t.id !== shut?.id && (await c.find(t.w)).length) during = { t, when: pick(['buildStart', 'buildRun', 'built']), had: new Set() };
        }
        if (!down && rnd() < 0.03) {
          const how = pick(['no answer', 'no more', 'refused']);
          down = { how, from: c.now(), until: c.now() + (how === 'refused' ? 80 + rnd() * 100 : 10 + rnd() * 140) * MIN };
          if (how === 'refused') talk = 0.3;
          mark(how);
        }
        if (more && rnd() < 0.05) heldBack();
        if (more && !shut && !away && rnd() < 0.02) {
          shut = { id: pick([A, B]), until: c.now() + (5 + rnd() * 100) * MIN };
          mark(`${shut.id === A ? 'A' : 'B'} can't be read`);
        }
        if (!shut && !away && said.some((t) => t.id === A) && rnd() < 0.015) {
          // Something short first: a worker started again reads a thread's file from its start before it goes on.
          await c.say(A, 'before it');
          c.slowly(true);
          c.threads[A]!.add(c.now(), ...Array.from({ length: 1500 }, (_, k) => user(`${'long words here '.repeat(40)}n${k}`)));
          await c.inner.index.call({ kind: 'update', threads: [{ id: A, cuts: cutsNow(c, A) }] }, 10_000);
          await until(async () => !(await wholeNow(c, A)), 'part read');
          fs.renameSync(file, `${file}.was`);
          fs.mkdirSync(file);
          c.slowly(false);
          await until(async () => (await c.inner.index.call<{ failed: number }>({ kind: 'status' }, 60_000)).failed === 1, 'not to be read');
          away = c.now() + (20 + rnd() * 150) * MIN;
          mark('A part read, and no more of it');
        }
        if (rnd() < 0.01) {
          // At times an older runner had it between, which moves an hour's touch and not what its segment lacks (gap_hour), or cleared and touched it.
          await c.restart((db) => (i % 2 ? undefined : db.exec(i % 4 ? 'DELETE FROM gap_hour' : 'UPDATE gap_hour SET dseq = dseq - 1, lo = 9e15')));
          hook();
          mark('started again');
        }
      } else mend();
      const n = c.puts.length;
      // At times nothing more is heard of the runner after its puts, for a while: the row is only what Convex itself makes of it.
      if (more && i % 4) c.sw.reports = false;
      await c.pass();
      for (const [k, p] of c.puts.entries()) {
        if (k < n) continue;
        mark(`put ${p.exact.replaceAll('2026-12-22', '')}`);
        const was = c.puts.slice(0, k).findLast((q) => q.exact === p.exact && q.at < p.at);
        if (was && p.at - was.at < Math.min(HOUR, 3 * MIN * mib(p, was.at) + 2 * MIN)) ahead.push({ t0: p.t0, at: p.at });
      }
      if (during) {
        const { t, had } = during;
        if (taken.some((x) => x.w === t.w)) {
          assert.deepEqual((await c.holders(t.w)).filter((s) => !had.has(s.id)).map(span), [], `seed ${seed}: ${t.w} put after it was taken out\n${log.join('\n')}`);
          said.splice(said.indexOf(t), 1);
          if (!(away && t.id === A) && t.id !== shut?.id) await sent(t.id);
        }
        during = undefined;
      }
      const live = await lookFor();
      const mayLack = (w: string) => words.get(w)!.id === shut?.id;
      const putSince = (from: number, w: string) => c.puts.some((p, k) => k >= from && words.get(w)!.ts >= p.t0 && words.get(w)!.ts < (p.t1 ?? Infinity));
      for (const [w, from] of due) {
        if (mayLack(w) || !putSince(from, w)) continue;
        due.delete(w);
        there.add(w);
        checked.add(w);
      }
      for (const w of there) {
        // Put without its thread: one an older segment of another part still has is there only till that goes.
        if (mayLack(w) && (!live.has(w) || putSince(n, w))) there.delete(w);
        else if (!live.has(w)) assert.fail(`seed ${seed}: ${say(words.get(w)!)} not to be found\n${log.join('\n')}`);
      }
      await stands();
      c.sw.reports = true;
      await proven();
      // Said where it can't be read yet: this computer's search tells of that thread, and so does the proof.
      if (shut && i % 3 === 0) {
        const { id } = shut;
        const w = `shut${i}x`;
        c.threads[id]!.add(c.now(), user(w));
        heard(c, id);
        words.set(w, { id, w, seq: c.threads[id]!.seq, ts: c.now() });
        await proven();
      }
      // A tool still going, more said meanwhile, and its end: what it gives out goes in before what came after it.
      if (more && !shut && !away && c.now() < end && rnd() < 0.15) {
        const id = pick([A, B]);
        const w = `open${i}x`;
        const th = c.threads[id]!;
        const ts = Math.max(dayStart(c.now()), c.now() - Math.floor(rnd() * 5 * HOUR));
        const seen = async () => (await c.s.range(id, { fromSeq: th.seq }), await proven());
        th.add(ts, { type: 'tool.call', itemId: w, turnId: 't', name: 'Bash', input: { command: w } });
        words.set(w, { id, w, seq: th.seq, ts });
        await seen();
        if (rnd() < 0.7) {
          th.add(c.now(), { type: 'user.message', text: 'meanwhile', images: [] });
          await seen();
        }
        th.add(c.now(), { type: 'tool.result', itemId: w, turnId: 't', text: 'done', truncated: false, isError: false }, turnEnd);
        await seen();
        mark(`a tool in ${id === A ? 'A' : 'B'} ${words.get(w)!.seq}`);
        heard(c, id);
        await sent(id);
        due.set(w, c.puts.length);
      }
      // This computer's own search too, of the last few said and one other.
      for (const [w, t] of [...[...words].slice(-2), ...[...words].slice(i % (words.size || 1)).slice(0, 1)]) {
        const answer = await c.s.search('another', { query: w, mode: 'exact' });
        assert.ok(answer.startsWith('Events holding') || new RegExp(`indexed \\([^)]*${t.id.slice(0, 8)}`).test(answer), `seed ${seed}: ${say(t)} not found by search_threads, and not said\n${log.join('\n')}`);
      }
      sized(c, (p) => mib(p, c.now()));
      const layout = plan(c.now());
      for (const t of [...taken]) {
        const holds = await c.holders(t.w);
        if (!holds.length) {
          mark(`gone ${t.w}`);
          out.push((c.now() - t.at) / MIN);
          taken.splice(taken.indexOf(t), 1);
          continue;
        }
        // Only a put of the period one starts in takes it out: refused, unless that's the open hour.
        const parts = holds.map((s) => periodOf(layout, s.t0));
        const inOne = (ts: number) => parts.some((p) => ts >= p.t0 && ts < (p.t1 ?? Infinity));
        const closed = parts.some((p) => p.t1 !== null);
        const stops = (how: string) => how && (how !== 'refused' || closed);
        if (down && stops(down.how)) continue;
        const by = Math.max(
          // Quiet, 10 minutes at most, from when it was taken out or this Mac woke.
          Math.max(t.at, woke) + 10 * MIN,
          // 15 minutes after a put of its part.
          ...c.puts.filter((p) => inOne(p.t0)).map((p) => p.at + 15 * MIN),
          // The second out of a part within the hour waits for the hour.
          ...ahead.filter((p) => inOne(p.t0)).map((p) => p.at + HOUR),
          // After failures, as long again as they had gone on since it was taken out.
          stops(last.how) ? last.until + (last.how === 'refused' ? 15 * MIN + Math.max(0, last.until - t.at) : Math.min(HOUR, 10 * MIN + Math.max(0, last.until - t.at))) : 0,
        );
        assert.ok(c.now() <= by + 4 * MIN, `seed ${seed}, ${perHour} MiB an hour: ${t.w} still there\n${log.join('\n')}`);
      }
      const asleep = rnd() < 0.01;
      c.advance((asleep ? 10 + Math.floor(rnd() * 90) : 2) * MIN);
      if (asleep) (mark('awake'), (woke = c.now()));
    }
    // All over: whatever was said is there in the end, and nothing held back ever was.
    mend();
    shut = down = undefined;
    for (const id of [A, B]) {
      await tried(id);
      await sent(id);
    }
    await c.pass(8 * HOUR, 10 * MIN);
    const live = await lookFor();
    assert.deepEqual([...words.values()].filter((t) => !live.has(t.w)).map(say), [], `seed ${seed}: not to be found in the end\n${log.join('\n')}`);
    // Said, and had to be there from a put on: not passed for want of words.
    assert.ok(checked.size >= 3, `seed ${seed}: ${checked.size} of ${count} words looked for`);
    // Nothing's short of anything, and the proof says so, once what went wrong last was tried again.
    over = true;
    await c.pass(2 * HOUR, 10 * MIN);
    await lookFor();
    const proof = await proven(true);
    assert.deepEqual([proof?.threads, proof?.gaps, proof && proof.at - proof.to], [[], [], 0]);
  });
  return out;
}

// Those that found each of what the review did, before it was fixed; `SEEDS=1,2,3` for others.
for (const seed of process.env.SEEDS?.split(',').map(Number) ?? [17, 33, 45, 100])
  test(`S9: what is taken out of today, and what isn't, at random (${seed})`, async () => void (await atRandom(seed)));
for (const seed of process.env.MORE?.split(',').map(Number) ?? [1, 2, 3, 20])
  test(`S9: the same, with messages held back, folders not to be read, text stamped ahead and answers lost (${seed})`, async () => void (await atRandom(seed, true)));
