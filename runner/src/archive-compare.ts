// `tb archive search`: the same words asked of this computer's index and of
// Convex (archive:search, API 178), and what one has that the other hasn't,
// with why where it can be told (docs/archive-search-plan.md, stage 3, piece
// C). For the owner, to see how good the search in Convex is before agents
// use it, so what nothing explains is said as that. Only text for the
// terminal of this computer: it has threads' names and snippets.
import type { Span } from './archive-proof.ts';
import { saidLines, WHY, type Searched } from './archive-said.ts';

type Local = { threads: readonly { threadId: string; hits: readonly { seq: number; ts: number }[] }[]; behind?: readonly string[]; lost?: readonly { threadId: string }[] };
type CloudHit = { runnerId: string; threadId: string; title: string; seq: number; ts: number; kind: string; tool?: string; snippet: string };
export type CloudAnswer = Omit<Searched, 'hits'> & { hits: readonly CloudHit[]; cost: { reads: number; bytes: number; ms: number } };
export type Compare = {
  query: string;
  now: number;
  runnerId: string;
  local: Local;
  cloud: CloudAnswer;
  // What this computer's index says is missing of its threads in Convex; none: it couldn't be worked out.
  proof?: { to: number; gaps: Span[]; threads: { id: string; why: string; from: number }[] };
  // Convex asked again for one moment's text; and this index, for some threads alone.
  moment: (at: number) => Promise<CloudAnswer>;
  among: (ids: string[]) => Promise<Local>;
  // A thread of this computer's; `private`: it may not be named, nor be in Convex; `unreadable`: that can't be told.
  thread: (id: string) => { title: string } | 'private' | 'unreadable' | undefined;
  // Masks this computer's values, on one line, cut short.
  brief: (text: string, n: number) => string;
};

const TOP = 10;
const UNEXPLAINED = 'NOT EXPLAINED';

const nth = (n: number) => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;

// Why Convex's answer hasn't a thread this computer has, its best event `h`.
async function whyNotThere(o: Compare, id: string, h: { seq: number; ts: number } | undefined): Promise<string> {
  const me = o.cloud.computers.find((c) => c.runnerId === o.runnerId);
  if (me?.off) return "not in Convex: thread search is off or not allowed there for this computer";
  if (!h) return `${UNEXPLAINED}: it has no event to ask for`;
  let at: CloudAnswer;
  try {
    at = await o.moment(h.ts);
  } catch (e) {
    return `not in its answer, and Convex couldn't be asked for it alone (${o.brief((e as Error).message, 200)})`;
  }
  // By thread and event: a thread that moved has text of another computer's.
  if (at.hits.some((x) => x.threadId === id && x.seq === h.seq)) return me?.none || (me?.from !== undefined && h.ts < me.from) ? 'there, but older than one search got to' : 'there, but lower down than it shows';
  if (me?.moved?.some.some((m) => m.id === id && h.ts < m.at)) return 'not in Convex: said before it moved here from another computer';
  const p = o.proof;
  const known = p?.threads.find((t) => t.id === id && t.from <= h.ts);
  if (known) return `not in Convex: ${WHY[known.why]?.[0] ?? WHY.sending![0]}`;
  if (p?.gaps.some((g) => g.from <= h.ts && h.ts < g.to)) return "not in Convex: that time's index is to be built again";
  if (p && h.ts >= p.to) return 'not in Convex: newer than its index';
  if (at.unread.length || at.unsure || at.capped || at.computers.some((c) => c.none && c.segments)) return "not told: Convex couldn't check all of that moment";
  // This index gives a common word little weight; Convex leaves it out.
  const common = [...at.leftOut, ...(at.leftOutOn ?? []).flatMap((x) => (x.runnerId === o.runnerId ? x.words : []))];
  if (common.length) return `not found there: Convex didn't look up ${common.join(', ')}`;
  if (!p) return "not in Convex, and this computer can't say now what's missing there";
  if (me?.moved?.more) return `${UNEXPLAINED}: not in Convex, and it should be, unless it moved here from another computer`;
  return `${UNEXPLAINED}: not in Convex, and it should be`;
}

