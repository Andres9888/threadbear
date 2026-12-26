// The archive's index segments built and put on their own (archive-schedule.ts
// and ArchiveSearch.scheduleNow; docs/archive-search-plan.md, stage 3, S7):
// what's due when, from what the index stores and Convex holds, and end to
// end under a clock the test moves: the runner's side, its real worker,
// the text backend's fake (archive-text-backend.ts) and Convex's own segment
// functions (segment-backend.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { dayStart, layout, plan, UNDATED_END, type Period } from '../../src/archive-periods.ts';
import { formatIndex, progressOf, type IndexStatus } from '../../src/archive-progress.ts';
import { nextDue, roomLeft, SHARED, waits, type Last, type PeriodState } from '../../src/archive-schedule.ts';
import type { Live, LiveSegment } from '../../src/archive-put.ts';
import { BACKFILL_SHARE, backfillFull, indexFree as freeOf } from '../../src/archive-limits.ts';
import { MIN, HOUR, DAY, A, B, span, spans, NOW, MIB, put, ANY, type Q, quiet, at, TODAY, BLOCK, NOV, OCT, AFTER, SIX, OPEN, user, Thread, openIndex, type Put, folded, once, type Runner, using, spanOf, cutFirst, indexFree, reasons, refusal, SMALL, fifty, cutOut, tryOf, inZone, status, said } from '../helpers/archive-schedule-rig.ts';

const due = (q: Q, now = NOW) => {
  const d = nextDue(q.periods, q, now);
  return d && span(d.period);
};

test('S7: nothing dirty and everything covered: nothing due, ever', () => {
  const q = quiet();
  for (let h = 0; h < 24 * 7; h++) assert.equal(due(q, NOW + h * HOUR), undefined);
});

test('S7: the open hour, dirty: every 10 minutes, 3 a MiB once it is over that, an hour at the most', () => {
  for (const [mib, minutes] of [[1, 10], [3, 10], [5, 15], [10, 30], [19, 57]] as const) {
    const q = quiet();
    Object.assign(at(q, TODAY), { dirt: { since: NOW, at: NOW }, last: put(NOW, mib) });
    assert.equal(due(q, NOW + minutes * MIN - 1), undefined, `${mib} MiB, just before`);
    assert.equal(due(q, NOW + minutes * MIN), TODAY, `${mib} MiB`);
  }
});

test('S7: a build that found nothing to put, just now: new text in today goes at once', () => {
  const q = quiet();
  at(q, TODAY).dirt = { since: NOW, at: NOW };
  at(q, TODAY).last = put(NOW - MIN);
  assert.equal(due(q), undefined);
  at(q, TODAY).last = put(NOW - MIN, 0);
  assert.equal(due(q), TODAY);
});

test('S7: a drop: two minutes quiet or ten since it, whichever is first, the oldest first, before today; no sooner than 15 minutes after its last put', () => {
  const q = quiet();
  const drop = (name: string, since: number, last: number) => Object.assign(at(q, name), { dirt: { since, at: last, drop: { since, seq: 9 } } });
  drop(NOV, NOW, NOW);
  assert.equal(due(q, NOW + 2 * MIN - 1), undefined);
  assert.equal(due(q, NOW + 2 * MIN), NOV);
  // Touched all the while: ten minutes after the first.
  drop(NOV, NOW, NOW + 10 * MIN - 1);
  assert.equal(due(q, NOW + 10 * MIN - 1), undefined);
  assert.equal(due(q, NOW + 10 * MIN), NOV);
  drop(OCT, NOW - MIN, NOW);
  Object.assign(at(q, TODAY), { dirt: { since: NOW, at: NOW } });
  assert.equal(due(q, NOW + 10 * MIN), OCT, 'the older drop');
  at(q, OCT).dirt = undefined;
  // Nothing in Convex reaches into it: nothing to hurry for (the first run is newest first).
  at(q, NOV).held = false;
  assert.equal(due(q, NOW + 10 * MIN), TODAY);
  at(q, NOV).held = true;
  at(q, NOV).last = put(NOW);
  assert.equal(due(q, NOW + 14 * MIN), TODAY);
  assert.equal(due(q, NOW + 15 * MIN), NOV);
  // In today too: its text sent again is waited for.
  at(q, NOV).dirt = undefined;
  drop(TODAY, NOW, NOW);
  assert.equal(due(q, NOW + 2 * MIN - 1), undefined);
  assert.equal(due(q, NOW + 2 * MIN), TODAY);
});

test("S7: more text in an older period: an hour after the last of it, six after the first however busy; one Convex has no segment of: 15 minutes and 2 hours, newest first, at once if nothing's touching it", () => {
  const q = quiet();
  at(q, NOV).dirt = { since: NOW, at: NOW };
  assert.equal(due(q, NOW + HOUR - 1), undefined);
  assert.equal(due(q, NOW + HOUR), NOV);
  at(q, NOV).dirt = { since: NOW, at: NOW + 6 * HOUR - 1 };
  assert.equal(due(q, NOW + 6 * HOUR - 1), undefined);
  assert.equal(due(q, NOW + 6 * HOUR), NOV);
  at(q, NOV).dirt = undefined;
  at(q, OCT).covered = false;
  assert.equal(due(q, NOW), OCT, 'nothing touching it');
  at(q, BLOCK).covered = false;
  assert.equal(due(q, NOW), BLOCK, 'the newest first');
  at(q, OCT).covered = true;
  at(q, BLOCK).dirt = { since: NOW, at: NOW };
  assert.equal(due(q, NOW + 15 * MIN - 1), undefined);
  assert.equal(due(q, NOW + 15 * MIN), BLOCK);
  at(q, BLOCK).dirt = { since: NOW, at: NOW + 2 * HOUR - 1 };
  assert.equal(due(q, NOW + 2 * HOUR - 1), undefined);
  assert.equal(due(q, NOW + 2 * HOUR), BLOCK);
});

test('S7: no try within 15 minutes of the last, doubling to 6 hours as it fails (10 minutes to an hour when it was none of its own); a drop since cuts it to the least; a clock set back holds nothing up', () => {
  const ends = (l: Last, bounds?: [number, number], drop?: number) => {
    for (let m = 0; ; m += 5) if (!waits(l, NOW + m * MIN, drop, bounds)) return m;
  };
  const l = (fails: number): Last => ({ at: NOW, fails, dseq: 7 });
  assert.deepEqual([0, 1, 2, 3, 5, 6, 40].map((n) => ends(l(n))), [15, 15, 30, 60, 240, 360, 360]);
  assert.deepEqual([1, 2, 3, 4, 40].map((n) => ends(l(n), SHARED)), [10, 20, 40, 60, 60]);
  assert.deepEqual([ends(l(5), undefined, 7), ends(l(5), undefined, 8)], [240, 15], 'a drop it knew of, and one since');
  assert.equal(waits(l(5), NOW - 1), false);
  const q = quiet();
  // The last put, or the dirt, ahead of a clock set back: long ago, not to come.
  Object.assign(at(q, NOV), { dirt: { since: NOW, at: NOW, drop: { since: NOW, seq: 8 } }, last: put(NOW + DAY) });
  assert.equal(due(q, NOW + 2 * MIN), NOV);
});

test("S7: room: what a period needs less what it replaces, against what is free, less of it before this week; one too big for a segment never; by its last build's size, unless something was dropped since", () => {
  const q = quiet();
  q.free = { recent: 5 * MIB, older: 2 * MIB };
  const sized = (name: string, mib: number) => Object.assign(at(q, name), { covered: false, last: { at: NOW - DAY, fails: 0, dseq: 7, needs: mib * MIB } });
  // Each has 1 MiB live.
  sized(NOV, 3);
  assert.equal(due(q), NOV);
  sized(NOV, 3.1);
  assert.equal(due(q), undefined);
  sized(BLOCK, 6);
  assert.equal(due(q), BLOCK, 'this week has more');
  sized(BLOCK, 6.1);
  assert.equal(due(q), undefined);
  // The very next answer: nothing is kept of the last.
  q.free = { recent: 5.2 * MIB, older: 2 * MIB };
  assert.equal(due(q), BLOCK);
  q.free = { recent: -9 * MIB, older: -9 * MIB };
  sized(BLOCK, 1);
  assert.equal(due(q), BLOCK, 'no more than it replaces: whatever is free');
  at(q, BLOCK).covered = true;
  // Never built, or not since a drop: tried if there is any room, or it replaces something.
  at(q, NOV).dirt = { since: 0, at: 0, drop: { since: 0, seq: 8 } };
  assert.equal(due(q), NOV);
  q.live.segments = q.live.segments.filter((s) => s.t0 !== at(q, NOV).t0);
  assert.equal(due(q), undefined);
  q.free = { recent: MIB, older: 1 };
  assert.equal(due(q), NOV);
  at(q, NOV).dirt!.drop!.seq = 7;
  assert.equal(due(q), undefined, 'a drop that build saw');
  // Too big, whatever is free.
  q.free = ANY;
  assert.equal(due(q), NOV);
  sized(NOV, 65);
  assert.equal(due(q), undefined);
  // A put and what it needs first, together.
  const old = { id: 'old', t0: Date.UTC(2026, 11, 16), t1: null, bytes: MIB };
  const r = quiet();
  r.live.segments = [...r.live.segments.filter((s) => s.t1 !== null), old].sort((x, y) => x.t0 - y.t0);
  Object.assign(at(r, BLOCK), { covered: false, last: { ...put(0), needs: 4 * MIB } });
  Object.assign(at(r, TODAY), { last: { ...put(0), needs: 3 * MIB } });
  r.free = { recent: 5 * MIB, older: 0 };
  assert.deepEqual(spans(nextDue(r.periods, r, NOW)!.order), [TODAY, BLOCK]);
  r.free = { recent: 5 * MIB - 1, older: 0 };
  assert.equal(due(r), undefined);
});

test('S7: what is free by the archive\'s usage: text and index together to 92% of the limit, 85% before this week; what is leaving Convex counts for nothing', () => {
  const u = (total: number, leaving = 0) => freeOf({ total, limit: 1000, leaving });
  assert.deepEqual(u(0), { recent: 920, older: 850 });
  assert.deepEqual(u(900), { recent: 20, older: -50 });
  assert.deepEqual(u(900, 60), { recent: 80, older: 10 });
  assert.deepEqual([freeOf(undefined), freeOf({ total: 5 })], [ANY, ANY]);
  assert.deepEqual(roomLeft({ t0: NOW, t1: null }, 30, [{ id: 'a', t0: NOW, t1: null, bytes: 50 }], { recent: 5, older: 1 }, NOW), { recent: 25, older: 21 });
});

test("S4-1: a runner on a key of its own is held to the same shares of what it may hold, so its text leaves room for its index; one with all of the limit isn't", () => {
  const u = (bytes: number, indexBytes = 0, allowance = 100) => ({ bytes, indexBytes, allowance, limit: 1000, total: 500, textTotal: 300 });
  assert.deepEqual(freeOf(u(45, 40)), { recent: 7, older: 0 });
  assert.deepEqual(freeOf(u(45, 40, 1000)), { recent: 420, older: 350 });
  // What's leaving Convex may be another computer's: room in the archive, not in what this one may hold.
  assert.deepEqual(freeOf({ ...u(45, 40), leaving: 30 }), { recent: 7, older: 0 });
  // Not allowed: Convex says no total then.
  assert.deepEqual(freeOf({ allowance: 0 }), { recent: 0, older: 0 });
  // Never more than the archive has left.
  assert.deepEqual(freeOf({ ...u(0), total: 900 }), { recent: 20, older: -50 });
  assert.deepEqual([u(44), u(45), u(400, 0, 1000), { ...u(0), textTotal: 450 }].map(backfillFull), [false, true, false, true]);
  assert.equal(backfillFull(undefined), false);
});

test("S4-1: a computer the main Mac hasn't allowed to upload builds nothing for Convex to refuse, and does once it has", () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 9, 5), user('october'));
    await c.uploaded(A);
    const { uploader } = c.s as unknown as { uploader: { status: () => object } };
    const status = uploader.status.bind(uploader);
    uploader.status = () => ({ ...status(), state: 'notAllowed' });
    await c.pass(30 * MIN);
    assert.deepEqual([c.builds(), c.cs.calls.filter((x) => x === 'indexUploadUrl').length], [0, 0]);
    uploader.status = status;
    await c.pass(30 * MIN);
    assert.ok(c.builds() > 0);
  }));

test("S4-1: allowed no more, before the upload has heard so: nothing is built for Convex to refuse, asked again every 10 minutes, and it goes on once allowed", () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('novsecret'), user('november'));
    await c.uploaded(A);
    await c.pass(30 * MIN);
    const built = c.builds();
    assert.ok(built > 0);
    const { usage } = c.cs;
    let asked = 0;
    c.cs.usage = async () => (asked++, { bytes: 0, files: 0, cap: 1, allowance: 0 });
    // Asked again by the schedule alone (limitSet has the upload ask too).
    (c.s as unknown as { look?: unknown }).look = undefined;
    // One that takes no more room than what it replaces wouldn't go either.
    await cutFirst(c);
    await c.uploaded(A);
    await c.pass(2 * HOUR);
    assert.equal(c.builds(), built);
    assert.ok(asked >= 10 && asked <= 14, String(asked));
    c.cs.usage = usage;
    await c.pass(30 * MIN);
    assert.ok(c.builds() > built);
  }));

