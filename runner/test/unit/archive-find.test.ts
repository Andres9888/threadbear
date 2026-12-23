// The search over index segments (archive-find.ts): against a plain scan of
// the same events, at random, over layouts as a runner leaves them (parts,
// overlaps, leftovers, two at the same revision); what it reads, what it
// leaves out to keep to its limits, and that it says so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findInSegments, FIND_LIMITS, textHolds, type FindLimits, type FindOptions, type FindSegment, type Place } from '../../src/archive-find.ts';
import { recencyFactor } from '../../src/archive-docs.ts';
import { ftsTokens, minuteOf, PART_BYTES, SegmentReader } from '../../src/archive-segment.ts';
import { SegmentWriter } from '../../src/archive-segment-build.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 9, 1);
const NOW = Date.UTC(2026, 11, 23, 12);

function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Doc = { num: number; seq: number; piece: number; ts: number; text: string };
type Made = FindSegment & { docs: Doc[]; asked: { part: number; start: number; end: number }[] };
let made = 0;
// A segment of `docs`, in memory; `broken`: every read of it fails.
function segment(docs: Doc[], o: { runnerId?: string; t0?: number; t1?: number | null; builtRev?: number; buildSeq?: number; at?: number; broken?: boolean } = {}): Made {
  const w = new SegmentWriter({ runnerId: o.runnerId ?? 'a', rules: 1, t0: o.t0 ?? T0, t1: o.t1 === undefined ? T0 + 30 * DAY : o.t1, builtRev: o.builtRev ?? 1, buildSeq: o.buildSeq ?? 1 });
  const sorted = [...docs].sort((x, y) => x.num - y.num || x.seq - y.seq || x.piece - y.piece);
  let num = -1;
  for (const d of sorted) {
    if (d.num !== num) w.thread((num = d.num));
    w.add(d.seq, d.piece, d.ts, d.text);
  }
  const chunks: Buffer[] = [];
  const { header } = w.finish((b) => void chunks.push(Buffer.from(b)));
  const bytes = Buffer.concat(chunks);
  const asked: Made['asked'] = [];
  return {
    id: `s${made++}`,
    header,
    at: o.at ?? 1,
    docs: sorted,
    asked,
    readPart: async (part, start, end) => {
      asked.push({ part, start, end });
      await new Promise((r) => setImmediate(r));
      if (o.broken) throw new Error('its file is gone');
      const out = new Uint8Array(end - start);
      out.set(bytes.subarray(part * PART_BYTES + start, Math.min(bytes.length, part * PART_BYTES + end)));
      return out;
    },
  };
}
const FREE: Partial<FindLimits> = { reads: 1e9, bytes: 1e12, places: 1e6, perThread: 1e6 };
const find = (segs: readonly FindSegment[], query: string, o: Partial<FindOptions> = {}) => findInSegments(segs, { query, now: NOW, ...o });
const where = (p: { runnerId: string; num: number; seq: number; piece: number }) => `${p.runnerId} ${p.num}:${p.seq}.${p.piece}`;
const count = (list: readonly string[], w: string) => list.filter((x) => x === w).length;

