// What a search in Convex says it covered and may have missed
// (archive-said.ts; piece C's rule 2): every way a computer's own word can be
// missing, old or short of the dates asked for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asOf, computerOf, saidLines, type Computer, type SaidRow, type Searched } from '../../src/archive-said.ts';

const at = (h: number, m = 0, d = 23) => new Date(2026, 11, d, h, m).getTime();
const NOW = at(14, 10);
const MAC = { runnerId: 'mac', name: "Mike's Mac" };
const STUDIO = { runnerId: 'studio', name: 'Studio Mac' };
const WHOLE = { segments: 3, searched: 3 };
const fine = (to: number, more: Partial<SaidRow> = {}): SaidRow => ({ at: at(14, 5), to, gaps: [], threads: [], ...more });
const none = new Map<string, string>();
const say = (computers: Computer[], more: Partial<Searched> = {}, now = NOW) => saidLines({ hits: [{}], computers, unread: [], leftOut: [], more: false, unsure: 0, ...more }, now);

test('all well is one line', () => {
  const both = [computerOf(MAC, fine(at(14, 5)), WHOLE, none), computerOf(STUDIO, fine(at(13, 50)), WHOLE, none)];
  assert.deepEqual(say(both), ["Searched: Mike's Mac to 14:05, Studio Mac to 13:50."]);
  // Dates all before what it says it has.
  assert.deepEqual(say([computerOf(MAC, fine(at(14, 5)), WHOLE, none, 0, at(9))]), ["Searched: Mike's Mac."]);
  // Nothing there of those dates, by its own word.
  assert.deepEqual(say([computerOf(MAC, fine(at(14, 5)), { segments: 0, searched: 0 }, none)]), ["Searched: Mike's Mac to 14:05."]);
});

