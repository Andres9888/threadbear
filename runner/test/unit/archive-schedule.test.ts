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
import { tmpDir } from '../helpers/tmp.ts';
import { FakeBackend } from '../helpers/archive-text-backend.ts';
import { convexSegments } from '../helpers/segment-backend.ts';
import { ArchiveIndex } from '../../src/archive-index.ts';
import { ArchiveSearch, type IndexedThread } from '../../src/archive-search.ts';
import { cut, layout, periodSpan, plan, type Period } from '../../src/archive-periods.ts';
import { nextDue, waitAfter, waits, type PeriodState } from '../../src/archive-schedule.ts';
import type { Live } from '../../src/archive-put.ts';
import { partsReader, SegmentReader } from '../../src/archive-segment.ts';
import type { ArchiveTextBackend } from '../../src/archive-upload.ts';
import { KnownValues } from '../../src/secret-values.ts';
import { nullLogger } from '../../src/log.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const A = '11111111-aaaa-4000-8000-000000000001';
const B = '22222222-bbbb-4000-8000-000000000002';
const span = periodSpan;
const spans = (ps: readonly Period[]) => ps.map(span);

// ---- what's due (pure)

const NOW = Date.UTC(2026, 11, 22, 12);
// plan(NOW)'s periods, all covered and clean, and Convex holding each.
function quiet(now = NOW): { periods: PeriodState[]; live: Live } {
  const periods = plan(now).map((p): PeriodState => ({ ...p, covered: true, held: true, put: { at: now - 7 * DAY, bytes: 1 << 20 } }));
  return { periods, live: { segments: periods.map((p, i) => ({ id: `s${i}`, t0: p.t0, t1: p.t1 })), more: false } };
}
const at = (q: { periods: PeriodState[] }, name: string) => q.periods.find((p) => span(p) === name)!;
const due = (q: { periods: PeriodState[]; live: Live }, now = NOW) => {
  const d = nextDue(q.periods, q.live, now);
  return d && span(d.period);
};
const TODAY = '2026-12-22..now';
const BLOCK = '2026-12-15..2026-12-22';
const NOV = '2026-11-01..2026-12-01';
const OCT = '2026-10-01..2026-11-01';

test('S7: nothing dirty and everything covered: nothing due, ever', () => {
  const q = quiet();
  for (let h = 0; h < 24 * 7; h++) assert.equal(due(q, NOW + h * HOUR), undefined);
});

test('S7: today, dirty: every 15 minutes, 3 a MiB once it is over 5, 2 hours at the most', () => {
  for (const [mib, minutes] of [[1, 15], [5, 15], [10, 30], [20, 60], [64, 120]] as const) {
    const q = quiet();
    Object.assign(at(q, TODAY), { dirt: { since: NOW, at: NOW }, put: { at: NOW, bytes: mib << 20 } });
    assert.equal(due(q, NOW + minutes * MIN - 1), undefined, `${mib} MiB, just before`);
    assert.equal(due(q, NOW + minutes * MIN), TODAY, `${mib} MiB`);
  }
});

