// A search over index segments (docs/archive-search-plan.md, stage 3, piece
// C): words and filters in, the likeliest events and what they cost out.
// Pure and shared, as archive-segment.ts is: Convex's action gives it the
// live segments' headers and a ranged read of their files, a test a buffer.
//
// It answers with places (runner, thread number, seq, piece), never text.
// What a segment says may since have been removed, so nothing here may be
// shown: the caller reads each place's text as it is now, checks it still
// holds the words (textHolds), and shows only that.
//
// In order, so nothing is read before it's known to be worth it:
//   1. The segments the dates and computers asked for, newest first, each
//      computer's newest few before anyone's older ones.
//   2. A ranked search of several words looks them all up in its biggest
//      segment, and goes on without the ones too common to tell events apart.
//   3. Each word's dictionary entry in each segment: one small read, which
//      says how big its postings are.
//   4. Within `bytes`: the commonest words go, then the oldest segments.
//   5. The postings, scored as they come and dropped.
// What it left out (words, older text, a segment it couldn't read) is
// always in the answer.
import { cutToken, ftsTokens, minuteOf, PART_BYTES, partsReader, SegmentReader, type Postings, type ReadRange, type SegmentHeader, type TermEntry } from './archive-segment.ts';

/** A live segment: its header (the row's), Convex's time it was committed, and a read of one of its parts. */
export type FindSegment = { id: string; header: SegmentHeader; at: number; readPart: (part: number, start: number, end: number) => Promise<Uint8Array> };

export type FindLimits = {
  // The most reads and bytes of segments, and reads running at once.
  reads: number;
  bytes: number;
  atOnce: number;
  // Bytes of postings held at once (they take up to 4 times that once
  // decoded). One group of segments bigger than it is read on its own.
  held: number;
  // A segment this small is read whole, in one read.
  whole: number;
  // How many of each computer's newest segments come before anyone's older ones.
  floor: number;
  // The most words a ranked search looks up in every segment: the rarest, by its biggest one.
  words: number;
  // The most places answered, and of one thread (ranked).
  places: number;
  perThread: number;
};
export const FIND_LIMITS: FindLimits = { reads: 400, bytes: 8 * 1024 * 1024, atOnce: 24, held: 2 * 1024 * 1024, whole: 128 * 1024, floor: 8, words: 32, places: 100, perThread: 4 };

export type FindOptions = {
  query: string;
  // `ranked`: any of the words, best first. `exact`: every word and every "quoted phrase", newest first.
  mode?: 'ranked' | 'exact';
  // Event times, ms since 1970: from `since`, before `until`. Postings say
  // whole minutes, so an event in the same minute as either may be answered.
  since?: number;
  until?: number;
  // Only these computers, and never these threads (by number).
  runners?: ReadonlySet<string>;
  exclude?: ReadonlySet<number>;
  now: number;
  limits?: Partial<FindLimits>;
};

/** An event's piece that held the words when `segment` was built. */
export type Place = { runnerId: string; segment: string; num: number; seq: number; piece: number; minute: number; score: number };
/** How far back a computer's text was searched: all of it that was asked for (`from` undefined), from a time on, or none of it (`none`). */
export type Reach = { runnerId: string; segments: number; searched: number; from?: number; none?: true };
export type FindCost = {
  // Segments the dates and computers asked for; of those, how many were searched.
  segments: number;
  searched: number;
  reads: number;
  bytes: number;
  // Of `reads`: segments read whole, dictionary entries, postings.
  whole: number;
  entries: number;
  postings: number;
  // Postings scored.
  scored: number;
};
export type FindAnswer = {
  places: Place[];
  // Events that matched, more than `places` may have (a ranked search's also stop at perThread).
  matched: number;
  words: string[];
  // Words not searched for: too common, or past MAX_WORDS. An exact
  // search's are still in `need`, so its text check has them.
  leftOut: string[];
  // What the text must hold: a phrase is several words in a row. Ranked: any of them. Exact: all.
  need: string[][];
  reach: Reach[];
  failed: { segment: string; runnerId: string; t0: number; t1: number | null; why: string }[];
  cost: FindCost;
};

const MAX_WORDS = 32;
// A word in more than this share of the events is common (as the thread index's search has it).
const COMMON = 0.1;
// FTS5's BM25, as the thread index ranks.
const K1 = 1.2;
const B = 0.75;
// The lean to newer events (archive-docs.ts recencyFactor; a test holds them together).
const RECENCY_BOOST = 0.3;
const RECENCY_HALF_LIFE_MIN = 14 * 24 * 60;

