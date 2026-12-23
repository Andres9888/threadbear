// What this computer tells the others of its own part of the archive in
// Convex (archive:indexReport; docs/archive-search-plan.md, piece C's rule
// 2): from when its text may be missing there, and which threads, so a
// search from another computer can say what it may have missed. Made from
// the proof (archive-proof.ts); a private thread is never in it, not even
// counted.
import type { Proof, Span, Why } from './archive-proof.ts';
import { REPORT_MOST } from './archive-limits.ts';

// As sent: all text before `to` can be found, but in `gaps` and from `from`
// on of the threads counted. `some`: the newest of them by id, REPORT_MOST in all.
export type Report = { to: number; gaps: Span[]; threads: { why: string; n: number; from: number; some: { id: string; from: number }[] }[] };
type Found = { to: number; gaps: Span[]; threads: { id: string; why: Why | 'held'; from: number }[] };
// What was last sent, and when.
export type Reported = Found & { at: number };

// Sent about every 10 minutes, so the others see this computer is up; or on
// the next look, a minute on, once what it said last no longer holds. Not
// each time it changes: on a working day that's every minute, and a time
// that only moved on makes the last one no less true. (A look is a minute
// after the last, give or take, hence the slack.)
const EVERY_MS = 9.5 * 60_000;
const LEAST_MS = 55_000;

export function foundIn({ to, gaps, threads }: Proof, hidden: (id: string) => boolean, held: (id: string) => boolean): Found {
  return { to, gaps, threads: threads.filter((t) => !hidden(t.id)).map((t) => ({ ...t, why: t.why !== 'tool' && held(t.id) ? 'held' : t.why })) };
}

/** Whether what's found now is to be sent. */
export function reportDue(last: Reported | undefined, found: Found, now: number, hidden: (id: string) => boolean): boolean {
  if (!last || now < last.at) return true;
  const since = now - last.at;
  return since >= EVERY_MS || (since >= LEAST_MS && (!holds(last, found) || last.threads.some((t) => hidden(t.id))));
}

// Whether all that was said could be found then still can be.
function holds(last: Found, now: Found): boolean {
  if (now.to < last.to) return false;
  const gaps = now.gaps.every((g) => g.from >= last.to || last.gaps.some((l) => l.from <= g.from && l.to >= Math.min(g.to, last.to)));
  const from = new Map(last.threads.map((t) => [t.id, t.from]));
  return gaps && now.threads.every((t) => t.from >= last.to || (from.get(t.id) ?? Infinity) <= t.from);
}

export function reportOf({ to, gaps, threads }: Found): Report {
  const some = new Set([...threads].sort((a, b) => b.from - a.from).slice(0, REPORT_MOST));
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
  return { to, gaps: old.length > 1 ? [{ from: old[0]!.from, to: old.at(-1)!.to }, ...gaps.slice(old.length)] : gaps, threads: [...by.values()] };
}