test('S7: a build that found nothing to put, just now: new text in today goes at once', () => {
  const q = quiet();
  at(q, TODAY).dirt = { since: NOW, at: NOW };
  at(q, TODAY).put = { at: NOW - MIN, bytes: 1 };
  assert.equal(due(q), undefined);
  at(q, TODAY).put = { at: NOW - MIN, bytes: 0 };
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
  // Threads still being read in: a drop goes all the same, nothing else does.
  assert.equal(span(nextDue(q.periods, q.live, NOW + 10 * MIN, true)!.period), NOV);
  at(q, NOV).put = { at: NOW, bytes: 1 };
  assert.equal(nextDue(q.periods, q.live, NOW + 14 * MIN, true), undefined);
  assert.equal(due(q, NOW + 14 * MIN), TODAY);
  assert.equal(due(q, NOW + 15 * MIN), NOV);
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

test('S7: a failure waits 10 minutes, doubling to 6 hours; a drop since ends it (not in the first 5 minutes); no room waits an hour, whatever is dropped; a clock set back holds nothing up', () => {
  assert.deepEqual([1, 2, 3, 6, 7, 40].map((n) => (waitAfter(n, 0, 0).until / MIN)), [10, 20, 40, 320, 360, 360]);
  assert.equal(waitAfter(9, 0, 0, { all: true }).until, HOUR, "not one period's own: an hour at most");
  const w = waitAfter(3, NOW, 7);
  assert.equal(waits(w, NOW + 40 * MIN - 1), true);
  assert.equal(waits(w, NOW + 40 * MIN), false);
  assert.equal(waits(w, NOW + 6 * MIN, 7), true, 'a drop it knew of');
  assert.equal(waits(w, NOW + 6 * MIN, 8), false, 'one since');
  assert.equal(waits(w, NOW + 5 * MIN - 1, 8), true);
  const room = waitAfter(0, NOW, 7, { room: true });
  assert.equal(waits(room, NOW + HOUR - 1, 8), true);
  assert.equal(waits(room, NOW + HOUR, 8), false);
  assert.equal(waits(w, NOW - 1), false);
  const q = quiet();
  Object.assign(at(q, NOV), { dirt: { since: NOW, at: NOW, drop: { since: NOW, seq: 8 } }, wait: room });
  assert.equal(due(q, NOW + 30 * MIN), undefined);
  at(q, NOV).wait = w;
  assert.equal(due(q, NOW + 30 * MIN), NOV);
  // The last put, or the dirt, ahead of a clock set back: long ago, not to come.
  at(q, NOV).wait = undefined;
  at(q, NOV).put = { at: NOW + DAY, bytes: 1 };
  assert.equal(due(q, NOW + 2 * MIN), NOV);
});

test('S7: a period needing a newer one put first brings only that one, and is passed over while that one waits', () => {
  const q = quiet();
  // Yesterday's today still live, reaching past the block's end; today's own segment live as well: nothing needed.
  q.live.segments.push({ id: 'old', t0: Date.UTC(2026, 11, 21), t1: null });
  q.live.segments.sort((x, y) => x.t0 - y.t0);
  at(q, BLOCK).covered = false;
  assert.deepEqual(spans(nextDue(q.periods, q.live, NOW)!.order), [BLOCK]);
  // None of today's: today before it.
  q.live.segments = q.live.segments.filter((s) => s.t0 !== Date.UTC(2026, 11, 22));
  assert.deepEqual(spans(nextDue(q.periods, q.live, NOW)!.order), [TODAY, BLOCK]);
  at(q, TODAY).wait = waitAfter(0, NOW - 1, 0, { room: true });
  assert.equal(due(q), undefined);
});

test("S7: Convex holding more live segments than it lists: only periods wholly within the list, so the ones left over there go and the list is whole again", () => {
  // A year and a half of a today a day, never replaced: 550 live, the oldest 512 listed.
  let all = Array.from({ length: 550 }, (_, i) => ({ id: `d${i}`, t0: NOW - 12 * HOUR - (549 - i) * DAY, t1: null as number | null }));
  const list = (): Live => ({ segments: all.slice(0, 512), more: all.length > 512 });
  const periods = plan(NOW).map((p): PeriodState => ({ ...p, covered: false, held: true }));
  let n = 0;
  const partial = list().more;
  assert.ok(partial);
  for (let i = 0; i < 500; i++) {
    const live = list();
    const d = nextDue(periods, live, NOW);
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

test('S7: a month too big keeps its week blocks, a week its days, a day its halves, today open-ended still; what holds a big span is big too; every cut covers its period exactly', () => {
  const iso = (t: string) => Date.parse(`${t}Z`);
  const now = Date.UTC(2027, 0, 3, 9);
  const dec = { t0: iso('2026-12-01T00:00:00'), t1: iso('2027-01-01T00:00:00') };
  assert.deepEqual(spans(cut(dec)), ['2026-12-01..2026-12-08', '2026-12-08..2026-12-15', '2026-12-15..2026-12-22', '2026-12-22..2026-12-29', '2026-12-29..2027-01-01']);
  // The blocks it had while it was open, so their segments stay.
  assert.deepEqual(spans(plan(Date.UTC(2026, 11, 31, 9))).slice(-6, -2), spans(cut(dec)).slice(0, 4));
  assert.equal(cut({ t0: Date.UTC(2026, 1, 1), t1: Date.UTC(2026, 2, 1) }).length, 4, 'February has no fifth');
  const day = { t0: iso('2026-12-08T00:00:00'), t1: iso('2026-12-09T00:00:00') };
  const big = [day];
  const laid = layout(now, big);
  assert.deepEqual(spans(laid.filter((p) => p.t0 >= dec.t0)).slice(0, 5), ['2026-12-01..2026-12-08', '2026-12-08..2026-12-08T12:00:00', '2026-12-08T12:00:00..2026-12-09', '2026-12-09..2026-12-10', '2026-12-10..2026-12-11']);
  assert.ok(spans(laid).includes('2026-12-15..2026-12-22'), 'a week with none stays whole');
  // Today: halved as it was, and the same when it's yesterday.
  const t0 = Date.UTC(2027, 0, 3);
  assert.deepEqual(spans(layout(now, [{ t0, t1: t0 + DAY }]).slice(-2)), ['2027-01-03..2027-01-03T12:00:00', '2027-01-03T12:00:00..now']);
  assert.deepEqual(spans(layout(now + DAY, [{ t0, t1: t0 + DAY }]).slice(-3)), ['2027-01-03..2027-01-03T12:00:00', '2027-01-03T12:00:00..2027-01-04', '2027-01-04..now']);
  // No gap or overlap, however much is big; and it ends (seconds can't be cut).
  const many = [day, { t0: day.t0, t1: day.t0 + 1000 }, { t0: 0, t1: 1000 }, { t0, t1: t0 + 1000 }];
  const all = layout(now, many);
  assert.equal(all[0]!.t0, 0);
  assert.equal(all.at(-1)!.t1, null);
  for (let i = 1; i < all.length; i++) assert.equal(all[i]!.t0, all[i - 1]!.t1);
  assert.deepEqual(cut({ t0: day.t0, t1: day.t0 + 1000 }), []);
  assert.deepEqual(layout(now), plan(now));
});

// ---- what the index stores

const user = (text: string) => ({ type: 'user.message', text, images: [] });
const turnEnd = { type: 'turn.completed', turnId: 't' };
class Thread {
  seq = 0;
  file: string;
  id: string;
  constructor(dir: string, id: string) {
    this.id = id;
    this.file = path.join(dir, id, 'events.ndjson');
    fs.mkdirSync(path.join(dir, id, 'blobs'), { recursive: true });
  }
  add(ts: number, ...evs: Record<string, unknown>[]): number {
    for (const e of evs) fs.appendFileSync(this.file, JSON.stringify({ seq: ++this.seq, ts: new Date(ts).toISOString(), threadId: this.id, ...e }) + '\n');
    return this.seq;
  }
}
function openIndex() {
  const home = tmpDir();
  const threadsDir = path.join(home, 'threads');
  const clock = { now: NOW };
  const dbFile = path.join(home, 'archive-search', 'index.db');
  const known = new KnownValues({ env: {}, folders: false });
  const make = () => {
    const x = new ArchiveIndex({ dbFile, threadsDir, scrub: (t) => t, holdMs: 0, clock: () => clock.now });
    x.noteValues(known.values());
    return x;
  };
  const index = make();
  const catchUp = (id: string, cuts: { from: number; to: number }[] = []) => {
    while (!index.catchUp(id, cuts, 1000).done);
  };
  const state = (name: string, live: Period[] = []) => index.periodStates(live).periods.find((p) => span(p) === name)!;
  return { index, threadsDir, clock, catchUp, state, make };
}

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
  const o = openIndex();
  const day = Math.floor(NOW / DAY);
  o.index.db.prepare('INSERT INTO dirt(day, dseq) VALUES (?, 5)').run(day);
  o.index.db.exec("UPDATE meta SET value = '5' WHERE key = 'dseq'");
  assert.deepEqual(o.state(TODAY).dirt, { since: 0, at: 0, drop: { since: 0, seq: 5 } });
  const t = new Thread(o.threadsDir, A);
  t.add(NOW, user('one'));
  o.catchUp(A);
  o.index.confirm([{ id: A, through: 1, rev: 1, holes: [] }]);
  assert.deepEqual(o.state(TODAY).dirt, { since: 0, at: NOW, drop: { since: 0, seq: 5 } });
});

test("S7: a day cut into pieces: each piece's put cleans only its own, the day goes clean once all have been, and new text dirties each again", () => {
  const o = openIndex();
  const t = new Thread(o.threadsDir, A);
  const day = Date.UTC(2026, 11, 22);
  t.add(day + HOUR, user('morning'));
  t.add(day + 11 * HOUR, user('noon'));
  o.catchUp(A);
  o.index.confirm([{ id: A, through: 2, rev: 1, holes: [] }]);
  assert.equal(o.index.noteBig(o.state(TODAY)), true);
  const [am, pm] = ['2026-12-22..2026-12-22T12:00:00', '2026-12-22T12:00:00..now'];
  const dirty = () => spans(o.index.dirtyPeriods());
  assert.deepEqual(dirty(), [am, pm]);
  const seq = o.index.lastTouch();
  o.index.buildDone([{ ...o.state(pm!), bytes: 0 }], seq);
  assert.deepEqual(dirty(), [am]);
  assert.deepEqual([o.state(am!).dirt !== undefined, o.state(pm!).dirt], [true, undefined]);
  o.index.buildDone([{ ...o.state(am!), bytes: 9 }], seq);
  assert.deepEqual(dirty(), []);
  assert.equal(o.index.db.prepare('SELECT count(*) AS n FROM dirt').get()!.n, 0);
  o.index.confirm([{ id: A, through: 2, rev: 2, holes: [] }]);
  assert.deepEqual(dirty(), [am, pm]);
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
  o.index.buildDone([{ ...o.state(BLOCK), bytes: 0 }], o.index.lastTouch());
  assert.equal(covered([]), true, 'built, and it had no words');
});

// ---- end to end

const meta = (id: string): IndexedThread => ({ id, title: id.slice(0, 4), cwd: '/tmp/repo', lastActivityAt: new Date(0).toISOString() });
async function until(f: () => Promise<boolean> | boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (await f()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail(what);
}

type Put = { span: string; at: number; words: boolean; replaced: number };
type Extra = { start?: number; tickMs?: number; maxSegment?: number; kept?: () => string[]; stuck?: () => string[]; handingOver?: () => string | undefined };
// The runner's side over a clock that runs on from `start`, moved by
// `advance`: the worker reads how far ahead it is from a file.
async function runner(extra: Extra = {}) {
  const home = tmpDir();
  const threadsDir = path.join(home, 'threads');
  const clockFile = path.join(tmpDir(), 'ahead');
  let ahead = (extra.start ?? NOW) - Date.now();
  const write = () => {
    fs.writeFileSync(`${clockFile}.tmp`, String(ahead));
    fs.renameSync(`${clockFile}.tmp`, clockFile);
  };
  write();
  const now = () => Date.now() + ahead;
  const src = new URL('../../src/', import.meta.url).href;
  const workerFile = path.join(tmpDir(), 'worker.mjs');
  fs.writeFileSync(workerFile, `import fs from 'node:fs';\nconst real = Date.now;\nDate.now = () => real() + Number(fs.readFileSync(${JSON.stringify(clockFile)}, 'utf8'));\nawait import('${src}archive-worker.ts');\n`);
  const cs = await convexSegments();
  const be = new FakeBackend();
  const recs = new Map<string, IndexedThread>([[A, meta(A)], [B, meta(B)]]);
  const threads: Record<string, Thread> = { [A]: new Thread(threadsDir, A), [B]: new Thread(threadsDir, B) };
  const puts: Put[] = [];
  const said: string[] = [];
  const sw = { on: true, sync: true, segments: true, owner: true, tooOld: false };
  cs.hooks.put = (a) => (puts.push({ span: span(a.span), at: now(), words: Boolean(a.segment), replaced: a.replaces.length }), undefined);
  const kinds: string[] = [];
  const known = { now: new KnownValues({ env: {}, folders: false }) };
  const make = () => {
    const s = new ArchiveSearch({
      home,
      log: { ...nullLogger, warn: (m: string, x?: object) => void said.push(`${m} ${JSON.stringify(x ?? {})}`) },
      on: () => sw.on,
      known: known.now,
      scrub: (t) => t,
      threads: () => [...recs.values()],
      thread: (id) => recs.get(id),
      ids: () => [...recs.keys()],
      now,
      script: new URL(`file://${workerFile}`),
      limits: { tickMs: extra.tickMs ?? 3_600_000, putRetryMs: 0, ...(extra.maxSegment ? { buildMaxSegment: extra.maxSegment } : {}) },
      ...(extra.kept ? { kept: extra.kept } : {}),
      ...(extra.stuck ? { stuck: extra.stuck } : {}),
      ...(extra.handingOver ? { handingOver: extra.handingOver } : {}),
      text: {
        backend: (): ArchiveTextBackend | 'tooOld' | undefined =>
          !sw.sync ? undefined : sw.tooOld ? 'tooOld' : { ...be.api, runnerId: 'laptop000001', nums: async (ids) => ids.map((threadId) => ({ threadId, num: threadId === A ? 1 : 2 })), ...(sw.segments && sw.owner ? { segments: cs.api } : {}), ...(sw.owner ? {} : { segmentsOwnerOnly: true as const }) },
        sha256: (x) => crypto.createHash('sha256').update(x).digest('hex'),
      },
    });
    const inner = s as unknown as { index: { ready: boolean; call: <T>(ask: unknown, ms: number) => Promise<T> }; ensure: () => Promise<void> };
    return { s, inner };
  };
  const c = { ...make(), known, cs, be, recs, puts, said, sw, kinds, now };
  const up = async () => {
    c.s.start();
    await until(() => c.inner.index.ready, 'the worker up');
    const call = c.inner.index.call.bind(c.inner.index);
    c.inner.index.call = (ask, ms) => (kinds.push((ask as { kind: string }).kind), call(ask, ms));
  };
  await up();
  const advance = (ms: number) => ((ahead += ms), write());
  // What's in Convex of the thread's text: all of it.
  const uploaded = async (id: string) => {
    await until(async () => {
      await c.s.range(id, { fromSeq: Math.max(1, threads[id]!.seq - 1) });
      await c.s.uploadNow();
      return (be.stored.get(id)?.throughSeq ?? -1) >= threads[id]!.seq;
    }, 'uploaded');
    await until(async () => (await c.inner.index.call<{ pending: number }>({ kind: 'status' }, 10_000)).pending === 0, 'nothing pending');
  };
  return Object.assign(c, {
    home,
    threads,
    advance,
    uploaded,
    // Words said now (or at `ts`) and uploaded.
    say: async (id: string, words: string, ts = now()) => {
      threads[id]!.add(ts, user(words), turnEnd);
      await uploaded(id);
    },
    // The time going on for `ms`, the schedule asked every `step`: the puts made.
    pass: async (ms = 0, step = 5 * MIN) => {
      const from = puts.length;
      await c.s.scheduleNow();
      for (let t = 0; t < ms; t += step) {
        advance(step);
        await c.s.scheduleNow();
      }
      return puts.slice(from);
    },
    live: async () => spans((await cs.live()).segments),
    builds: () => kinds.filter((k) => k === 'buildStart').length,
    restart: async () => {
      await c.s.close();
      Object.assign(c, make());
      await up();
    },
    // The live segments that answer for a word: each reaching to the next one's start.
    find: async (word: string) => {
      const out: string[] = [];
      for (const x of (await cs.live()).segments) {
        const files = cs.b.rows('archiveSegmentFiles').filter((f) => f.segmentId === x.id).sort((p, q) => p.part - q.part);
        const seg = await SegmentReader.open(partsReader(async (part, start, end) => new Uint8Array(cs.blobs.get(files[part]!.storageId)!.subarray(start, end))));
        if (await seg.lookup(word)) out.push(span(x));
      }
      return out;
    },
  });
}
type Runner = Awaited<ReturnType<typeof runner>>;
async function using(extra: Extra, f: (c: Runner) => Promise<void>): Promise<void> {
  const c = await runner(extra);
  try {
    await f(c);
  } finally {
    await c.s.close();
  }
}
const spanOf = (ps: Put[]) => ps.map((p) => p.span);
const minutesApart = (ps: Put[]) => ps.slice(1).map((p, i) => Math.round((p.at - ps[i]!.at) / MIN));

test('S7: the first run puts every period with text, newest first; then today every 15 minutes while there is new text, and nothing while there is none', () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 9, 5), user('october'));
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('november'));
    c.threads[A]!.add(Date.UTC(2026, 11, 9), user('second'));
    c.threads[A]!.add(Date.UTC(2026, 11, 16), user('block'));
    await c.say(A, 'today');
    // Its text is still arriving: Convex hears of nothing yet but today.
    assert.deepEqual((await c.pass()).map((p) => p.span), [TODAY]);
    const first = await c.pass(20 * MIN);
    assert.deepEqual(first.map((p) => p.span), [BLOCK, '2026-12-08..2026-12-15', NOV, OCT]);
    assert.deepEqual(await c.live(), [OCT, NOV, '2026-12-08..2026-12-15', BLOCK, TODAY]);
    for (const w of ['october', 'november', 'second', 'block', 'today']) assert.equal((await c.find(w)).length, 1, w);
    // Busy: a message every 5 minutes for two hours.
    const at = c.puts.length;
    for (let i = 0; i < 24; i++) {
      await c.say(A, `busy${i}`);
      await c.pass(5 * MIN);
    }
    const busy = c.puts.slice(at);
    assert.ok(busy.every((p) => p.span === TODAY && p.replaced === 1));
    assert.ok(minutesApart(busy).every((m) => m >= 15 && m <= 20), JSON.stringify(minutesApart(busy)));
    await c.pass(15 * MIN);
    assert.deepEqual(await c.find('busy23'), [TODAY]);
    assert.equal(c.cs.calls.filter((x) => x === 'liveSegments').length, 1, 'each put known of without asking again');
    const built = c.builds();
    assert.deepEqual(await c.pass(6 * HOUR, 15 * MIN), []);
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
    for (let i = 0; i < 4; i++) {
      // The upload's own looks go on too (Convex's marks read again each hour).
      for (let h = 0; h < 48; h++) {
        assert.deepEqual(await c.pass(HOUR, HOUR), []);
        await c.s.uploadNow();
      }
      if (i < 3) await c.restart();
    }
    assert.equal(c.builds(), built);
    assert.ok(listed() - before <= 40, `${listed() - before} listings`);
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
  using({ start: Date.UTC(2026, 11, 14, 20) }, async (c) => {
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
    const puts = await c.pass(HOUR, 15 * MIN);
    assert.deepEqual(puts.map((p) => p.span), ['2026-12-17..now', '2026-12-08..2026-12-15']);
    assert.deepEqual(await c.live(), ['2026-12-01..2026-12-08', '2026-12-08..2026-12-15', '2026-12-17..now']);
    for (const w of [...had, 'after']) assert.equal((await c.find(w)).length, 1, w);
  }));

// The words of A's first event in an older period cut out of it (a rewind), and gone from Convex.
async function cutFirst(c: Runner, to = 1): Promise<void> {
  c.recs.set(A, { ...c.recs.get(A)!, rewinds: [{ from: 1, to }] });
  await c.s.range(A, { fromSeq: to + 1 });
  await c.uploaded(A);
}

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
    assert.deepEqual((await c.pass(10 * MIN)).map((p) => p.span), [NOV]);
    assert.deepEqual(await c.find('latecomer'), [NOV]);
  }));