// The same by reading every event of every segment: for each event's piece, its newest copy that has any of the words.
function scan(segs: readonly Made[], words: string[], o: { exact?: boolean; since?: number; until?: number } = {}): Map<string, { segment: string; score: number; minute: number }> {
  const docs = segs.reduce((n, s) => n + s.header.docs, 0);
  const average = segs.reduce((n, s) => n + s.header.tokens, 0) / docs;
  const df = new Map(words.map((w) => [w, segs.reduce((n, s) => n + s.docs.filter((d) => ftsTokens(d.text).includes(w)).length, 0)]));
  const best = new Map<string, { s: Made; d: Doc }>();
  const after = (a: Made, b: Made) => a.header.builtRev - b.header.builtRev || a.at - b.at || a.header.buildSeq - b.header.buildSeq;
  for (const s of segs)
    for (const d of s.docs) {
      if (!ftsTokens(d.text).some((t) => words.includes(t))) continue;
      const k = where({ runnerId: s.header.runnerId, ...d });
      const had = best.get(k);
      if (!had || after(s, had.s) > 0) best.set(k, { s, d });
    }
  const out = new Map<string, { segment: string; score: number; minute: number }>();
  for (const [k, { s, d }] of best) {
    const list = ftsTokens(d.text);
    const minute = minuteOf(d.ts);
    if ((o.exact && !words.every((w) => list.includes(w))) || minute < (o.since === undefined ? 0 : minuteOf(o.since)) || minute > (o.until === undefined ? Infinity : minuteOf(o.until))) continue;
    // A length is kept as a power of 2^(1/8), as the segment has it.
    const length = 2 ** (Math.round(8 * Math.log2(list.length + 1)) / 8) - 1;
    let score = 0;
    for (const w of words) {
      const tf = Math.min(31, count(list, w));
      if (tf) score += (Math.max(1e-6, Math.log((docs - df.get(w)! + 0.5) / (df.get(w)! + 0.5))) * tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * length) / average));
    }
    out.set(k, { segment: s.id, score: score * recencyFactor(NOW - minute * MIN), minute });
  }
  return out;
}

const VOCAB = Array.from({ length: 400 }, (_, i) => `word${i}`);
// Two computers' text as a runner leaves it: whole periods, the last in parts, some rebuilt with the old one left or its text changed since, an open one.
function corpus(seed: number): { segs: Made[]; r: () => number } {
  const r = rng(seed);
  const segs: Made[] = [];
  for (const runnerId of ['a', 'b']) {
    const docs: Doc[] = [];
    for (let num = 1; num <= 25; num++)
      for (let seq = 0, ts = T0 + r() * 10 * DAY; seq < 12; seq++, ts += r() * 2 * DAY)
        for (let piece = 0; piece < (r() < 0.1 ? 3 : 1); piece++) docs.push({ num, seq, piece, ts, text: Array.from({ length: 1 + Math.floor(r() * 40) }, () => VOCAB[Math.floor(r() ** 3 * VOCAB.length)]!).join(' ') });
    const cuts = [0, 7, 14, 17, 20, 21, 21.25, 21.5];
    const period = (i: number) => ({ t0: T0 + cuts[i]! * DAY, t1: i + 1 < cuts.length ? T0 + cuts[i + 1]! * DAY : null });
    const inside = (p: { t0: number; t1: number | null }) => docs.filter((d) => d.ts >= p.t0 && d.ts < (p.t1 ?? Infinity));
    let buildSeq = 0;
    for (let i = 0; i < cuts.length; i++) {
      const p = period(i);
      const has = inside(p);
      if (has.length) segs.push(segment(has, { runnerId, ...p, builtRev: 5, buildSeq: ++buildSeq, at: buildSeq }));
      // One with no end from before, or a wider one, still live beside it: at the same revision, or an older with other text.
      if (r() < 0.5) {
        const wide = { t0: p.t0, t1: r() < 0.5 ? null : (p.t1 ?? p.t0) + 3 * DAY };
        const older = r() < 0.5;
        const was = inside(wide).filter(() => r() < 0.8).map((d) => (older && r() < 0.5 ? { ...d, text: `${d.text} ${VOCAB[Math.floor(r() * 50)]!}` } : d));
        if (was.length) segs.push(segment(was, { runnerId, ...wide, builtRev: older ? 4 : 5, buildSeq: r() < 0.5 ? 0 : ++buildSeq, at: r() < 0.5 ? 0 : 99 }));
      }
    }
  }
  return { segs: segs.sort(() => r() - 0.5), r };
}

