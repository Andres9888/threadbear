// A search of the archive in Convex, start to end (docs/archive-search-plan.md,
// stage 3, piece C): the places the index gives (archive-find.ts), each
// shown only if Convex's text of it, read now, still holds the words. Pure
// and shared, as archive-find.ts is: Convex's action (convex/archiveSearch.ts)
// gives it the segments, the question of what may be shown and the reads; a
// test, buffers.
//
// Whether a place may be shown is asked before its text is read and again
// after, as a file stays readable for a moment once its thread is cleared.
import { blockText, readHeader, TextFault, toolName, type BlockAt } from './archive-format.ts';
import { findInSegments, Gate, textHolds, type FindAnswer, type FindOptions, type FindSegment, type Place } from './archive-find.ts';
import { snippet } from './archive-snippet.ts';

/** A file of a stored stretch: its size, and the first and last seq it has something of (none: not known, from before the upload said). */
export type TextFile = { id: string; bytes: number; first?: number; last?: number };
/** What Convex holds of a place's event now: the thread's id, and the files of its stretch, in order. */
export type Stretch<F extends TextFile = TextFile> = { threadId: string; files: F[] };

export type TextLimits = {
  // Places shown at most, and reads of their text in all, and its bytes.
  shown: number;
  reads: number;
  bytes: number;
  atOnce: number;
  // Bytes in memory at once, as unpacked (HEADER_WEIGHT, TEXT_WEIGHT): one that's more goes alone.
  held: number;
};
export const TEXT_LIMITS: TextLimits = { shown: 30, reads: 200, bytes: 16 * 1024 * 1024, atOnce: 48, held: 24 * 1024 * 1024 };

export type Hit = { runnerId: string; threadId: string; seq: number; piece: number; ts: number; kind: string; tool?: string; snippet: string; score: number; old?: true };
export type SearchedText = {
  hits: Hit[];
  // Where each was, for the caller to ask once more, of all of them at once, before it shows any.
  places: Place[];
  // Places left when enough were shown.
  more: boolean;
  // Places that couldn't be read or weren't reached: any of them may have been a match.
  unsure: number;
  // How many of those couldn't be read, by why (faultOf): for the log.
  faults: Record<string, number>;
  // It ran out of time, or of what it may read of text.
  capped?: 'time' | 'text';
  reads: number;
  bytes: number;
};

// The front of a text file asked for first: it says how long its header is, and most are all in it.
const FRONT = 64 * 1024;
// What reading one takes in memory: a header parsed, by its bytes; a block unpacked, made a string and cut in words, by its characters.
const HEADER_WEIGHT = 5;
const TEXT_WEIGHT = 8;
// The most of an event's other pieces tried when the one named doesn't hold the words.
const OTHERS = 4;

type Range = (start: number, end: number) => Promise<Uint8Array>;
// What a batch needs of a file's header: where its rows start and end, and the blocks of the seqs asked for.
type Header = { first?: BlockAt; last?: BlockAt; of: Map<number, BlockAt[]> };

