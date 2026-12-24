// What this computer tells the others of its own part of the archive in
// Convex (archive:indexReport; docs/archive-search-plan.md, piece C's rule
// 2): from when its text may be missing there, and which threads, so a
// search from another computer can say what it may have missed. Made from
// the proof (archive-proof.ts); a private thread is never in it, not even
// counted.
import type { Proof, Span, Why } from './archive-proof.ts';
import { REPORT_MOST } from './archive-limits.ts';
import { isThreadIdShape } from './thread-id.ts';

// As sent: all text before `to` can be found, but in `gaps` and from `from`
// on of the threads counted. `some`: the newest of them by id, REPORT_MOST in all.
// `lost`: events of them that this computer has only in part itself.
export type Report = { to: number; gaps: Span[]; lost?: number; threads: { why: string; n: number; from: number; some: { id: string; from: number }[] }[] };
type Reason = Why | 'held' | 'record';
type Found = { to: number; gaps: Span[]; lost: number; threads: { id: string; why: Reason; from: number }[] };
// Why it can't say: threads being read in for the first time (or again), or anything else.
export type Cant = 'reading' | 'unsure';
// What was last sent, and when: a report, or why there was none.
// `taken`: the last taking out its index knew of as it was made.
export type Reported = ((Found & { taken?: number }) | { cant: Cant }) & { at: number };

// Sent about every 10 minutes, so the others see this computer is up; or on
// the next look, a minute on, once what it said last no longer holds. Not
// each time it changes: on a working day that's every minute, and a time
// that only moved on makes the last one no less true. (A look is a minute
// after the last, give or take, hence the slack.)
const EVERY_MS = 9.5 * 60_000;
const LEAST_MS = 55_000;

// `hidden`: undefined, its record can't be read, so it may be private.
export function foundIn({ to, gaps, threads, lost }: Proof, hidden: (id: string) => boolean | undefined, held: (id: string) => boolean): Found {
  return {
    to,
    gaps,
    lost,
    threads: threads.flatMap((t) => {
      const private_ = hidden(t.id);
      if (private_) return [];
      return [{ ...t, why: private_ === undefined ? 'record' : t.why !== 'tool' && held(t.id) ? 'held' : t.why }];
    }),
  };
}

/** Whether it's to be said that it can't say: at once when nothing said here stands, and as often as a report. What a report said stays true meanwhile: Convex takes back what a drop or a put makes untrue. */
export function cantDue(last: Reported | null | undefined, now: number, hidden: (id: string) => boolean | undefined): boolean {
  return !last || now < last.at || now - last.at >= EVERY_MS || namesHidden(last, hidden);
}

/** Whether what was last said names a thread that may be private now: another word is due at once. */
export function namesHidden(last: Reported, hidden: (id: string) => boolean | undefined): boolean {
  return !('cant' in last) && last.threads.some((t) => t.why !== 'record' && hidden(t.id) !== false);
}

/** What was last said, without the threads that may be private now. */
export function without(last: Found, hidden: (id: string) => boolean | undefined): Found {
  return { ...last, threads: last.threads.flatMap((t) => ((h) => (h ? [] : [h === undefined ? { ...t, why: 'record' as const } : t]))(hidden(t.id))) };
}

/** Whether what's found now is to be sent. */
export function reportDue(last: Reported | undefined, found: Found, now: number, hidden: (id: string) => boolean | undefined): boolean {
  if (!last || now < last.at) return true;
  const since = now - last.at;
  if ('cant' in last) return true;
  return since >= EVERY_MS || namesHidden(last, hidden) || (since >= LEAST_MS && !holds(last, found));
}

// Whether all that was said could be found then still can be.
function holds(last: Found, now: Found): boolean {
  if (now.to < last.to) return false;
  const gaps = now.gaps.every((g) => g.from >= last.to || last.gaps.some((l) => l.from <= g.from && l.to >= Math.min(g.to, last.to)));
  const from = new Map(last.threads.map((t) => [t.id, t.from]));
  return gaps && now.threads.every((t) => t.from >= last.to || (from.get(t.id) ?? Infinity) <= t.from);
}

export function reportOf(found: Found): Report {
  // An event may say it's from before 1970; Convex takes no such time, and no odd id.
  const from0 = (n: number) => Math.max(0, n);
  const to = from0(found.to);
  const gaps = found.gaps.map((g) => ({ from: from0(g.from), to: from0(g.to) }));
  const threads = found.threads.map((t) => ({ ...t, from: from0(t.from) }));
  const some = new Set(threads.filter((t) => t.why !== 'record' && isThreadIdShape(t.id)).sort((a, b) => b.from - a.from).slice(0, REPORT_MOST));
  const by = new Map<string, Report['threads'][number]>();
  for (const t of threads) {
    const r = by.get(t.why) ?? { why: t.why, n: 0, from: t.from, some: [] };
    by.set(t.why, r);
    r.n++;
    r.from = Math.min(r.from, t.from);
    if (some.has(t)) r.some.push({ id: t.id, from: t.from });
  }
  // Too many gaps: the oldest are said as one, over what's between them too.
  const old = gaps.slice(0, Math.max(0, gaps.length - REPORT_MOST) + 1);
  return { to, gaps: old.length > 1 ? [{ from: old[0]!.from, to: old.at(-1)!.to }, ...gaps.slice(old.length)] : gaps, ...(found.lost ? { lost: found.lost } : {}), threads: [...by.values()] };
}