for (const seed of [1, 2, 3, 4])
  test(`a search over segments finds what a scan of their events does, each once, by its newest copy, with the same scores (${seed})`, async () => {
    const { segs, r } = corpus(seed);
    for (let i = 0; i < 40; i++) {
      const words = [...new Set(Array.from({ length: 1 + Math.floor(r() * 4) }, () => VOCAB[Math.floor(r() ** 2 * VOCAB.length)]!))];
      const exact = r() < 0.4;
      const since = r() < 0.4 ? T0 + r() * 20 * DAY : undefined;
      const until = r() < 0.3 ? (since ?? T0) + r() * 20 * DAY : undefined;
      const runners = r() < 0.3 ? new Set(['b']) : undefined;
      const small = r() < 0.5;
      const got = await find(segs, words.join(' '), { mode: exact ? 'exact' : 'ranked', ...(since ? { since } : {}), ...(until ? { until } : {}), ...(runners ? { runners } : {}), limits: { ...FREE, whole: small ? FIND_LIMITS.whole : 0, held: r() < 0.5 ? 1 : FIND_LIMITS.held } });
      const asked = segs.filter((s) => (!runners || runners.has(s.header.runnerId)) && (until === undefined || s.header.t0 < until) && (since === undefined || s.header.t1 === null || s.header.t1 > since));
      const want = scan(asked, got.words, { exact, ...(since ? { since } : {}), ...(until ? { until } : {}) });
      const say = `${words.join(' ')}${exact ? ' exact' : ''}`;
      assert.equal(got.matched, want.size, say);
      // A ranked search answers an event once, by its best piece.
      const events = new Map<string, string>();
      for (const [k, w] of want) {
        const event = exact ? k : k.replace(/\.\d+$/, '');
        if (!events.has(event) || w.score >= want.get(events.get(event)!)!.score) events.set(event, k);
      }
      assert.deepEqual(got.places.map((p) => (exact ? where(p) : where(p).replace(/\.\d+$/, ''))).sort(), [...events.keys()].sort(), say);
      assert.deepEqual([...got.words, ...got.leftOut].sort(), [...words].sort());
      if (exact) assert.deepEqual(got.leftOut, []);
      for (const p of got.places) {
        const w = want.get(where(p))!;
        if (!exact) assert.ok(p.score > want.get(events.get(where(p).replace(/\.\d+$/, ''))!)!.score - 1e-6, `${say}: ${where(p)}`);
        assert.equal(p.segment, w.segment, `${say}: ${where(p)}`);
        assert.equal(p.minute, w.minute);
        assert.ok(Math.abs(p.score - w.score) < 1e-6 * Math.max(1, Math.abs(w.score)), `${say}: ${p.score}, not ${w.score}`);
      }
      const key = (p: Place) => (exact ? p.minute : p.score);
      for (let k = 1; k < got.places.length; k++) assert.ok(key(got.places[k - 1]!) >= key(got.places[k]!), 'in order');
      assert.ok(got.reach.every((x) => x.from === undefined && !x.none && x.searched === x.segments));
      assert.equal(got.cost.segments, asked.length);
      if (small) assert.equal(got.cost.reads, asked.length, 'each read whole, once');
    }
  });

test('of two copies the newer is the one built from the later revision, then committed later, then built later; the minutes of `since` and `until` are in', async () => {
  const of = (o: { builtRev: number; at: number; buildSeq: number }) => segment([{ num: 1, seq: 1, piece: 0, ts: T0 + 5 * MIN, text: 'apple' }], o);
  const pick = async (a: Made, b: Made) => {
    for (const list of [[a, b], [b, a]]) assert.equal((await find(list, 'apple')).places[0]!.segment, b.id);
  };
  await pick(of({ builtRev: 1, at: 9, buildSeq: 9 }), of({ builtRev: 2, at: 1, buildSeq: 1 }));
  await pick(of({ builtRev: 2, at: 1, buildSeq: 9 }), of({ builtRev: 2, at: 2, buildSeq: 1 }));
  await pick(of({ builtRev: 2, at: 1, buildSeq: 1 }), of({ builtRev: 2, at: 1, buildSeq: 2 }));
  const one = [of({ builtRev: 1, at: 1, buildSeq: 1 })];
  const matched = async (o: Partial<FindOptions>) => (await find(one, 'apple', o)).matched;
  assert.deepEqual([await matched({ since: T0 + 5 * MIN }), await matched({ since: T0 + 5 * MIN + 59_000 }), await matched({ since: T0 + 6 * MIN })], [1, 1, 0]);
  assert.deepEqual([await matched({ until: T0 + 5 * MIN }), await matched({ until: T0 + 4 * MIN + 59_000 })], [1, 0]);
});