test('S7: Convex refusing a period: tried again after 10 minutes, then 20, 40; a drop in it since is tried without waiting; the others go on; said once', () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('secretword'), user('november'));
    await c.say(A, 'today');
    const count = c.cs.hooks.put!;
    let refuse = true;
    c.cs.hooks.put = (a, n) => (void count(a, n), refuse && span(a.span) === NOV ? { answer: { refused: 'front', message: 'no' } } : undefined);
    const listed = () => c.cs.calls.filter((x) => x === 'liveSegments').length;
    await c.pass(15 * MIN);
    assert.equal(listed(), 1 + c.puts.filter((p) => p.span === NOV).length, 'what is live asked again after each');
    await c.pass(4 * HOUR);
    const nov = () => c.puts.filter((p) => p.span === NOV);
    assert.deepEqual(minutesApart(nov()).slice(0, 4), [10, 20, 40, 80]);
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

test('S7: no room in Convex: the period waits an hour at a time, a drop in it no sooner, its changes kept; the rest go on; it goes once there is room', () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('secretword'), user('november'));
    await c.say(A, 'today');
    let full = true;
    const asked: number[] = [];
    c.cs.hooks.ticket = () => {
      if (!full) return undefined;
      asked.push(c.now());
      return { throw: Object.assign(new Error('No room for the archive index now'), { data: { kind: 'retryLater' } }) };
    };
    await c.pass(20 * MIN);
    assert.equal(asked.length, 2, 'today and November, once each');
    await cutFirst(c);
    await c.pass(35 * MIN);
    assert.equal(asked.length, 2, 'the drop waits too');
    await c.pass(3 * HOUR);
    assert.ok(asked.length >= 6 && asked.length <= 9, `${asked.length} asked`);
    assert.deepEqual(await c.live(), []);
    full = false;
    await c.pass(65 * MIN);
    assert.deepEqual(await c.live(), [NOV, TODAY]);
    assert.deepEqual(await c.find('secretword'), []);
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
    assert.deepEqual(c.puts.map((p) => p.span), [TODAY, NOV]);
    assert.ok(stopped);
    c.cs.hooks.ticket = undefined;
    await c.restart();
    const rest = await c.pass(5 * MIN, MIN);
    assert.deepEqual(rest.map((p) => p.span), ['2026-09-01..2026-10-01']);
    assert.deepEqual((await c.pass(10 * MIN, MIN)).map((p) => p.span), [OCT]);
    assert.deepEqual(await c.pass(HOUR), []);
  }));