test("how far back it got, and what couldn't be read", () => {
  const cut = [computerOf(MAC, fine(at(14, 5)), { segments: 9, searched: 4, from: new Date(2026, 7, 3).getTime() }, none), computerOf(STUDIO, fine(at(14)), { segments: 9, searched: 4, from: new Date(2025, 9, 9).getTime() }, none)];
  assert.deepEqual(say(cut), ["Searched back to 3 August on Mike's Mac, 9 October 2025 on Studio Mac (that's each computer's share of what one search may read). Ask with `until` for older, or name one computer in `runners` to give it all of that."]);
  assert.match(say(cut, { capped: 'time' })[0]!, /\(it ran out of time\)/);
  assert.deepEqual(say(cut, { unread: ['studio'] }), ["Searched back to 3 August on Mike's Mac (that's each computer's share of what one search may read). Ask with `until` for older, or name one computer in `runners` to give it all of that.", "Part of Studio Mac's index couldn't be read: anything there before 9 October 2025 may be missing."]);
  const nothing = computerOf(MAC, fine(at(14, 5)), { segments: 9, searched: 0, none: true }, none);
  assert.match(say([nothing])[0]!, /^Not searched: Mike's Mac/);
  assert.deepEqual(say([nothing], { unread: ['mac'] }), ["Part of Mike's Mac's index couldn't be read: anything there may be missing."]);
});

test("a computer not heard from, one that never said, and one whose search is off", () => {
  const quiet = computerOf(STUDIO, fine(at(11, 2), { at: at(11, 10) }), WHOLE, none);
  assert.deepEqual(say([quiet]), ['Searched: Studio Mac to 11:02.', 'Studio Mac was last heard from 3 hours ago: anything there since 11:02 may be missing.']);
  assert.equal(say([computerOf(STUDIO, fine(at(13, 50), { at: NOW - 15 * 60_000 }), WHOLE, none)]).length, 1, 'a report every 10 minutes: not quiet yet');
  // Asked only for what it had by then.
  assert.deepEqual(say([computerOf(STUDIO, fine(at(11, 2), { at: at(11, 10) }), WHOLE, none, 0, at(10))]), ['Searched: Studio Mac.']);
  assert.deepEqual(say([computerOf(STUDIO, null, WHOLE, none)]), ['Not known what may be missing: Studio Mac.']);
  assert.deepEqual(say([computerOf(STUDIO, { at: 1, off: true }, { segments: 0, searched: 0 }, none)]), ["Not searched, as thread search is off or not allowed there: Studio Mac."]);
  // A day it isn't today is said.
  assert.match(say([computerOf(STUDIO, fine(at(22, 0, 20), { at: at(22, 0, 20) }), WHOLE, none)])[1]!, /^Studio Mac was last heard from 3 days ago: anything there since 20 December, 22:00/);
});

test("one that can't say now, one that's sending its text again, and what it has only in part itself", () => {
  const cant = (why: 'reading' | 'unsure', heard = at(14, 5)) => computerOf(STUDIO, { at: heard, cant: why }, WHOLE, none);
  assert.deepEqual(say([cant('reading')]), ['Studio Mac is reading its threads in again: anything there may be missing.']);
  assert.deepEqual(say([cant('unsure', at(11, 10))]), ["Studio Mac can't say now what of its is here (last heard from 3 hours ago): anything there may be missing."]);
  const there = new Map([['t1', 'Fix the build'], ['t2', 'Deploy']]);
  const row = (again: SaidRow['again'], more: Partial<SaidRow> = {}) => computerOf(MAC, fine(at(14, 5), { again, ...more }), WHOLE, there, 0, at(13));
  assert.deepEqual(say([row({ threads: [{ id: 't1', n: 1 }, { id: 't2', n: 2 }, { id: 't1', n: 3 }, { id: 'gone', n: 4 }], spans: [{ from: at(2), to: at(3), n: 5 }, { from: 0, to: at(1), n: 6 }] })]).slice(1), [
    "May be missing: anything on Mike's Mac before 01:00, from 02:00 to 03:00.",
    "May be missing: 2 threads on Mike's Mac being sent again (Fix the build, Deploy).",
  ]);
  // Listed for something else already; but one listed from after the dates asked for has all of it to miss now.
  const threads = [{ why: 'tool', n: 1, from: at(9), some: [{ id: 't1', from: at(9) }] }, { why: 'sending', n: 1, from: at(13, 30), some: [{ id: 't2', from: at(13, 30) }] }];
  assert.deepEqual(say([row({ threads: [{ id: 't1', n: 1 }, { id: 't2', n: 2 }], spans: [] }, { threads })]).slice(1), ["May be missing: 1 thread on Mike's Mac waiting for a tool to finish (Fix the build); 1 thread on Mike's Mac being sent again (Deploy)."]);
  assert.deepEqual(say([row({ threads: [], spans: [], many: 30 })]).slice(1), ["Mike's Mac is sending much of its text again: anything there may be missing."]);
  assert.equal(say([row(undefined, { lost: 2 })]).length, 1);
  assert.deepEqual(say([row(undefined, { lost: 2 })], { hits: [] }).slice(1), ["2 events are only in part in Mike's Mac's index."]);
  assert.deepEqual(say([row(undefined, { threads: [{ why: 'record', n: 2, from: 0, some: [] }] })]).slice(1), ["May be missing: 2 threads on Mike's Mac whose records can't be read there."]);
});

test('threads and times that may be missing, only those the dates asked for reach', () => {
  const row = fine(at(14, 5), {
    gaps: [{ from: at(2), to: at(3) }, { from: at(8), to: at(9) }],
    threads: [
      { why: 'sending', n: 3, from: at(4), some: [{ id: 't1', from: at(4) }, { id: 't2', from: at(10) }, { id: 'gone', from: at(4) }] },
      { why: 'tool', n: 1, from: at(12), some: [{ id: 't3', from: at(12) }] },
    ],
  });
  const there = new Map([['t1', 'Fix the build'], ['t2', ''], ['t3', 'Deploy']]);
  // One that's gone since is neither named nor counted.
  assert.deepEqual(say([computerOf(MAC, row, WHOLE, there)]).slice(1), ["May be missing: anything on Mike's Mac from 02:00 to 03:00, 08:00 to 09:00.", "May be missing: 2 threads on Mike's Mac still being sent (Fix the build, t2); 1 thread on Mike's Mac waiting for a tool to finish (Deploy)."]);
  assert.deepEqual(say([computerOf(MAC, row, WHOLE, there, at(9), at(11))]).slice(1), ["May be missing: 2 threads on Mike's Mac still being sent (Fix the build, t2)."]);
  assert.deepEqual(say([computerOf(MAC, row, WHOLE, there, 0, at(9))]).slice(1), ["May be missing: anything on Mike's Mac from 02:00 to 03:00, 08:00 to 09:00.", "May be missing: 1 thread on Mike's Mac still being sent (Fix the build)."]);
  assert.equal(say([computerOf(MAC, row, WHOLE, there, 0, at(2))]).length, 1);
  // More than are named.
  const many = fine(at(14, 5), { threads: [{ why: 'left', n: 9, from: 1, some: [{ id: 't1', from: 1 }] }] });
  assert.match(say([computerOf(MAC, many, WHOLE, there)])[1]!, /9 threads on Mike's Mac not in the index yet \(Fix the build, 8 more\)/);
});

test('words not searched for, places not checked, and that there may be more', () => {
  const c = [computerOf(MAC, fine(at(14, 5)), WHOLE, none)];
  assert.deepEqual(say(c, { leftOut: ['the', 'file'] }).slice(1), ['Not searched for, as too common, single letters or too many: the, file.']);
  assert.deepEqual(say(c, { leftOutOn: [{ runnerId: c[0]!.runnerId, words: ['the'] }] }).slice(1), [`Not searched for on ${c[0]!.name}, as too common there: the.`]);
  assert.deepEqual(say(c, { leftOutOn: [{ runnerId: c[0]!.runnerId, words: ['port'], big: true }] }).slice(1), [`Not searched for on ${c[0]!.name}, as there's more of it there than one search may read: port.`]);
  const two = [c[0]!, computerOf({ runnerId: 'studio', name: 'Studio Mac' }, fine(at(14, 5)), WHOLE, none)];
  assert.deepEqual(say(two, { leftOutOn: [{ runnerId: 'studio', words: ['port'], big: true }] }).slice(1), ["Not searched for on Studio Mac, as there's more of it there than its share of one search may read (named alone in `runners`, it has all of it): port."]);
  assert.deepEqual(say(c, { more: true }).slice(1), ['There may be more: use more words, or dates.']);
  assert.deepEqual(say(c, { more: true, unsure: 4, capped: 'time' }).slice(1), ["4 more that may match couldn't be checked in time.", 'There may be more: use more words, or dates.']);
});

test('all that a search did not look at is said, each on its own', () => {
  const mac = computerOf(MAC, fine(at(14, 5)), WHOLE, none);
  const lines = (more: Partial<Searched>) => say([mac], more).slice(1);
  assert.deepEqual(lines({ unsure: 3 }), ["3 more that may match couldn't be checked."]);
  assert.deepEqual(lines({ unsure: 3, capped: 'text' }), ["3 more that may match couldn't be checked, as one search reads only so much text."]);
  assert.deepEqual(lines({ unsure: 3, capped: 'time', more: true }), ["3 more that may match couldn't be checked in time.", 'There may be more: use more words, or dates.']);
  assert.deepEqual(lines({ more: true, others: true }), ['Not every computer was searched, as there are too many: name some with `runners`.', 'There may be more: use more words, or dates.']);
  const some = Array.from({ length: 7 }, (_, i) => ({ id: `t${i}`, title: `T${i}`, at: 1 }));
  assert.deepEqual(say([{ ...mac, over: true, moved: { n: 7, some } }]).slice(1), ["Mike's Mac's index is in more pieces than one search looks in: anything there may be missing.", "May be missing: what was said before the move in 7 threads moved to Mike's Mac from another computer (T0, T1, T2, T3, T4, 2 more)."]);
  assert.match(say([{ ...mac, moved: { n: 1, more: true, some: some.slice(0, 1) } }])[1]!, /in over 1 threads? moved to .* \(T0, and more\)/);
  // The ones it looked at may not be named; or are all it has places for.
  assert.equal(say([{ ...mac, moved: { n: 0, more: true, some: [] } }])[1], "May be missing: what was said before the move in some threads moved to Mike's Mac from another computer.");
  assert.match(say([computerOf(MAC, fine(at(14, 5), { gaps: [{ from: 0, to: 0 }, { from: 0, to: 5 }] }), WHOLE, none)])[1]!, /May be missing/);
});

test("what a row said as a search began, by what it says at its end", () => {
  const row = fine(100, { at: 1, gaps: [{ from: 1, to: 2 }], threads: [{ why: 'tool', n: 3, from: 5, some: [{ id: 'a', from: 5 }, { id: 'b', from: 200 }] }], again: { threads: [{ id: 'c', n: 1 }], spans: [{ from: 3, to: 4, n: 2 }] } });
  assert.deepEqual(asOf(row, row), row);
  for (const now of [{ at: 2, off: true as const }, null]) assert.equal(asOf(row, now)?.off, true);
  assert.equal(asOf(null, { at: 2, off: true })?.off, true);
  assert.deepEqual([asOf(null, row), asOf(null, null), asOf({ at: 1, off: true }, row)], [null, null, { at: 1, off: true }]);
  assert.deepEqual(asOf({ at: 1, cant: 'reading' }, fine(9)), { at: 1, cant: 'reading' });
  // The same word: whoever's gone from it is private.
  const less = { ...row, threads: [], again: { threads: [], spans: row.again!.spans } };
  assert.deepEqual(asOf(row, less), { ...row, threads: [{ ...row.threads![0]!, n: 1, some: [] }], again: less.again });
  // Another: the time of theirs that was missing.
  const anew = asOf(row, fine(300, { at: 9 }), { threads: [{ id: 'd', n: 7 }], spans: [] })!;
  assert.deepEqual([anew.to, anew.gaps, anew.threads![0]!.n, anew.again!.threads, anew.again!.spans, anew.again!.many !== undefined], [100, [{ from: 1, to: 2 }, { from: 5, to: 100 }], 1, [{ id: 'd', n: 7 }], row.again!.spans, true]);
  assert.deepEqual(asOf(row, row, { threads: [], spans: [{ from: 8, to: 9, n: 8 }] })!.again!.spans, [{ from: 3, to: 4, n: 2 }, { from: 8, to: 9, n: 8 }]);
  assert.equal(asOf(fine(1), fine(1), { threads: [], spans: [], many: 4 })!.again!.many, 4);
  assert.equal(asOf(fine(1, { again: { threads: [], spans: [], many: 2 } }), fine(1))!.again!.many, 2);
});
