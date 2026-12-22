// The put sequence's plan (archive-put.ts): which live segments a put
// replaces, the order periods go in (newest first, R3), and that no step of
// a midnight or a month end leaves time no live segment covers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leavesGap, putId, putOrder, putPeriod, replacesFor, type Live, type LiveSegment, type PutAnswer, type SegmentBackend } from '../../src/archive-put.ts';
import { plan, type Period } from '../../src/archive-periods.ts';

const H = 3_600_000;
const seg = (p: Period, i: number): LiveSegment => ({ id: `s${i}`, t0: p.t0, t1: p.t1 });

// Whether the live segments cover [0, ∞) with no hole.
function covered(live: LiveSegment[]): boolean {
  let at = 0;
  for (;;) {
    const reach = live.filter((s) => s.t0 <= at && (s.t1 === null || s.t1 > at)).map((s) => s.t1);
    if (!reach.length) return false;
    if (reach.includes(null)) return true;
    at = Math.max(...(reach as number[]));
  }
}

// Every period of plan(before) live, then plan(after)'s `dirty` put in
// putOrder's order, each replacing exactly the live segments starting in it
// (refused where leavesGap says so): covered after every step.
function rollover(before: number, after: number, dirty: (p: Period) => boolean): { steps: number; live: LiveSegment[] } {
  let live = plan(before).map(seg);
  assert.ok(covered(live));
  const layout = plan(after);
  const order = putOrder(layout.filter(dirty), live, layout);
  for (let i = 1; i < order.length; i++) assert.ok(order[i]!.t0 < order[i - 1]!.t0, 'newest first');
  const done: Period[] = [];
  let n = 100;
  for (const p of order) {
    assert.equal(leavesGap(live, p, done), false, `the order never needs a refusal (${p.t0})`);
    const gone = new Set(replacesFor(live, p));
    live = [...live.filter((s) => !gone.has(s.id)), seg(p, n++)];
    done.push(p);
    assert.ok(covered(live), `covered after putting ${new Date(p.t0).toISOString()}`);
  }
  return { steps: order.length, live };
}

test("S6b: a midnight passing: today's new period and the open block, newest first, cover all time at every step; the old today and open block are gone at the end", () => {
  const before = Date.UTC(2026, 11, 21, 23);
  const after = Date.UTC(2026, 11, 22, 1);
  // Only today dirty: the new today alone (the old today overlaps it, which is allowed).
  const only = rollover(before, after, (p) => p.t1 === null);
  assert.equal(only.steps, 1);
  // Every changed period: the new open block replaces the old block and the old today.
  const all = rollover(before, after, (p) => p.t0 >= Date.UTC(2026, 11, 15));
  assert.deepEqual(
    all.live.filter((s) => s.t0 >= Date.UTC(2026, 11, 15)).sort((a, b) => a.t0 - b.t0).map((s) => [new Date(s.t0).toISOString().slice(0, 10), s.t1 && new Date(s.t1).toISOString().slice(0, 10)]),
    [
      ['2026-12-15', '2026-12-22'],
      ['2026-12-22', null],
    ],
  );
});

test('S6b: a month end passing: the closed month put alone would retire the old today; putOrder puts the new today first, and no step leaves a gap', () => {
  const before = Date.UTC(2026, 10, 30, 23);
  const after = Date.UTC(2026, 11, 1, 1);
  const month = (p: Period) => p.t0 === Date.UTC(2026, 10, 1);
  const r = rollover(before, after, month);
  assert.equal(r.steps, 2, 'the month, and the new today before it');
  // On its own, the month is refused while the old today reaches past it.
  const live = plan(before).map(seg);
  const nov = plan(after).find(month)!;
  assert.equal(leavesGap(live, nov, []), true);
  assert.equal(leavesGap(live, nov, [{ t0: Date.UTC(2026, 11, 1), t1: null }]), false);
  // Every period changed, and a week block boundary (the 8th) too.
  rollover(before, after, () => true);
  rollover(Date.UTC(2026, 11, 7, 23), Date.UTC(2026, 11, 8, 1), () => true);
});