test('S7: text and an index as big as it, whichever goes first: neither waits for the other, and text already at 65% from before leaves room for the newest weeks', () => {
  for (const had of [0, 650])
    for (const first of ['text', 'index']) {
      let [text, index] = [had, 0];
      const free = () => freeOf({ total: text + index, limit: 1000 });
      const backfill = () => text < BACKFILL_SHARE * 1000 && ++text;
      const older = () => index < text && free().older >= 1 && ++index;
      const both = first === 'text' ? [backfill, older] : [older, backfill];
      for (let i = 0; i < 2000; i++) both[i % 2]!();
      assert.deepEqual([text, index], had ? [650, 200] : [450, 425], first);
      // Then what's new: both, to 92%; then text alone.
      while (free().recent >= 1) text + index < 919 ? (text++, index++) : index++;
      assert.equal(text + index, 920);
    }
});

test('S7: a period needing a newer one put first brings only that one, and is passed over while that one waits', () => {
  const q = quiet();
  // Yesterday's today still live, reaching past the block's end; today's own segment live as well: nothing needed.
  q.live.segments.push({ id: 'old', t0: Date.UTC(2026, 11, 21), t1: null });
  q.live.segments.sort((x, y) => x.t0 - y.t0);
  at(q, BLOCK).covered = false;
  assert.deepEqual(spans(nextDue(q.periods, q, NOW)!.order), [BLOCK]);
  // None of today's: today before it.
  q.live.segments = q.live.segments.filter((s) => s.t0 !== Date.UTC(2026, 11, 22));
  assert.deepEqual(spans(nextDue(q.periods, q, NOW)!.order), [TODAY, BLOCK]);
  const failed = (dseq: number): Last => ({ at: NOW - 16 * MIN, fails: 4, dseq });
  at(q, TODAY).last = failed(0);
  assert.equal(due(q), undefined);
  // A drop in the older one ends the newer one's wait after a failure, not its lack of room.
  Object.assign(at(q, BLOCK), { dirt: { since: 0, at: 0, drop: { since: 0, seq: 5 } } });
  at(q, TODAY).last = { ...put(0), needs: 5 };
  q.free = { recent: 4, older: 4 };
  assert.equal(due(q), undefined);
  q.free = ANY;
  at(q, TODAY).last = failed(5);
  assert.equal(due(q), undefined, 'one it knew of');
  at(q, TODAY).last = failed(4);
  assert.deepEqual(spans(nextDue(q.periods, q, NOW)!.order), [TODAY, BLOCK]);
  // More text alone doesn't.
  at(q, BLOCK).dirt = { since: 0, at: 0 };
  assert.equal(due(q), undefined);
});

test('S7: how pressing one is goes before how lately it was tried; but one whose put got no answer goes after the others until one of them is put', () => {
  const q = quiet();
  for (const p of [NOV, OCT]) at(q, p).covered = false;
  // Tried since its last put, and its wait over: still the first.
  at(q, NOV).last = { at: NOW - HOUR, fails: 1, dseq: 0, put: NOW - DAY };
  assert.equal(due(q), NOV);
  Object.assign(at(q, TODAY), { dirt: { since: 0, at: 0, drop: { since: 0, seq: 5 } }, last: { ...put(NOW - DAY), at: NOW - HOUR, fails: 1 } });
  assert.equal(due(q), TODAY);
  Object.assign(at(q, TODAY).last!, { lost: NOW - HOUR });
  assert.equal(due(q), NOV);
  // That one got none either: the third, whatever each is.
  at(q, NOV).last!.lost = NOW - 30 * MIN;
  assert.equal(due(q), OCT);
  at(q, OCT).last!.lost = NOW - 20 * MIN;
  assert.equal(due(q), TODAY, 'each has had its turn');
  // One put since: Convex answers. One that had nothing to put says nothing of that.
  at(q, OCT).last = { ...put(NOW - 25 * MIN), needs: 0 };
  at(q, NOV).covered = true;
  at(q, BLOCK).covered = false;
  assert.equal(due(q), BLOCK);
  at(q, OCT).last = put(NOW - 25 * MIN);
  assert.equal(due(q), TODAY);
});

test("S7: Convex holding more live segments than it lists: only periods wholly within the list, so the ones left over there go and the list is whole again", () => {
  // A year and a half of a today a day, never replaced: 550 live, the oldest 512 listed.
  let all = Array.from({ length: 550 }, (_, i) => ({ id: `d${i}`, t0: dayStart(NOW) - (549 - i) * DAY, t1: null as number | null }));
  const list = (): Live => ({ segments: all.slice(0, 512), more: all.length > 512 });
  const periods = plan(NOW).map((p): PeriodState => ({ ...p, covered: false, held: true }));
  let n = 0;
  const partial = list().more;
  assert.ok(partial);
  for (let i = 0; i < 500; i++) {
    const live = list();
    const d = nextDue(periods, { live, free: ANY }, NOW);
    if (!d) break;
    for (const p of d.order) {
      if (live.more) assert.ok(p.t1 !== null && p.t1 <= live.segments.at(-1)!.t0, span(p));
      const gone = all.filter((s) => s.t0 >= p.t0 && (p.t1 === null || s.t0 < p.t1));
      assert.ok(gone.length <= 64, 'no more than a put may replace');
      all = [...all.filter((s) => !gone.includes(s)), { id: `n${n++}`, ...p }].sort((x, y) => x.t0 - y.t0);
      periods.find((x) => x.t0 === p.t0)!.covered = true;
    }
  }
  assert.deepEqual(spans(all), spans(plan(NOW)), 'exactly the layout');
});

// ---- periods cut smaller

test('S7: a month too big keeps its week blocks, a week its first four days and last three, those two and two, or two and one, today as it is for a day too big, undated text whole; what holds a big span is big; no gap or overlap; a clock set back changes nothing of today', () => {
  const now = Date.UTC(2027, 0, 3, 9);
  const dec = Date.UTC(2026, 11, 1);
  const day = { t0: Date.UTC(2026, 11, 8), t1: Date.UTC(2026, 11, 9) };
  const of = (at: number, ...big: { t0: number; t1: number }[]) => once(layout(at, big).flatMap((p) => (p.t0 >= dec ? [folded(p, at)] : [])));
  const month = { t0: dec, t1: Date.UTC(2027, 0, 1) };
  // Periods in December, each up to the next.
  const days = (...at: number[]) => at.slice(1).map((d, i) => span({ t0: Date.UTC(2026, 11, at[i]!), t1: Date.UTC(2026, 11, d) }));
  const six = (d: number) => [0, 6, 12, 18].map((h) => span({ t0: Date.UTC(2026, 11, d, h), t1: Date.UTC(2026, 11, d, h + 6) }));
  const blocks = ['2026-12-01..2026-12-08', '2026-12-08..2026-12-15', '2026-12-15..2026-12-22', '2026-12-22..2026-12-29', '2026-12-29..2027-01-01'];
  assert.deepEqual(of(now, month).slice(0, 5), blocks);
  // The blocks it had while it was open, so their segments stay.
  assert.deepEqual(of(Date.UTC(2026, 11, 31, 9)).slice(0, 4), blocks.slice(0, 4));
  assert.equal(layout(now, [{ t0: Date.UTC(2026, 1, 1), t1: Date.UTC(2026, 2, 1) }]).length, plan(now).length + 3, 'February has no fifth');
  // A day: its week cut down to it and it into blocks of six hours, the month's others whole.
  assert.deepEqual(of(now, day), [blocks[0], ...six(8), ...days(9, 10, 12, 15), ...blocks.slice(2), '2027-01-01..2027-01-03', '2027-01-03..now']);
  const week = (from: number, to: number) => ({ t0: Date.UTC(2026, 11, from), t1: Date.UTC(2026, 11, to) });
  assert.deepEqual(of(now, week(8, 15)), [blocks[0], ...days(8, 12, 15), ...blocks.slice(2), '2027-01-01..2027-01-03', '2027-01-03..now']);
  assert.deepEqual(of(now, week(12, 15)).slice(1, 5), days(8, 12, 14, 15).concat(blocks[2]!));
  assert.deepEqual(of(now, week(29, 32)).slice(4, 6), ['2026-12-29..2026-12-31', '2026-12-31..2027-01-01']);
  // The open week, big from its second, fourth or fifth day on: what's closed of it stays as it is laid out,
  // and its last days go together only once they're over.
  const open = (big: number, to: number) => of(Date.UTC(2026, 11, to, 9), week(8, big)).slice(1, to < 15 ? -1 : 1 + 7).filter((x) => x < '2026-12-15');
  assert.deepEqual([9, 10, 11, 12, 13, 14, 15].map((to) => open(13, to)), [days(8, 9), days(8, 10), days(8, 11), days(8, 12), days(8, 12, 13), days(8, 12, 13, 14), days(8, 12, 15)]);
  assert.deepEqual([10, 11, 12, 13].map((to) => open(10, to)), [days(8, 9, 10), days(8, 9, 10, 11), days(8, 9, 10, 12), days(8, 9, 10, 12, 13)]);
  assert.deepEqual([12, 13, 14, 15].map((to) => open(12, to)), [days(8, 10, 12), days(8, 10, 12, 13), days(8, 10, 12, 13, 14), days(8, 10, 12, 15)]);
  const today = { t0: Date.UTC(2027, 0, 3), t1: Date.UTC(2027, 0, 4) };
  const all = layout(now, [day, today, { t0: 0, t1: Date.UTC(2024, 0, 1) }]);
  assert.deepEqual(all, layout(now, [day]), 'undated text is never cut, nor today for all of it being too big');
  assert.equal(all[0]!.t0, 0);
  for (let i = 1; i < all.length; i++) assert.equal(all[i]!.t0, all[i - 1]!.t1);
  // The clock set back before a big day.
  assert.deepEqual(layout(Date.UTC(2026, 11, 7, 9), [day, today]), plan(Date.UTC(2026, 11, 7, 9)));
  assert.deepEqual(layout(now), plan(now));
});

test('S9: one Convex holds all of in smaller segments: last of all, 15 minutes after any but today was tried, newest first; with new text or a drop, as any older period is', () => {
  const q = quiet();
  for (const p of [NOV, OCT]) Object.assign(at(q, p), { covered: false, inParts: true });
  assert.equal(due(q), NOV);
  const today = at(q, TODAY);
  Object.assign(today, { dirt: { since: NOW, at: NOW } });
  assert.equal(due(q), TODAY);
  Object.assign(today, { dirt: undefined, last: put(NOW) });
  assert.equal(due(q), NOV, "today's own puts don't hold it up");
  const tried = (at: number) => nextDue(q.periods, q, at, NOW)?.period;
  assert.equal(tried(NOW + 15 * MIN - 1), undefined);
  assert.equal(span(tried(NOW + 15 * MIN)!), NOV);
  assert.equal(nextDue(q.periods, q, NOW)!.join, true);
  at(q, NOV).dirt = { since: NOW, at: NOW };
  assert.equal(due(q, NOW + 15 * MIN), OCT, 'new text: when the last of it is an hour old');
  assert.equal(due(q, NOW + HOUR), NOV);
  Object.assign(at(q, BLOCK), { covered: false });
  assert.equal(due(q, NOW + HOUR), BLOCK, 'what Convex lacks before either');
  at(q, BLOCK).covered = true;
  at(q, NOV).dirt = { since: NOW, at: NOW, drop: { since: NOW, seq: 3 } };
  assert.equal(due(q, NOW + 2 * MIN), NOV);
  // Said as behind only for what its segments lack.
  at(q, NOV).dirt = undefined;
  assert.deepEqual(progressOf(q.periods, q, NOW).behind, []);
  at(q, NOV).dirt = { since: NOW, at: NOW };
  assert.deepEqual(progressOf(q.periods, q, NOW).behind.map(span), [NOV]);
  assert.equal(nextDue(q.periods, q, NOW + HOUR)!.join, undefined);
});

test('S9: a put that got no answer, of today or a drop: no join goes before it; one that can\'t go, for its wait, no room, or being past what Convex lists, holds no join off; among joins, one that got none goes last', () => {
  const q = quiet();
  for (const p of [NOV, OCT]) Object.assign(at(q, p), { covered: false, inParts: true });
  const lost = (name: string, more: object) => Object.assign(at(q, name), { last: { ...put(NOW - HOUR), lost: NOW - 10 * MIN }, ...more });
  lost(TODAY, { dirt: { since: NOW - MIN, at: NOW - MIN } });
  assert.equal(due(q), TODAY);
  // It can't go now.
  Object.assign(at(q, TODAY).last!, { at: NOW - MIN, fails: 1 });
  assert.equal(due(q), NOV);
  Object.assign(at(q, TODAY).last!, { at: NOW - HOUR, fails: 0, needs: 9 * MIB });
  assert.equal(due(q), TODAY);
  q.free = { recent: MIB, older: 0 };
  assert.equal(due(q), NOV);
  at(q, TODAY).last!.needs = 65 * MIB;
  q.free = ANY;
  assert.equal(due(q), NOV);
  // The 513th went in, with no answer: only joining the older ones makes the list whole.
  at(q, TODAY).last!.needs = MIB;
  q.live = { segments: q.live.segments.slice(0, -1), more: true };
  assert.equal(due(q), NOV);
  q.live = quiet().live;
  at(q, TODAY).dirt = undefined;
  lost(BLOCK, { dirt: { since: NOW - HOUR, at: NOW - HOUR, drop: { since: NOW - HOUR, seq: 3 } } });
  assert.equal(due(q), BLOCK);
  at(q, BLOCK).dirt = undefined;
  assert.equal(due(q), NOV);
  at(q, NOV).last = { ...put(0), lost: NOW - MIN };
  assert.equal(due(q), OCT);
});

