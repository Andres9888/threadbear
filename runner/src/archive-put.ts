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
 * segment it leaves and no period done this run (put, or found to have no
 * words). R3's newest first puts that part first.
 */
export function leavesGap(live: LiveSegment[], p: Period, done: readonly Period[]): boolean {
  if (p.t1 === null) return false;
  const gone = live.filter((s) => inSpan(s.t0, p));
  const stays = [...live.filter((s) => !inSpan(s.t0, p)), ...done, p];
  return gone.some((s) => (s.t1 === null || s.t1 > p.t1!) && !covers(stays, p.t1!, s.t1));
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
 * run, for leavesGap. Throws PutForbidden.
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
  const give = (why: string, more: { room?: true; refused?: PutRefused } = {}): PutOutcome => ({ done: false, why, tries, ...more });
  while (tries < most) {
    tries++;
    const busy = o.mayPut();
    if (busy) return give(busy);
    const replaces = replacesFor(state.live.segments, p);
    if (leavesGap(state.live.segments, p, state.done)) return give('putting it now would retire a segment whose later part no newer put holds yet (the newer period first)');
    if (!built.parts.length && !replaces.length) return { done: true, none: true, replaced: [], tries };
    if (built.parts.length && !stored) {
      try {
        const ids: string[] = [];
        for (const bytes of built.parts) ids.push(await be.upload(await be.indexUploadUrl({ bytes: bytes.length, replaces, put }), bytes));
        stored = ids;
      } catch (e) {
        const kind = errorKind(e);
        if (kind === 'forbidden') throw new PutForbidden(messageOf(e));
        if (kind === 'retryLater' || kind === 'rateLimited') return give(`no room for it in Convex now (${messageOf(e)})`, { room: true });
        if (kind === 'badArgs' || kind === 'tooMany') return give(`Convex refused a part (${messageOf(e)})`, { refused: 'badArgs' });
        // No answer: the part may be stored or not, so the put is abandoned
        // and a fresh one started (its first ticket drops this one).
        last = `a part's upload got no answer (${messageOf(e)})`;
        put = putId();
        continue;
      }
    }
    let a: PutAnswer;
    try {
      a = await be.putSegment({ put, span: p, replaces, ...(stored ? { segment: { builtRev: built.builtRev, buildSeq: built.buildSeq, parts: stored } } : {}) });
    } catch (e) {
      const kind = errorKind(e);
      if (kind === 'forbidden') throw new PutForbidden(messageOf(e));
      // retryLater (its front couldn't be read), or no answer: the same put again.
      last = kind === 'retryLater' ? `Convex couldn't read it back yet (${messageOf(e)})` : `putSegment got no answer (${messageOf(e)})`;
      if (kind === 'retryLater') await o.wait((o.retryMs ?? PUT_RETRY_MS) * 2 ** later++);
      continue;
    }
    if ('ok' in a) {
      state.live.segments = [...state.live.segments.filter((s) => !replaces.includes(s.id)), ...(a.id ? [{ id: a.id, t0: p.t0, t1: p.t1 }] : [])].sort((x, y) => x.t0 - y.t0);
      return { done: true, ...(a.id ? { id: a.id } : {}), replaced: replaces, tries };
    }
    if (a.refused === 'stale' || a.refused === 'gone') {
      // What's live changed (or the put went): read it again, and a fresh put.
      last = `Convex said ${a.refused} (${a.message})`;
      state.live = await be.liveSegments();
      if (state.live.more) return give('Convex has more live segments of this runner than it lists');
      put = putId();
      stored = undefined;
      continue;
    }
    return give(`Convex refused it as ${a.refused} (${a.message})`, { refused: a.refused });
  }
  return give(`tried ${most} times (${last})`);
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
