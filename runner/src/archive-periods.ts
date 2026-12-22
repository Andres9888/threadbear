// The periods the archive's index segments partition event time into
// (docs/archive-search-plan.md, stage 3), in UTC, as `plan(now)` lays them
// out: undated text before 2024, then each closed month, this month's
// closed week blocks (days 1-7, 8-14, 15-21, 22-28, 29 to the end), the open
// week block up to today, and today, open-ended so text stamped in the
// future lands there too. A row's period is decided by its `ts` alone, a
// time before 1970 counting as 0. A period whose segment was too big for
// one put is laid out as smaller ones (layout).
export type Period = { t0: number; t1: number | null };

export const UNDATED_END = Date.UTC(2024, 0, 1);
const BLOCK_DAYS = [1, 8, 15, 22, 29];

/** Every period from 1970 on, oldest first, as laid out at `now` (ms since 1970). */
export function plan(now: number): Period[] {
  const d = new Date(Math.max(UNDATED_END, now));
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const today = Date.UTC(y, m, d.getUTCDate());
  const out: Period[] = [{ t0: 0, t1: UNDATED_END }];
  for (let t = UNDATED_END; t < Date.UTC(y, m, 1); ) {
    const next = Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth() + 1, 1);
    out.push({ t0: t, t1: next });
    t = next;
  }
  const monthEnd = Date.UTC(y, m + 1, 1);
  for (const [i, day] of BLOCK_DAYS.entries()) {
    const t0 = Date.UTC(y, m, day);
    if (t0 >= monthEnd || t0 >= today) break;
    const t1 = Math.min(monthEnd, BLOCK_DAYS[i + 1] !== undefined ? Date.UTC(y, m, BLOCK_DAYS[i + 1]!) : monthEnd);
    // The open block ends at today; a closed one at its own end.
    out.push({ t0, t1: Math.min(t1, today) });
  }
  out.push({ t0: today, t1: null });
  return out;
}

/** The period `ts` is in, in a plan (plan's order). */
export function periodOf(periods: Period[], ts: number): Period {
  const t = Math.max(0, ts);
  let lo = 0;
  let hi = periods.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (periods[mid]!.t0 <= t) lo = mid;
    else hi = mid - 1;
  }
  return periods[lo]!;
}

const DAY_MS = 86_400_000;
const dayOf = (t: number) => Math.floor(t / DAY_MS) * DAY_MS;
// A piece is never cut shorter than this: whole seconds, so halving ends.
const MIN_PIECE_MS = 1000;

/** The end of a period as a time: its own, or for the open-ended one the end of the day it starts in. */
export function endOf(p: Period): number {
  return p.t1 ?? dayOf(p.t0) + DAY_MS;
}

/**
 * What a period too big for one segment is laid out as instead: a month
 * its week blocks (the ones it had while it was open, so their segments
 * stay), a few days a day each, and a day (or undated text) its two halves
 * by time, the last of them open-ended if it was. Empty: can't be cut smaller.
 */
export function cut(p: Period): Period[] {
  const end = endOf(p);
  const d = new Date(p.t0);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  if (p.t0 >= UNDATED_END && d.getUTCDate() === 1 && p.t0 === dayOf(p.t0) && p.t1 === Date.UTC(y, m + 1, 1)) {
    const starts = BLOCK_DAYS.map((day) => Date.UTC(y, m, day)).filter((t) => t < end);
    return starts.map((t0, i) => ({ t0, t1: starts[i + 1] ?? end }));
  }
  if (p.t0 >= UNDATED_END && end - p.t0 > DAY_MS) return Array.from({ length: (end - p.t0) / DAY_MS }, (_, i) => ({ t0: p.t0 + i * DAY_MS, t1: p.t0 + (i + 1) * DAY_MS }));
  const mid = Math.floor((p.t0 + end) / 2 / MIN_PIECE_MS) * MIN_PIECE_MS;
  return mid > p.t0 ? [{ t0: p.t0, t1: mid }, { t0: mid, t1: p.t1 }] : [];
}

/**
 * plan(now) with every period that can't be one segment cut smaller: one
 * holding a span known to be `big` (built once, too big for one put). A
 * span once too big stays so for whatever holds it, so a month with a big
 * day keeps its weeks, and that day's week its days.
 */
export function layout(now: number, big: readonly { t0: number; t1: number }[] = []): Period[] {
  const split = (p: Period): Period[] => {
    if (!big.some((b) => b.t0 >= p.t0 && (p.t1 === null || b.t1 <= p.t1))) return [p];
    const pieces = cut(p);
    return pieces.length ? pieces.flatMap(split) : [p];
  };
  return plan(now).flatMap(split);
}

/**
 * Whether `p` is still one of the periods laid out, exactly. A build lays
 * its periods out once and builds each as laid out: past a UTC midnight or
 * a month end, one that's no longer there (today become yesterday, a
 * week's blocks merged into the month) is skipped as stale, never built
 * as whatever period now holds its start.
 */
export function stillPlanned(p: Period, periods: readonly Period[]): boolean {
  return periods.some((x) => x.t0 === p.t0 && x.t1 === p.t1);
}

/** A period as a build's lines name it: `undated..2024-01-01`, `2026-12-01..2026-12-08`, `2026-12-19..now`, with the time where one isn't a midnight. */
export function periodSpan(p: Period): string {
  const day = (t: number) => new Date(t).toISOString().slice(0, t % DAY_MS ? 19 : 10);
  return p.t0 === 0 ? `undated..${day(p.t1!)}` : `${day(p.t0)}..${p.t1 === null ? 'now' : day(p.t1)}`;
}