test('S9: when one before today was last tried: any of them, one no longer laid out too; not today, nor a time ahead of the clock', () => {
  const o = openIndex();
  const d = (n: number) => Date.UTC(2026, 11, n);
  assert.equal(o.index.lastTried(), 0);
  o.index.setLast({ t0: d(22), t1: null }, put(NOW - MIN));
  o.index.setLast(undefined, { at: NOW - MIN, fails: 1, dseq: 0 });
  assert.equal(o.index.lastTried(), 0);
  o.index.setLast({ t0: d(9), t1: d(13) }, { at: NOW - 5 * MIN, fails: 0, dseq: 0, needs: 65 * MIB });
  o.index.setLast({ t0: d(2), t1: d(3) }, put(NOW - 9 * MIN));
  o.index.setLast({ t0: d(4), t1: d(5) }, put(NOW + HOUR));
  assert.equal(o.index.lastTried(), NOW - 5 * MIN);
});

// ---- today in parts (S9)

test('S9: today by the clock 15 minutes ago: its closed six hours, the closed hours of the open six, and the open hour; no gap or overlap at any minute, and each part once laid out stays till it joins the next size up', () => {
  const at = (h: number, m: number) => spans(plan(Date.UTC(2026, 11, 22, h, m))).slice(39);
  assert.deepEqual(at(0, 14), ['2026-12-15..2026-12-21', '2026-12-21..2026-12-21T06:00', '2026-12-21T06:00..2026-12-21T12:00', '2026-12-21T12:00..2026-12-21T18:00', ...[18, 19, 20, 21, 22].map((h) => `2026-12-21T${h}:00..2026-12-21T${h + 1}:00`), '2026-12-21T23:00..now'].slice(1));
  assert.deepEqual(at(0, 15), [TODAY]);
  assert.deepEqual(at(1, 14), [TODAY]);
  assert.deepEqual(at(1, 15), ['2026-12-22..2026-12-22T01:00', '2026-12-22T01:00..now']);
  assert.deepEqual(at(6, 14).length, 6);
  assert.deepEqual(at(6, 15), ['2026-12-22..2026-12-22T06:00', '2026-12-22T06:00..now']);
  assert.deepEqual(at(13, 30), ['2026-12-22..2026-12-22T06:00', '2026-12-22T06:00..2026-12-22T12:00', '2026-12-22T12:00..2026-12-22T13:00', '2026-12-22T13:00..now']);
  let was = plan(Date.UTC(2026, 11, 27));
  for (let t = Date.UTC(2026, 11, 27); t < Date.UTC(2027, 0, 3); t += 5 * MIN) {
    const now = plan(t);
    for (let i = 1; i < now.length; i++) assert.equal(now[i]!.t0, now[i - 1]!.t1);
    assert.ok(now.at(-1)!.t1 === null && t - 15 * MIN - now.at(-1)!.t0 < HOUR);
    // Each of before is whole in one of now.
    for (const p of was) assert.ok(p.t1 === null || now.some((q) => q.t0 <= p.t0 && (q.t1 === null || q.t1 >= p.t1!)), `${span(p)} at ${new Date(t).toISOString()}`);
    was = now;
  }
});

test('S9: a day too big is its six hours each, one of those too big its hours, whatever holds it later; an hour stays whole, and the open one is never noted as too big', () => {
  const d = (n: number, h = 0) => Date.UTC(2026, 11, n, h);
  const of = (now: number, ...big: Period[]) => spans(layout(now, big as { t0: number; t1: number }[]).filter((p) => p.t0 >= d(22) && p.t0 < d(23)));
  const six = ['2026-12-22..2026-12-22T06:00', '2026-12-22T06:00..2026-12-22T12:00', '2026-12-22T12:00..2026-12-22T18:00', '2026-12-22T18:00..2026-12-23'];
  const hours = [6, 7, 8, 9, 10, 11].map((h) => span({ t0: d(22, h), t1: d(22, h + 1) }));
  const later = Date.UTC(2027, 1, 5);
  assert.deepEqual(of(later, { t0: d(22), t1: d(23) }), six);
  for (const big of [{ t0: d(22, 6), t1: d(22, 12) }, { t0: d(22, 7), t1: d(22, 8) }]) {
    assert.deepEqual(of(later, big), [six[0], ...hours, ...six.slice(2)]);
    assert.deepEqual(of(d(22, 13) + 20 * MIN, big), [six[0], ...hours, '2026-12-22T12:00..2026-12-22T13:00', '2026-12-22T13:00..now']);
  }
  const o = openIndex();
  o.clock.now = d(22, 13) + 20 * MIN;
  assert.equal(o.index.noteBig({ t0: d(22, 13), t1: null }), false);
  assert.equal(o.index.db.prepare('SELECT count(*) AS n FROM seg_big').get()!.n, 0);
  assert.equal(o.index.noteBig({ t0: d(22, 6), t1: d(22, 12) }), true);
  assert.equal(o.index.noteBig({ t0: d(22, 7), t1: d(22, 8) }), false);
  o.index.close();
});
const HOUR12 = '2026-12-22T12:00..2026-12-22T13:00';

test('S9: a closed part of today: 15 minutes after the last of its new text, 30 after the first, 3 a MiB since its own last put, an hour at the most; no wait for the first upload of one; the open hour before it, whatever its size', () => {
  const now = AFTER;
  const first = (p: Partial<PeriodState>, name = HOUR12, busy = false) => {
    const q = quiet(now);
    Object.assign(at(q, name), p);
    for (let m = 0; m <= 90; m++) {
      if (busy) at(q, name).dirt = { since: now, at: now + m * MIN };
      if (due(q, now + m * MIN) === name) return m;
    }
    return undefined;
  };
  const dirt = { since: now, at: now };
  assert.equal(first({ dirt }), 15);
  assert.equal(first({ dirt }, HOUR12, true), 30, 'touched all the while');
  assert.equal(first({ dirt, last: put(now, 8) }), 24);
  assert.equal(first({ dirt, last: put(now, 8) }, SIX), 24);
  assert.equal(first({ dirt, last: put(now, 60) }), 60);
  assert.equal(first({ dirt, covered: false, last: undefined }), 0, 'not in Convex yet: at once');
  // As it was put with others, or while it was open.
  assert.equal(first({ dirt, covered: false, last: put(now, 60) }), 0);
  // A drop: quiet for two minutes, and its time, or 15 minutes if that's less.
  assert.equal(first({ dirt: { ...dirt, drop: { since: now, seq: 5 } } }), 2);
  assert.equal(first({ dirt: { ...dirt, drop: { since: now, seq: 5 } }, last: put(now, 8) }), 15);
  // One part's put holds no other up.
  const q = quiet(now);
  Object.assign(at(q, SIX), { last: put(now, 60) });
  Object.assign(at(q, HOUR12), { dirt: { since: now - HOUR, at: now - HOUR } });
  assert.equal(due(q, now), HOUR12);
  Object.assign(at(q, OPEN), { dirt, last: put(now - 11 * MIN, 1) });
  assert.equal(due(q, now), OPEN);
  Object.assign(at(q, OPEN), { covered: false, last: undefined, dirt: undefined });
  at(q, HOUR12).covered = false;
  assert.equal(due(q, now), OPEN, 'newest first');
});

test('S9: no wait after a try that was put; one after a failure, one that never ended, or one too big or with no room, whatever was put before it', () => {
  const last = (x: Partial<Last>): Last => ({ at: NOW, fails: 0, dseq: 0, ...x });
  assert.equal(waits(last({ needs: 1, put: NOW }), NOW), false);
  assert.equal(waits(last({ needs: 0, put: NOW }), NOW), false);
  assert.equal(waits(last({ fails: 1, put: NOW - HOUR }), NOW), true);
  assert.equal(waits(last({ needs: 65 * MIB, put: NOW - HOUR }), NOW + 15 * MIN - 1), true);
  assert.equal(waits(last({ needs: 65 * MIB, put: NOW - HOUR }), NOW + 15 * MIN), false);
  assert.equal(waits(last({}), NOW), true);
});

test("S9: a drop in a part of today goes ahead of its pace once an hour, the first 15 minutes after its last put; its own hours only", () => {
  const q = quiet(AFTER);
  const drop = (name: string, last: Last) => Object.assign(at(q, name), { dirt: { since: AFTER, at: AFTER, drop: { since: AFTER, seq: 9 } }, last });
  // 28 MiB: an hour.
  for (const name of [SIX, HOUR12, OPEN]) {
    drop(name, put(AFTER, 28));
    assert.equal(due(q, AFTER + 15 * MIN - 1), undefined, name);
    assert.deepEqual(nextDue(q.periods, q, AFTER + 15 * MIN)!.early, true, name);
    drop(name, { ...put(AFTER, 28), early: AFTER - 15 * MIN });
    assert.equal(due(q, AFTER + 44 * MIN), undefined, name);
    assert.equal(due(q, AFTER + 45 * MIN), name);
    // In its own time, however lately one went before it.
    drop(name, { ...put(AFTER, 28), early: AFTER + 40 * MIN });
    assert.equal(due(q, AFTER + 59 * MIN), undefined, name);
    const { early, period } = nextDue(q.periods, q, AFTER + 60 * MIN)!;
    assert.deepEqual([early, span(period)], [undefined, name]);
    // Nothing live reaches into it: only text, at its pace.
    drop(name, put(AFTER, 28));
    at(q, name).held = false;
    assert.equal(due(q, AFTER + 45 * MIN), undefined, name);
    Object.assign(at(q, name), { held: true, dirt: undefined });
  }
});

test('S9: something taken out of a part, or an older period, each minute for hours: put again no sooner than its pace each time, but once an hour', () => {
  for (const [name, mib, pace] of [[HOUR12, 1, 15], [HOUR12, 12, 36], [SIX, 40, 60], [BLOCK, 60, 15], [NOV, 60, 15]] as const) {
    const q = quiet(AFTER);
    const p = at(q, name);
    const puts: number[] = [];
    const ahead: number[] = [];
    for (let m = 0; m < 600; m++) {
      const now = AFTER + m * MIN;
      const since = p.dirt?.since ?? now;
      p.dirt = { since, at: now, drop: { since, seq: m } };
      const d = nextDue(q.periods, q, now);
      if (!d || span(d.period) !== name) continue;
      puts.push(m);
      if (d.early) ahead.push(m);
      const { early } = d.early ? { early: now } : (p.last ?? {});
      p.dirt = undefined;
      p.last = { ...put(now, mib), dseq: m, ...(early === undefined ? {} : { early }) };
    }
    const what = `${name} of ${mib} MiB: ${puts.join()}, ahead ${ahead.join()}`;
    assert.ok(puts.length >= 9 && puts.slice(1).every((m, i) => m - puts[i]! === pace || (ahead.includes(m) && m - puts[i]! >= 15)), what);
    assert.ok(ahead.slice(1).every((m, i) => m - ahead[i]! >= 60), what);
    assert.equal(ahead.length > 0, pace > 15, what);
  }
});

test('S9: no room for a closed hour while the open one still goes: said of that hour alone; a try going now is known by both its ends', () => {
  const q = quiet(AFTER);
  const [hour, open] = [at(q, HOUR12), at(q, OPEN)];
  // The hour was the open one: its segment is still live, and now two are wanted for it.
  q.live.segments = q.live.segments.filter((s) => s.t0 < hour.t0);
  q.live.segments.push({ id: 'old', t0: hour.t0, t1: null, bytes: 4 * MIB });
  Object.assign(hour, { covered: false, dirt: { since: AFTER, at: AFTER, drop: { since: AFTER, seq: 9 } }, last: { at: AFTER - MIN, fails: 0, dseq: 9, needs: 4 * MIB } });
  Object.assign(open, { covered: false, dirt: { since: AFTER, at: AFTER }, last: { at: 0, fails: 0, dseq: 9, needs: 2 * MIB } });
  q.free = { recent: MIB, older: 0 };
  const got = (going?: Period) => progressOf(q.periods, q, AFTER, undefined, going).behind.map((b) => [span(b), b.why, b.on && span(b.on)]);
  assert.equal(due(q, AFTER), undefined);
  assert.deepEqual(got(), [[OPEN, 'room', undefined], [HOUR12, 'room', OPEN]]);
  q.free = { recent: 2 * MIB, older: 0 };
  assert.equal(due(q, AFTER), OPEN);
  // Begun, so a failure till it ends; going, it isn't, but only as itself, not as another starting there.
  q.free = ANY;
  Object.assign(hour, { last: { at: AFTER, fails: 1, dseq: 9, was: { at: 0, fails: 0, dseq: -1 } } });
  open.covered = true;
  open.dirt = undefined;
  q.live.segments.push({ id: 'new', t0: open.t0, t1: null, bytes: MIB });
  assert.deepEqual(got(), [[HOUR12, 'failed', undefined]]);
  assert.deepEqual(got({ t0: hour.t0, t1: null }), [[HOUR12, 'failed', undefined]]);
  assert.deepEqual(got({ t0: hour.t0, t1: hour.t1 }), [[HOUR12, undefined, undefined]]);
  // By the clock here.
  const none = { n: 0, names: [] };
  const s: IndexStatus = { progress: progressOf(q.periods, q, AFTER), leftOut: { held: none, part: none, again: none, noNum: 0, refused: none, unread: none, stuck: none }, sent: { since: AFTER, puts: 0, bytes: 0 } };
  inZone('Asia/Shanghai', () => assert.match(formatIndex(s, AFTER), /failed, will try again: 20:00 to 21:00 \(uploaded before\)/));
});

