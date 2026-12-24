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
//   1. The segments the dates and computers asked for, by computer. Steps 2 to
//      4 are for one computer at a time, by its own text alone, within an even
//      share of what's left of `reads` and `bytes`: the one with least text
//      first, so what it doesn't use goes to the others. So a computer's part
//      of the answer is what a search of it alone, with that share, would find,
//      whatever the others hold or say they do.
//   2. A ranked search of several words looks them all up in its biggest
//      segment, and goes on without the ones too common there to tell events
//      apart.
//   3. Each word's dictionary entry in each segment: one small read, which
//      says how big its postings are. A small segment is read whole instead.
//      Half of its reads and bytes at most, newest first.
//   4. Within what's left of its bytes: the words with most to read go, then
//      the oldest segments.
//   5. The postings, scored as they come and dropped.
// What it left out (words, older text, a segment it couldn't read) is
// always in the answer.
import { cutToken, ftsTokens, minuteOf, isLetter, PART_BYTES, partsReader, SegmentError, SegmentReader, SLOT_BYTES, type PostingsWalk, type SegmentHeader, type TermEntry } from './archive-segment.ts';

/** A live segment: its header (the row's), Convex's time it was committed, and a read of one of its parts. */
// `gone`: the read has been given up, so it isn't to be tried again.
export type FindSegment = { id: string; header: SegmentHeader; at: number; readPart: (part: number, start: number, end: number, gone?: () => boolean) => Promise<Uint8Array> };

export type FindLimits = {
  // The most reads and bytes of segments, and reads running at once.
  reads: number;
  bytes: number;
  atOnce: number;
  // Bytes of postings read at once, for segments that share no event. Those
  // that may (`together`) are read as one, however big: `bytes` at the most.
  held: number;
  // A segment this small is read whole, in one read, while `bytes` has room for it and for looking the words up in the older ones.
  whole: number;
  // The most words a ranked search looks up in a computer's segments: the rarest, by its biggest one.
  words: number;
  // The most places answered at once, and of one thread (ranked).
  places: number;
  perThread: number;
};
export const FIND_LIMITS: FindLimits = { reads: 800, bytes: 8 * 1024 * 1024, atOnce: 48, held: 2 * 1024 * 1024, whole: 128 * 1024, words: 32, places: 100, perThread: 4 };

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
  // How many ms there are left for the search. With several computers, one whose reads don't end is given up after its share of them.
  left?: () => number;
  limits?: Partial<FindLimits>;
};

/**
 * An event's piece that held the words when `segment` was built. `old`: a
 * newer segment of the same time, searched too, doesn't have it with them
 * (they've gone from its text, or the event has, or its thread was left out
 * of that one for a while), so it comes after every other.
 */
export type Place = { runnerId: string; segment: string; num: number; seq: number; piece: number; minute: number; score: number; old?: true };
/**
 * How far back a computer's text was searched: all its segments for the dates
 * asked for (neither `from` nor `none`), those from a time on, or nothing
 * that can be said to be searched (`none`: its newest wasn't, it has none for
 * those dates (`segments` 0), or a header of its can't be read, so there's no
 * telling what it covers). It says nothing of text in no segment.
 */
type Reach = { runnerId: string; segments: number; searched: number; from?: number; none?: true };
export type LeftOutOn = { runnerId: string; words: string[]; big?: true };
type FindCost = {
  // Segments the dates and computers asked for; of those, how many were searched.
  segments: number;
  searched: number;
  reads: number;
  bytes: number;
  // Of `reads`: segments read whole, dictionary entries, postings.
  whole: number;
  entries: number;
  postings: number;
  // Postings scored, and the most places kept at once.
  scored: number;
  kept: number;
};
export type FindAnswer = {
  places: Place[];
  // For places whose text no longer holds the words (removed, or moved to
  // another piece), copies of them too: the next best not answered yet, as
  // many as make up what's left of them to `places` (and a thread's to
  // `perThread`). None failed: none. Fewer: that's all that was kept (`unkept`).
  more: (failed: readonly Place[]) => Place[];
  // Events kept and never answered: more of a thread than `perThread`, or past `places`.
  left: () => number;
  // Matches past what's kept for `more`: with any, one of them could still have been good.
  unkept: number;
  // Events that matched, each once however many of its pieces do (one that
  // two computers have, once for each); and those with only an `old` place.
  matched: number;
  old: number;
  words: string[];
  // Words not searched for: too common in every computer's text that was
  // searched, one letter beside longer words, or past MAX_WORDS. An exact
  // search's are still in `need`, so its text check has them.
  leftOut: string[];
  // The others left out of a computer's text that was searched: too common
  // there, or (`big`) more of them than its share of `bytes` could read.
  leftOutOn: LeftOutOn[];
  // What the text must hold: a phrase is several words in a row. Ranked: any of them. Exact: all.
  need: string[][];
  // `need` with the words only dropped for their size (`big`) on every
  // computer searched: text read itself has them looked for all the same.
  needRead: string[][];
  reach: Reach[];
  // What its scores went by, for text in no segment to be scored alike
  // (archive-texts.ts searchOlder): how telling each of `words` is, and the
  // average length of each computer's text that was read.
  weights: { idf: ReadonlyMap<string, number>; average: ReadonlyMap<string, number> };
  // Its period too, unless its header is what couldn't be read.
  failed: { segment: string; runnerId: string; t0?: number; t1?: number | null; why: string }[];
  cost: FindCost;
};

