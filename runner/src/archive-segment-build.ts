// Writes an index segment (archive-segment.ts has the format). Pure: the
// runner's build (archive-build.ts) gives it one period's documents, thread
// by thread in num order and each thread's in key order, and takes the bytes
// back a slice at a time.
//
// Memory: each term's postings are encoded as its groups close, into a
// shared arena of ARENA_BLOCK blocks, so what's held is about the size of
// the postings themselves plus the dictionary's terms.
import {
  GROUP_ENTRIES,
  homeSlot,
  INLINE_ENTRY,
  MAX_ENTRY,
  MAX_REPACKS,
  MAX_SEGMENT_BYTES,
  MAX_TF,
  minuteOf,
  putVar,
  SEGMENT_FORMAT,
  SEGMENT_TOKENIZER,
  SegmentError,
  seedOf,
  cutToken,
  Tokens,
  SKIP_BYTES,
  SLOT_BYTES,
  frontBytes,
  utf8,
  zigzag,
  type SegmentHeader,
} from './archive-segment.ts';

const ARENA_BLOCK = 4 * 1024 * 1024;
// Slots for a dictionary: at least this many, and enough that slots are
// at most 60% full by bytes (1229 of 2048) and hold at most 45 terms each.
const MIN_SLOTS = 1024;
const FILL_BYTES = 1229;
const FILL_TERMS = 45;

type Term = {
  df: number;
  // Closed groups: [arena ref, byte length, num] for each.
  groups: number[];
  // The last closed group's num, and the open group's entries (this thread's).
  lastNum: number;
  lo: number[];
  ts: number[];
  tf: number[];
  norm: number[];
};

export type SegmentBuildOptions = {
  runnerId: string;
  rules: number;
  t0: number;
  t1: number | null;
  builtRev: number;
  buildSeq: number;
  // For tests: the home slot of a term (the format's own otherwise), and the slots to start from.
  home?: (seed: number, term: Uint8Array, slots: number) => number;
  slots?: number;
};

// finishing() yields after this many terms, and this many bytes written.
const YIELD_TERMS = 4096;
const YIELD_BYTES = 1 << 20;
const YIELD_CHARS = 1 << 16;
const YIELD_SLOTS = 1024;

export type SegmentStats = { docs: number; tokens: number; terms: number; slots: number; packings: number; dictFill: number; bytes: number; postingsBytes: number };
type Finished = { header: SegmentHeader; stats: SegmentStats };

// A document's length as BM25 uses it, in a byte: 8 × log2(1 + its words).
const normOf = (tokens: number) => Math.min(255, Math.round(8 * Math.log2(1 + tokens)));

export class SegmentWriter {
  private terms = new Map<string, Term>();
  private touched: Term[] = [];
  private arena: Uint8Array[] = [];
  private used = ARENA_BLOCK;
  private num = -1;
  private docs = 0;
  private tokens = 0;
  private lastKey = -1;
  private o: SegmentBuildOptions;

  constructor(o: SegmentBuildOptions) {
    this.o = o;
  }

  /** Postings so far: the arena's size, for the size cap. */
  get bytes(): number {
    return this.arena.length * ARENA_BLOCK;
  }

  /** The next thread's documents follow (nums only ever rise). */
  thread(num: number): void {
    if (!Number.isSafeInteger(num) || num <= this.num || num > 0xffffffff) throw new SegmentError('threads out of order');
    this.flush();
    this.num = num;
    this.lastKey = -1;
  }

  /** One piece of an event: its words (none: left out). */
  add(seq: number, piece: number, ts: number, text: string): void {
    const g = this.adding(seq, piece, ts, text);
    while (!g.next().done);
  }

  /** add() a little at a time: it yields after each YIELD_CHARS of text read for words. */
  *adding(seq: number, piece: number, ts: number, text: string): Generator<void, void> {
    const key = seq * 256 + piece;
    if (this.num < 0 || key <= this.lastKey || piece > 255 || seq > 0xffffff) throw new SegmentError('documents out of order');
    this.lastKey = key;
    const tokens = new Tokens();
    for (let at = 0; at < text.length; ) {
      let to = Math.min(text.length, at + YIELD_CHARS);
      // Never between the halves of a surrogate pair.
      if (to < text.length && (text.charCodeAt(to) & 0xfc00) === 0xdc00) to++;
      tokens.feed(text, at, to);
      at = to;
      if (at < text.length) yield;
    }
    const words = tokens.end().map(cutToken);
    if (!words.length) return;
    const tf = new Map<string, number>();
    for (const w of words) tf.set(w, (tf.get(w) ?? 0) + 1);
    const norm = normOf(words.length);
    const minute = minuteOf(ts);
    this.docs++;
    this.tokens += words.length;
    for (const [w, n] of tf) {
      let t = this.terms.get(w);
      if (!t) {
        t = { df: 0, groups: [], lastNum: 0, lo: [], ts: [], tf: [], norm: [] };
        this.terms.set(w, t);
      }
      if (!t.lo.length) this.touched.push(t);
      t.df++;
      t.lo.push(key);
      t.ts.push(minute);
      t.tf.push(Math.min(MAX_TF, n));
      t.norm.push(norm);
      if (t.lo.length >= GROUP_ENTRIES) this.close(t);
    }
  }