test('S7: a period too big for a segment is cut until each piece fits, all of its text findable; no piece is built again while nothing changes; a month with one keeps its weeks', () =>
  // A segment is 2 MiB of dictionary at the least; past it, room for the postings of one of the thirds below, not of two.
  using({ start: Date.UTC(2026, 11, 30, 23), maxSegment: 2_101_248 + 24_000 }, async (c) => {
    const words = (k: string) => Array.from({ length: 100 }, (_, i) => `${k}word${i}`).join(' ');
    c.threads[A]!.add(Date.UTC(2026, 11, 3), user('week'));
    for (const [k, h] of [['x', 1], ['y', 7], ['z', 13]] as const) for (let i = 0; i < 50; i++) c.threads[A]!.add(Date.UTC(2026, 11, 9, h, i), user(words(k)));
    await c.say(A, 'today');
    await c.pass(30 * MIN);
    const all = async () => {
      for (const k of ['x', 'y', 'z']) for (const i of [0, 99]) assert.equal((await c.find(`${k}word${i}`)).length, 1, `${k}${i}`);
    };
    await all();
    assert.deepEqual(await c.live(), ['2026-12-01..2026-12-08', '2026-12-09..2026-12-09T06:00:00', '2026-12-09T06:00:00..2026-12-09T12:00:00', '2026-12-09T12:00:00..2026-12-10', '2026-12-30..now']);
    let built = c.builds();
    assert.deepEqual(await c.pass(25 * MIN), []);
    assert.equal(c.builds(), built);
    // The month's end: not one segment, and its weeks and pieces stay as they are.
    const puts = await c.pass(3 * DAY, HOUR);
    assert.deepEqual(puts.map((p) => p.span), ['2026-12-29..2026-12-31']);
    await all();
    assert.deepEqual(await c.find('week'), ['2026-12-01..2026-12-08']);
    built = c.builds();
    assert.deepEqual(await c.pass(2 * DAY, HOUR), []);
    assert.equal(c.builds(), built);
    assert.deepEqual(c.said.filter((m) => m.includes('not put')), []);
  }));