const MAX_WORDS = 32;
const MIN = 60_000;
// Kept for `more`: so many times what's answered; and of one event, its best few pieces.
const RESERVE = 4;
const PIECES_KEPT = 3;
// What a word's lookup reads (SegmentReader.entry).
const LOOKUP_BYTES = 2 * SLOT_BYTES;
// A word in more than this share of the events is common (as the thread index's search has it).
export const COMMON = 0.1;
// FTS5's BM25, as the thread index ranks.
const K1 = 1.2;
const B = 0.75;
// The lean to newer events (archive-docs.ts recencyFactor; a test holds them together).
const RECENCY_BOOST = 0.3;
const RECENCY_HALF_LIFE_MIN = 14 * 24 * 60;

/** What a word found `tf` times adds to a score; `length`, lengthOf the text it's in. */
const scoreOf = (idf: number, tf: number, length: number) => (idf * tf * (K1 + 1)) / (tf + length);
const lengthOf = (tokens: number, average: number) => K1 * (1 - B + (B * tokens) / average);
const recency = (now: number, minute: number) => 1 + RECENCY_BOOST * 0.5 ** (Math.max(0, now - minute) / RECENCY_HALF_LIFE_MIN);
/** A text's score as the index would give it: by how often it has each word. */
export function scoreText(tf: ReadonlyMap<string, number>, tokens: number, ts: number, o: { idf: (word: string) => number; average: number; now: number }): number {
  const length = lengthOf(tokens, o.average);
  return [...tf].reduce((n, [w, f]) => n + scoreOf(o.idf(w), f, length), 0) * recency(o.now / MIN, minuteOf(ts));
}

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
  const long = all.filter((w) => !isLetter(w));
  const use = long.length ? long : all;
  return { words: [...new Set(use.slice(0, MAX_WORDS).map(cutToken))], need: use.slice(0, MAX_WORDS).map((w) => [w]), over: [...use.slice(MAX_WORDS), ...(long.length ? all.filter(isLetter) : [])] };
}