export async function searchText<F extends TextFile>(
  segments: readonly FindSegment[],
  o: FindOptions & { text?: Partial<TextLimits> },
  io: {
    // For each place, what may be read of it now, or null when none may be shown.
    check: (places: Place[]) => Promise<(Stretch<F> | null)[]>;
    read: (file: F, start: number, end: number) => Promise<Uint8Array>;
    // No read or check starts once this says so.
    late: () => boolean;
  },
): Promise<{ found: FindAnswer; text: SearchedText }> {
  const limits = { ...TEXT_LIMITS, ...o.text };
  const inTime = (read: FindSegment['readPart']): FindSegment['readPart'] => (part, start, end, gone) => (io.late() ? Promise.reject(new Error('out of time')) : read(part, start, end, gone));
  const found = await findInSegments(segments.map((s) => ({ ...s, readPart: inTime(s.readPart) })), o);
  const any = (o.mode ?? 'ranked') === 'ranked';
  const want = [...new Set(found.need.flat())];
  const text: SearchedText = { hits: [], places: [], more: false, unsure: 0, faults: {}, reads: 0, bytes: 0 };
  const reads = new Gate(limits.atOnce);
  const memory = new Gate(limits.held);

  const range = (file: F): Range => (start, end) =>
    reads.run(1, () => {
      if (io.late()) text.capped = 'time';
      else if (text.reads >= limits.reads || text.bytes + end - start > limits.bytes) text.capped ??= 'text';
      if (text.capped) throw new TextFault('no more may be read');
      text.reads++;
      text.bytes += end - start;
      return io.read(file, start, end);
    });

  const headerOf = async (file: F, seqs: ReadonlySet<number>): Promise<Header> => {
    const read = range(file);
    const front = await frontOf(file.bytes, read);
    return memory.run(HEADER_WEIGHT * needOf(front, file.bytes), async () => {
      const { blocks } = await blocksOf(front, file.bytes, read);
      const of = new Map<number, BlockAt[]>();
      for (const b of blocks) {
        if (!seqs.has(b.seq)) continue;
        const list = of.get(b.seq);
        if (list) list.push(b);
        else of.set(b.seq, [b]);
      }
      return { ...(blocks.length ? { first: blocks[0]!, last: blocks.at(-1)! } : {}), of };
    });
  };

  // A place's hit, or none if its event's text doesn't hold the words now.
  const hitOf = async (p: Place, s: Stretch<F>, header: (f: F) => Promise<Header>): Promise<Hit | undefined> => {
    const at = await fileOf(p, s.files, header);
    if (!at) return undefined;
    const others = at.blocks.filter((b) => b.piece !== p.piece).sort((a, b) => Math.abs(a.piece - p.piece) - Math.abs(b.piece - p.piece));
    for (const b of [...at.blocks.filter((x) => x.piece === p.piece), ...others.slice(0, OTHERS)]) {
      // Postings say whole minutes; here is the time itself.
      if (b.end === b.start || b.ts < (o.since ?? -Infinity) || b.ts >= (o.until ?? Infinity)) continue;
      const tool = toolName(b.tool);
      const hit = await memory.run(b.end - b.start + TEXT_WEIGHT * b.len, async () => {
        const t = blockText(await range(at.file)(b.start, b.end), b.len);
        return textHolds(t, found.need, any) ? { runnerId: p.runnerId, threadId: s.threadId, seq: p.seq, piece: b.piece, ts: b.ts, kind: b.kind, ...(tool === undefined ? {} : { tool }), snippet: snippet(t, want), score: p.score, ...(p.old ? { old: p.old } : {}) } : undefined;
      });
      if (hit) return hit;
    }
    return undefined;
  };

  const queue = [...found.places];
  let failed: Place[] = [];
  const next = () => {
    // Those that failed make room for the next best, asked for once the rest have been looked at.
    if (!queue.length && failed.length) {
      queue.push(...found.more(failed));
      failed = [];
    }
    return queue.length > 0;
  };
  while (text.hits.length < limits.shown && !text.capped && next()) {
    if (io.late()) {
      text.capped = 'time';
      break;
    }
    const batch = queue.splice(0, limits.shown - text.hits.length);
    const may = await io.check(batch);
    // A stretch's header is read once for all its places here.
    const seqs = new Map<string, Set<number>>();
    for (const [i, s] of may.entries()) for (const f of s?.files ?? []) seqs.set(f.id, (seqs.get(f.id) ?? new Set()).add(batch[i]!.seq));
    const headers = new Map<string, Promise<Header>>();
    const header = (f: F) => {
      const h = headers.get(f.id) ?? headerOf(f, seqs.get(f.id)!);
      headers.set(f.id, h);
      return h;
    };
    const got = await Promise.all(
      batch.map(async (p, i) => {
        const s = may[i];
        if (!s) return undefined;
        try {
          return await hitOf(p, s, header);
        } catch (e) {
          return faultOf(e);
        }
      }),
    );
    const read = batch.flatMap((p, i) => (got[i] ? [{ p, hit: got[i]! }] : []));
    const still = read.length ? await io.check(read.map((x) => x.p)) : [];
    // One that may not be shown any more is no more said to be unread than shown.
    for (const [i, { hit }] of read.entries()) {
      if (!still[i] || typeof hit !== 'string') continue;
      text.unsure++;
      text.faults[hit] = (text.faults[hit] ?? 0) + 1;
    }
    for (const [i, { p, hit }] of read.entries()) {
      if (still[i] && typeof hit !== 'string') {
        text.hits.push(hit);
        text.places.push(p);
      } else if (!still[i]) failed.push(p);
    }
    for (const [i, p] of batch.entries()) if (!got[i]) failed.push(p);
  }
  // Those kept in place of ones that failed weren't looked at either.
  if (text.capped) text.unsure += queue.splice(0).length + found.more(failed).length;
  text.more = queue.length > 0 || found.unkept > 0 || found.left() > 0;
  return { found, text };
}

