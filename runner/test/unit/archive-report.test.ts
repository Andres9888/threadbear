// What a computer says of its part of the archive's index (archive-report.ts):
// what goes in it, and when it's sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cantDue, foundIn, reportDue, reportOf, without, type Reported } from '../../src/archive-report.ts';
import { REPORT_MOST as MOST } from '../../src/archive-limits.ts';
import type { Proof } from '../../src/archive-proof.ts';

const MIN = 60_000;
const NO = () => false;
const proof = (o: Partial<Proof> = {}): Proof => ({ at: 0, to: 1000, gaps: [], threads: [], lost: 0, withheld: 0, ...o });
const found = (o: Partial<Proof> = {}) => foundIn(proof(o), NO, NO);
const last = (o: Partial<Proof> = {}): Reported => ({ ...found(o), at: 0 });

test('a private thread is neither named nor counted; a held one says so, unless a tool of it still runs', () => {
  const threads = [
    { id: 'a', why: 'sending' as const, from: 5 },
    { id: 'secret', why: 'sending' as const, from: 1 },
    { id: 'h', why: 'unread' as const, from: 7 },
    { id: 'ht', why: 'tool' as const, from: 8 },
  ];
  const r = reportOf(foundIn(proof({ threads }), (id) => id === 'secret', (id) => id.startsWith('h')));
  assert.deepEqual(r, {
    to: 1000,
    gaps: [],
    threads: [
      { why: 'sending', n: 1, from: 5, some: [{ id: 'a', from: 5 }] },
      { why: 'held', n: 1, from: 7, some: [{ id: 'h', from: 7 }] },
      { why: 'tool', n: 1, from: 8, some: [{ id: 'ht', from: 8 }] },
    ],
  });
});

test("one whose record can't be read is counted, never named: it may be private", () => {
  const threads = [{ id: 'a', why: 'unread' as const, from: 5 }, { id: 'odd', why: 'sending' as const, from: 6 }, { id: 'odd2', why: 'tool' as const, from: 4 }];
  assert.deepEqual(reportOf(foundIn(proof({ threads }), (id) => (id.startsWith('odd') ? undefined : false), () => true)).threads, [
    { why: 'held', n: 1, from: 5, some: [{ id: 'a', from: 5 }] },
    { why: 'record', n: 2, from: 4, some: [] },
  ]);
});

test('times from before 1970 and ids Convex would refuse are never sent; events held only in part are', () => {
  const r = reportOf(found({ to: -5, gaps: [{ from: -10, to: 7 }], threads: [{ id: 'a', why: 'sending', from: -1000 }, { id: 'no/id', why: 'sending', from: 3 }], lost: 4 }));
  assert.deepEqual(r, { to: 0, gaps: [{ from: 0, to: 7 }], lost: 4, threads: [{ why: 'sending', n: 2, from: 0, some: [{ id: 'a', from: 0 }] }] });
});

test("that it can't say: at once when nothing it said stands, else as often as a report; and a report at once after it", () => {
  const cant: Reported = { cant: 'reading', at: 0 };
  assert.deepEqual([cantDue(undefined, 0, NO), cantDue(null, 0, NO), cantDue(last(), MIN, NO), cantDue(last(), 10 * MIN, NO), cantDue(cant, MIN, NO), cantDue(cant, 10 * MIN, NO), cantDue(cant, -1, NO)], [true, true, false, true, false, true, true]);
  assert.equal(reportDue(cant, found(), 1, NO), true);
});

test('the newest 20 threads by id, all of them counted from their first; past 20 gaps the oldest are one', () => {
  const threads = Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, why: i % 2 ? ('sending' as const) : ('left' as const), from: i }));
  const gaps = Array.from({ length: MOST + 3 }, (_, i) => ({ from: 10 * i, to: 10 * i + 5 }));
  const r = reportOf(found({ threads, gaps }));
  assert.deepEqual(r.threads.map((t) => [t.why, t.n, t.from]), [['left', 15, 0], ['sending', 15, 1]]);
  assert.deepEqual(r.threads.flatMap((t) => t.some.map((x) => x.from)).sort((a, b) => a - b), Array.from({ length: 20 }, (_, i) => i + 10));
  assert.equal(r.gaps.length, MOST);
  assert.deepEqual([r.gaps[0], r.gaps[1], r.gaps.at(-1)], [{ from: 0, to: 35 }, { from: 40, to: 45 }, gaps.at(-1)]);
  assert.deepEqual(reportOf(found({ gaps: gaps.slice(0, MOST) })).gaps, gaps.slice(0, MOST), 'twenty: as they are');
});

test('sent about every 10 minutes, and a minute on once what was said no longer holds', () => {
  const due = (was: Partial<Proof>, now: Partial<Proof>, at = MIN) => reportDue(last(was), found(now), at, NO);
  assert.equal(reportDue(undefined, found(), 0, NO), true, 'nothing said yet');
  assert.deepEqual([due({}, {}), due({}, {}, 9 * MIN), due({}, {}, 10 * MIN), due({}, {}, -MIN)], [false, false, true, true], 'the last: a clock set back');
  // Only better, or only more since: still true.
  assert.equal(due({}, { to: 2000 }), false);
  assert.equal(due({ gaps: [{ from: 1, to: 9 }], threads: [{ id: 'a', why: 'sending', from: 3 }] }, { to: 2000, gaps: [{ from: 2, to: 9 }], threads: [{ id: 'a', why: 'left', from: 4 }] }), false);
  assert.equal(due({}, { to: 2000, gaps: [{ from: 1000, to: 1500 }], threads: [{ id: 'a', why: 'sending', from: 1000 }] }), false, 'from what was said on');
  assert.equal(due({ gaps: [{ from: 900, to: 1000 }] }, { to: 2000, gaps: [{ from: 900, to: 1500 }] }), false);
  // Worse.
  const worse: [Partial<Proof>, Partial<Proof>][] = [
    [{}, { to: 999 }],
    [{}, { gaps: [{ from: 999, to: 1000 }] }],
    [{ gaps: [{ from: 5, to: 9 }] }, { gaps: [{ from: 4, to: 9 }] }],
    [{ gaps: [{ from: 5, to: 9 }] }, { gaps: [{ from: 5, to: 10 }] }],
    [{}, { threads: [{ id: 'a', why: 'sending', from: 999 }] }],
    [{ threads: [{ id: 'a', why: 'sending', from: 5 }] }, { threads: [{ id: 'a', why: 'sending', from: 4 }] }],
    [{ threads: [{ id: 'a', why: 'sending', from: 5 }] }, { threads: [{ id: 'b', why: 'sending', from: 5 }] }],
  ];
  for (const [was, now] of worse) assert.deepEqual([due(was, now, 30_000), due(was, now)], [false, true], JSON.stringify([was, now]));
  // One named in it that's private since, or may be: at once, whether there's a report or not.
  const named = last({ threads: [{ id: 'a', why: 'sending', from: 5 }] });
  for (const now of [true, undefined]) {
    const hidden = (id: string) => (id === 'a' ? now : false);
    assert.deepEqual([reportDue(named, found(), 1, hidden), cantDue(named, 1, hidden)], [true, true]);
    const left = without(named as ReturnType<typeof found>, hidden);
    assert.deepEqual(reportOf(left).threads, now ? [] : [{ why: 'record', n: 1, from: 5, some: [] }]);
    assert.equal(cantDue({ ...left, at: 0 }, 1, hidden), false, 'said');
  }
  assert.equal(cantDue(named, 1, NO), false);
});