/** A query's words as segments key them, and what the text must hold. */
function parse(query: string, mode: 'ranked' | 'exact'): { words: string[]; need: string[][]; over: string[] } {
  if (mode === 'exact') {
    const need: string[][] = [];
    const rest = query.replace(/"([^"]*)"/g, (_, phrase: string) => {
      const w = ftsTokens(phrase);
      if (w.length) need.push(w);
      return ' ';
    });
    for (const w of new Set(ftsTokens(rest))) if (!need.some((n) => n.includes(w))) need.push([w]);
    if (need.length > MAX_WORDS) throw new Error(`exact mode takes at most ${MAX_WORDS} words and phrases; this has ${need.length}.`);
    const words = [...new Set(need.flat().map(cutToken))];
    return { words: words.slice(0, MAX_WORDS), need, over: words.slice(MAX_WORDS) };
  }
  const all = [...new Set(ftsTokens(query))];
  const long = all.filter((w) => w.length >= 2);
  const use = long.length ? long : all;
  return { words: [...new Set(use.slice(0, MAX_WORDS).map(cutToken))], need: use.slice(0, MAX_WORDS).map((w) => [w]), over: use.slice(MAX_WORDS) };
}

/** Whether a text holds what a search needs (FindAnswer.need), its words cut as the index cuts them, none shortened: `any` of it, or all. */
export function textHolds(text: string, need: readonly string[][], any: boolean): boolean {
  const have = ftsTokens(text);
  const at = new Map<string, number[]>();
  const firsts = new Set(need.map((n) => n[0]!));
  for (const [i, w] of have.entries()) {
    if (!firsts.has(w)) continue;
    const list = at.get(w);
    if (list) list.push(i);
    else at.set(w, [i]);
  }
  const holds = (n: readonly string[]) => (at.get(n[0]!) ?? []).some((i) => n.every((w, k) => have[i + k] === w));
  return any ? need.some(holds) : need.every(holds);
}

/** So much at once: each run waits until its weight fits (or nothing else is running), in the order asked. */
class Gate {
  private used = 0;
  private waiting: { weight: number; go: () => void }[] = [];
  private most: number;
  constructor(most: number) {
    this.most = most;
  }
  async run<T>(weight: number, f: () => Promise<T>): Promise<T> {
    if (this.waiting.length || !this.fits(weight)) await new Promise<void>((go) => this.waiting.push({ weight, go }));
    else this.used += weight;
    try {
      return await f();
    } finally {
      this.used -= weight;
      while (this.waiting.length && this.fits(this.waiting[0]!.weight)) {
        const next = this.waiting.shift()!;
        this.used += next.weight;
        next.go();
      }
    }
  }
  private fits(weight: number): boolean {
    return this.used === 0 || this.used + weight <= this.most;
  }
}

type Seg = {
  s: FindSegment;
  t1: number;
  reader: SegmentReader;
  small: boolean;
  // Each word's entry, once looked up.
  entries: Map<string, TermEntry>;
};

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));
// Reads a stretch takes: one a part it touches.
const readsOf = (at: number, bytes: number) => Math.floor((at + bytes - 1) / PART_BYTES) - Math.floor(at / PART_BYTES) + 1;

/** Which of two copies of an event's text is newer: built from the later revision, then committed later, then built later. Below 0: `a`. */
function newer(a: FindSegment, b: FindSegment): number {
  return b.header.builtRev - a.header.builtRev || b.at - a.at || b.header.buildSeq - a.header.buildSeq || (a.id < b.id ? -1 : 1);
}

/** The order places are answered in. */
const best = (a: Place, b: Place) => b.score - a.score || newest(a, b);
const newest = (a: Place, b: Place) => b.minute - a.minute || b.num - a.num || b.seq - a.seq || b.piece - a.piece || (a.runnerId < b.runnerId ? -1 : a.runnerId > b.runnerId ? 1 : 0);