  // This thread's entries of each term it had, as groups in the arena.
  private flush(): void {
    for (const t of this.touched) if (t.lo.length) this.close(t);
    this.touched = [];
  }

  private close(t: Term): void {
    const out: number[] = [];
    putVar(out, this.num - t.lastNum);
    putVar(out, t.lo.length);
    putVar(out, t.ts[0]!);
    let seq = 0;
    let minute = t.ts[0]!;
    for (let i = 0; i < t.lo.length; i++) {
      const s = Math.floor(t.lo[i]! / 256);
      const piece = t.lo[i]! % 256;
      putVar(out, (s - seq) * 2 + (piece ? 1 : 0));
      if (piece) putVar(out, piece);
      putVar(out, zigzag(t.ts[i]! - minute));
      out.push(t.tf[i]!, t.norm[i]!);
      seq = s;
      minute = t.ts[i]!;
    }
    t.groups.push(this.put(out), out.length, this.num);
    t.lastNum = this.num;
    t.lo = [];
    t.ts = [];
    t.tf = [];
    t.norm = [];
  }

  private put(bytes: number[]): number {
    if (this.used + bytes.length > ARENA_BLOCK) {
      if (this.bytes + ARENA_BLOCK > MAX_SEGMENT_BYTES) throw new SegmentError(`the period's postings are past ${MAX_SEGMENT_BYTES} bytes`);
      this.arena.push(new Uint8Array(ARENA_BLOCK));
      this.used = 0;
    }
    const block = this.arena.length - 1;
    this.arena[block]!.set(bytes, this.used);
    const ref = block * ARENA_BLOCK + this.used;
    this.used += bytes.length;
    return ref;
  }

  private slice(ref: number, len: number): Uint8Array {
    const block = Math.floor(ref / ARENA_BLOCK);
    const at = ref % ARENA_BLOCK;
    return this.arena[block]!.subarray(at, at + len);
  }

  /**
   * The segment, given to `write` in order (front, dictionary, postings),
   * and what it came to. Throws SegmentError when the dictionary won't
   * pack in MAX_REPACKS + 1 tries, or it's past MAX_SEGMENT_BYTES.
   */
  finish(write: (bytes: Uint8Array) => void): Finished {
    const g = this.finishing(write);
    for (;;) {
      const r = g.next();
      if (r.done) return r.value;
    }
  }