for (const what of ['the experiment', 'sync', 'an older backend (the archive)', 'an older backend (its segments)', 'a runner key', 'a handover', "another runner's threads still coming over"] as const) {
  test(`S7: off by ${what}: no build and no call; on again, it goes on; switched off mid-put, it stops there`, async () => {
    let handing: string | undefined;
    let kept: string[] = [];
    await using({ handingOver: () => handing, kept: () => kept }, async (c) => {
      const flip = (off: boolean) => {
        if (what === 'the experiment') c.sw.on = !off;
        if (what === 'sync') c.sw.sync = !off;
        if (what === 'an older backend (the archive)') c.sw.tooOld = off;
        if (what === 'an older backend (its segments)') c.sw.segments = !off;
        if (what === 'a runner key') c.sw.owner = !off;
        if (what === 'a handover') handing = off ? 'handing over' : undefined;
        if (what === "another runner's threads still coming over") kept = off ? [B] : [];
      };
      c.threads[A]!.add(Date.UTC(2026, 10, 5), user('november'));
      await c.say(A, 'today');
      c.advance(20 * MIN);
      flip(true);
      const asked = c.kinds.length;
      await c.pass(2 * HOUR);
      assert.deepEqual(c.cs.calls, []);
      assert.deepEqual(c.kinds.slice(asked), [], 'nor the index asked');
      assert.deepEqual(c.said, []);
      flip(false);
      // Off again as today's part goes up: no putSegment, no other period.
      c.cs.hooks.upload = () => (flip(true), undefined);
      await c.pass();
      assert.deepEqual(c.puts, []);
      assert.deepEqual(c.cs.calls, ['liveSegments', 'indexUploadUrl', 'upload']);
      flip(false);
      c.cs.hooks.upload = undefined;
      await c.pass();
      assert.deepEqual(spanOf(c.puts), [TODAY, NOV], 'at once: being stopped is no failure');
      assert.deepEqual(c.said, []);
    });
  });
}