export async function findInSegments(segments: readonly FindSegment[], o: FindOptions): Promise<FindAnswer> {
  const limits = { ...FIND_LIMITS, ...o.limits };
  const mode = o.mode ?? 'ranked';
  const { words, need, over } = parse(o.query, mode);
  const cost: FindCost = { segments: 0, searched: 0, reads: 0, bytes: 0, whole: 0, entries: 0, postings: 0, scored: 0 };
  const failed: FindAnswer['failed'] = [];
  const leftOut = new Set(over);
  const reads = new Gate(limits.atOnce);

  // 1. What the dates and computers asked for, before any read.
  const asked: Seg[] = [];
  const bad = new Set<FindSegment>();
  const fail = (s: FindSegment, e: unknown) => {
    if (bad.has(s)) return;
    bad.add(s);
    failed.push({ segment: s.id, runnerId: s.header.runnerId, t0: s.header.t0, t1: s.header.t1, why: why(e) });
  };
  const wanted = segments.filter((s) => (!o.runners || o.runners.has(s.header.runnerId)) && (o.until === undefined || s.header.t0 < o.until) && (o.since === undefined || s.header.t1 === null || s.header.t1 > o.since));
  for (const s of words.length ? wanted : []) {
    const small = s.header.bytes <= Math.min(limits.whole, PART_BYTES);
    const part = (p: number, start: number, end: number) =>
      reads.run(1, () => {
        cost.reads++;
        cost.bytes += end - start;
        return s.readPart(p, start, end);
      });
    try {
      asked.push({ s, t1: s.header.t1 ?? Infinity, small, reader: SegmentReader.fromHeader(s.header, small ? wholeReader(s.header.bytes, part, cost) : partsReader(part)), entries: new Map() });
    } catch (e) {
      fail(s, e);
    }
  }
  const order = inOrder(asked, limits.floor);

  // 2. The words worth looking up, by the biggest segment.
  let use = words;
  const lookUp = async (g: Seg, list: readonly string[]) => {
    try {
      await Promise.all(
        list.map(async (w) => {
          if (!g.small) cost.entries++;
          const e = await g.reader.entry(w);
          if (e) g.entries.set(w, e);
        }),
      );
    } catch (e) {
      fail(g.s, e);
    }
  };
  const probe = mode === 'ranked' && words.length > 1 && asked.length > 1 ? asked.reduce((a, b) => (b.s.header.docs > a.s.header.docs ? b : a)) : undefined;
  if (probe) {
    await lookUp(probe, words);
    if (!bad.has(probe.s)) use = withoutCommon(words, (w) => probe.entries.get(w)?.df ?? 0, probe.s.header.docs);
    // Rarest first; one not there at all may be the rarest of them.
    if (!bad.has(probe.s) && use.length > limits.words) {
      const df = (w: string) => probe.entries.get(w)?.df ?? 0;
      const rarest = new Set([...use].sort((a, b) => df(a) - df(b)).slice(0, limits.words));
      use = use.filter((w) => rarest.has(w));
    }
  }

  // 3. Their entries, as far back as `reads` goes with as many again for the postings.
  const looked: Seg[] = [];
  let room = Math.floor((limits.reads - cost.reads) / 2);
  for (const g of order) {
    const n = g === probe ? 0 : g.small ? 1 : use.length;
    if (n > room) break;
    room -= n;
    looked.push(g);
  }
  await Promise.all(looked.filter((g) => g !== probe).map((g) => lookUp(g, use)));
  let read = looked.filter((g) => !bad.has(g.s));

  // 4. Common words over all of them, then what `bytes` and `reads` allow.
  const df = (w: string) => read.reduce((n, g) => n + (g.entries.get(w)?.df ?? 0), 0);
  if (mode === 'ranked') use = withoutCommon(use, df, read.reduce((n, g) => n + g.s.header.docs, 0));
  // An exact search reads nothing of a segment without every word.
  const reading = (g: Seg) => (mode === 'exact' && !words.every((w) => g.entries.has(w)) ? [] : use.filter((w) => g.entries.has(w)));
  const costOf = (g: Seg) => {
    let bytes = 0;
    let n = 0;
    if (!g.small) {
      for (const w of reading(g)) {
        const e = g.entries.get(w)!;
        if (e.inline) continue;
        bytes += e.bytes;
        n += readsOf(e.at, e.bytes);
      }
    }
    return { bytes, reads: n };
  };
  for (;;) {
    const total = read.reduce((n, g) => n + costOf(g).bytes, cost.bytes);
    const there = use.filter((w) => df(w) > 0);
    if (total <= limits.bytes || there.length < 2) break;
    const most = there.reduce((a, b) => (df(b) > df(a) ? b : a));
    use = use.filter((w) => w !== most);
  }
  let bytes = cost.bytes;
  let count = cost.reads;
  const within = read.findIndex((g) => {
    const c = costOf(g);
    bytes += c.bytes;
    count += c.reads;
    return bytes > limits.bytes || count > limits.reads;
  });
  if (within >= 0) read = read.slice(0, within);
  for (const w of words) if (!use.includes(w)) leftOut.add(w);

  // 5. The postings, those of segments that may hold the same event together.
  const docs = read.reduce((n, g) => n + g.s.header.docs, 0);
  const tokens = read.reduce((n, g) => n + g.s.header.tokens, 0);
  const idf = new Map(use.map((w) => [w, Math.max(1e-6, Math.log((docs - df(w) + 0.5) / (df(w) + 0.5)))]));
  const average = tokens / Math.max(1, docs);
  const lengths = Float64Array.from({ length: 256 }, (_, n) => K1 * (1 - B + (B * (2 ** (n / 8) - 1)) / average));
  const from = o.since === undefined ? 0 : minuteOf(o.since);
  const to = o.until === undefined ? Infinity : minuteOf(o.until);
  const now = o.now / 60_000;
  const found = new Found(mode, limits.places, limits.perThread);
  const memory = new Gate(limits.held);
  await Promise.all(
    together(read).map((group) =>
      memory.run(group.reduce((n, g) => n + costOf(g).bytes, 0), async () => {
        const lists: List[] = [];
        for (const got of await Promise.all(
          group.map(async (g) => {
            try {
              return await Promise.all(
                reading(g).map(async (w) => {
                  const e = g.entries.get(w)!;
                  if (!g.small && !e.inline) cost.postings += readsOf(e.at, e.bytes);
                  return { g, p: await g.reader.postings(e), idf: idf.get(w)!, i: 0 };
                }),
              );
            } catch (e) {
              fail(g.s, e);
              return [];
            }
          }),
        ))
          lists.push(...got);
        merge(lists, (g, at, hits) => {
          const minute = at.p.ts[at.i]!;
          cost.scored += hits.length;
          if (minute < from || minute > to || (mode === 'exact' && hits.length < use.length) || o.exclude?.has(at.p.hi[at.i]!)) return;
          let score = 0;
          for (const l of hits) {
            const tf = l.p.tf[l.i]!;
            score += (l.idf * tf * (K1 + 1)) / (tf + lengths[l.p.norm[l.i]!]!);
          }
          score *= 1 + RECENCY_BOOST * 0.5 ** (Math.max(0, now - minute) / RECENCY_HALF_LIFE_MIN);
          const lo = at.p.lo[at.i]!;
          found.add({ runnerId: g.s.header.runnerId, segment: g.s.id, num: at.p.hi[at.i]!, seq: Math.floor(lo / 256), piece: lo % 256, minute, score });
        });
      }),
    ),
  );

  const done = new Set(read.map((g) => g.s).filter((s) => !bad.has(s)));
  cost.segments = wanted.length;
  cost.searched = done.size;
  return { places: found.places(), matched: found.matched, words: use, leftOut: [...leftOut], need: mode === 'ranked' ? need.filter((n) => use.includes(cutToken(n[0]!))) : need, reach: words.length ? reachOf(wanted, done) : [], failed, cost };
}