// Why this computer's top threads haven't one Convex found.
function whyNotHere(id: string, more: Local): string {
  if (more.threads.some((t) => t.threadId === id)) return 'here too, lower down';
  if (more.behind?.includes(id)) return "not all read into this computer's index yet";
  if (more.lost?.some((l) => l.threadId === id)) return "in this computer's index only in part";
  return `${UNEXPLAINED}: not found in this computer's index`;
}

// What Convex says of its answer, without the names of this computer's
// private threads, or their number; one whose record can't be read may be one.
function told(o: Compare): CloudAnswer {
  const named = <T extends { id: string }>(some: readonly T[]) => some.filter((t) => typeof o.thread(t.id) !== 'string');
  const hidden = (some: readonly { id: string }[]) => some.filter((t) => o.thread(t.id) === 'private').length;
  const of = <T extends { n: number; some: { id: string }[] }>(m: T): T[] => (m.n > hidden(m.some) ? [{ ...m, n: m.n - hidden(m.some), some: named(m.some) }] : []);
  return { ...o.cloud, computers: o.cloud.computers.map(({ moved, ...c }) => ({ ...c, missing: c.missing.flatMap(of), ...(moved ? { moved: of(moved)[0] } : {}) })) };
}

export async function compare(o: Compare): Promise<string> {
  const { cloud } = o;
  const name = (id: string, title: string) => `${id.slice(0, 8)}  ${o.brief(title, 60) || '(untitled)'}`;
  const there = new Map<string, { at: number; hit: CloudHit }>();
  for (const hit of cloud.hits) if (!there.has(hit.threadId)) there.set(hit.threadId, { at: there.size + 1, hit });
  const here: { id: string; title: string; hit?: { seq: number; ts: number } }[] = [];
  for (const t of o.local.threads) {
    const is = o.thread(t.threadId);
    if (typeof is === 'object' && here.length < TOP) here.push({ id: t.threadId, title: is.title, hit: t.hits[0] });
  }
  const lines = [`This computer's best ${here.length}, and where Convex has them:`];
  let both = 0;
  for (const [i, t] of here.entries()) {
    const c = there.get(t.id);
    if (c) both++;
    // One at a time: each counts the most a search may read till it's done.
    lines.push(`${String(i + 1).padStart(3)}. ${name(t.id, t.title)}: ${c ? nth(c.at) : await whyNotThere(o, t.id, t.hit)}`);
  }
  if (!here.length) lines[0] = 'This computer found nothing.';

  const shown = new Set(here.map((t) => t.id));
  const others = [...there.values()].filter((c) => !shown.has(c.hit.threadId));
  const mine = others.map((c) => c.hit.threadId).filter((id) => typeof o.thread(id) === 'object');
  const more: Local = mine.length ? await o.among(mine) : { threads: [] };
  if (others.length) lines.push('', "Convex's that aren't among those:");
  for (const { at, hit } of others) {
    const is = o.thread(hit.threadId);
    const computer = cloud.computers.find((c) => c.runnerId === hit.runnerId)?.name ?? hit.runnerId;
    // Its name and words aren't printed: nothing private is.
    if (is === 'private') lines.push(`${nth(at).padStart(5)}  ${hit.threadId.slice(0, 8)}: PRIVATE on this computer, so it shouldn't be in Convex`);
    else if (is === 'unreadable') lines.push(`${nth(at).padStart(5)}  ${hit.threadId.slice(0, 8)}: its record can't be read on this computer`);
    else {
      const why = is ? whyNotHere(hit.threadId, more) : hit.runnerId === o.runnerId ? "no longer one of this computer's threads" : `on ${o.brief(computer, 60)}`;
      lines.push(`${nth(at).padStart(5)}  ${name(hit.threadId, hit.title)}: ${why}`, `       #${hit.seq} ${o.brief(hit.snippet, 200)}`);
    }
  }
  const { reads, bytes, ms } = cloud.cost;
  lines.push(
    '',
    here.length ? `Convex has ${both} of this computer's best ${here.length} in its own best ${there.size} threads.` : `Convex has ${there.size} thread${there.size === 1 ? '' : 's'}.`,
    `It took ${(ms / 1000).toFixed(1)} s, ${reads} reads and ${(bytes / 1024 ** 2).toFixed(1)} MB.`,
    '',
    'What Convex says of its answer:',
    ...saidLines(told(o), o.now).map((l) => `  ${o.brief(l, 2000)}`),
  );
  return lines.join('\n');
}
