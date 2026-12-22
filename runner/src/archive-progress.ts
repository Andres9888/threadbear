// What `tb status` and `tb archive limits` say of the archive's search
// index in Convex (docs/archive-search-plan.md, stage 3, S8): how far it
// goes and what it's short of, all worked out from what the schedule already
// keeps (archive-schedule.ts). Sizes, times and spans, and the names of
// threads left out, which only this runner's own commands show.
import { periodSpan } from './archive-periods.ts';
import { putOrder, type Live } from './archive-put.ts';
import { blocker, type Blocked, type PeriodState } from './archive-schedule.ts';
import type { Free } from './archive-limits.ts';

// A period with something its segment lacks, or with none. `put`: when it
// last went up (none: never). `why` it can't go now (none: it goes when
// it's due), for a newer one that has to go first, `on` which.
type Behind = { span: string; put?: number; why?: Exclude<Blocked, 'again'> | 'failed'; on?: string };
// `today`: how far today's segment goes: all of it (true), to a time, or not there at all (none).
export type Progress = { today?: number | true; behind: Behind[] };

/** Threads whose text in Convex isn't in the index: how many, and the first few. */
export type Out = { n: number; ids: string[] };
export type LeftOut = { held: Out; part: Out; again: Out; noNum: Out };

// What of a thread other computers can't find yet (ArchiveIndex.notFindable):
// from which seq it isn't in Convex, or goes up again, and why all of it is left out.
export type NotFindable = { unsent?: number; resend?: number; out?: 'unread' | 'held' | 'again' | 'noNum' };

export type IndexStatus = {
  // Not said until Convex has been asked what it holds.
  progress?: Progress;
  // The names of the first few of each, those that may be shown.
  // `stuck`: couldn't be opened as the last runner handed over, so nothing new of them is read.
  leftOut: { [K in keyof LeftOut | 'stuck']: { n: number; names: string[] } };
  // What went up (tries that failed too) since then: midnight UTC, or the runner's start.
  sent: { since: number; puts: number; bytes: number };
  // Why the last try at all of it failed.
  failing?: string;
};

/** Which periods are behind, and why, given what Convex holds and has room for. */
export function progressOf(periods: readonly PeriodState[], look: { live: Live; free: Free }, now: number): Progress {
  const behind: Behind[] = [];
  let today: Progress['today'] = true;
  for (const p of [...periods].reverse()) {
    if (p.covered && !p.dirt) continue;
    const drop = p.dirt?.drop?.seq ?? -1;
    // Its own trouble first, then that of a newer one its put needs.
    const by = blocker([p], periods, look, now, drop) ?? blocker(putOrder([p], look.live.segments, periods), periods, look, now, drop);
    const failed = by && by.why === 'again' && (by.p.last?.fails ?? 0) > 0;
    const why = by && (by.why !== 'again' ? by.why : failed ? 'failed' : undefined);
    if (p.t1 === null) {
      today = p.last?.put !== undefined && p.last.needs !== 0 && p.covered ? (p.dirt?.since ?? true) : undefined;
      // Today is always a little behind: listed only for a reason.
      if (!why) continue;
    }
    behind.push({ span: periodSpan(p), ...(p.last?.put !== undefined && p.last.needs !== 0 ? { put: p.last.put } : {}), ...(why ? { why } : {}), ...(why && by.p.t0 !== p.t0 ? { on: periodSpan(by.p) } : {}) });
  }
  return { ...(today !== undefined ? { today } : {}), behind };
}

// Periods listed of each kind, and names of threads.
const SPANS = 4;
export const NAMES = 3;

const at = (t: number) => `${new Date(t).toISOString().slice(0, 16).replace('T', ' ')}Z`;
const mib = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MiB`;
function ago(ms: number): string {
  const h = ms / 3_600_000;
  return h < 1 ? `${Math.max(0, Math.round(h * 60))} min ago` : h < 48 ? `${Math.floor(h)} h ago` : `${Math.floor(h / 24)} days ago`;
}
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The lines of `tb status` and `tb archive limits`. */
export function formatIndex(s: IndexStatus, now = Date.now()): string {
  const p = s.progress;
  const today = !p ? "waiting to hear what Convex holds" : p.today === true ? 'today up to date' : p.today === undefined ? 'nothing of today yet' : `today up to ${at(p.today)}`;
  const lines = [`  search index in Convex: ${today}; ${mib(s.sent.bytes)} sent in ${count(s.sent.puts, 'put')} since ${at(s.sent.since)}`];
  if (s.failing) lines.push(`    failing, tried again: ${s.failing}`);
  const say = (what: string, some: Behind[]) => {
    if (!some.length) return;
    const each = some.slice(0, SPANS).map((b) => `${b.span} (${[b.put === undefined ? 'never uploaded' : `uploaded ${ago(now - b.put)}`, ...(b.on ? [`needs ${b.on} first`] : [])].join(', ')})`);
    lines.push(`    ${what}: ${count(some.length, 'period')}: ${each.join(', ')}${some.length > SPANS ? `, and ${some.length - SPANS} more` : ''}`);
  };
  const of = (why: Behind['why']) => (p?.behind ?? []).filter((b) => b.why === why);
  say('no room (tb archive limits raises the limit)', of('room'));
  say('a day too big to upload', of('tooBig'));
  say('failed, tried again later', of('failed'));
  say('waiting for its turn', of(undefined));
  const out = (what: string, o: { n: number; names: string[] }) => {
    if (!o.n) return;
    const names = o.names.map((n) => `"${n}"`).join(', ');
    lines.push(`    ${what}: ${count(o.n, 'thread')}${names ? `: ${names}${o.n > o.names.length ? `, and ${o.n - o.names.length} more` : ''}` : ''}`);
  };
  out("left out until its folder's secrets and its record can be read", s.leftOut.held);
  out('left out until it is read to its end', s.leftOut.part);
  out('left out until its text is sent again', s.leftOut.again);
  out("couldn't be opened after an update (restarting the runner tries again)", s.leftOut.stuck);
  out('no number yet (given as a period of theirs is next built)', s.leftOut.noNum);
  return lines.join('\n');
}