test("S7: a thread a dead runner left that couldn't be taken in holds nothing up; one still coming over beside it does", async () => {
  let kept = [B, A];
  await using({ kept: () => kept, stuck: () => [B] }, async (c) => {
    await c.say(A, 'today');
    assert.deepEqual(await c.pass(), []);
    kept = [B];
    assert.deepEqual(spanOf(await c.pass()), [TODAY]);
  });
});

test('S7: a build asked for and the schedule never run together: each leaves the other be', () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('november'));
    await c.say(A, 'today');
    c.advance(20 * MIN);
    let during: Promise<void> | undefined;
    c.cs.hooks.upload = async () => {
      during ??= c.s.scheduleNow();
      await during;
      return undefined;
    };
    const r = await c.s.build({ upload: true });
    assert.ok('periods' in r && !r.gaveUp, JSON.stringify(r));
    assert.equal(c.kinds.filter((k) => k === 'buildDue').length, 0);
    assert.deepEqual(await c.pass(HOUR), [], 'nothing left for it');
    await c.say(A, 'more');
    let refused = '';
    c.cs.hooks.upload = async () => {
      await c.s.build().catch((e: Error) => (refused = e.message));
      return undefined;
    };
    assert.equal((await c.pass()).length, 1);
    assert.match(refused, /building one on its own just now/);
  }));