// Why a place couldn't be read, for the log: fixed words, their numbers out so
// the same ones count together, or an error's class; never its message,
// which may quote the text.
const faultOf = (e: unknown): string => (e instanceof TextFault ? e.message.replace(/\d+/g, 'N') : (e instanceof Error && e.name) || 'failed');

const frontOf = (size: number, read: Range) => read(0, Math.min(FRONT, size));
// A file's blocks, and the bytes read for them (`front`, and the rest of the header if it's longer).
async function blocksOf(front: Uint8Array, size: number, read: Range): Promise<{ all: Uint8Array; blocks: BlockAt[] }> {
  const need = needOf(front, size);
  let all = front;
  if (need > front.length) {
    all = new Uint8Array(need);
    all.set(front);
    all.set(await read(front.length, need), front.length);
  }
  const h = readHeader(all, size);
  if ('need' in h) throw new TextFault('an archive text file ends early');
  return { all, blocks: h.blocks };
}

// How long a file's header is, front and all, by its first bytes.
function needOf(front: Uint8Array, size: number): number {
  const h = readHeader(front.subarray(0, 12), undefined);
  return 'need' in h ? Math.min(h.need, size) : 12;
}

/**
 * The file of a stretch that has a place, and its event's blocks there. By
 * each file's own first and last seq where they're stored; else by halving,
 * as they're in order: a header read each time, four for the most files
 * there can be (MAX_PARTS). An event cut otherwise than the index had it:
 * the last file looked at with any of it.
 */
async function fileOf<F extends TextFile>(p: Place, files: readonly F[], header: (f: F) => Promise<Header>): Promise<{ file: F; blocks: BlockAt[] } | undefined> {
  const may = files.filter((f) => (f.first ?? 0) <= p.seq && (f.last ?? Infinity) >= p.seq);
  let near: { file: F; blocks: BlockAt[] } | undefined;
  for (let lo = 0, hi = may.length - 1; lo <= hi; ) {
    const mid = (lo + hi) >> 1;
    const file = may[mid]!;
    const h = await header(file);
    const blocks = h.of.get(p.seq);
    if (blocks) near = { file, blocks };
    if (!h.first || !h.last) return near;
    if (isBefore(p, h.first)) hi = mid - 1;
    else if (isBefore(h.last, p)) lo = mid + 1;
    else return near;
  }
  return near;
}

const isBefore = (a: { seq: number; piece: number }, b: { seq: number; piece: number }) => a.seq < b.seq || (a.seq === b.seq && a.piece < b.piece);

/** A file of a thread, for readEvents. `first`: the first event it may have anything of. */
export type ReadFile = { id: string; bytes: number; first: number };
/** An event as read: `from`, the characters of it passed over; `big`: too much text for one read; `files`: which of those given it's from. */
export type ReadEvent = { seq: number; ts: number; kind: string; tool?: string; text: string; from?: number; big?: true; files: number[] };
export type ReadEvents = { events: ReadEvent[]; next?: number; nextOffset?: number; stopped?: 'time' | 'text' | 'fault'; fault?: string };

/**
 * A thread's events from its files, in order, as the thread index's own range
 * gives them (archive-index.ts): at most `maxChars` of text, `charOffset`
 * characters of the first passed over, and where to go on. `past`: where the
 * first file that isn't given starts.
 */
