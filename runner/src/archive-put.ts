// The put sequence (docs/archive-search-plan.md, stage 3, S6; section f's
// Decisions 1 and 2; docs/protocol/keys.md's `liveSegments`,
// `indexUploadUrl` and `putSegment`): a built period's segment into Convex,
// one put a period, a group's periods newest first.
//
// - Each try at a period is a put under a fresh random name (putId); only
//   putSegment's own retry after a lost answer or a thrown `retryLater`
//   repeats it.
// - `replaces` is exactly the runner's live segments whose t0 is in the
//   period (replacesFor). A put that would retire a segment reaching past
//   the period, with what's past it covered by nothing else, isn't made
//   (leavesGap): newest first (putOrder) puts that part first.
// - Only a put Convex took (`{ ok }`, a lost answer's repeat too) clears
//   the period's dirt (the worker's buildDone). Anything else keeps it.
// - One budget of tries a period a run (PUT_TRIES), whatever the answers:
//   retryLater, a lost answer, stale or gone and the replan, a part whose
//   upload got no answer. So no mix of them loops.
import crypto from 'node:crypto';
import type { Period } from './archive-periods.ts';

export type LiveSegment = { id: string; t0: number; t1: number | null; builtRev?: number; buildSeq?: number; parts?: number; bytes?: number; at?: number };
export type Live = { segments: LiveSegment[]; more: boolean };
type PutRefused = 'stale' | 'gone' | 'front' | 'tooMany' | 'badArgs';
export type PutAnswer = { ok: true; id?: string } | { refused: PutRefused; message: string };
// What the backend gives the sequence (sync.ts archiveText, API 169).
export type SegmentBackend = {
  liveSegments(): Promise<Live>;
  indexUploadUrl(a: { bytes: number; replaces: string[]; put: string }): Promise<string>;
  upload(url: string, bytes: Uint8Array): Promise<string>;
  putSegment(a: { put: string; span: Period; replaces: string[]; segment?: { builtRev: number; buildSeq: number; parts: string[] } }): Promise<PutAnswer>;
};

// Tries at one period in one run, of every kind together.
const PUT_TRIES = 6;
// The first wait before the same put again after a `retryLater`, doubling.
const PUT_RETRY_MS = 2_000;

/** A put's name: fresh and random for every try at a period (PUT_ID's letters). */
export function putId(): string {
  return crypto.randomBytes(12).toString('base64url');
}

const inSpan = (t: number, p: Period) => t >= p.t0 && (p.t1 === null || t < p.t1);

/** The live segments a put of `p` must name: exactly those whose t0 is in it, sorted. */
export function replacesFor(live: LiveSegment[], p: Period): string[] {
  return live
    .filter((s) => inSpan(s.t0, p))
    .map((s) => s.id)
    .sort();
}

// Whether the spans cover [a, b) (b null: on for ever).
function covers(spans: Period[], a: number, b: number | null): boolean {
  let at = a;
  for (;;) {
    if (b !== null && at >= b) return true;
    // The furthest a span holding `at` reaches (null: for ever; undefined: none holds it).
    let reach: number | null | undefined;
    for (const s of spans) {
      if (s.t0 > at || (s.t1 !== null && s.t1 <= at)) continue;
      if (s.t1 === null) reach = null;
      else if (reach !== null && (reach === undefined || s.t1 > reach)) reach = s.t1;
    }
    if (reach === undefined) return false;
    if (reach === null) return true;
    at = reach;
  }
}

/**
 * Whether putting `p` now would leave time no segment covers: a segment it
 * retires that reaches past `p`'s end, its part past it covered by no live
 * segment starting at or after that end and no period done this run (put,
 * or found to have no words). Only those count: a live segment starting
 * before `p` (an old today whose period's put failed) was put before the
 * one retired, so it doesn't hold that one's later rows; one starting at or
 * after `p`'s end was put after it (that put would have replaced it
 * otherwise). R3's newest first puts that part first.
 */
export function leavesGap(live: LiveSegment[], p: Period, done: readonly Period[]): boolean {
  if (p.t1 === null) return false;
  const end = p.t1;
  const gone = live.filter((s) => inSpan(s.t0, p));
  const later = [...live.filter((s) => s.t0 >= end), ...done];
  return gone.some((s) => (s.t1 === null || s.t1 > end) && !covers(later, end, s.t1));
}