test("S7: never in a start's hold: with a secret value known before not read yet, nothing is asked of Convex; it goes once it is", () =>
  using({}, async (c) => {
    const value = 'Vq5mK2wR8xP3tN7zL4bH';
    c.known.now.adopt([value]);
    await c.say(A, `today ${value}`);
    c.known.now = new KnownValues({ env: {}, folders: false });
    await c.restart();
    const asked = c.cs.calls.length;
    assert.deepEqual(await c.pass(HOUR), []);
    assert.equal(c.cs.calls.length, asked);
    c.known.now.adopt([value]);
    (c.s as unknown as { sendValues(): void }).sendValues();
    assert.deepEqual(spanOf(await c.pass()), [TODAY]);
    assert.deepEqual(await c.find(value.toLowerCase()), []);
  }));

test('S7: the first run after an update, its dirt from before S7: newest first all the same', () =>
  using({}, async (c) => {
    for (const m of [8, 9, 10]) c.threads[A]!.add(Date.UTC(2026, m, 5), user(`month${m}`));
    await c.say(A, 'today');
    await c.s.close();
    const db = new DatabaseSync(path.join(c.home, 'archive-search', 'index.db'));
    db.exec('UPDATE dirt SET kind = NULL, dropped = NULL, since = NULL, at = NULL, drop_at = NULL');
    db.close();
    await c.restart();
    assert.deepEqual(spanOf(await c.pass()), [TODAY, NOV, OCT, '2026-09-01..2026-10-01']);
  }));