test('S9: when the open hour next goes: its pace, or the end of its hour if that is sooner', () => {
  const q = quiet(AFTER);
  const next = (last: Last) => {
    Object.assign(at(q, OPEN), { dirt: { since: AFTER, at: AFTER }, last });
    return (progressOf(q.periods, q, AFTER).next! - AFTER) / MIN;
  };
  assert.deepEqual([next(put(AFTER)), next(put(AFTER, 10)), next(put(AFTER, 60))], [10, 30, 55]);
});

test('S9: an index from before hours: when a too-big span was found is not known, and is kept from then on', () => {
  let o = openIndex();
  o.index.db.exec('DROP TABLE seg_big; CREATE TABLE seg_big(t0 INTEGER NOT NULL, t1 INTEGER NOT NULL, PRIMARY KEY(t0, t1))');
  o.index.db.prepare('INSERT INTO seg_big VALUES (?, ?)').run(Date.UTC(2026, 11, 8), Date.UTC(2026, 11, 15));
  o = o.again();
  assert.equal(o.index.lastTried(), 0);
  assert.ok(spans(o.index.periods()).includes('2026-12-08..2026-12-12'));
  o.index.noteBig({ t0: Date.UTC(2026, 11, 8), t1: Date.UTC(2026, 11, 12) });
  assert.equal(o.index.lastTried(), NOW);
  // Today's own say nothing of when an older one was tried.
  o.clock.now = AFTER;
  o.index.noteBig({ t0: Date.UTC(2026, 11, 22, 6), t1: Date.UTC(2026, 11, 22, 12) });
  o.index.setLast({ t0: Date.UTC(2026, 11, 22, 12), t1: Date.UTC(2026, 11, 22, 13) }, put(AFTER));
  assert.equal(o.index.lastTried(), NOW);
  o.index.close();
});

test("S7: dirt's kind: more text is grew; a cut, a mark lowered, a stretch sent again, a thread gone are drops; a drop is never made grew by a later touch, only by a build that began after it being put", () => {
  const o = openIndex();
  const t = new Thread(o.threadsDir, A);
  const day = Date.UTC(2026, 11, 22);
  t.add(day + HOUR, user('one'), user('two'), user('three'), user('four'), user('five'), user('six'));
  o.catchUp(A);
  const confirm = (through: number, rev: number, stretch?: { from: number; to: number }) => o.index.confirm([{ id: A, through, rev, holes: [] }], stretch ? { stretch: { id: A, ...stretch } } : {});
  const drop = () => Boolean(o.state(TODAY).dirt?.drop);
  confirm(2, 1);
  assert.deepEqual([Boolean(o.state(TODAY).dirt), drop()], [true, false]);
  confirm(4, 2, { from: 3, to: 4 });
  assert.equal(drop(), false, 'only more of it');
  const done = () => o.index.buildDone([{ ...o.state(TODAY), bytes: 1 }], o.index.lastTouch());
  // The same stretch again (a drop's answer lost): a segment may hold it as it was.
  confirm(4, 3, { from: 3, to: 4 });
  assert.equal(drop(), true);
  confirm(4, 4, { from: 5, to: 5 });
  assert.equal(drop(), true);
  done();
  assert.equal(o.state(TODAY).dirt, undefined);
  confirm(2, 5);
  assert.equal(drop(), true, 'less of it held');
  const seen = o.index.lastTouch();
  const dropAt = o.state(TODAY).dirt!.drop!.since;
  // More text since: still a drop, its first time kept.
  o.clock.now += 5 * MIN;
  confirm(3, 6, { from: 3, to: 3 });
  assert.deepEqual([drop(), o.state(TODAY).dirt!.drop!.since, o.state(TODAY).dirt!.at], [true, dropAt, o.clock.now]);
  // A build from before that touch, put: what's left is only more text, waited for from the put on.
  o.clock.now += 5 * MIN;
  o.index.buildDone([{ ...o.state(TODAY), bytes: 1 }], seen);
  assert.deepEqual([o.state(TODAY).dirt!.since, drop()], [o.clock.now, false]);
  // Another drop after it is a new one, from now.
  o.clock.now += 5 * MIN;
  confirm(2, 7);
  assert.equal(o.state(TODAY).dirt!.drop!.since, o.clock.now);
  done();
  // Some of it held before and some new, in one answer: a drop.
  confirm(4, 8, { from: 2, to: 4 });
  assert.equal(drop(), true);
  done();
  o.index.noteSent(A, 4);
  // Its first number: only that. Another in its place: segments have the old one.
  o.index.confirm([{ id: A, through: 4, rev: 8, holes: [], num: 1 }]);
  assert.deepEqual([Boolean(o.state(TODAY).dirt), drop()], [true, false]);
  done();
  o.index.confirm([{ id: A, through: 4, rev: 8, holes: [], num: 2 }]);
  assert.equal(drop(), true);
  done();
  // A cut, and the thread gone.
  o.catchUp(A, [{ from: 1, to: 1 }]);
  assert.equal(drop(), true);
  done();
  o.index.drop(A);
  assert.equal(drop(), true);
  // Convex holding nothing of one it did.
  const u = new Thread(o.threadsDir, B);
  u.add(day + HOUR, user('other'));
  o.catchUp(B);
  o.index.confirm([{ id: B, through: 1, rev: 9, holes: [] }]);
  done();
  o.index.confirm([], { complete: true });
  assert.equal(drop(), true);
});

test('S7: a dirt row from before S7 has no kind: it counts as a drop, from long ago, and stays one as more text touches it', () => {
  let o = openIndex();
  const day = Math.floor(NOW / DAY);
  o.index.db.prepare('INSERT INTO dirt(day, dseq) VALUES (?, 5)').run(day);
  o.index.db.exec("UPDATE meta SET value = '5' WHERE key = 'dseq'");
  o = o.again();
  assert.deepEqual(o.state(TODAY).dirt, { since: 0, at: 0, drop: { since: 0, seq: 5 } });
  const t = new Thread(o.threadsDir, A);
  t.add(NOW, user('one'));
  o.catchUp(A);
  o.index.confirm([{ id: A, through: 1, rev: 1, holes: [] }]);
  assert.deepEqual(o.state(TODAY).dirt, { since: 0, at: NOW, drop: { since: 0, seq: 5 } });
});

// The dirt as a runner from before S9 kept it: its own statements.
function dirtByHour() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE dirt(day INTEGER PRIMARY KEY, dseq INTEGER NOT NULL, kind TEXT, dropped INTEGER, since INTEGER, at INTEGER, drop_at INTEGER)');
  return { db, ...onDays(db, HOUR) };
}
// `unit`: of an hour, the same by the hour.
function onDays(db: DatabaseSync, unit = DAY) {
  const range = (p: Period) => [p.t0 === 0 ? -1 : Math.floor(p.t0 / unit), p.t1 === null ? Number.MAX_SAFE_INTEGER : p.t1 === UNDATED_END ? 0 : Math.floor(p.t1 / unit)];
  return {
    touch(touched: { ts: number; how: 'num' | 'grew' | 'drop' }[], dseq: number, now: number) {
      const days = new Map<number, 'num' | 'grew' | 'drop'>();
      const more = ['num', 'grew', 'drop'];
      for (const { ts, how } of touched) {
        const day = ts < UNDATED_END ? -1 : Math.floor(ts / unit);
        if (more.indexOf(how) > more.indexOf(days.get(day) ?? '')) days.set(day, how);
      }
      // A number alone, new to an hour: as long ago as its day's last touch.
      const long = (h: number) => (h < 0 || unit === DAY ? undefined : (db.prepare('SELECT max(coalesce(at, 0)) AS at FROM dirt WHERE day BETWEEN ? AND ?').get(h - (h % 24), h - (h % 24) + 23) as { at: number | null }).at) ?? now;
      const rows = [...days].map(([day, how]) => ({ day, how, at: how === 'num' ? long(day) : now }));
      for (const { day, how, at } of rows) {
        const drop = how === 'drop';
        db.prepare(
          `INSERT INTO dirt(day, dseq, kind, dropped, since, at, drop_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(day) DO UPDATE SET
            drop_at = CASE WHEN excluded.kind = 'drop' AND kind = 'grew' THEN excluded.drop_at ELSE drop_at END,
            dropped = CASE WHEN excluded.kind = 'drop' THEN excluded.dropped WHEN kind IS NULL THEN coalesce(dropped, dseq) ELSE dropped END,
            kind = CASE WHEN excluded.kind = 'grew' AND kind = 'grew' THEN 'grew' ELSE 'drop' END,
            dseq = excluded.dseq, at = CASE WHEN ? THEN coalesce(at, 0) ELSE excluded.at END`,
        ).run(day, dseq, drop ? 'drop' : 'grew', drop ? dseq : null, now, at, drop ? now : null, how === 'num' ? 1 : 0);
      }
    },
    done(p: Period, dseq: number) {
      const [from, to] = range(p) as [number, number];
      db.prepare('DELETE FROM dirt WHERE day >= ? AND day < ? AND dseq <= ?').run(from, to, dseq);
      db.prepare("UPDATE dirt SET kind = 'grew', dropped = NULL, drop_at = NULL WHERE day >= ? AND day < ? AND kind = 'drop' AND dropped <= ?").run(from, to, dseq);
    },
    // As periodStates has it. `put`: when the period was last put.
    dirt(p: Period, put = 0): PeriodState['dirt'] {
      const d = db
        .prepare(
          "SELECT max(dseq) AS dseq, min(coalesce(since, 0)) AS since, max(coalesce(at, 0)) AS at, min(CASE WHEN kind IS NOT 'grew' THEN coalesce(drop_at, 0) END) AS dropAt, max(CASE WHEN kind IS NOT 'grew' THEN coalesce(dropped, dseq) END) AS dropped FROM dirt WHERE day >= ? AND day < ?",
        )
        .get(...range(p)) as { dseq: number | null; since: number; at: number; dropAt: number | null; dropped: number | null };
      return d.dseq === null ? undefined : { since: Math.max(d.since, put), at: d.at, ...(d.dropped !== null ? { drop: { since: Math.max(d.dropAt ?? 0, put), seq: d.dropped } } : {}) };
    },
  };
}
type Private = { touchTs: (ts: number, how: string) => void; flushTouch: () => void };