/** Whether a search takes a query: an exact one with more words and phrases than MAX_WORDS it doesn't. */
export function fitsWords(query: string, mode: 'ranked' | 'exact'): boolean {
  try {
    parse(query, mode);
    return true;
  } catch {
    return false;
  }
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
export class Gate {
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

/**
 * So much at once, shared evenly between the computers with anything to read
 * (`todo`). As one of a computer's runs ends, its next may also take what the
 * others have no use for, or none any more. So one whose reads never end
 * keeps its share, and no more.
 */
class Lane {
  private used = 0;
  private waiting: { weight: number; go: () => void }[] = [];
  private most: number;
  private all: readonly Lane[];
  private share: number;
  private todo: number;
  static between(most: number, todos: readonly number[]): Lane[] {
    const lanes: Lane[] = [];
    for (const todo of todos) lanes.push(new Lane(most, Math.floor(most / todos.filter((n) => n > 0).length), todo, lanes));
    return lanes;
  }
  private constructor(most: number, share: number, todo: number, all: readonly Lane[]) {
    this.most = most;
    this.share = share;
    this.todo = todo;
    this.all = all;
  }
  async run<T>(weight: number, f: () => Promise<T>): Promise<T> {
    if (this.waiting.length || !this.fits(weight, this.share)) await new Promise<void>((go) => this.waiting.push({ weight, go }));
    else this.used += weight;
    try {
      return await f();
    } finally {
      this.used -= weight;
      this.todo -= weight;
      const room = this.most - this.all.reduce((n, l) => n + (l === this ? 0 : Math.max(l.used, Math.min(l.share, l.todo))), 0);
      while (this.waiting.length && this.fits(this.waiting[0]!.weight, Math.max(room, this.share))) {
        const next = this.waiting.shift()!;
        this.used += next.weight;
        next.go();
      }
    }
  }
  /** Nothing of its is still to come: a read that failed may have left some never asked for. */
  end(): void {
    this.todo = 0;
  }
  // One bigger than all of it runs alone.
  private fits(weight: number, most: number): boolean {
    return this.used === 0 || this.used + weight <= most;
  }
}

// One computer's part of a search.
type Own = {
  runnerId: string;
  // Newest first.
  segs: Seg[];
  // The words looked for in its text, and those left out as there was too much of them to read.
  use: readonly string[];
  big: Set<string>;
  // What was read of it, and what it read or will: its postings too.
  reads: number;
  bytes: number;
  used: Room;
  // How many ms of the search are to be left when its reads are given up.
  until: number;
  // What its reads, and what they hold, wait on.
  gate: Pick<Gate, 'run'>;
};
type Room = { reads: number; bytes: number };

type Seg = {
  s: FindSegment;
  own: Own;
  t1: number;
  // Reads one of its parts, counted.
  part: (p: number, start: number, end: number) => Promise<Uint8Array>;
  reader: SegmentReader;
  // To be read whole: its words' postings are then in their entries (`inline`).
  whole: boolean;
  // Each word's entry, once looked up.
  entries: Map<string, TermEntry>;
};

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));
// Reads a stretch takes: one a part it touches.
export const readsOf = (at: number, bytes: number) => Math.floor((at + bytes - 1) / PART_BYTES) - Math.floor(at / PART_BYTES) + 1;

/** Which of two copies of an event's text is newer: built from the later revision, then committed later, then built later. Below 0: `a`. */
function newer(a: FindSegment, b: FindSegment): number {
  return b.header.builtRev - a.header.builtRev || b.at - a.at || b.header.buildSeq - a.header.buildSeq || (a.id < b.id ? -1 : 1);
}

/** The order places are answered in. */
const best = (a: Place, b: Place) => oldLast(a, b) || b.score - a.score || newest(a, b);
const newest = (a: Place, b: Place) => oldLast(a, b) || b.minute - a.minute || b.num - a.num || b.seq - a.seq || b.piece - a.piece || (a.runnerId < b.runnerId ? -1 : a.runnerId > b.runnerId ? 1 : 0);
const oldLast = (a: Place, b: Place) => Number(a.old ?? false) - Number(b.old ?? false);