/**
 * The periods to put, newest first (R3): the dirty ones, and every period
 * of the layout covering what a segment one of them retires holds past its
 * end (a midnight or a month end passed since it was put), so that part is
 * put before it.
 */
export function putOrder(dirty: readonly Period[], live: LiveSegment[], layout: readonly Period[]): Period[] {
  const want = new Map(dirty.map((p) => [p.t0, p]));
  for (let changed = true; changed; ) {
    changed = false;
    for (const p of [...want.values()]) {
      if (p.t1 === null) continue;
      for (const s of live) {
        if (!inSpan(s.t0, p) || (s.t1 !== null && s.t1 <= p.t1)) continue;
        for (const q of layout) {
          const overlaps = (q.t1 === null || q.t1 > p.t1) && (s.t1 === null || q.t0 < s.t1);
          if (overlaps && !want.has(q.t0)) {
            want.set(q.t0, q);
            changed = true;
          }
        }
      }
    }
  }
  return [...want.values()].sort((a, b) => b.t0 - a.t0);
}

// A thrown error's kind (ConvexError's `data.kind`, or as convexPoster words it).
function errorKind(e: unknown): string | undefined {
  const k = (e as { data?: { kind?: unknown } } | null)?.data?.kind;
  if (typeof k === 'string') return k;
  return /"kind"\s*:\s*"(\w+)"/.exec(String((e as Error | null)?.message ?? ''))?.[1];
}

/** Convex refused this runner for good (`forbidden`): the whole sequence stops. */
export class PutForbidden extends Error {}
// The handover guard said no mid-put (putPeriod's own: it gives the period up).
class PutStopped extends Error {}

// How one period's put ended. `done`: Convex took it (`id`: the segment,
// none for a put that only retired, `none` when there was nothing to put
// or retire). `room`: no room for it now (waiting). Anything but done keeps
// the period's dirt.
export type PutOutcome = { done: true; id?: string; none?: true; replaced: string[]; tries: number } | { done: false; why: string; room?: true; refused?: PutRefused; tries: number };

/**
 * One built period into Convex. `parts`: its segment's files in order
 * (none: no words, so the put only retires what it replaces, or there is
 * nothing to do). `live` is read and kept up to date: a DONE put's
 * replaced segments go and its own comes in. `done`: periods done this
 * run, for leavesGap. `mayPut` (the handover guard) is asked before every
 * ticket, every part and every putSegment: a handover starting mid-put
 * stops it there (one whose answer is pending goes on). Throws
 * PutForbidden.
 */