test("S9: dirt by the hour, over weeks of touches, builds, midnights, restarts and older runners in between: just what the old statements keep, by the hour; but text a put left still counts from that put once its period is another, and a day an older runner touched is all as dirty as it was, or more", () => {
  let later = 0;
  let more = 0;
  for (let seed = 1; seed <= 6; seed++) {
    let x = seed * 7919;
    const r = (n: number) => (x = (Math.imul(x, 1_664_525) + 1_013_904_223) >>> 0) % n;
    let o = openIndex();
    const old = dirtByHour();
    let live: LiveSegment[] = [];
    let builds = 0;
    // When each hour was last put, and as part of what.
    const puts = new Map<number, { as: string; at: number }>();
    // The days an older runner touched, till they're clean.
    const loose = new Set<number>();
    const hoursIn = (db: DatabaseSync, table: string, col: string, from: number, to: number) => (db.prepare(`SELECT ${col} AS h FROM ${table} WHERE ${col} >= ? AND ${col} < ?`).all(from, to) as { h: number }[]).map((x) => x.h);
    const from = (p: Period) => (p.t0 === 0 ? -1 : p.t0 / HOUR);
    const to = (p: Period) => (p.t1 === UNDATED_END ? 0 : p.t1 === null ? Number.MAX_SAFE_INTEGER : p.t1 / HOUR);
    const dayOf = (hour: number) => (hour < 0 ? -1 : Math.floor(hour / 24));
    const some = () => {
      const how = (['num', 'grew', 'grew', 'grew', 'drop'] as const)[r(5)]!;
      const ts = [o.clock.now, o.clock.now, o.clock.now - r(3 * DAY), o.clock.now - r(80 * DAY), Date.UTC(2020, 1, 1), o.clock.now + r(2 * DAY)][r(6)]!;
      return { ts, how };
    };
    const touch = () => {
      const all = Array.from({ length: 1 + r(4) }, some);
      const inner = o.index as unknown as Private;
      for (const t of all) inner.touchTs(t.ts, t.how);
      inner.flushTouch();
      old.touch(all, o.index.lastTouch(), o.clock.now);
    };
    const isPut = (p: Period, seen: number) => {
      old.done(p, seen);
      for (const h of hoursIn(old.db, 'dirt', 'day', from(p), to(p))) puts.set(h, { as: span(p), at: o.clock.now });
      live = [...live.filter((q) => q.t0 < p.t0 || (p.t1 !== null && q.t0 >= p.t1)), { id: `s${builds++}`, ...p, bytes: MIB }].sort((a, b) => a.t0 - b.t0);
    };
    // The older one has the index for a while: its own statements, on its own table, today one period.
    const away = () => {
      const db = new DatabaseSync(o.dbFile);
      const its = onDays(db);
      let dseq = Number((db.prepare("SELECT value FROM meta WHERE key = 'dseq'").get() as { value: string }).value);
      for (let i = r(6); i >= 0; i--) {
        o.clock.now += (1 + r(200)) * MIN;
        const all = Array.from({ length: 1 + r(4) }, some);
        const seen = dseq;
        if (r(3)) {
          its.touch(all, ++dseq, o.clock.now);
          old.touch(all, dseq, o.clock.now);
          for (const { ts } of all) loose.add(ts < UNDATED_END ? -1 : Math.floor(ts / DAY));
        }
        if (r(2)) continue;
        const today = dayStart(o.clock.now);
        const p = [...plan(o.clock.now).filter((q) => q.t0 < today), { t0: today, t1: null }].findLast((q) => q.t0 <= Math.max(0, some().ts))!;
        its.done(p, seen);
        db.prepare('DELETE FROM seg_tries WHERE t0 >= ? AND t0 < ?').run(p.t0, p.t1 ?? Number.MAX_SAFE_INTEGER);
        db.prepare('INSERT INTO seg_tries(t0, t1, at, fails, dseq, needs, put) VALUES (?, ?, ?, 0, ?, 1, ?)').run(p.t0, p.t1, o.clock.now, seen, o.clock.now);
        isPut(p, seen);
      }
      db.prepare("UPDATE meta SET value = ? WHERE key = 'dseq'").run(String(dseq));
      db.close();
    };
    const midnight = (t: number | null) => t === null || t % DAY === 0;
    for (let m = 0; m < 700; m++) {
      o.clock.now += (1 + r(40)) * MIN;
      if (r(3)) touch();
      if (!r(60)) o = o.again();
      if (m % 40 === 39) o = o.again(away);
      for (const day of loose) if (!hoursIn(o.index.db, 'dirt_hour', 'hour', day < 0 ? -1 : day * 24, day < 0 ? 0 : day * 24 + 24).length) loose.delete(day);
      // Every period has text, so one Convex has nothing of is due.
      const periods = o.index.periodStates(live).periods.map((p): PeriodState => ({ ...p, covered: p.covered && live.some((s) => s.t0 === p.t0) }));
      const mirror = onDays(o.index.db);
      for (const p of periods) {
        const { dirt } = p;
        const was = old.dirt(p, p.last?.put);
        const at = `seed ${seed}, step ${m}, ${span(p)}`;
        // Its day rows, as an older runner would find them.
        if (midnight(p.t0) && midnight(p.t1)) assert.deepEqual(mirror.dirt(p, p.last?.put), dirt, at);
        const its = hoursIn(o.index.db, 'dirt_hour', 'hour', from(p), to(p));
        if (its.some((h) => loose.has(dayOf(h)))) {
          assert.ok(!was || (dirt && (!was.drop || (dirt.drop && dirt.drop.seq >= was.drop.seq))), at);
          if (!was) more++;
          continue;
        }
        const but = (d: typeof was) => d && { at: d.at, seq: d.drop?.seq };
        assert.deepEqual(but(dirt), but(was), at);
        const most = Math.max(0, ...its.flatMap((h) => puts.get(h) ?? []).flatMap((x) => (x.as === span(p) ? [] : [x.at])));
        for (const [is, had] of [[dirt?.since, was?.since], [dirt?.drop?.since, was?.drop?.since]]) {
          if (is === had) continue;
          assert.ok(is! > had! && is! <= most, `${at}: ${is} for ${had}, put ${most}`);
          later++;
        }
      }
      const next = nextDue(periods, { live: { segments: live, more: false }, free: ANY }, o.clock.now);
      // Built and put, more coming meanwhile.
      for (const p of next?.order ?? []) {
        const seen = o.index.lastTouch();
        if (!r(3)) touch();
        o.clock.now += r(3) * MIN;
        o.index.buildDone([{ ...p, bytes: 1 + r(30) * MIB }], seen);
        isPut(p, seen);
      }
    }
    assert.ok(builds > 150, `${builds} builds`);
    o.index.close();
  }
  assert.ok(later > 10 && more > 10, `${later} times later, ${more} times more`);
});

test('S9: a dirty day, one from before S7 too, whose times are not kept, so long ago: a number since changes nothing of that; what comes as it is built counts from its put, across midnight too', () => {
  for (const [how, was] of [['grew', 0], ['drop', 0], ['grew', NOW - 5 * HOUR], ['drop', NOW - 5 * HOUR]] as const) {
    let o = openIndex();
    const day = Date.UTC(2026, 11, 21);
    if (was) o.index.db.prepare("INSERT INTO dirt(day, dseq, kind, dropped, since, at, drop_at) VALUES (?1, 5, 'drop', 5, ?2, ?2, ?2)").run(day / DAY, was);
    else o.index.db.prepare('INSERT INTO dirt(day, dseq) VALUES (?, 5)').run(day / DAY);
    o.index.db.exec("UPDATE meta SET value = '5' WHERE key = 'dseq'");
    o = o.again();
    const touch = (as: string) => {
      const inner = o.index as unknown as Private;
      inner.touchTs(day + 9 * HOUR, as);
      inner.flushTouch();
    };
    const got = () => o.index.periodStates([]).periods.find((p) => p.t0 <= day && p.t1! > day)!.dirt;
    touch('num');
    assert.deepEqual(got(), { since: was, at: was, drop: { since: was, seq: 5 } });
    const seen = o.index.lastTouch();
    touch(how);
    o.clock.now += MIN;
    // Put as it was laid out while it was today: no try of its period as it is now.
    o.index.buildDone([{ t0: day, t1: day + DAY, bytes: 1 }], seen);
    const at = o.clock.now;
    assert.deepEqual(got(), { since: at, at: at - MIN, ...(how === 'drop' ? { drop: { since: at, seq: seen + 1 } } : {}) });
    o.index.close();
  }
});

test('S9: to a runner from before S9 and back, again and again: its table has all that was touched, and what it built, touched or left is taken in at the next open', () => {
  let o = openIndex();
  const d = (n: number, h = 0) => Date.UTC(2026, 11, n, h);
  const touch = (...all: { ts: number; how: 'num' | 'grew' | 'drop' }[]) => {
    const inner = o.index as unknown as Private;
    for (const t of all) inner.touchTs(t.ts, t.how);
    inner.flushTouch();
  };
  const hours = () => (o.index.db.prepare('SELECT hour, dseq, kind FROM dirt_hour ORDER BY hour').all() as { hour: number; dseq: number; kind: string }[]).map((x) => `${x.hour < 0 ? 'undated' : new Date(x.hour * HOUR).toISOString().slice(5, 13)} ${x.dseq} ${x.kind}`);
  touch({ ts: d(5, 3), how: 'grew' }, { ts: d(9, 4), how: 'drop' }, { ts: 5, how: 'grew' });
  touch({ ts: d(9, 6), how: 'grew' }, { ts: d(17, 1), how: 'drop' });
  const mine = ['undated 1 grew', '12-05T03 1 grew', '12-09T04 1 drop', '12-09T06 2 grew', '12-17T01 2 drop'];
  assert.deepEqual(hours(), mine);
  // Opened again with nothing between: nothing more is dirty.
  o = o.again();
  assert.deepEqual(hours(), mine);
  // The older one: it sees them all, builds the 8th to the 14th, and touches the 17th, the 20th and undated text.
  let old = onDays(o.index.db);
  const week = { t0: d(8), t1: d(15) };
  assert.deepEqual(old.dirt(week), { since: NOW, at: NOW, drop: { since: NOW, seq: 1 } });
  assert.deepEqual(old.dirt({ t0: d(17), t1: d(18) }), { since: NOW, at: NOW, drop: { since: NOW, seq: 2 } });
  old.done(week, 2);
  old.touch([{ ts: d(17, 9), how: 'grew' }, { ts: d(20, 9), how: 'drop' }, { ts: 5, how: 'grew' }], 3, NOW);
  o.index.db.exec("UPDATE meta SET value = '3' WHERE key = 'dseq'");
  o = o.again();
  const all = (day: number, what: string) => Array.from({ length: 24 }, (_, h) => `12-${day}T${String(h).padStart(2, '0')} ${what}`);
  assert.deepEqual(hours(), ['undated 3 grew', '12-05T03 1 grew', ...all(17, '3 drop'), ...all(20, '3 drop')]);
  // One hour of the 17th built since: the older runner still has the day as a drop, and loses it once all are.
  o.index.buildDone([{ t0: d(17, 1), t1: d(17, 2) }], 3);
  old = onDays(o.index.db);
  assert.equal(old.dirt({ t0: d(17), t1: d(18) })?.drop?.seq, 2);
  o.index.buildDone([{ t0: d(17), t1: d(18) }], 3);
  assert.equal(old.dirt({ t0: d(17), t1: d(18) }), undefined);
  o = o.again();
  assert.deepEqual(hours(), ['undated 3 grew', '12-05T03 1 grew', ...all(20, '3 drop')]);
  o.index.close();
});

test("S7: covered: a period's own segment and no other; one that stops short with no text after it; none, with no words or no text", () => {
  const o = openIndex();
  const t = new Thread(o.threadsDir, A);
  t.add(Date.UTC(2026, 11, 16), user('one'));
  t.add(Date.UTC(2026, 11, 20), user('two'));
  o.catchUp(A);
  const d = (n: number) => Date.UTC(2026, 11, n);
  const covered = (live: Period[]) => o.state(BLOCK, live).covered;
  assert.equal(covered([]), false);
  assert.equal(covered([{ t0: d(15), t1: d(22) }]), true);
  assert.equal(covered([{ t0: d(15), t1: d(22) }, { t0: d(21), t1: null }]), false, 'an old today left over');
  assert.equal(covered([{ t0: d(15), t1: d(21) }]), true, 'no text on the 21st');
  assert.equal(covered([{ t0: d(15), t1: d(20) }]), false, 'text on the 20th');
  assert.equal(covered([{ t0: d(15), t1: null }]), false);
  assert.equal(o.state(NOV).covered, true, 'no text at all');
  assert.equal(o.state(NOV, [{ t0: Date.UTC(2026, 10, 3), t1: Date.UTC(2026, 10, 4) }]).covered, false, 'something to retire');
  // Reached into (what's dropped may still be found) by one from before it too.
  const held = (live: Period[]) => o.state(BLOCK, live).held;
  assert.deepEqual([held([]), held([{ t0: d(1), t1: null }]), held([{ t0: d(1), t1: d(15) }]), held([{ t0: d(22), t1: null }]), held([{ t0: d(16), t1: d(17) }])], [false, true, false, false, true]);
  o.index.setLast(o.state(BLOCK), { at: 1, fails: 2, dseq: 0, early: 5 });
  o.index.buildDone([{ ...o.state(BLOCK), bytes: 0 }], o.index.lastTouch());
  assert.equal(covered([]), true, 'built, and it had no words');
  assert.deepEqual(o.index.lastOf(o.state(BLOCK)), { at: NOW, fails: 0, dseq: o.index.lastTouch(), needs: 0, put: NOW, early: 5 });
});

test('S9: in parts: smaller segments within the period, with no text between them, before or after; never one that runs out of it, nor a period covered', () => {
  const o = openIndex();
  const t = new Thread(o.threadsDir, A);
  for (const day of [16, 18, 20]) t.add(Date.UTC(2026, 11, day), user('words'));
  o.catchUp(A);
  const d = (n: number) => Date.UTC(2026, 11, n);
  const seg = (from: number, to: number | null) => ({ t0: d(from), t1: to === null ? null : d(to) });
  const got = (...live: Period[]) => o.state(BLOCK, live).inParts;
  assert.equal(got(seg(15, 17), seg(17, 19), seg(19, 22)), true);
  assert.equal(got(seg(20, 21), seg(16, 17), seg(18, 19)), true, 'in any order, none where there is no text');
  assert.equal(got(seg(16, 19), seg(18, 21)), true, 'over each other');
  assert.equal(got(seg(16, 21), seg(18, 19)), true, 'one within another');
  assert.equal(got(), undefined);
  assert.equal(got(seg(18, 21)), undefined, 'text before');
  assert.equal(got(seg(16, 17), seg(20, 21)), undefined, 'text between');
  assert.equal(got(seg(16, 19)), undefined, 'text after');
  assert.equal(got(seg(16, 19), seg(20, null)), undefined);
  assert.equal(got(seg(16, 19), seg(20, 23)), undefined);
  assert.equal(got(seg(15, 22)), undefined, 'covered');
  assert.equal(o.state(TODAY, [seg(22, 23)]).inParts, undefined);
});