// One event for each of `n` words (or list), minutes apart, from `t0`.
const events = (t0: number, texts: string[], num = 1): Doc[] => texts.map((text, i) => ({ num, seq: i + 1, piece: 0, ts: t0 + i * MIN, text }));
// A word in so many events that its postings aren't kept beside it in the dictionary.
const many = (word: string, n: number) => Array.from({ length: n }, (_, i) => `${word} x${i}`);
const RANGED = { whole: 0 };

test('what a search reads: a word a segment, then the postings of those there; an exact one none where a word is missing', async () => {
  const both = segment(events(T0, [...many('apple', 60), ...many('pear', 60), ...many('fig', 900)]));
  const one = segment(events(T0 + 30 * DAY, [...many('apple', 60), ...many('fig', 900)]), { t0: T0 + 30 * DAY, t1: T0 + 60 * DAY });
  const cost = async (query: string, mode: 'ranked' | 'exact') => {
    const { cost: c } = await find([both, one], query, { mode, limits: RANGED });
    assert.equal(c.reads, c.entries + c.postings + c.whole);
    return [c.entries, c.postings];
  };
  assert.deepEqual(await cost('apple pear', 'ranked'), [4, 3]);
  assert.deepEqual(await cost('apple pear', 'exact'), [4, 2]);
  assert.deepEqual(await cost('nowhere', 'ranked'), [2, 0]);
  assert.deepEqual(await cost('', 'ranked'), [0, 0]);
  // A segment's lookup apart from its postings.
  const reader = SegmentReader.fromHeader(both.header, (s, e) => both.readPart(0, s, e));
  both.asked.length = 0;
  const entry = (await reader.entry('apple'))!;
  assert.deepEqual([entry.df, both.asked.length], [60, 1]);
  assert.equal((await reader.postings(entry)).df, 60);
  assert.equal(both.asked.length, 2);
  assert.equal(await reader.entry('nowhere'), undefined);
});

test('a ranked search leaves out words too common to tell events apart, before their postings are read, and says which; alone, they are searched', async () => {
  const texts = Array.from({ length: 400 }, (_, i) => `the ${i % 40 ? 'other' : 'zebra'} x${i}`);
  const segs = [segment(events(T0, texts)), segment(events(T0 + 30 * DAY, texts), { t0: T0 + 30 * DAY, t1: T0 + 60 * DAY })];
  const got = await find(segs, 'the other zebra', { limits: { ...RANGED, ...FREE } });
  assert.deepEqual([got.words, got.leftOut, got.need], [['zebra'], ['the', 'other'], [['zebra']]]);
  // The biggest one is asked for all three, the other for the one left.
  assert.equal(got.cost.entries, 4);
  assert.equal(got.matched, 20);
  const alone = await find(segs, 'the', { limits: { ...RANGED, ...FREE } });
  assert.deepEqual([alone.words, alone.matched], [['the'], 800]);
  const exact = await find(segs, 'the zebra', { mode: 'exact', limits: { ...RANGED, ...FREE } });
  assert.deepEqual([exact.words, exact.matched, exact.leftOut], [['the', 'zebra'], 20, []]);
  // No more words than `words`: the rarest, one not in the biggest segment among them.
  const few = await find([segment(events(T0, [...many('apple', 30), ...many('pear', 20), ...many('fig', 10), ...many('other', 900)])), segs[1]!], 'apple pear fig nowhere', { limits: { ...RANGED, words: 2 } });
  assert.deepEqual([few.words, few.leftOut], [['fig', 'nowhere'], ['apple', 'pear']]);
});