/** A small segment, read whole the first time any of it is. */
function wholeReader(bytes: number, part: (p: number, start: number, end: number) => Promise<Uint8Array>, cost: FindCost): ReadRange {
  let all: Promise<Uint8Array> | undefined;
  return async (start, end) => {
    if (!all) {
      cost.whole++;
      all = part(0, 0, bytes);
    }
    return (await all).subarray(start, end);
  };
}

/** Newest first, but each computer's newest `floor` before anyone's older ones, so a busy one doesn't take all the room. */
function inOrder(segs: readonly Seg[], floor: number): Seg[] {
  const sorted = [...segs].sort((a, b) => (a.t1 === b.t1 ? b.s.header.t0 - a.s.header.t0 : b.t1 - a.t1));
  const nth = new Map<string, number>();
  const rank = new Map<Seg, number>();
  for (const g of sorted) {
    const n = nth.get(g.s.header.runnerId) ?? 0;
    nth.set(g.s.header.runnerId, n + 1);
    rank.set(g, Math.min(n, floor));
  }
  return sorted.sort((a, b) => rank.get(a)! - rank.get(b)!);
}

/** The words that tell events apart: without those in over COMMON of `docs`, when a rarer one is there to go by. */
function withoutCommon(words: string[], df: (w: string) => number, docs: number): string[] {
  const common = (w: string) => df(w) > COMMON * docs;
  return words.some((w) => df(w) > 0 && !common(w)) ? words.filter((w) => !common(w)) : words;
}