test("S7: a revision lower than the one known: taken only from Convex's marks read whole (its count gone back), as a drop; one of a thread it has no text of goes too", () => {
  const o = openIndex();
  const t = new Thread(o.threadsDir, A);
  t.add(NOW, user('one'), user('two'));
  o.catchUp(A);
  const newest = () => (o.index.db.prepare('SELECT max(rev) AS r FROM confirmed').get() as { r: number }).r;
  o.index.confirm([{ id: A, through: 2, rev: 900, holes: [] }, { id: B, through: -1, rev: 950, holes: [] }]);
  o.index.buildDone([{ ...o.state(TODAY), bytes: 1 }], o.index.lastTouch());
  o.index.confirm([{ id: A, through: 2, rev: 3, holes: [] }]);
  assert.deepEqual([newest(), o.state(TODAY).dirt], [950, undefined], 'an older answer, come late');
  o.index.confirm([{ id: A, through: 2, rev: 3, holes: [] }], { complete: true });
  assert.equal(newest(), 3);
  assert.ok(o.state(TODAY).dirt?.drop, 'all of it again');
});

test('S7: what is known of a period stands while its period grows by days with no text, not once there is some', () => {
  const o = openIndex();
  const d = (n: number) => Date.UTC(2026, 11, n);
  new Thread(o.threadsDir, A).add(d(18), user('one'));
  o.catchUp(A);
  const l: Last = { at: NOW, fails: 2, dseq: 3, needs: 5, put: NOW - 1 };
  o.index.setLast({ t0: d(15), t1: d(17) }, l);
  assert.deepEqual(o.index.lastOf({ t0: d(15), t1: d(18) }), l);
  assert.equal(o.index.lastOf({ t0: d(15), t1: d(19) }), undefined);
});
const minutesApart = (ps: Put[]) => ps.slice(1).map((p, i) => Math.round((p.at - ps[i]!.at) / MIN));

test('S7: the first run puts every period with text, newest first; then the open hour every 10 minutes while there is new text, each hour once more when it is over, and nothing while there is none', () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 9, 5), user('october'));
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('november'));
    c.threads[A]!.add(Date.UTC(2026, 11, 9), user('second'));
    c.threads[A]!.add(Date.UTC(2026, 11, 16), user('block'));
    await c.say(A, 'today');
    // Its text is still arriving: Convex hears of nothing yet but today.
    assert.deepEqual(spanOf(await c.pass()), [TODAY]);
    const first = await c.pass(20 * MIN);
    assert.deepEqual(spanOf(first), [BLOCK, '2026-12-08..2026-12-15', NOV, OCT]);
    assert.deepEqual(await c.live(), [OCT, NOV, '2026-12-08..2026-12-15', BLOCK, TODAY]);
    for (const w of ['october', 'november', 'second', 'block', 'today']) assert.equal((await c.find(w)).length, 1, w);
    // Busy: a message every 5 minutes for two hours, 01:15 and 02:15 among them.
    const at = c.puts.length;
    for (let i = 0; i < 24; i++) {
      await c.say(A, `busy${i}`);
      await c.pass(5 * MIN);
    }
    const busy = c.puts.slice(at);
    assert.ok(busy.every((p) => p.span === TODAY && p.replaced <= 1));
    const open = busy.filter((p) => p.exact.endsWith('..now'));
    assert.ok(minutesApart(open).every((m) => m >= 10 && m <= 15), JSON.stringify(minutesApart(open)));
    assert.deepEqual(busy.filter((p) => !open.includes(p)).map((p) => p.exact), ['2026-12-22..2026-12-22T01:00', '2026-12-22T01:00..2026-12-22T02:00']);
    await c.pass(65 * MIN);
    assert.deepEqual(await c.find('busy23'), [TODAY]);
    assert.ok(c.cs.calls.filter((x) => x === 'liveSegments').length <= c.puts.length + 6, 'asked after a put, not each minute');
    const built = c.builds();
    assert.deepEqual(await c.pass(2 * HOUR, 15 * MIN), []);
    assert.equal(c.builds(), built, 'nor built');
  }));

test('S7: a quiet week, three restarts in it and every midnight: nothing is built, and Convex is asked what it holds now and then only', () =>
  using({ start: Date.UTC(2026, 11, 8, 12) }, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('november'));
    c.threads[A]!.add(Date.UTC(2026, 11, 3), user('week'));
    await c.say(A, 'today');
    await c.pass(DAY, 30 * MIN);
    assert.deepEqual(await c.live(), [NOV, '2026-12-01..2026-12-08', '2026-12-08..2026-12-09'], 'yesterday in its block, today none');
    const built = c.builds();
    const listed = () => c.cs.calls.filter((x) => x === 'liveSegments').length;
    const before = listed();
    const from = { index: c.cs.calls.length, text: c.be.calls.length };
    for (let i = 0; i < 4; i++) {
      // The upload's own looks go on too (Convex's marks read again each hour).
      for (let h = 0; h < 48; h++) {
        assert.deepEqual(await c.pass(HOUR, HOUR), []);
        await c.s.uploadNow();
      }
      if (i < 3) await c.restart();
    }
    assert.equal(c.builds(), built);
    assert.ok(listed() - before <= 24 * 8 + 3, `${listed() - before} listings`);
    assert.deepEqual([...new Set(c.cs.calls.slice(from.index))].sort(), ['liveSegments', 'usage'], 'nothing written');
    assert.deepEqual(c.be.calls.slice(from.text), [], 'nor any text');
    assert.deepEqual(c.said.filter((m) => m.includes('not put')), []);
  }));

test('S7: a midnight, a week block and a month end each converge to exactly the layout, no old today left, and everything stays findable', () =>
  using({ start: Date.UTC(2026, 11, 5, 12) }, async (c) => {
    const words: string[] = [];
    for (let day = 5; day <= 34; day++) {
      const w = `day${day}`;
      words.push(w);
      await c.say(day % 2 ? A : B, w);
      await c.pass(12 * HOUR, 3 * HOUR);
      // Newest first, so nothing said is out of Convex at any midnight.
      if (day % 7 === 0) for (const x of words) assert.ok((await c.find(x)).length >= 1, `${x} on day ${day}`);
      await c.pass(12 * HOUR, 3 * HOUR);
      assert.ok((await c.cs.live()).segments.length <= 7, spans((await c.cs.live()).segments).join());
    }
    await c.pass(6 * HOUR, HOUR);
    assert.deepEqual(await c.live(), ['2026-12-01..2027-01-01', '2027-01-01..2027-01-04'], 'December merged, its blocks gone');
    for (const w of words) assert.equal((await c.find(w)).length, 1, w);
    const built = c.builds();
    assert.deepEqual(await c.pass(12 * HOUR, HOUR), []);
    assert.equal(c.builds(), built);
  }));

test('S7: catching up after days asleep: newest first, no step leaving anything unfindable', () =>
  using({ start: Date.UTC(2026, 11, 14, 20, 30) }, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 11, 3), user('week'));
    await c.say(A, 'before');
    await c.pass(HOUR, 15 * MIN);
    // Asleep over a week end and three midnights.
    c.advance(3 * DAY);
    await c.say(B, 'after');
    const had = ['week', 'before'];
    const hook = c.cs.hooks.put!;
    c.cs.hooks.put = async (a, n) => {
      for (const w of had) assert.ok((await c.find(w)).length, `${w} before putting ${span(a.span)}`);
      return hook(a, n);
    };
    const puts = await c.pass(40 * MIN, 10 * MIN);
    assert.deepEqual(spanOf(puts), ['2026-12-17..now', '2026-12-08..2026-12-15']);
    assert.deepEqual(await c.live(), ['2026-12-01..2026-12-08', '2026-12-08..2026-12-15', '2026-12-17..now']);
    for (const w of [...had, 'after']) assert.equal((await c.find(w)).length, 1, w);
  }));

test('S7: something taken out of an older period is out of its segment within 15 minutes, whatever else goes on; more text there waits for an hour of quiet', () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('secretword'), user('november'));
    await c.say(A, 'today');
    await c.pass(20 * MIN);
    assert.deepEqual(await c.find('secretword'), [NOV]);
    const from = c.now();
    await cutFirst(c);
    const puts = await c.pass(15 * MIN, MIN);
    const nov = puts.filter((p) => p.span === NOV);
    assert.equal(nov.length, 1, JSON.stringify(puts));
    assert.ok(nov[0]!.at - from <= 15 * MIN, `${(nov[0]!.at - from) / MIN} minutes`);
    assert.deepEqual(await c.find('secretword'), []);
    assert.deepEqual(await c.find('november'), [NOV]);
    await c.pass(HOUR);
    // More, late: quiet for an hour first.
    await c.say(B, 'latecomer', Date.UTC(2026, 10, 6));
    assert.deepEqual(await c.pass(55 * MIN), []);
    assert.deepEqual(spanOf(await c.pass(10 * MIN)), [NOV]);
    assert.deepEqual(await c.find('latecomer'), [NOV]);
  }));

test('S7: Convex refusing a period: tried again after 15 minutes, then 30, 60; a drop in it since is tried without waiting; the others go on; said once', () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('secretword'), user('november'));
    await c.say(A, 'today');
    const count = c.cs.hooks.put!;
    let refuse = true;
    c.cs.hooks.put = (a, n) => (void count(a, n), refuse && span(a.span) === NOV ? { answer: { refused: 'front', message: 'no' } } : undefined);
    await c.pass(4 * HOUR + 15 * MIN);
    const nov = () => c.puts.filter((p) => p.span === NOV);
    assert.deepEqual(minutesApart(nov()).slice(0, 4), [15, 30, 60, 120]);
    assert.ok(c.puts.some((p) => p.span === TODAY));
    assert.equal(c.said.filter((m) => m.includes(NOV)).length, 1, c.said.join('\n'));
    // Well inside a long wait, which a drop ends.
    refuse = false;
    const n = nov().length;
    await cutFirst(c);
    await c.pass(15 * MIN);
    assert.equal(nov().length, n + 1);
    assert.deepEqual(await c.find('secretword'), []);
  }));
// A segment of a few words: a front and two dictionary slots.
const LEAST = 6 * 1024;

test('S7: no room in Convex: the newest go, today and this week have more to grow into, live text still goes; then nothing is built or sent for days, until there is room; a drop in one Convex holds goes all the same', () =>
  using({ start: Date.UTC(2026, 11, 22, 18, 16) }, async (c) => {
    for (const m of [8, 9, 10]) c.threads[A]!.add(Date.UTC(2026, m, 5), user('secretword'), user(`month${m}`));
    await c.say(A, 'today');
    // Room before this week for one segment once today has gone.
    await indexFree(c, 2.5 * LEAST);
    await c.pass(20 * MIN);
    assert.deepEqual(await c.live(), [NOV, TODAY]);
    assert.equal(await c.cs.textRoom(60 * MIB), true, 'new text has the end of it');
    assert.equal(reasons(c, 'no room in Convex'), 2, c.said.join('\n'));
    assert.equal(reasons(c, "under 92% of the archive's limit (85% for weeks before this one)"), 2);
    // Today goes on, its old segments no less room for the others while they wait to be purged.
    for (let i = 0; i < 3; i++) {
      await c.say(A, `more${i}`);
      assert.deepEqual(spanOf(await c.pass(10 * MIN)), [TODAY]);
    }
    // Its hour put as one, over.
    await c.pass(80 * MIN);
    // A little more: still too little.
    const some = c.builds();
    await indexFree(c, 0.7 * LEAST);
    await c.pass(65 * MIN);
    assert.equal(c.builds(), some);
    const at = { builds: c.builds(), calls: c.cs.calls.length };
    assert.deepEqual(await c.pass(90 * MIN, 10 * MIN), []);
    assert.equal(c.builds(), at.builds, 'not built to find out');
    const calls = c.cs.calls.slice(at.calls);
    assert.deepEqual([...new Set(calls)].sort(), ['liveSegments', 'usage']);
    assert.ok(calls.filter((x) => x === 'usage').length <= 12, `${calls.length} calls`);
    // Today is in the week block from midnight on; quiet days after change nothing.
    await c.pass(5 * HOUR, HOUR);
    at.builds = c.builds();
    assert.deepEqual(await c.pass(4 * DAY, HOUR), []);
    assert.equal(c.builds(), at.builds);
    // The day "today" was said on, in the week block as far as it goes when it's put.
    const week = '2026-12-22..2026-12-27';
    // Restarted: the same.
    await c.restart();
    await c.pass(2 * HOUR);
    assert.equal(c.builds(), at.builds);
    // November has less now: no more room than it had, so it goes.
    c.recs.set(A, { ...c.recs.get(A)!, rewinds: [{ from: 5, to: 5 }] });
    await c.s.range(A, { fromSeq: 6 });
    await c.uploaded(A);
    assert.deepEqual((await c.pass(15 * MIN)).filter((p) => p.span === NOV).length, 1);
    assert.deepEqual(await c.live(), [NOV, week]);
    // Some made: as much as fits goes, the newest first.
    await indexFree(c, 1.25 * LEAST);
    at.builds = c.builds();
    await c.pass(65 * MIN);
    assert.deepEqual(await c.live(), [OCT, NOV, week]);
    assert.equal(c.builds() - at.builds, 1);
    // The limit raised: the next answer has it.
    await c.cs.b.ctx.db.insert('archiveSettings', { textLimit: 1024 * MIB, updatedAt: 0 });
    await c.pass(65 * MIN);
    assert.equal((await c.live()).length, 4);
  }));

