// When the archive's index segments are built and put on their own
// (docs/archive-search-plan.md, stage 3, S7): which period is due now, and
// how long one that didn't go is left. Pure: all it goes by is what the
// index stores (ArchiveIndex.periodStates: each period's dirt, its last put,
// what holds it back) and what Convex holds live, so a restart changes
// nothing. The runner's side (archive-search.ts, scheduleNow) asks a minute
// apart, and builds and puts one at a time.
//
// A period is due when, most pressing first:
// - something a segment of it may hold was taken out or masked (a drop):
//   once it's been quiet two minutes (a drop is mostly sent again, masked,
//   straight after) or waited ten, the oldest first;
// - it's today and there is new text: every 15 minutes, less often as it
//   grows (TODAY_PER_MIB_MS), as each build uploads the whole of it again;
// - Convex has no segment that is exactly it (the first run, a midnight, a
//   week block's or a month's end, a period cut smaller): newest first;
// - it's an older period and has new text: an hour after the last of it,
//   or six after the first.
// None sooner than 15 minutes after its last put. One whose build or put
// failed is left 10 minutes, doubling to 6 hours, unless something was
// dropped from it since; one Convex had no room for, an hour, whatever
// was dropped.
import { allListed, putOrder, type Live } from './archive-put.ts';
import type { Period } from './archive-periods.ts';

const MIN = 60_000;
/** The least time between a period's puts. */
const GAP_MS = 15 * MIN;
// Today's: longer the bigger it is, so a day uploads at most about 480 MiB
// (20 MiB an hour) however busy, up to TODAY_MOST_MS.
const TODAY_PER_MIB_MS = 3 * MIN;
const TODAY_MOST_MS = 2 * 60 * MIN;
const DROP_QUIET_MS = 2 * MIN;
const DROP_MOST_MS = 10 * MIN;
const NEW_QUIET_MS = 15 * MIN;
const NEW_MOST_MS = 2 * 60 * MIN;
const GREW_QUIET_MS = 60 * MIN;
const GREW_MOST_MS = 6 * 60 * MIN;
const FAIL_MS = 10 * MIN;
const FAIL_MOST_MS = 6 * 60 * MIN;
// When it was no period's own (Convex not answering), every one waits, but
// not so long: all it costs to ask again is one build or one call.
const ALL_MOST_MS = 60 * MIN;
const ROOM_MS = 60 * MIN;
// However new a drop, one that failed isn't tried again sooner than this:
// drops coming all through a build end it each time.
const RETRY_LEAST_MS = 5 * MIN;

// Why a period (or every one) waits: `fails` in a row, since `at`, `until`;
// `dropped` the last touch then, so a drop with a later one ends it, unless
// it waits for `room`.
export type Wait = { fails: number; at: number; until: number; dropped: number; room?: true };
// A period's dirt since its last put: its first touch and its last, and,
// if anything was taken out, when that was first and its last touch's number.
export type DirtOf = { since: number; at: number; drop?: { since: number; seq: number } };
// `covered`: Convex holds exactly its segment, or none and there's nothing
// to put. `held`: some live segment reaches into it, so what was dropped may still be found.
export type PeriodState = Period & { covered: boolean; held: boolean; dirt?: DirtOf; put?: { at: number; bytes: number }; wait?: Wait };

// How long ago `t` was; a time ahead of the clock (it was set back) counts as long ago.
const age = (t: number, now: number) => (t > now ? Infinity : now - t);

/** Whether a wait still holds; `drop`: the newest drop's number, if any. */
export function waits(w: Wait | undefined, now: number, drop?: number): boolean {
  if (!w || w.at > now || now >= w.until) return false;
  return Boolean(w.room) || drop === undefined || drop <= w.dropped || now - w.at < RETRY_LEAST_MS;
}

/** The wait after `fails` failures in a row (`all`: of no one period's own), or (`room`) for room in Convex. */
export function waitAfter(fails: number, now: number, dropped: number, o: { room?: true; all?: boolean } = {}): Wait {
  if (o.room) return { fails: 0, at: now, until: now + ROOM_MS, dropped, room: true };
  return { fails, at: now, until: now + Math.min(o.all ? ALL_MOST_MS : FAIL_MOST_MS, FAIL_MS * 2 ** Math.min(20, fails - 1)), dropped };
}

// How pressing it is now (0 first; undefined: not due), and its place among
// those as pressing. Whether it waits is nextDue's to ask, of it and of what goes before it.
function pressing(s: PeriodState, now: number): [number, number] | undefined {
  // A build that found nothing to put (a day's first text not in Convex yet) holds nothing up.
  const since = s.put?.bytes ? age(s.put.at, now) : Infinity;
  if (since < GAP_MS) return undefined;
  const d = s.dirt;
  if (d?.drop && s.held && (age(d.at, now) >= DROP_QUIET_MS || age(d.drop.since, now) >= DROP_MOST_MS)) return [0, d.drop.since];
  if (s.t1 === null && d) return since >= Math.min(TODAY_MOST_MS, ((s.put?.bytes ?? 0) / 2 ** 20) * TODAY_PER_MIB_MS) ? [1, 0] : undefined;
  const quiet = (ms: number, most: number) => !d || age(d.at, now) >= ms || age(d.since, now) >= most;
  if (!s.covered) return quiet(NEW_QUIET_MS, NEW_MOST_MS) ? [2, -s.t0] : undefined;
  return d && quiet(GREW_QUIET_MS, GREW_MOST_MS) ? [3, -s.t0] : undefined;
}

/**
 * The most pressing period due now, with any newer one its put needs put
 * first (putOrder: newest first, `period` last), or undefined. One that
 * needs a period still waiting is passed over: it would be built for
 * nothing. Of a list with `more` live segments than Convex gives at once,
 * only periods wholly within what it did give are due (allListed): their
 * puts retire what's left over, until the list is whole again. `behind`:
 * the index is still reading threads in (its first time, or built again),
 * so a period built now would be short of them: only a drop doesn't wait.
 */
export function nextDue(periods: readonly PeriodState[], live: Live, now: number, behind = false): { period: Period; order: Period[] } | undefined {
  const due = periods
    .flatMap((s) => {
      const at = pressing(s, now);
      return at && (!behind || at[0] === 0) ? [{ s, at }] : [];
    })
    .sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1]);
  const held = new Set(periods.filter((p) => !allListed(live, p) || waits(p.wait, now, p.dirt?.drop?.seq)).map((p) => p.t0));
  const bare = (p: Period): Period => ({ t0: p.t0, t1: p.t1 });
  for (const { s } of due) {
    const order = putOrder([s], live.segments, periods);
    if (!order.some((p) => held.has(p.t0))) return { period: bare(s), order: order.map(bare) };
  }
  return undefined;
}