const SLOW = "its computer's reads took too long";
/** What `f` comes to, or an error once `ms` are up (it's let go of then, and `gone` to it). */
function within<T>(ms: number, f: (gone: () => boolean) => Promise<T>): Promise<T> {
  let gone = false;
  const p = f(() => gone);
  if (ms === Infinity) return p;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, no) => {
    timer = setTimeout(() => {
      gone = true;
      no(new Error(SLOW));
    }, ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** All of them, or the first error once none is still running (so nothing's read or held after it). */
async function every<T>(list: Promise<T>[]): Promise<T[]> {
  const got = await Promise.allSettled(list);
  const failed = got.find((x) => x.status === 'rejected');
  if (failed) throw failed.reason;
  return got.map((x) => (x as PromiseFulfilledResult<T>).value);
}

export async function findInSegments(segments: readonly FindSegment[], o: FindOptions): Promise<FindAnswer> {
  const limits = { ...FIND_LIMITS, ...o.limits };
  const mode = o.mode ?? 'ranked';
  const { words, need, over } = parse(o.query, mode);
  const cost: FindCost = { segments: 0, searched: 0, reads: 0, bytes: 0, whole: 0, entries: 0, postings: 0, scored: 0, kept: 0 };
  const failed: FindAnswer['failed'] = [];
  const leftOut = new Set(over);
  const gate = new Gate(limits.atOnce);

  // 1. What the dates and computers asked for, before any read. A header is
  // checked before its dates are trusted: one that's wrong may cover any.
  const owns = new Map<string, Own>();
  const bad = new Set<FindSegment>();
  const lost = new Set<string>();
  const fail = (s: FindSegment, e: unknown, period: { t0?: number; t1?: number | null } = { t0: s.header.t0, t1: s.header.t1 }) => {
    if (bad.has(s)) return;
    bad.add(s);
    failed.push({ segment: s.id, runnerId: s.header.runnerId, ...period, why: why(e) });
  };
  const wanted: FindSegment[] = [];
  for (const s of segments) {
    if (o.runners && !o.runners.has(s.header.runnerId)) continue;
    const { runnerId } = s.header;
    const own = owns.get(runnerId) ?? { runnerId, segs: [], use: words, big: new Set(), reads: 0, bytes: 0, used: { reads: 0, bytes: 0 }, until: -Infinity, gate };
    owns.set(runnerId, own);
    const part = (p: number, start: number, end: number) =>
      own.gate.run(1, () => {
        const ms = (o.left?.() ?? Infinity) - own.until;
        if (ms <= 0) throw new Error(SLOW);
        cost.reads++;
        cost.bytes += end - start;
        own.reads++;
        own.bytes += end - start;
        return within(ms, (gone) => s.readPart(p, start, end, gone));
      });
    let reader: SegmentReader;
    try {
      reader = SegmentReader.fromHeader(s.header, partsReader(part));
    } catch (e) {
      fail(s, e, {});
      lost.add(s.header.runnerId);
      wanted.push(s);
      continue;
    }
    if ((o.until !== undefined && s.header.t0 >= o.until) || (o.since !== undefined && s.header.t1 !== null && s.header.t1 <= o.since)) continue;
    wanted.push(s);
    if (words.length) own.segs.push({ s, own, t1: s.header.t1 ?? Infinity, part, whole: false, reader, entries: new Map() });
  }
  const small = (g: Seg) => g.s.header.bytes <= Math.min(limits.whole, PART_BYTES);
  const lookUp = async (g: Seg, list: readonly string[]) => {
    try {
      if (g.whole) {
        cost.whole++;
        g.entries = await readWhole(g, list);
        return;
      }
      await every(
        list.map(async (w) => {
          const e = await g.reader.entry(w);
          if (e) g.entries.set(w, e);
        }),
      );
    } catch (e) {
      fail(g.s, e);
    }
  };
  // An exact search reads nothing of a segment without every word.
  const reading = (g: Seg) => (mode === 'exact' && !words.every((w) => g.entries.has(w)) ? [] : g.own.use.filter((w) => g.entries.has(w)));
  const costOf = (g: Seg, list = reading(g)) => {
    const c = { bytes: 0, reads: 0 };
    for (const w of list) {
      const e = g.entries.get(w)!;
      if (e.inline) continue;
      c.bytes += e.bytes;
      c.reads += readsOf(e.at, e.bytes);
    }
    return c;
  };
  // Steps 2 to 4 for one computer: the segments whose postings are to be read.
  const plan = async (own: Own, most: Room): Promise<Seg[]> => {
    const { segs } = own;
    segs.sort((a, b) => (a.t1 === b.t1 ? b.s.header.t0 - a.s.header.t0 || newer(a.s, b.s) : b.t1 - a.t1));
    // 2. By its biggest segment, when there's room for that as well as the others.
    const first = words.length * LOOKUP_BYTES;
    const probe = mode === 'ranked' && words.length > 1 && segs.length > 1 && words.length <= most.reads / 4 && first <= most.bytes / 4 ? segs.reduce((a, b) => (b.s.header.docs > a.s.header.docs ? b : a)) : undefined;
    if (probe) {
      probe.whole = small(probe) && probe.s.header.bytes <= Math.max(first, most.bytes / 4);
      await lookUp(probe, words);
      if (!bad.has(probe.s)) {
        own.use = leaveCommon(words, [probe]);
        // Rarest first; one not there at all may be the rarest of them.
        const df = (w: string) => probe.entries.get(w)?.df ?? 0;
        const rarest = new Set([...own.use].sort((a, b) => df(a) - df(b)).slice(0, limits.words));
        own.use = own.use.filter((w) => rarest.has(w));
      }
    }

    // 3. Their entries, as far back as `most` goes with as much again for the
    // postings. One read whole has its postings too, and none to come.
    const looked: Seg[] = [];
    let room = Math.floor((most.reads - own.reads) / 2);
    let left = most.bytes / 2 - own.bytes;
    let older = segs.length - Number(probe !== undefined);
    const lookups = own.use.length * LOOKUP_BYTES;
    for (const g of segs) {
      if (g !== probe) {
        older--;
        const size = g.s.header.bytes;
        // Reading it whole mustn't take the bytes that the reads left could look older ones up with.
        const spare = left - lookups * Math.min(older, Math.floor((room - 1) / own.use.length));
        g.whole = small(g) && (size <= lookups || size <= spare);
        const [n, bytes] = g.whole ? [1, size] : [own.use.length, lookups];
        if (n > room || bytes > left) break;
        room -= n;
        left -= bytes;
      }
      looked.push(g);
    }
    await Promise.all(looked.filter((g) => g !== probe).map((g) => lookUp(g, own.use)));
    const read = looked.filter((g) => !bad.has(g.s));

    // 4. Common words over all of them, then what `most` allows.
    if (mode === 'ranked') own.use = leaveCommon(own.use, read);
    while (read.reduce((n, g) => n + costOf(g).bytes, own.bytes) > most.bytes) {
      const there = own.use.filter((w) => read.some((g) => g.entries.has(w)));
      if (there.length < 2) break;
      const sizes = there.map((w) => read.reduce((n, g) => n + (reading(g).includes(w) ? costOf(g, [w]).bytes : 0), 0));
      const word = there[sizes.indexOf(Math.max(...sizes))]!;
      own.use = own.use.filter((w) => w !== word);
      own.big.add(word);
    }
    // Newest first; one that doesn't fit takes no room from those after it.
    own.used = { reads: own.reads, bytes: own.bytes };
    return read.filter((g) => {
      const c = costOf(g);
      if (c.reads && (own.used.bytes + c.bytes > most.bytes || own.used.reads + c.reads > most.reads)) return false;
      own.used.bytes += c.bytes;
      own.used.reads += c.reads;
      return true;
    });
  };
  // One after another, as what one leaves is known only once its words are looked up.
  const size = (own: Own) => own.segs.reduce((n, g) => n + g.s.header.bytes, 0);
  const turns = [...owns.values()].filter((x) => x.segs.length).sort((a, b) => size(a) - size(b) || (a.runnerId < b.runnerId ? -1 : 1));
  const room = { reads: limits.reads, bytes: limits.bytes };
  const read: Seg[] = [];
  for (const [i, own] of turns.entries()) {
    const n = turns.length - i;
    // As much time as each of those to come, and as is kept for reading what's found.
    if (o.left && turns.length > 1) own.until = o.left() * (n / (n + 1));
    read.push(...(await plan(own, { reads: Math.floor(room.reads / n), bytes: Math.floor(room.bytes / n) })));
    room.reads -= own.used.reads;
    room.bytes -= own.used.bytes;
  }
  if (o.left && turns.length > 1) for (const own of turns) own.until = o.left() / 2;
  cost.entries = cost.reads - cost.whole;
  // What was looked for in the text that's searched, and what wasn't and why.
  const here = new Set(read.map((g) => g.own));
  const looked = here.size ? [...here] : turns;
  const use = words.filter((w) => !looked.length || looked.some((x) => x.use.includes(w)));
  for (const w of words) if (looked.length && looked.every((x) => !x.use.includes(w) && !x.big.has(w))) leftOut.add(w);
  const leftOutOn = looked.flatMap(({ runnerId, use, big }): LeftOutOn[] => {
    const gone = words.filter((w) => !use.includes(w) && !leftOut.has(w));
    const common = gone.filter((w) => !big.has(w));
    const more = gone.filter((w) => big.has(w));
    return [...(common.length ? [{ runnerId, words: common }] : []), ...(more.length ? [{ runnerId, words: more, big: true as const }] : [])];
  });

  // 5. The postings, those of segments that may hold the same event together.
  // Of the computers whose text it's looked for in alone.
  const idf = new Map(
    use.map((w) => {
      const its = read.filter((g) => g.own.use.includes(w));
      const [all, df] = its.reduce(([n, k], g) => [n + g.s.header.docs, k + (g.entries.get(w)?.df ?? 0)], [0, 0]);
      return [w, Math.max(1e-6, Math.log((all! - df! + 0.5) / (df! + 0.5)))];
    }),
  );
  // By each computer's own average length: what one says of its text weighs nothing in another's.
  const average = new Map(
    [...here].map((own) => {
      const its = read.filter((g) => g.own === own);
      const [docs, tokens] = its.reduce(([n, k], g) => [n + g.s.header.docs, k + g.s.header.tokens], [0, 0]);
      return [own.runnerId, Math.max(1, tokens!) / Math.max(1, docs!)];
    }),
  );
  const lengths = new Map([...here].map((own) => [own, Float64Array.from({ length: 256 }, (_, n) => lengthOf(2 ** (n / 8) - 1, average.get(own.runnerId)!))]));
  const from = o.since === undefined ? 0 : minuteOf(o.since);
  const to = o.until === undefined ? Infinity : minuteOf(o.until);
  const now = o.now / MIN;
  const found = new Found(mode, limits.places, limits.perThread);
  // All computers' at once, each with a share: none waits behind reads of another's that never end.
  const groups = together(read);
  const todo = [...here].map((own) => {
    const its = groups.filter((x) => x[0]!.own === own);
    const costs = its.flat().map((g) => costOf(g));
    return { own, groups: its.length, reads: costs.reduce((n, c) => n + c.reads, 0), bytes: costs.reduce((n, c) => n + c.bytes, 0) };
  });
  const gates = Lane.between(limits.atOnce, todo.map((x) => x.reads));
  const memories = Lane.between(limits.held, todo.map((x) => x.bytes));
  const lanes = new Map(todo.map((x, i) => [x.own, { groups: x.groups, gate: gates[i]!, memory: memories[i]! }]));
  for (const [own, lane] of lanes) own.gate = lane.gate;
  await Promise.all(
    groups.map((group) => {
      const lane = lanes.get(group[0]!.own)!;
      return lane.memory.run(group.reduce((n, g) => n + costOf(g).bytes, 0), async () => {
        const lists = (
          await Promise.all(
            group.map(async (g) => {
              try {
                return await every(reading(g).map(async (w) => ({ g, p: await g.reader.walk(g.entries.get(w)!), idf: idf.get(w)! })));
              } catch (e) {
                fail(g.s, e);
                return [];
              }
            }),
          )
        ).flat();
        if (!--lane.groups) lane.gate.end();
        // Each one's newer ones of the same time, all of them searched: an
        // exact search needn't read one that hasn't every word to know so.
        const searched = group.filter((g) => !bad.has(g.s));
        const after = new Map(searched.map((g) => [g, covers(searched.filter((x) => newer(x.s, g.s) < 0 && x.s.header.t0 < g.t1 && x.t1 > g.s.header.t0))]));
        merge(lists, (g, at, hits) => {
          const { p: on } = at;
          const length = lengths.get(g.own)!;
          const minute = on.ts[on.i]!;
          cost.scored += hits.length;
          if (minute < from || minute > to || (mode === 'exact' && hits.length < g.own.use.length) || o.exclude?.has(on.num)) return;
          let score = 0;
          for (const { p, idf } of hits) {
            const tf = p.tf[p.i]!;
            score += scoreOf(idf, tf, length[p.norm[p.i]!]!);
          }
          score *= recency(now, minute);
          const lo = on.lo[on.i]!;
          const old = after.get(g)!(minute * MIN, (minute + 1) * MIN);
          found.add({ runnerId: g.s.header.runnerId, segment: g.s.id, num: on.num, seq: Math.floor(lo / 256), piece: lo % 256, minute, score, ...(old ? { old } : {}) });
        });
      });
    }),
  );
  cost.postings = cost.reads - cost.whole - cost.entries;

  cost.kept = found.kept;

  const done = new Set(read.map((g) => g.s).filter((s) => !bad.has(s)));
  cost.segments = wanted.length;
  cost.searched = done.size;
  const places = found.more([]);
  return {
    places,
    more: (gone) => found.more(gone),
    left: () => found.left(),
    unkept: found.unkept,
    matched: found.matched,
    old: found.old,
    words: use,
    leftOut: [...leftOut],
    leftOutOn,
    need: mode === 'ranked' ? need.filter((n) => use.includes(cutToken(n[0]!))) : need,
    needRead: mode === 'ranked' ? need.filter((n) => !leftOut.has(cutToken(n[0]!))) : need,
    weights: { idf: here.size ? idf : new Map(), average },
    reach: reachOf(o.runners ?? new Set(segments.map((x) => x.header.runnerId)), wanted, done, lost, o.until),
    failed,
    cost,
  };
}

/** A small segment read whole: its words' entries with their postings in them, and the rest of it let go. */
async function readWhole(g: Seg, words: readonly string[]): Promise<Map<string, TermEntry>> {
  const all = await g.part(0, 0, g.s.header.bytes);
  if (all.length !== g.s.header.bytes) throw new SegmentError('a segment ends early');
  const reader = SegmentReader.fromHeader(g.s.header, async (start, end) => all.subarray(start, end));
  const out = new Map<string, TermEntry>();
  for (const w of words) {
    const e = await reader.entry(w);
    if (e) out.set(w, e.inline ? e : { df: e.df, bytes: e.bytes, inline: all.slice(e.at, e.at + e.bytes) });
  }
  return out;
}

/** `use` without the words in over COMMON of the events of `segs`, which don't tell them apart, when a rarer one is there to go by. */
function leaveCommon(use: readonly string[], segs: readonly Seg[]): readonly string[] {
  const docs = segs.reduce((n, g) => n + g.s.header.docs, 0);
  const df = new Map(use.map((w) => [w, segs.reduce((n, g) => n + (g.entries.get(w)?.df ?? 0), 0)]));
  const common = (w: string) => df.get(w)! > COMMON * docs;
  return use.some((w) => df.get(w)! > 0 && !common(w)) ? use.filter((w) => !common(w)) : use;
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

/** Whether a stretch of time is all inside the periods of these. */
function covers(segs: readonly Seg[]): (from: number, to: number) => boolean {
  const spans: [number, number][] = [];
  for (const g of [...segs].sort((a, b) => a.s.header.t0 - b.s.header.t0)) {
    const last = spans.at(-1);
    if (last && g.s.header.t0 <= last[1]) last[1] = Math.max(last[1], g.t1);
    else spans.push([g.s.header.t0, g.t1]);
  }
  return (from, to) => {
    // The last that starts by `from`.
    let lo = 0;
    let hi = spans.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (spans[mid]![0] <= from) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 && to <= spans[lo - 1]![1];
  };
}

type List = { g: Seg; p: PostingsWalk; idf: number };

const isBefore = (a: PostingsWalk, b: PostingsWalk) => a.num < b.num || (a.num === b.num && a.lo[a.i]! < b.lo[b.i]!);

// A heap of lists, the one whose next event comes first on top: put `l` at `at` or below it.
function sink(heap: List[], at: number, l: List): void {
  for (;;) {
    let next = 2 * at + 1;
    if (next >= heap.length) break;
    if (next + 1 < heap.length && isBefore(heap[next + 1]!.p, heap[next]!.p)) next++;
    if (!isBefore(heap[next]!.p, l.p)) break;
    heap[at] = heap[next]!;
    at = next;
  }
  heap[at] = l;
}

/** Each event's piece once, with the words its newest copy has (`hits`, all of segment `g`; `at` is one of them). */
function merge(lists: readonly List[], each: (g: Seg, at: List, hits: List[]) => void): void {
  const heap = [...lists];
  for (let k = (heap.length >> 1) - 1; k >= 0; k--) sink(heap, k, heap[k]!);
  // The lists on this event, off the heap; and those of its newest copy.
  const on: List[] = [];
  const hits: List[] = [];
  while (heap.length) {
    on.length = 0;
    hits.length = 0;
    do {
      on.push(heap[0]!);
      const last = heap.pop()!;
      if (heap.length) sink(heap, 0, last);
    } while (heap.length && !isBefore(on[0]!.p, heap[0]!.p));
    let { g } = on[0]!;
    for (const l of on) {
      if (l.g !== g && newer(l.g.s, g.s) < 0) {
        g = l.g;
        hits.length = 0;
      }
      if (l.g === g) hits.push(l);
    }
    each(g, hits[0]!, hits);
    for (const l of on) {
      if (!l.p.step()) continue;
      // Up from the end to its place.
      let at = heap.length;
      while (at > 0 && isBefore(l.p, heap[(at - 1) >> 1]!.p)) {
        heap[at] = heap[(at - 1) >> 1]!;
        at = (at - 1) >> 1;
      }
      heap[at] = l;
    }
  }
}

/**
 * The best matches so far, more of them than are answered: a ranked search's
 * by thread, an exact one's newest. Answered an event at a time (its best
 * piece, from one computer), and again without those that failed.
 */
class Found {
  matched = 0;
  old = 0;
  unkept = 0;
  kept = 0;
  private last?: Place;
  private mode: 'ranked' | 'exact';
  private most: number;
  private perThread: number;
  private threads = new Map<number, Place[]>();
  private threaded = 0;
  // An exact search's, and those of the event it's on.
  private list: Place[] = [];
  private pieces: Place[] = [];
  private answered = new Map<string, Place>();
  private failed = new Set<string>();

  constructor(mode: 'ranked' | 'exact', most: number, perThread: number) {
    this.mode = mode;
    this.most = most;
    this.perThread = perThread;
  }

  add(p: Place): void {
    // An event's pieces come one after another.
    const { last } = this;
    const same = last?.num === p.num && last.seq === p.seq && last.runnerId === p.runnerId;
    if (!same) this[p.old ? 'old' : 'matched']++;
    else if (last.old && !p.old) {
      this.old--;
      this.matched++;
    }
    if (!same || !p.old) this.last = p;
    if (this.mode === 'exact') this.addExact(p, same);
    else this.addRanked(p);
    this.kept = Math.max(this.kept, this.list.length + this.pieces.length + this.threaded);
  }

  private addExact(p: Place, same: boolean): void {
    if (!same) this.flush();
    this.pieces.push(p);
    if (this.pieces.length <= PIECES_KEPT) return;
    this.pieces.sort(newest).pop();
    this.unkept++;
  }

  // The event it was on, to the list with the others.
  private flush(): void {
    this.list.push(...this.pieces);
    this.pieces = [];
    if (this.list.length >= 2 * RESERVE * this.most) this.trim();
  }

  private addRanked(p: Place): void {
    const top = this.threads.get(p.num);
    if (!top) {
      this.threads.set(p.num, [p]);
      this.threaded++;
      if (this.threads.size >= 2 * RESERVE * this.most) this.fewer();
      return;
    }
    if (top.length >= RESERVE * this.perThread && best(top.at(-1)!, p) < 0) return void this.unkept++;
    let at = top.length;
    while (at > 0 && best(p, top[at - 1]!) < 0) at--;
    top.splice(at, 0, p);
    // Too many of its event's pieces: the worst of those goes, else the worst of all.
    const its = top.filter((x) => x.seq === p.seq);
    if (its.length > PIECES_KEPT) top.splice(top.indexOf(its.at(-1)!), 1);
    else if (top.length > RESERVE * this.perThread) top.pop();
    else return void this.threaded++;
    this.unkept++;
  }

  left(): number {
    const event = (p: Place) => `${p.num}:${p.seq}`;
    const seen = new Set([...this.answered.values()].map(event));
    return new Set([...this.list, ...[...this.threads.values()].flat()].map(event).filter((e) => !seen.has(e))).size;
  }

  more(failed: readonly Place[]): Place[] {
    const key = (p: Place) => `${p.runnerId} ${p.num}:${p.seq}.${p.piece}`;
    const event = (p: Place) => `${p.num}:${p.seq}`;
    for (const p of failed) this.failed.add(key(p));
    this.flush();
    this.trim();
    const good = [...this.answered].flatMap(([k, p]) => (this.failed.has(k) ? [] : [p]));
    const shown = new Set(good.map(event));
    const count = new Map<number, number>();
    for (const p of good) count.set(p.num, (count.get(p.num) ?? 0) + 1);
    const out: Place[] = [];
    for (const p of this.mode === 'exact' ? this.list : [...this.threads.values()].flat().sort(best)) {
      if (good.length + out.length >= this.most) break;
      const n = count.get(p.num) ?? 0;
      if (this.failed.has(key(p)) || shown.has(event(p)) || (this.mode === 'ranked' && n >= this.perThread)) continue;
      out.push(p);
      shown.add(event(p));
      count.set(p.num, n + 1);
      this.answered.set(key(p), p);
    }
    return out;
  }

  // Only the threads whose best are among the best: none of the others' can be answered before all of those.
  private fewer(): void {
    const order = [...this.threads].sort((a, b) => best(a[1][0]!, b[1][0]!));
    for (const [num, list] of order.slice(RESERVE * this.most)) {
      this.threads.delete(num);
      this.threaded -= list.length;
      this.unkept += list.length;
    }
  }

  private trim(): void {
    this.list.sort(newest);
    this.unkept += Math.max(0, this.list.length - RESERVE * this.most);
    this.list.length = Math.min(this.list.length, RESERVE * this.most);
  }
}

/**
 * How far back each computer's text was searched: up to the end of the newest
 * segment that wasn't. None when no searched one goes past that, or it's past
 * what was asked for, or one's dates can't be known (`lost`).
 */
function reachOf(runners: ReadonlySet<string>, wanted: readonly FindSegment[], done: ReadonlySet<FindSegment>, lost: ReadonlySet<string>, until = Infinity): Reach[] {
  const end = (s: FindSegment) => s.header.t1 ?? Infinity;
  return [...runners].sort().map((runnerId) => {
    const its = wanted.filter((s) => s.header.runnerId === runnerId);
    const [yes, not] = [its.filter((s) => done.has(s)), its.filter((s) => !done.has(s))];
    const r = { runnerId, segments: its.length, searched: yes.length };
    if (lost.has(runnerId)) return { ...r, none: true };
    const from = Math.max(-Infinity, ...not.map(end));
    return from >= until || !yes.some((s) => end(s) > from) ? { ...r, none: true } : not.length ? { ...r, from } : r;
  });
}