  /**
   * finish() a little at a time: it yields after each small piece of work
   * (a few thousand terms, a packing, a megabyte written), so a build's
   * slice stops in time (archive-build.ts).
   */
  *finishing(write: (bytes: Uint8Array) => void): Generator<void, Finished> {
    this.flush();
    yield;
    // Each term's place in the postings, and its dictionary entry.
    const entries: { term: Uint8Array; bytes: Uint8Array }[] = [];
    const lists: { t: Term; skip: number[] }[] = [];
    let offset = 0;
    let dictBytes = 0;
    const sorted = [...this.terms.keys()].sort();
    yield;
    let n = 0;
    for (const w of sorted) {
      if (++n % YIELD_TERMS === 0) yield;
      const t = this.terms.get(w)!;
      const term = utf8(w);
      let len = 0;
      for (let i = 1; i < t.groups.length; i += 3) len += t.groups[i]!;
      const skip: number[] = [];
      if (len > SKIP_BYTES) {
        putVar(skip, t.groups.length / 3);
        let num = 0;
        for (let i = 0; i < t.groups.length; i += 3) {
          putVar(skip, t.groups[i + 2]! - num);
          putVar(skip, t.groups[i + 1]!);
          num = t.groups[i + 2]!;
        }
      }
      const total = skip.length + len;
      const head: number[] = [term.length, ...term];
      putVar(head, t.df);
      const inline = head.length + 5 + total <= INLINE_ENTRY;
      putVar(head, total * 2 + (inline ? 1 : 0));
      let entry: Uint8Array;
      if (inline) {
        const body = new Uint8Array(head.length + total);
        body.set(head, 0);
        let at = head.length;
        for (let i = 0; i < t.groups.length; i += 3) {
          body.set(this.slice(t.groups[i]!, t.groups[i + 1]!), at);
          at += t.groups[i + 1]!;
        }
        entry = body;
      } else {
        putVar(head, offset);
        entry = Uint8Array.from(head);
        lists.push({ t, skip });
        offset += total;
      }
      if (entry.length > MAX_ENTRY) throw new SegmentError(`a dictionary entry of ${entry.length} bytes`);
      entries.push({ term, bytes: entry });
      dictBytes += entry.length;
    }
    let slots = this.o.slots ?? Math.max(MIN_SLOTS, Math.ceil(dictBytes / FILL_BYTES), Math.ceil(entries.length / FILL_TERMS));
    const home = this.o.home ?? homeSlot;
    let packed: Uint8Array | undefined;
    let seed = 0;
    let packings = 0;
    for (let attempt = 0; attempt <= MAX_REPACKS && !packed; attempt++) {
      if (attempt) slots = Math.ceil(slots * 1.25) | 1;
      seed = seedOf(this.o.buildSeq, attempt);
      packings++;
      packed = yield* pack(entries, slots, (term) => home(seed, term, slots));
      yield;
    }
    if (!packed) throw new SegmentError(`the dictionary didn't pack in ${packings} tries`);
    const postingsStart = SLOT_BYTES * (slots + 2);
    const bytes = postingsStart + offset;
    if (bytes > MAX_SEGMENT_BYTES) throw new SegmentError(`the segment would be ${bytes} bytes, past ${MAX_SEGMENT_BYTES}`);
    const header: SegmentHeader = {
      format: SEGMENT_FORMAT,
      tokenizer: SEGMENT_TOKENIZER,
      rules: this.o.rules,
      runnerId: this.o.runnerId,
      t0: this.o.t0,
      t1: this.o.t1,
      builtRev: this.o.builtRev,
      buildSeq: this.o.buildSeq,
      seed,
      docs: this.docs,
      tokens: this.tokens,
      slots,
      dictStart: SLOT_BYTES,
      postingsStart,
      bytes,
    };
    write(frontBytes(header));
    write(packed);
    let since = 0;
    for (const { t, skip } of lists) {
      if (skip.length) write(Uint8Array.from(skip));
      for (let i = 0; i < t.groups.length; i += 3) {
        write(this.slice(t.groups[i]!, t.groups[i + 1]!));
        since += t.groups[i + 1]!;
        if (since >= YIELD_BYTES) {
          since = 0;
          yield;
        }
      }
    }
    return { header, stats: { docs: this.docs, tokens: this.tokens, terms: entries.length, slots, packings, dictFill: dictBytes / (slots * SLOT_BYTES), bytes, postingsBytes: offset } };
  }
}

// One pass: slot i takes what slot i-1 passed on (it must all fit), then
// its own entries, and passes on what doesn't fit to i+1 (the last slot's
// to the extra one). Undefined when a slot can't hold what it was passed.
function* pack(entries: { term: Uint8Array; bytes: Uint8Array }[], slots: number, home: (term: Uint8Array) => number): Generator<void, Uint8Array | undefined> {
  const own: { term: Uint8Array; bytes: Uint8Array }[][] = Array.from({ length: slots }, () => []);
  for (let i = 0; i < entries.length; i++) {
    if (i && i % YIELD_TERMS === 0) yield;
    const e = entries[i]!;
    own[home(e.term)]!.push(e);
  }
  yield;
  const out = new Uint8Array((slots + 1) * SLOT_BYTES);
  let passed: { bytes: Uint8Array }[] = [];
  for (let i = 0; i <= slots; i++) {
    if (i && i % YIELD_SLOTS === 0) yield;
    let at = i * SLOT_BYTES;
    const end = at + SLOT_BYTES;
    for (const e of passed) {
      if (at + e.bytes.length > end) return undefined;
      out.set(e.bytes, at);
      at += e.bytes.length;
    }
    passed = [];
    for (const e of own[i] ?? []) {
      if (at + e.bytes.length <= end) {
        out.set(e.bytes, at);
        at += e.bytes.length;
      } else passed.push(e);
    }
  }
  return passed.length ? undefined : out;
}