export async function putPeriod(
  be: SegmentBackend,
  p: Period,
  built: { builtRev: number; buildSeq: number; parts: Uint8Array[] },
  state: { live: Live; done: Period[] },
  o: { mayPut: () => string | undefined; wait: (ms: number) => Promise<void>; retryMs?: number; tries?: number },
): Promise<PutOutcome> {
  const most = o.tries ?? PUT_TRIES;
  let tries = 0;
  let put = putId();
  let stored: string[] | undefined;
  let last = '';
  let later = 0;
  // A retire-only put whose answer was lost: what it named, so a later
  // look that finds them gone says it retired them.
  let retiring: string[] = [];
  const give = (why: string, more: { room?: true; refused?: PutRefused } = {}): PutOutcome => ({ done: false, why, tries, ...more });
  const guard = () => {
    const busy = o.mayPut();
    if (busy) throw new PutStopped(busy);
  };
  // What's live read again (a replan), and a fresh put. False: given up (Convex lists `more`).
  const relist = async (): Promise<boolean> => {
    state.live = await be.liveSegments();
    put = putId();
    stored = undefined;
    return !state.live.more;
  };
  tryLoop: while (tries < most) {
    tries++;
    const lastTry = tries >= most;
    try {
      guard();
      const replaces = replacesFor(state.live.segments, p);
      if (leavesGap(state.live.segments, p, state.done)) return give('putting it now would retire a segment whose later part no newer put holds yet (the newer period first)');
      if (!built.parts.length && !replaces.length) {
        // A lost retire-only answer that did go in: the segments it named are gone.
        const retired = retiring.filter((id) => !state.live.segments.some((s) => s.id === id));
        return retired.length ? { done: true, replaced: retired, tries } : { done: true, none: true, replaced: [], tries };
      }
      if (built.parts.length && !stored) {
        const ids: string[] = [];
        for (const bytes of built.parts) {
          guard();
          let url: string;
          try {
            url = await be.indexUploadUrl({ bytes: bytes.length, replaces, put });
          } catch (e) {
            const kind = errorKind(e);
            if (kind === 'forbidden') throw new PutForbidden(messageOf(e));
            if (kind === 'retryLater' || kind === 'rateLimited') return give(`no room for it in Convex now (${messageOf(e)})`, { room: true });
            if (kind === 'badArgs' && !lastTry) {
              // A segment it names retired since the listing reads as badArgs
              // too: read the live set again, and if what it replaces changed,
              // that was it (a replan); if not, the call itself is wrong.
              if (!(await relist())) return give('Convex has more live segments of this runner than it lists');
              if (!sameIds(replacesFor(state.live.segments, p), replaces)) {
                last = `a segment it replaced went since the listing (${messageOf(e)})`;
                continue tryLoop;
              }
            }
            if (kind === 'badArgs' || kind === 'tooMany') return give(`Convex refused a ticket for a part (${messageOf(e)})`, { refused: 'badArgs' });
            throw e;
          }
          guard();
          ids.push(await be.upload(url, bytes));
        }
        stored = ids;
      }
      guard();
      let a: PutAnswer;
      try {
        a = await be.putSegment({ put, span: p, replaces, ...(stored ? { segment: { builtRev: built.builtRev, buildSeq: built.buildSeq, parts: stored } } : {}) });
      } catch (e) {
        const kind = errorKind(e);
        if (kind === 'forbidden') throw new PutForbidden(messageOf(e));
        // retryLater (its front couldn't be read), or no answer: the same put again.
        last = kind === 'retryLater' ? `Convex couldn't read it back yet (${messageOf(e)})` : `putSegment got no answer (${messageOf(e)})`;
        if (!stored && kind !== 'retryLater') retiring = replaces;
        if (kind === 'retryLater' && !lastTry) await o.wait((o.retryMs ?? PUT_RETRY_MS) * 2 ** later++);
        continue;
      }
      if ('ok' in a) {
        state.live.segments = [...state.live.segments.filter((s) => !replaces.includes(s.id)), ...(a.id ? [{ id: a.id, t0: p.t0, t1: p.t1 }] : [])].sort((x, y) => x.t0 - y.t0);
        return { done: true, ...(a.id ? { id: a.id } : {}), replaced: replaces, tries };
      }
      if (a.refused === 'stale' || a.refused === 'gone') {
        // What's live changed (or the put went): read it again, and a fresh put.
        last = `Convex said ${a.refused} (${a.message})`;
        if (lastTry) break;
        if (!(await relist())) return give('Convex has more live segments of this runner than it lists');
        continue;
      }
      return give(`Convex refused it as ${a.refused} (${a.message})`, { refused: a.refused });
    } catch (e) {
      if (e instanceof PutStopped) return give(e.message);
      if (e instanceof PutForbidden) throw e;
      const kind = errorKind(e);
      if (kind === 'forbidden') throw new PutForbidden(messageOf(e));
      // A part's upload, or a listing, with no answer (or a refused upload:
      // a lapsed claim, a segment it replaces retired since): the part may
      // be stored or not, so the put is abandoned and a fresh one started
      // (its first ticket drops this one), the live set read again.
      last = `a call got no answer, or an upload was refused (${messageOf(e)})`;
      if (kind === 'retryLater') return give(`no room for it in Convex now (${messageOf(e)})`, { room: true });
      if (lastTry) break;
      put = putId();
      stored = undefined;
      try {
        if (!(await relist())) return give('Convex has more live segments of this runner than it lists');
      } catch (e2) {
        if (errorKind(e2) === 'forbidden') throw new PutForbidden(messageOf(e2));
        last = `listing the live segments got no answer (${messageOf(e2)})`;
      }
    }
  }
  return give(`tried ${most} times (${last})`);
}

const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