/** Segments of one computer whose periods overlap, however far that reaches, as one group: only they can hold the same event. */
function together(segs: readonly Seg[]): Seg[][] {
  const groups: { runnerId: string; end: number; of: Seg[] }[] = [];
  const sorted = [...segs].sort((a, b) => (a.s.header.runnerId === b.s.header.runnerId ? a.s.header.t0 - b.s.header.t0 : a.s.header.runnerId < b.s.header.runnerId ? -1 : 1));
  for (const g of sorted) {
    const last = groups.at(-1);
    if (last && last.runnerId === g.s.header.runnerId && g.s.header.t0 < last.end) {
      last.of.push(g);
      last.end = Math.max(last.end, g.t1);
    } else groups.push({ runnerId: g.s.header.runnerId, end: g.t1, of: [g] });
  }
  return groups.map((g) => g.of);
}

type List = { g: Seg; p: Postings; idf: number; i: number };

/** Each event's piece once, with the words its newest copy has (`hits`, all of segment `g`; `at` is one of them). */
function merge(lists: List[], each: (g: Seg, at: List, hits: List[]) => void): void {
  const live = lists.filter((l) => l.i < l.p.df);
  const hits: List[] = [];
  while (live.length) {
    let hi = Infinity;
    let lo = Infinity;
    for (const l of live) {
      const h = l.p.hi[l.i]!;
      const k = l.p.lo[l.i]!;
      if (h < hi || (h === hi && k < lo)) {
        hi = h;
        lo = k;
      }
    }
    hits.length = 0;
    let g: Seg | undefined;
    for (const l of live) {
      if (l.p.hi[l.i] !== hi || l.p.lo[l.i] !== lo) continue;
      if (g !== l.g && (!g || newer(l.g.s, g.s) < 0)) {
        g = l.g;
        hits.length = 0;
      }
      if (g === l.g) hits.push(l);
    }
    each(g!, hits[0]!, hits);
    for (let k = live.length - 1; k >= 0; k--) {
      const l = live[k]!;
      if (l.p.hi[l.i] === hi && l.p.lo[l.i] === lo && ++l.i >= l.p.df) live.splice(k, 1);
    }
  }
}

/** The best places so far: a ranked search's by thread, an event once; an exact one's newest. */
class Found {
  matched = 0;
  private mode: 'ranked' | 'exact';
  private most: number;
  private perThread: number;
  private threads = new Map<number, Place[]>();
  private list: Place[] = [];

  constructor(mode: 'ranked' | 'exact', most: number, perThread: number) {
    this.mode = mode;
    this.most = most;
    this.perThread = perThread;
  }

  add(p: Place): void {
    this.matched++;
    if (this.mode === 'exact') {
      this.list.push(p);
      if (this.list.length >= 4 * this.most) this.list = this.list.sort(newest).slice(0, this.most);
      return;
    }
    const top = this.threads.get(p.num);
    if (!top) return void this.threads.set(p.num, [p]);
    const same = top.findIndex((x) => x.seq === p.seq && x.runnerId === p.runnerId);
    if (same >= 0) {
      if (best(p, top[same]!) < 0) top[same] = p;
    } else top.push(p);
    top.sort(best);
    if (top.length > this.perThread) top.pop();
  }

  places(): Place[] {
    return (this.mode === 'exact' ? this.list.sort(newest) : [...this.threads.values()].flat().sort(best)).slice(0, this.most);
  }
}

/** How far back each computer's text was searched: up to the end of the newest segment that wasn't. */
function reachOf(wanted: readonly FindSegment[], done: ReadonlySet<FindSegment>): Reach[] {
  const out = new Map<string, Reach>();
  for (const s of wanted) {
    const id = s.header.runnerId;
    const r = out.get(id) ?? { runnerId: id, segments: 0, searched: 0 };
    out.set(id, r);
    r.segments++;
    if (done.has(s)) r.searched++;
    else if (s.header.t1 === null) r.none = true;
    else r.from = Math.max(r.from ?? 0, s.header.t1);
  }
  for (const r of out.values()) if (r.none) delete r.from;
  return [...out.values()].sort((a, b) => (a.runnerId < b.runnerId ? -1 : 1));
}