test('S7: a segment of several parts there is no room for: none of it is sent, and it is built once, not every hour', () =>
  using({}, async (c) => {
    let n = 0;
    const words = () => Array.from({ length: 60_000 }, () => crypto.createHash('md5').update(String(n++)).digest('hex').slice(0, 12)).join(' ');
    for (let i = 0; i < 8; i++) c.threads[A]!.add(Date.UTC(2026, 10, 5), user(words()));
    await c.uploaded(A);
    await indexFree(c, 12 * MIB);
    await c.pass(20 * MIN);
    const sent = c.cs.calls.filter((x) => x === 'upload').length;
    assert.equal(sent, 0);
    assert.equal(c.cs.calls.filter((x) => x === 'indexUploadUrl').length, 0, 'nor asked for');
    const built = c.builds();
    await c.pass(6 * HOUR);
    assert.equal(c.builds(), built);
    assert.equal(c.cs.calls.filter((x) => x === 'upload').length, sent);
    // Room, but gone again once its first ticket is given: Convex refuses it, a failure as any other.
    await indexFree(c, 44 * MIB);
    let taken = 0;
    c.cs.hooks.ticket = async () => void (taken++ === 0 && (await indexFree(c, -40 * MIB)));
    await c.pass(65 * MIN);
    assert.ok(taken >= 1);
    assert.equal(c.cs.calls.filter((x) => x === 'upload').length, sent, 'no part before every ticket');
    c.cs.hooks.ticket = undefined;
    const refused = c.builds();
    await c.pass(4 * HOUR);
    assert.equal(c.builds(), refused, 'its size is known now');
    await indexFree(c, 44 * MIB);
    await c.pass(65 * MIN);
    assert.equal((await c.live())[0], NOV);
  }));

test("S7: refused for something the usage doesn't say (the files there may be): tried again as any failure is, and goes once there is room", () =>
  using({}, async (c) => {
    await indexFree(c, 40 * MIB, 50_000);
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('november'));
    await c.uploaded(A);
    await c.pass(6 * HOUR);
    assert.ok(c.builds() >= 4 && c.builds() <= 6, `${c.builds()} builds`);
    assert.equal(reasons(c, 'not put into Convex'), 1);
    await indexFree(c, 40 * MIB, 100);
    assert.equal((await c.pass(4 * HOUR)).length, 1);
  }));

test('S7: a put that takes no more room goes though today has none; one that needs today put first waits with it, its old segment kept, and goes once there is room', () =>
  using({ start: Date.UTC(2026, 11, 21, 22, 16) }, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('novsecret'), user('november'), user('monday'));
    c.threads[B]!.add(Date.UTC(2026, 11, 21, 22), user('daysecret'), user('monday'));
    await c.uploaded(A);
    await c.uploaded(B);
    await c.pass(20 * MIN);
    assert.deepEqual(await c.live(), [NOV, '2026-12-21..now']);
    c.advance(2 * HOUR);
    await indexFree(c, -31.5 * MIB);
    await c.say(B, 'tuesday');
    await cutFirst(c);
    c.recs.set(B, { ...c.recs.get(B)!, rewinds: [{ from: 1, to: 1 }] });
    await c.s.range(B, { fromSeq: 2 });
    await c.uploaded(B);
    await c.pass(2 * HOUR);
    assert.deepEqual(await c.find('novsecret'), []);
    assert.deepEqual(await c.live(), [NOV, '2026-12-21T22:00..now']);
    assert.deepEqual(await c.find('monday'), [NOV, '2026-12-21T22:00..now']);
    await indexFree(c, 0);
    await c.pass(65 * MIN);
    assert.deepEqual(await c.live(), [NOV, BLOCK, TODAY]);
    assert.deepEqual(await c.find('daysecret'), []);
  }));

test('S7: a week cut smaller with room for only some of its pieces beside it: the old segment stays till the rest have room, and nothing is unfindable', () =>
  using({ start: Date.UTC(2026, 11, 28, 12), maxSegment: SMALL }, async (c) => {
    fifty(c, 'x', 16);
    await c.say(A, 'today');
    await c.pass(20 * MIN);
    fifty(c, 'y', 18);
    fifty(c, 'z', 20);
    await c.uploaded(A);
    // For one piece's segment, not two.
    await indexFree(c, 38_000);
    await c.pass(3 * HOUR);
    assert.deepEqual(await c.live(), [BLOCK, '2026-12-19..2026-12-22', '2026-12-28..now']);
    assert.ok((await c.find('xword0')).length);
    await indexFree(c, 200_000);
    await c.pass(65 * MIN);
    assert.deepEqual(await c.live(), ['2026-12-15..2026-12-17', '2026-12-17..2026-12-19', '2026-12-19..2026-12-22', '2026-12-28..now']);
    for (const w of ['xword0', 'yword0', 'zword0', 'today']) assert.equal((await c.find(w)).length, 1, w);
  }));

test("S7: no more upload URLs for hours: every period waits, today's own wait no longer for it; once there are, today goes within the hour", () =>
  using({}, async (c) => {
    await c.say(A, 'first');
    await c.say(A, 'today');
    let spent = true;
    c.cs.hooks.ticket = () => (spent ? refusal('rateLimited') : undefined);
    await c.pass();
    assert.equal(c.builds(), 1);
    await c.pass(8 * HOUR);
    assert.ok(c.builds() >= 8 && c.builds() <= 11, `${c.builds()} builds`);
    // A drop in what Convex has nothing of hurries nothing.
    const built = c.builds();
    await cutFirst(c);
    await c.pass(15 * MIN);
    assert.ok(c.builds() - built <= 1);
    spent = false;
    assert.equal((await c.pass(65 * MIN)).length, 1);
  }));

test('S7: a link too slow for one period (today, or a drop): the others still go, and it is tried again after them', () =>
  using({}, async (c) => {
    for (const m of [8, 9, 10]) c.threads[A]!.add(Date.UTC(2026, m, 5), user(`month${m}`));
    await c.say(A, 'today');
    c.advance(20 * MIN);
    c.cs.hooks.put = (a) => (a.span.t1 === null ? { throw: new Error('timed out') } : undefined);
    await c.pass(15 * MIN);
    assert.deepEqual(await c.live(), ['2026-09-01..2026-10-01', OCT, NOV]);
    // Something new in one of them, with today always due and always failing.
    await c.say(B, 'late', Date.UTC(2026, 9, 6));
    for (let i = 0; i < 12; i++) {
      await c.say(A, `busy${i}`);
      await c.pass(15 * MIN);
    }
    assert.deepEqual(await c.find('late'), [OCT]);
    c.cs.hooks.put = undefined;
    await c.pass(65 * MIN);
    assert.deepEqual(await c.find('busy11'), [TODAY]);
  }));

test('S7: Convex not answering: every period waits, not each tried in turn, 10 minutes to an hour; then all go', () =>
  using({}, async (c) => {
    for (const m of [7, 8, 9, 10]) c.threads[A]!.add(Date.UTC(2026, m, 5), user(`month${m}`));
    await c.say(A, 'today');
    let down = true;
    c.cs.hooks.ticket = () => (down ? { throw: new Error('fetch failed') } : undefined);
    const built = c.builds();
    await c.pass(5 * MIN);
    assert.equal(c.builds() - built, 1);
    await c.pass(5 * HOUR);
    assert.ok(c.builds() - built <= 10, `${c.builds() - built} builds`);
    down = false;
    await c.pass(65 * MIN);
    assert.equal((await c.live()).length, 5);
  }));

test('S7: a restart in the middle: what was put is not built again, the rest goes on, one begun as the runner stopped after its wait', () =>
  using({}, async (c) => {
    for (const m of [8, 9, 10]) c.threads[A]!.add(Date.UTC(2026, m, 5), user(`month${m}`));
    await c.say(A, 'today');
    c.advance(20 * MIN);
    // Stopped dead as October's parts go up: nothing after it is said to the index.
    let stopped = false;
    const inner = c.inner.index;
    c.cs.hooks.ticket = async () => {
      if (c.puts.length < 2) return undefined;
      stopped = true;
      inner.call = async () => {
        throw new Error('the runner stopped');
      };
      return { throw: new Error('the runner stopped') };
    };
    await c.pass();
    assert.deepEqual(spanOf(c.puts), [TODAY, NOV]);
    assert.ok(stopped);
    c.cs.hooks.ticket = undefined;
    await c.restart();
    const rest = await c.pass(5 * MIN, MIN);
    assert.deepEqual(spanOf(rest), ['2026-09-01..2026-10-01']);
    assert.deepEqual(spanOf(await c.pass(10 * MIN, MIN)), [OCT]);
    assert.deepEqual(await c.pass(20 * MIN), []);
  }));

test('S7: a period too big for a segment is cut until each piece fits, all of its text findable; no piece is built again while nothing changes; a month with one keeps its weeks', () =>
  using({ start: Date.UTC(2026, 11, 30, 23), maxSegment: SMALL }, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 11, 3), user('week'));
    fifty(c, 'x', 9);
    fifty(c, 'y', 11);
    await c.say(A, 'today');
    await c.pass(30 * MIN);
    const all = async () => {
      for (const k of ['x', 'y']) for (const i of [0, 99]) assert.equal((await c.find(`${k}word${i}`)).length, 1, `${k}${i}`);
    };
    await all();
    const weeks = ['2026-12-01..2026-12-08', '2026-12-08..2026-12-10', '2026-12-10..2026-12-12'];
    assert.deepEqual(await c.live(), [...weeks, '2026-12-30..now']);
    let built = c.builds();
    assert.deepEqual(await c.pass(25 * MIN), []);
    assert.equal(c.builds(), built);
    // The month's end: not one segment, and its weeks and pieces stay as they are.
    const puts = await c.pass(3 * DAY, HOUR);
    assert.deepEqual(spanOf(puts), ['2026-12-29..2026-12-31']);
    await all();
    built = c.builds();
    assert.deepEqual(await c.pass(2 * DAY, HOUR), []);
    assert.equal(c.builds(), built);
    assert.deepEqual(c.said, []);
  }));

for (const how of ['by itself', 'asked for'] as const)
  test(`S7: a week already put grows too big, its last days quiet: its pieces go in one pass and the old segment with them, ${how}`, () =>
    using({ start: Date.UTC(2026, 11, 16, 12), maxSegment: SMALL }, async (c) => {
      const week = '2026-12-08..2026-12-15';
      fifty(c, 'x', 9);
      await c.say(A, 'today');
      await c.pass(20 * MIN);
      assert.deepEqual(await c.live(), [week, '2026-12-16..now']);
      fifty(c, 'y', 11);
      await c.uploaded(A);
      if (how === 'asked for') {
        const r = await c.s.build({ upload: true });
        assert.ok('periods' in r && !r.gaveUp, JSON.stringify(r));
      } else await c.pass(70 * MIN);
      assert.deepEqual(await c.live(), ['2026-12-08..2026-12-10', '2026-12-10..2026-12-12', '2026-12-16..now']);
      for (const w of ['xword0', 'xword99', 'yword0', 'yword99']) assert.equal((await c.find(w)).length, 1, w);
      assert.deepEqual(c.said, []);
    }));

// Only these noted as too big, days of December.
function noted(c: Runner, big: [number, number][]): void {
  const db = new DatabaseSync(path.join(c.home, 'archive-search', 'index.db'), { timeout: 10_000 });
  db.exec('DELETE FROM seg_big');
  for (const days of big) db.prepare('INSERT INTO seg_big(t0, t1) VALUES (?, ?)').run(...(days.map((n) => Date.UTC(2026, 11, n)) as [number, number]));
  db.close();
}

test('S9: a build asked for, new text in four days live one by one and too big together: the two with it are joined at once, the two without left for the schedule', () =>
  using({ start: Date.UTC(2026, 11, 22, 12), maxSegment: SMALL }, async (c) => {
    noted(c, [[8, 10], [10, 12]]);
    fifty(c, 'x', 8);
    c.threads[A]!.add(Date.UTC(2026, 11, 9, 2), user('ninth'));
    fifty(c, 'y', 10);
    c.threads[A]!.add(Date.UTC(2026, 11, 11, 2), user('eleventh'));
    await c.say(A, 'today');
    await c.pass(20 * MIN);
    assert.equal((await c.live()).length, 5);
    noted(c, [[8, 15]]);
    await c.say(A, 'late', Date.UTC(2026, 11, 9, 3));
    const r = await c.s.build({ upload: true });
    assert.ok('periods' in r && !r.gaveUp, JSON.stringify(r));
    const at = ['2026-12-08..2026-12-10', '2026-12-10..2026-12-11', '2026-12-11..2026-12-12', TODAY];
    assert.deepEqual(await c.live(), at);
    assert.deepEqual(await c.find('late'), [at[0]]);
    for (const w of ['xword0', 'ninth', 'yword0', 'eleventh', 'today']) assert.equal((await c.find(w)).length, 1, w);
    await c.pass(20 * MIN);
    assert.deepEqual(await c.live(), [at[0], '2026-12-10..2026-12-12', TODAY]);
  }));

// Two weeks live as single days, to be joined; today up too.
async function inDays(c: Runner): Promise<void> {
  noted(c, [8, 10, 12, 15, 17, 19].map((n): [number, number] => [n, n + 2]));
  c.threads[A]!.add(Date.UTC(2026, 11, 9), user('out'));
  for (let n = 8; n < 22; n++) c.threads[A]!.add(Date.UTC(2026, 11, n, 5), user(`day${n}`));
  await c.uploaded(A);
  await c.say(B, 'today');
  await c.pass(20 * MIN);
  assert.ok((await c.live()).length >= 15);
  noted(c, [[8, 15], [15, 22]]);
  c.advance(16 * MIN);
}