test("S6b: replaces is exactly the live segments starting in the span, sorted; a put's name is fresh and PUT_ID's shape", () => {
  const live: LiveSegment[] = [
    { id: 'b', t0: 10, t1: 20 },
    { id: 'a', t0: 15, t1: null },
    { id: 'c', t0: 5, t1: 12 },
    { id: 'd', t0: 30, t1: 40 },
  ];
  assert.deepEqual(replacesFor(live, { t0: 10, t1: 30 }), ['a', 'b']);
  assert.deepEqual(replacesFor(live, { t0: 10, t1: null }), ['a', 'b', 'd']);
  assert.deepEqual(replacesFor(live, { t0: 0, t1: 5 }), []);
  const names = new Set(Array.from({ length: 50 }, putId));
  assert.equal(names.size, 50);
  for (const n of names) assert.match(n, /^[A-Za-z0-9_-]{1,64}$/);
});

test('S6b: a put that would retire a segment reaching past it is refused until something newer covers that part', () => {
  const live: LiveSegment[] = [
    { id: 'old-week', t0: 0, t1: 10 * H },
    { id: 'old-today', t0: 10 * H, t1: null },
  ];
  assert.equal(leavesGap(live, { t0: 0, t1: 20 * H }, []), true);
  assert.equal(leavesGap([...live, { id: 'new-today', t0: 20 * H, t1: null }], { t0: 0, t1: 20 * H }, []), false);
  assert.equal(leavesGap(live, { t0: 0, t1: 20 * H }, [{ t0: 20 * H, t1: null }]), false, 'a newer period done this run with no words');
  assert.equal(leavesGap(live, { t0: 0, t1: 10 * H }, []), false, 'nothing reaching past it');
  assert.equal(leavesGap(live, { t0: 0, t1: null }, []), false);
});

// A backend that answers putSegment from `answers` in turn and lists `lists` in turn, logging each call.
function fakeBackend(answers: PutAnswer[], lists: Live[] = []) {
  const calls: string[] = [];
  const be: SegmentBackend = {
    liveSegments: async () => (calls.push('live'), lists.shift() ?? { segments: [], more: false }),
    indexUploadUrl: async (a) => (calls.push(`ticket ${a.put}`), `url-${a.put}`),
    upload: async (url) => (calls.push(`upload ${url}`), `stored-${url}`),
    putSegment: async (a) => (calls.push(`put ${a.put}`), answers.shift() ?? { ok: true, id: 'new' }),
  };
  return { be, calls };
}
const go = { mayPut: () => undefined, wait: async () => undefined };
const built = { builtRev: 1, buildSeq: 1, parts: [new Uint8Array(8)] };

test('S6b: putPeriod refuses a put that would leave a gap, before any call; Convex taking a put updates the live set, so the older period after it goes', async () => {
  const P = { t0: 0, t1: 10 * H };
  const Q = { t0: 10 * H, t1: null };
  const state = { live: { segments: [{ id: 'old-today', t0: 5 * H, t1: null }], more: false }, done: [] as { t0: number; t1: number | null }[] };
  const { be, calls } = fakeBackend([{ ok: true, id: 'new-today' }, { ok: true, id: 'new-block' }]);
  const gap = await putPeriod(be, P, built, state, go);
  assert.ok(!gap.done && /later part no newer put holds/.test(gap.why), JSON.stringify(gap));
  assert.deepEqual(calls, []);
  // Today first: then the live set has it, and the older period may retire old-today.
  const today = await putPeriod(be, Q, built, state, go);
  assert.ok(today.done && today.id === 'new-today' && today.replaced.length === 0);
  assert.deepEqual(state.live.segments.map((s) => s.id), ['old-today', 'new-today']);
  const block = await putPeriod(be, P, built, state, go);
  assert.ok(block.done && block.id === 'new-block', JSON.stringify(block));
  assert.deepEqual(block.replaced, ['old-today']);
  assert.deepEqual(state.live.segments.map((s) => s.id), ['new-block', 'new-today']);
});

test('S6b: putPeriod after `stale`, Convex listing more live segments than it returns: given up, no further put', async () => {
  const P = { t0: 0, t1: 10 * H };
  const state = { live: { segments: [], more: false } as Live, done: [] };
  const { be, calls } = fakeBackend([{ refused: 'stale', message: 'moved' }], [{ segments: [], more: true }]);
  const out = await putPeriod(be, P, built, state, go);
  assert.ok(!out.done && /more live segments/.test(out.why), JSON.stringify(out));
  assert.equal(calls.filter((c) => c.startsWith('put ')).length, 1);
  assert.equal(calls.at(-1), 'live');
});