// A computer's months, newest last, each with the same words.
const months = (runnerId: string, n: number, texts: string[], more: { broken?: number } = {}) =>
  Array.from({ length: n }, (_, i) => segment(events(T0 + i * DAY, texts), { runnerId, t0: T0 + i * DAY, t1: i === n - 1 ? null : T0 + (i + 1) * DAY, broken: more.broken === i }));

test("reads run out: the newest segments are searched, each computer's newest few before anyone's older ones, and how far back is said for each", async () => {
  const texts = [...many('apple', 60), ...many('other', 700)];
  const segs = [...months('busy', 40, texts), ...months('quiet', 5, texts).map((s) => ({ ...s, header: { ...s.header, t0: s.header.t0 - 100 * DAY, t1: s.header.t1 === null ? T0 - 90 * DAY : s.header.t1 - 100 * DAY } }))];
  const got = await find(segs, 'apple', { limits: { ...RANGED, reads: 40, floor: 5 } });
  assert.ok(got.cost.reads <= 40, String(got.cost.reads));
  assert.equal(got.cost.searched, 20);
  assert.deepEqual(got.reach, [
    { runnerId: 'busy', segments: 40, searched: 15, from: T0 + 25 * DAY },
    { runnerId: 'quiet', segments: 5, searched: 5 },
  ]);
  assert.equal(got.matched, 20 * 60);
  // Without the floor the quiet one's, all older, would have none.
  const none = await find(segs, 'apple', { limits: { ...RANGED, reads: 40, floor: 0 } });
  assert.deepEqual(none.reach[1], { runnerId: 'quiet', segments: 5, searched: 0, from: T0 - 90 * DAY });
});

test('bytes run out: the commonest words go first, then the oldest segments; both are said, and no more is read than the limit', async () => {
  const texts = [...many('apple', 60), ...many('pear', 90), ...many('other', 1500)];
  const segs = months('a', 10, texts);
  const all = await find(segs, 'apple pear', { limits: { ...RANGED, ...FREE } });
  const entries = all.cost.entries * 4096;
  const postings = all.cost.bytes - entries;
  // Room for one word's.
  const one = await find(segs, 'apple pear', { limits: { ...RANGED, bytes: entries + postings / 2 } });
  assert.deepEqual([one.words, one.leftOut, one.cost.searched], [['apple'], ['pear'], 10]);
  assert.ok(one.cost.bytes <= entries + postings / 2);
  // Not even that: half of its segments.
  const apple = one.cost.bytes - entries;
  const half = await find(segs, 'apple pear', { limits: { ...RANGED, bytes: entries + apple / 2 } });
  assert.deepEqual([half.words, half.cost.searched, half.reach[0]!.from], [['apple'], 5, T0 + 5 * DAY]);
  assert.ok(half.cost.bytes <= entries + apple / 2);
});

test("a segment that can't be read doesn't fail the search: it's named, and its computer's text said to be searched only since", async () => {
  const segs = months('a', 5, many('apple', 60), { broken: 2 });
  for (const limits of [RANGED, {}]) {
    const got = await find(segs, 'apple', { limits });
    assert.equal(got.matched, 4 * 60);
    assert.deepEqual(got.failed.map((f) => [f.segment, f.why]), [[segs[2]!.id, 'its file is gone']]);
    assert.deepEqual(got.reach, [{ runnerId: 'a', segments: 5, searched: 4, from: T0 + 3 * DAY }]);
  }
  // The open one: nothing newest is known of, so nothing's claimed.
  const open = await find(months('a', 3, many('apple', 60), { broken: 2 }), 'apple');
  assert.deepEqual(open.reach, [{ runnerId: 'a', segments: 3, searched: 2, none: true }]);
});