for (const what of ['new text in today', 'something taken out of an older period'] as const)
  test(`S9: ${what}, its put with no answer once, and every join failing: it goes at the next chance, before any join`, () =>
    using({}, async (c) => {
      // In the other thread, so nothing of the weeks live as days is touched.
      c.threads[B]!.add(Date.UTC(2026, 10, 5), user('november'), user('stays'));
      await inDays(c);
      let once = true;
      let joins = 0;
      c.cs.hooks.ticket = (a) => {
        if (a.replaces.length > 1) return joins++, { throw: new Error('fetch failed') };
        return once ? { throw: new Error('fetch failed') } : undefined;
      };
      if (what === 'new text in today') await c.say(B, 'more');
      else {
        await cutOut(c, B);
        c.advance(3 * MIN);
      }
      assert.deepEqual(await c.pass(), []);
      assert.equal(tryOf(c, -1)?.fails, 1);
      once = false;
      assert.equal(joins, 0);
      const puts = await c.pass(11 * MIN, MIN);
      assert.ok(spanOf(puts).includes(what === 'new text in today' ? TODAY : NOV), spanOf(puts).join());
      assert.ok(joins <= 1, `${joins} joins tried`);
    }));

test("S9: something taken out of a week live as days while Convex answers nothing: the shared wait is cut short for it, as for one with a segment of its own", () =>
  using({}, async (c) => {
    await inDays(c);
    let down = true;
    c.cs.hooks.ticket = () => (down ? { throw: new Error('fetch failed') } : undefined);
    await c.say(B, 'more');
    await c.pass(80 * MIN, 4 * MIN);
    assert.equal(tryOf(c, -1)?.fails, 4);
    const built = c.builds();
    await cutOut(c);
    await c.pass(12 * MIN, 4 * MIN);
    assert.equal(c.builds() - built, 1);
    // Hours begun meanwhile, with nothing to put, say nothing of Convex: said to fail once.
    assert.equal(reasons(c, 'every period'), 1, c.said.join('\n'));
    // That try failing too counts from it, not on from those before it was taken out.
    assert.equal(tryOf(c, -1)?.fails, 1);
    down = false;
    await c.pass(12 * MIN, 2 * MIN);
    assert.deepEqual(await c.find('out'), []);
  }));

// Fails every put of a join, by what `how` does of one; the rest go as they are.
const joinsFail = (c: Runner, how: (n: number) => unknown = () => undefined) => {
  const at: number[] = [];
  c.cs.hooks.ticket = (a) => (a.replaces.length > 1 && how(at.push(c.now())) !== true ? { throw: new Error('fetch failed') } : undefined);
  return at;
};

test('S9: one blip on a join: noted as its own, and what is taken out a minute later goes as soon as ever', () =>
  using({}, async (c) => {
    c.threads[B]!.add(Date.UTC(2026, 10, 5), user('november'), user('stays'));
    await inDays(c);
    const at = joinsFail(c);
    assert.deepEqual(await c.pass(), []);
    assert.equal(at.length, 1);
    assert.equal(tryOf(c, -1), undefined, 'nothing waits for it');
    const t0 = Date.UTC(2026, 11, 19);
    const { fails, at: tried } = tryOf(c, t0)!;
    assert.equal(fails, 1);
    assert.ok(Math.abs(tried - at[0]!) < MIN);
    const s = await status(c);
    assert.equal(s.failing, undefined);
    assert.match(formatIndex(s, c.now()), /slower: 2026-12-19\.\.2026-12-22 \(failed, will try again: .*fetch failed.*\)$/m);
    c.advance(MIN);
    await cutOut(c, B);
    assert.equal(spanOf(await c.pass(3 * MIN, MIN))[0], NOV);
    assert.deepEqual(await c.find('november'), []);
    assert.equal(at.length, 1, 'the next join 15 minutes after it');
  }));

test('S9: something taken out of a week while a join of it fails, for the third time: 15 minutes, not an hour', () =>
  using({}, async (c) => {
    await inDays(c);
    const week = Date.UTC(2026, 11, 8);
    let cut = false;
    c.cs.hooks.ticket = async (a) => {
      if (a.replaces.length < 2) return undefined;
      if (cut && (c.s as unknown as { going: Period }).going.t0 === week) await cutOut(c);
      return { throw: new Error('fetch failed') };
    };
    await c.pass(8 * HOUR, 5 * MIN);
    const { fails } = tryOf(c, week)!;
    assert.ok(fails >= 3, `${fails}`);
    c.advance(6 * HOUR);
    cut = true;
    for (let i = 0; i < 60 && tryOf(c, week)!.fails !== 1; i++) await c.pass(5 * MIN);
    assert.equal(tryOf(c, week)!.fails, 1);
    cut = false;
    c.cs.hooks.ticket = undefined;
    assert.ok(spanOf(await c.pass(17 * MIN, MIN)).includes('2026-12-08..2026-12-12'));
    assert.deepEqual(await c.find('out'), []);
  }));

test('S9: joins failing while today is quiet, one each 15 minutes: new text goes at once', () =>
  using({}, async (c) => {
    await inDays(c);
    const at = joinsFail(c);
    assert.deepEqual((await c.pass(70 * MIN, MIN)).filter((p) => p.span !== TODAY), []);
    assert.ok(at.length >= 4, `${at.length}`);
    for (const [i, t] of at.slice(1).entries()) assert.ok(t - at[i]! >= 15 * MIN, `${(t - at[i]!) / MIN} minutes`);
    assert.equal(tryOf(c, -1), undefined);
    await c.say(B, 'more');
    assert.deepEqual(spanOf(await c.pass()), [TODAY]);
    assert.equal((await c.find('more')).length, 1);
  }));

test('S9: Convex answering nothing for half an hour, first noticed by a join: nothing but it is noted, and what is new once it answers goes at once', () =>
  using({}, async (c) => {
    await inDays(c);
    const { liveSegments } = c.cs.api;
    let down = false;
    c.cs.api.liveSegments = async () => {
      if (down) throw new Error('fetch failed');
      return liveSegments();
    };
    const at = joinsFail(c);
    // Its second loss, a put since the first, is noted as its own by the put itself.
    for (const more of ['once', 'twice']) {
      // To after a quarter past, so none of today closes meanwhile.
      await c.pass(24 * MIN, 2 * MIN);
      // Asked what it holds while it still answers: it isn't again for an hour.
      c.s.limitSet();
      await c.pass();
      c.advance(16 * MIN);
      const n = at.length;
      down = true;
      assert.deepEqual(await c.pass(30 * MIN, MIN), []);
      assert.ok(at.length > n, more);
      assert.equal(tryOf(c, -1), undefined, more);
      assert.equal(said(c).failing, undefined, more);
      down = false;
      await c.say(B, more);
      assert.deepEqual(spanOf(await c.pass()), [TODAY], more);
    }
  }));

test('S9: a join built, its files gone before its put: one failure, its own, and nothing else is said to fail', () =>
  using({}, async (c) => {
    await inDays(c);
    const { index } = c.inner;
    const call = index.call;
    index.call = async (ask, ms) => {
      const r = await call(ask, ms);
      if ((ask as { kind: string }).kind === 'buildEnd') fs.rmSync(path.join(c.home, 'archive-search', 'put'), { recursive: true });
      return r as never;
    };
    assert.deepEqual(await c.pass(), []);
    assert.equal(said(c).failing, undefined);
    assert.equal(tryOf(c, -1), undefined);
    const db = new DatabaseSync(path.join(c.home, 'archive-search', 'index.db'), { readOnly: true });
    const row = db.prepare('SELECT fails, was FROM seg_tries WHERE t0 = ?').get(Date.UTC(2026, 11, 19));
    db.close();
    assert.deepEqual({ ...row }, { fails: 1, was: null });
  }));

for (const how of ['no more uploads', 'refused altogether'] as const)
  test(`S9: a join failing for what would fail any (${how}): its own too, once; what matters finds the same out for itself`, () =>
    using({}, async (c) => {
      await inDays(c);
      c.cs.hooks.ticket = () => refusal(how === 'no more uploads' ? 'rateLimited' : 'forbidden');
      assert.deepEqual(await c.pass(), []);
      assert.equal(tryOf(c, -1), undefined);
      assert.equal(tryOf(c, Date.UTC(2026, 11, 19))?.fails, 1);
      await c.say(B, 'more');
      assert.deepEqual(await c.pass(), []);
      assert.equal(tryOf(c, -1)?.fails, 1);
    }));

test('S9: a join gets one try at its put, where anything else gets six; one that failed, or has no room, is said in tb status as in the index', () =>
  using({}, async (c) => {
    await inDays(c);
    let tickets = 0;
    c.cs.hooks.ticket = (a) => (tickets++, a.replaces.length > 1 ? { throw: new Error('fetch failed') } : undefined);
    assert.deepEqual(await c.pass(), []);
    assert.equal(tickets, 1);
    // An answer now, but one that's its own trouble.
    c.advance(16 * MIN);
    c.cs.hooks.ticket = undefined;
    c.cs.hooks.put = () => ({ answer: { refused: 'front', message: 'no' } });
    await c.pass();
    const s = await status(c);
    // The newest was the one with no answer, so the next went first.
    const name = '2026-12-15..2026-12-19';
    assert.deepEqual(s.progress!.behind, []);
    assert.deepEqual(s.progress!.joins!.map((b) => [span(b), b.why]), [[name, 'failed']]);
    assert.match(formatIndex(s, c.now()), /^    in the index, but in smaller pieces, which makes searches a little slower: 2026-12-15\.\.2026-12-19 \(failed, will try again: .*front.*\)$/m);
    const noRoom = { ...s, progress: { ...s.progress!, joins: s.progress!.joins!.map((b) => ({ ...b, why: 'room' as const })) } };
    assert.match(formatIndex(noRoom, c.now()), /slower: 2026-12-15\.\.2026-12-19 \(no room\)$/m);
    // Tried again in 15 minutes, one or the other first.
    c.cs.hooks.put = undefined;
    await c.pass(32 * MIN, 4 * MIN);
    assert.ok((await c.live()).includes(name));
    tickets = 0;
    c.cs.hooks.ticket = () => (tickets++, { throw: new Error('fetch failed') });
    await c.say(B, 'more');
    await c.pass();
    assert.equal(tickets, 6);
  }));

test('S9: weeks live as single days, from before: joined one each 15 minutes, newest first, today going on as ever, nothing unfindable at any step; one too big together goes as two and two; then nothing more is built', () =>
  using({ start: Date.UTC(2026, 11, 22, 12), maxSegment: SMALL }, async (c) => {
    const d = (n: number) => Date.UTC(2026, 11, n);
    const big = (...of: [number, number][]) => noted(c, of);
    // Each day by itself, as every week too big was laid out before.
    big(...[1, 3, 5, 8, 10, 12, 15, 17, 19].map((n): [number, number] => [n, n + 2]));
    const words: string[] = [];
    for (let n = 1; n < 22; n++) {
      if (n === 1 || n === 3) fifty(c, n === 1 ? 'x' : 'y', n);
      c.threads[A]!.add(d(n) + HOUR, user(`day${n}`));
      words.push(`day${n}`);
    }
    await c.say(A, 'today');
    words.push('xword0', 'yword99', 'today');
    await c.pass(20 * MIN);
    assert.equal((await c.live()).length, 22);
    big([1, 8], [8, 15], [15, 22]);
    await c.restart();
    const from = c.puts.length;
    const built = c.builds();
    const todays: Put[] = [];
    for (let m = 0; m < 180; m++) {
      if (m % 5 === 0) await c.say(A, `more${m}`);
      const n = c.puts.length;
      await c.pass(MIN, MIN);
      if (m === 50) await c.restart();
      for (const p of c.puts.slice(n)) if (p.span === TODAY) todays.push(p);
      if (c.puts.length > n) for (const w of words) assert.equal((await c.find(w)).length, 1, `${w} in minute ${m}`);
      assert.deepEqual((await status(c)).progress?.behind ?? [], [], `minute ${m}`);
    }
    const joins = c.puts.slice(from).filter((p) => p.span !== TODAY);
    const want = ['2026-12-19..2026-12-22', '2026-12-15..2026-12-19', '2026-12-12..2026-12-15', '2026-12-08..2026-12-12', '2026-12-05..2026-12-08', '2026-12-03..2026-12-05', '2026-12-01..2026-12-03'];
    assert.deepEqual(spanOf(joins), want);
    // The sixth waits 15 minutes for the try before it, too.
    assert.ok(minutesApart(joins).every((x, i) => (i === 4 ? x >= 30 && x <= 34 : x >= 15 && x <= 17)), minutesApart(joins).join());
    const open = todays.filter((p) => p.exact.endsWith('..now'));
    assert.ok(open.length >= 11 && minutesApart(open).every((m) => m <= 17), minutesApart(open).join());
    assert.deepEqual(await c.live(), [...want.reverse(), TODAY]);
    // Four days found too big together, once.
    assert.equal(c.builds() - built, joins.length + 1 + todays.length);
    const after = c.builds();
    await c.pass(8 * HOUR, HOUR);
    assert.ok(c.builds() - after <= 3, 'its hours, then the block of them');
    assert.deepEqual(await c.live(), [...want, TODAY]);
    assert.deepEqual(c.said, []);
  }));