export async function readEvents<F extends ReadFile>(
  files: readonly F[],
  o: { fromSeq: number; toSeq: number; charOffset: number; maxChars: number; reads: number; bytes: number; past?: number },
  io: { read: (file: F, start: number, end: number) => Promise<Uint8Array>; late: () => boolean },
): Promise<ReadEvents> {
  const events: ReadEvent[] = [];
  const cost = { reads: 0, bytes: 0 };
  let used = 0;
  let stopped: 'time' | 'text' | undefined;
  const range = (file: F): Range => async (start, end) => {
    if (io.late()) stopped = 'time';
    else if (cost.reads >= o.reads || cost.bytes + end - start > o.bytes) stopped = 'text';
    if (stopped) throw new TextFault('no more may be read');
    cost.reads++;
    cost.bytes += end - start;
    return io.read(file, start, end);
  };
  // Where it is: the event being read, and the characters of it gone by.
  let cur: ReadEvent | undefined;
  let pos = 0;
  let at = o.fromSeq;
  let reading: F | undefined;
  // An event read to its end last time has nothing more to say, now that no more of it came.
  const passed = () => cur !== undefined && !cur.text && Boolean(cur.from) && !cur.kind.startsWith('withheld');
  try {
    for (const [i, file] of files.entries()) {
      reading = file;
      const read = range(file);
      const { all, blocks } = await blocksOf(await frontOf(file.bytes, read), file.bytes, read);
      for (const b of blocks) {
        if (b.seq < o.fromSeq || b.seq > o.toSeq) continue;
        if (b.seq !== cur?.seq) {
          if (passed()) events.pop();
          else if (cur) used += cur.text.length + 80;
          at = b.seq;
          if (used >= o.maxChars) return { events, next: at };
          const tool = toolName(b.tool);
          const skip = cur ? 0 : o.charOffset;
          cur = { seq: b.seq, ts: b.ts, kind: b.kind, ...(tool === undefined ? {} : { tool }), text: '', ...(skip ? { from: skip } : {}), files: [] };
          events.push(cur);
          pos = 0;
        }
        if (cur.files.at(-1) !== i) cur.files.push(i);
        const from = Math.max(0, (cur.from ?? 0) - pos);
        if (b.kind.startsWith('withheld') || b.len <= from) {
          pos += b.len;
          continue;
        }
        const room = o.maxChars - used - cur.text.length;
        if (room <= 0) return { events, next: b.seq, nextOffset: pos };
        const text = blockText(b.end <= all.length ? all.subarray(b.start, b.end) : await read(b.start, b.end), b.len);
        let end = Math.min(text.length, from + room);
        // Never half a surrogate pair.
        if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1] ?? '')) end--;
        cur.text += text.slice(from, end);
        if (end < text.length) return { events, next: b.seq, nextOffset: pos + end };
        pos += text.length;
      }
    }
  } catch (e) {
    // What was read stands, and it goes on from where this one stopped.
    const why = stopped ?? 'fault';
    const fault = why === 'fault' ? { fault: faultOf(e) } : {};
    const got = cur?.text ? cur.text.length : 0;
    // The file that failed starts after it, so it was all there: on from that file.
    if (cur && reading && reading.first > at) {
      if (passed()) events.pop();
      return { events, next: reading.first, stopped: why, ...fault };
    }
    if (cur && !got) events.pop();
    if (events.length) return { events, next: at, ...(got ? { nextOffset: pos } : {}), stopped: why, ...fault };
    // It never would be read: the next one is.
    if (cur && why === 'text') return { events: [{ ...cur, big: true }], next: at + 1, stopped: why };
    return { events, next: at, ...(o.charOffset ? { nextOffset: o.charOffset } : {}), stopped: why, ...fault };
  }
  if (passed()) events.pop();
  if (o.past === undefined || o.past > o.toSeq) return { events };
  // The rest of the event it ended in may be in that file.
  return { events, stopped: 'text', ...(cur && o.past <= at ? { next: at, nextOffset: pos } : { next: o.past }) };
}