test('no more reads at once, nor bytes of postings held, than allowed', async () => {
  let [now, most] = [0, 0];
  const segs = months('a', 30, [...many('apple', 200), ...many('pear', 200), ...many('other', 4000)]).map((s) => ({
    ...s,
    readPart: async (part: number, start: number, end: number) => {
      most = Math.max(most, ++now);
      try {
        return await s.readPart(part, start, end);
      } finally {
        now--;
      }
    },
  }));
  const free = await find(segs, 'apple pear', { limits: { ...RANGED, ...FREE, atOnce: 7 } });
  assert.equal(most, 7);
  most = 0;
  // Held a byte: one group's postings at a time (both words of a segment).
  const held = await find(segs, 'apple pear', { limits: { ...RANGED, ...FREE, atOnce: 60, held: 1 } });
  assert.deepEqual(held.places, free.places);
  assert.equal(held.cost.reads, free.cost.reads);
});

test('the places answered: at most so many, and so many of a thread, an event once however many of its pieces match; an exact search has the newest', async () => {
  const docs = Array.from({ length: 10 }, (_, t) => Array.from({ length: 10 }, (_, i) => [0, 1].map((piece): Doc => ({ num: t + 1, seq: i, piece, ts: T0 + (t * 10 + i) * MIN, text: `apple ${'x '.repeat(i)}` })))).flat(2);
  const segs = [segment([...docs, ...events(T0, many('other', 3000), 50)])];
  const got = await find(segs, 'apple', { limits: { places: 25, perThread: 2 } });
  assert.deepEqual([got.places.length, got.matched], [20, 200]);
  const per = new Map<number, Place[]>();
  for (const p of got.places) per.set(p.num, [...(per.get(p.num) ?? []), p]);
  for (const list of per.values()) assert.ok(list.length === 2 && new Set(list.map((p) => p.seq)).size === list.length);
  const exact = await find(segs, 'apple', { mode: 'exact', limits: { places: 25, perThread: 3 } });
  assert.deepEqual(exact.places.slice(0, 3).map((p) => [p.num, p.seq, p.piece]), [[10, 9, 1], [10, 9, 0], [10, 8, 1]]);
  assert.equal(exact.places.length, 25);
  assert.ok((await find(segs, 'apple', { exclude: new Set([3]), limits: FREE })).places.every((p) => p.num !== 3));
});

test("an exact search's phrases: every word looked up, the order left to the text", async () => {
  const got = await find([segment(events(T0, ['red blue green', 'blue red', 'red', 'green']))], '"red blue" green', { mode: 'exact' });
  assert.deepEqual([got.need, got.words], [[['red', 'blue'], ['green']], ['red', 'blue', 'green']]);
  assert.deepEqual(got.places.map((p) => p.seq), [1]);
  assert.equal(textHolds('Red, BLUE and green', got.need, false), true);
  assert.equal(textHolds('blue red green', got.need, false), false);
  assert.equal(textHolds('red red blue', got.need, false), false);
  assert.equal(textHolds('red red blue', got.need, true), true);
  assert.equal(textHolds('', got.need, true), false);
  await assert.rejects(find([], Array.from({ length: 33 }, (_, i) => `w${i}`).join(' '), { mode: 'exact' }), /at most 32/);
  // A word longer than segments keep: looked up shortened, and the text asked for all of it.
  const long = 'q'.repeat(200);
  const found = await find([segment(events(T0, [long, `${long}z`]))], long, { mode: 'exact' });
  assert.equal(found.places.length, 2);
  assert.deepEqual([textHolds(long, found.need, false), textHolds(`${long}z`, found.need, false)], [true, false]);
});