test("S7: a period that keeps failing on Convex's own answers waits by itself, the others going on in the same pass", () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('november'));
    c.threads[A]!.add(Date.UTC(2026, 11, 16), user('block'));
    await c.say(A, 'today');
    const count = c.cs.hooks.put!;
    c.cs.hooks.put = (a, n) => (void count(a, n), span(a.span) === BLOCK ? { answer: { refused: 'stale', message: 'changed' } } : undefined);
    c.advance(20 * MIN);
    await c.pass();
    assert.deepEqual([...new Set(spanOf(c.puts))], [TODAY, BLOCK, NOV]);
    assert.deepEqual(await c.live(), [NOV, TODAY]);
  }));

test('S7: a newer period Convex refuses: the older one that needs it first is not built for nothing', () =>
  using({ start: Date.UTC(2026, 11, 21, 23) }, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 11, 21, 22), user('secretword'), user('monday'));
    await c.uploaded(A);
    await c.pass(20 * MIN);
    assert.deepEqual(await c.live(), ['2026-12-21..now']);
    c.advance(HOUR);
    await c.say(B, 'today');
    await cutFirst(c);
    c.advance(5 * MIN);
    const count = c.cs.hooks.put!;
    let refuse = true;
    c.cs.hooks.put = (a, n) => (void count(a, n), refuse ? { answer: { refused: 'front', message: 'no' } } : undefined);
    const built = c.builds();
    // The block's drop is the most pressing, today first for it.
    assert.deepEqual(spanOf(await c.pass()), [TODAY]);
    assert.equal(c.builds() - built, 1);
    refuse = false;
    assert.deepEqual(spanOf(await c.pass(25 * MIN)), [TODAY, BLOCK]);
    assert.deepEqual(await c.find('secretword'), []);
    assert.deepEqual(await c.find('monday'), [BLOCK]);
  }));

test('S7: today, already put, grown too big: its pieces go newest first in one pass, none failing, everything findable', () =>
  using({ start: Date.UTC(2026, 11, 22, 11), maxSegment: 2_101_248 + 24_000 }, async (c) => {
    const words = (k: string) => Array.from({ length: 100 }, (_, i) => `${k}word${i}`).join(' ');
    const t0 = Date.UTC(2026, 11, 22);
    for (let i = 0; i < 50; i++) c.threads[A]!.add(t0 + HOUR + i * 1000, user(words('x')));
    await c.uploaded(A);
    assert.deepEqual(spanOf(await c.pass()), [TODAY]);
    c.advance(2 * HOUR);
    for (let i = 0; i < 50; i++) c.threads[A]!.add(t0 + 13 * HOUR + i * 1000, user(words('y')));
    await c.uploaded(A);
    const built = c.builds();
    assert.deepEqual(spanOf(await c.pass()), ['2026-12-22T12:00:00..now', '2026-12-22..2026-12-22T12:00:00']);
    assert.equal(c.builds() - built, 3);
    assert.deepEqual(c.said, []);
    for (const w of ['xword0', 'xword99', 'yword0', 'yword99']) assert.equal((await c.find(w)).length, 1, w);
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

test('S7: while the index still reads threads in, no period is built short of them; once read, it goes', () =>
  using({}, async (c) => {
    await c.say(A, 'today');
    await c.s.close();
    const line = (seq: number) => JSON.stringify({ seq, ts: new Date(NOW - 40 * DAY).toISOString(), threadId: B, ...user(`${'long words here '.repeat(40)}${seq}`) }) + '\n';
    fs.writeFileSync(c.threads[B]!.file, Array.from({ length: 8000 }, (_, i) => line(i + 1)).join(''));
    await c.restart();
    const pending = async () => (await c.inner.index.call<{ pending: number }>({ kind: 'status' }, 60_000)).pending;
    assert.deepEqual(await c.pass(), []);
    assert.ok((await pending()) > 0, 'read too soon to tell');
    for (let i = 0; i < 1200 && (await pending()); i++) await new Promise((r) => setTimeout(r, 25));
    assert.equal(await pending(), 0);
    assert.deepEqual(spanOf(await c.pass()), [TODAY]);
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
    await c.pass(9 * MIN, MIN);
    assert.equal(c.builds(), built);
    assert.equal((await c.pass(3 * MIN, MIN)).length, 1);
  }));
