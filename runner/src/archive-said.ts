// What a search of the archive in Convex says of itself: which computers'
// text it covered, to when, and what it may have missed
// (docs/archive-search-plan.md, stage 3, piece C's rule 2). Only what the
// search asked for counts: its dates and its computers. Pure and shared:
// Convex's search works out `computers` (computerOf), the runner that asked
// writes the lines.

import type { LeftOutOn } from './archive-find.ts';

type Span = { from: number; to: number };
type Named = { id: string; title?: string };
type Again = { threads: { id: string; n: number }[]; spans: (Span & { n: number })[]; many?: number };
/** A computer's own word (convex/schema.ts archiveReports; archive-report.ts makes it). */
export type SaidRow = { at: number; off?: true; cant?: 'reading' | 'unsure'; lost?: number; again?: Again; to?: number; gaps?: Span[]; threads?: { why: string; n: number; from: number; some: { id: string; from: number }[] }[] };
/** How far back it was searched (archive-find.ts Reach). */
type Reach = { segments: number; searched: number; from?: number; none?: true };
/**
 * A computer that was asked for. `heard`: when it last said what it has (none:
 * never, so what may be missing isn't known); `to`, `gaps` and `missing`, what
 * it said, as far as the dates asked for reach. `from`: only its text from then
 * on was searched; `none`: none of it was. `off`: it shares none. `cant`: it
 * can't say what's missing now. `again`: more of its threads are being sent
 * again than it has a list of. `lost`: events it has only in part itself.
 * `over`: its index is in more pieces than one search takes. `moved`: threads
 * that came to it from another computer, at `at`: neither has their text from
 * before then in its index (`more`: more of them than are counted).
 */
export type Computer = Reach & { runnerId: string; name: string; heard?: number; off?: true; cant?: 'reading' | 'unsure'; again?: true; over?: true; lost?: number; to?: number; gaps: Span[]; missing: { why: string; n: number; some: Named[] }[]; moved?: { n: number; more?: true; some: (Named & { at: number })[] } };

/**
 * What may be missing of a search begun when a computer's row was `then`, as
 * it's to be said when its row is `now`: the segments searched are those of
 * `then`, and what was taken out since is in `since`. Nobody is named that
 * the row now doesn't: that thread may be private since, so what `then` said
 * of it is said of its time alone.
 */
export function asOf(then: SaidRow | null, now: SaidRow | null, since?: Again): SaidRow | null {
  // Nothing shared any more, or its row gone with the rest of it.
  if (now?.off || (then && !now)) return { at: (now ?? then)!.at, off: true };
  if (!then || !now) return null;
  // None of it was searched, or what may be missing couldn't be said: so it is, whatever it says since.
  if (then.off || then.cant) return then;
  const named = new Set([...(now.threads ?? []).flatMap((t) => t.some.map((x) => x.id)), ...(now.again?.threads ?? []).map((t) => t.id)]);
  const gaps = [...(then.gaps ?? [])];
  const threads = (then.threads ?? []).flatMap((t) => {
    const gone = t.some.filter((x) => !named.has(x.id));
    // It has said something new since; else its row only had them taken out, as they're private.
    if (now.at !== then.at) for (const x of gone) if (x.from < then.to!) gaps.push({ from: x.from, to: then.to! });
    const n = t.n - gone.length;
    return n > 0 ? [{ ...t, n, some: t.some.filter((x) => named.has(x.id)) }] : [];
  });
  const before = then.again?.threads.filter((t) => named.has(t.id)) ?? [];
  const lost = now.at !== then.at && before.length < (then.again?.threads.length ?? 0);
  const many = lost ? 0 : (since?.many ?? then.again?.many);
  const again: Again = { threads: [...before, ...(since?.threads ?? [])], spans: [...(then.again?.spans ?? []), ...(since?.spans ?? [])], ...(many === undefined ? {} : { many }) };
  return { ...then, gaps, threads, again };
}

/** `there`: the threads named that may still be, by id, with their titles. One that's gone since isn't counted. */
export function computerOf(who: { runnerId: string; name: string }, row: SaidRow | null, reach: Reach, there: ReadonlyMap<string, string>, since = -Infinity, until = Infinity): Computer {
  const c: Computer = { runnerId: who.runnerId, name: who.name, segments: reach.segments, searched: reach.searched, ...(reach.from === undefined ? {} : { from: reach.from }), ...(reach.none ? { none: true } : {}), gaps: [], missing: [] };
  if (!row) return c;
  c.heard = row.at;
  if (row.off) return { ...c, off: true };
  if (row.cant) return { ...c, cant: row.cant };
  if (row.lost) c.lost = row.lost;
  if (row.again?.many !== undefined) c.again = true;
  if ((row.to ?? 0) < until) c.to = row.to ?? 0;
  c.gaps = [...(row.gaps ?? []), ...(row.again?.spans ?? [])].map(({ from, to }) => ({ from, to })).sort((a, b) => a.from - b.from).filter((g) => g.from < until && g.to > since);
  for (const t of row.threads ?? []) {
    if (t.from >= until) continue;
    const out = t.some.filter((x) => x.from >= until || !there.has(x.id));
    const n = t.n - out.length;
    if (n > 0) c.missing.push({ why: t.why, n, some: t.some.filter((x) => !out.includes(x)).map((x) => ({ id: x.id, title: there.get(x.id)! })) });
  }
  // Taken out since it said so: missing from the first, unless it's listed for that already.
  const listed = new Set(c.missing.flatMap((m) => m.some.map((t) => t.id)));
  const again = [...new Set(row.again?.threads.map((t) => t.id))].filter((id) => there.has(id) && !listed.has(id));
  if (again.length) c.missing.push({ why: 'again', n: again.length, some: again.map((id) => ({ id, title: there.get(id)! })) });
  return c;
}

export type Searched = {
  // The events it found.
  hits: readonly unknown[];
  computers: Computer[];
  // There are more computers than one search asks.
  others?: true;
  // Computers some of whose index couldn't be read.
  unread: string[];
  leftOut: string[];
  // Those left out of one computer's text, as common there or (`big`) with too much of them to read (API 179).
  leftOutOn?: LeftOutOn[];
  more: boolean;
  unsure: number;
  capped?: 'time' | 'text';
};

// One says what it has every 10 minutes at least (archive-report.ts), so past this it isn't there.
const QUIET_MS = 15 * 60_000;
const NAMES = 5;
/** Why a thread's text may be missing, of one and of many. */
export const WHY: Record<string, [one: string, many: string]> = {
  new: ['not read there yet', 'not read there yet'],
  unread: ['with newer text not read there yet', 'with newer text not read there yet'],
  tool: ['waiting for a tool to finish', 'waiting for tools to finish'],
  held: ['waiting for its folder\'s secret values', 'waiting for their folders\' secret values'],
  refused: ["Convex won't take yet", "Convex won't take yet"],
  left: ['not in the index yet', 'not in the index yet'],
  record: ["whose record can't be read there", "whose records can't be read there"],
  again: ['being sent again', 'being sent again'],
  sending: ['still being sent', 'still being sent'],
};

/** The lines a search ends with, the one saying all is well first. */
export function saidLines(s: Searched, now: number): string[] {
  const lines: string[] = [];
  const all = (list: Computer[], f: (c: Computer) => string) => list.map(f).join(', ');
  const quiet = (c: Computer) => c.heard !== undefined && now - c.heard > QUIET_MS && c.to !== undefined;
  const on = s.computers.filter((c) => !c.off);
  const cut = on.filter((c) => c.from !== undefined && !c.none);
  const none = on.filter((c) => c.none && c.segments);
  const whole = on.filter((c) => c.heard !== undefined && !c.cant && !cut.includes(c) && !none.includes(c));
  if (whole.length) lines.push(`Searched: ${all(whole, (c) => (c.to === undefined ? c.name : `${c.name} to ${clock(c.to, now)}`))}.`);
  const read = (c: Computer) => !s.unread.includes(c.runnerId);
  // Of several searched at once, each has its share of the reads and bytes; of one asked for, all of them.
  const shared = on.filter((c) => c.segments).length > 1;
  const why = s.capped === 'time' ? 'it ran out of time' : shared ? "that's each computer's share of what one search may read" : "that's as many reads as one search may make";
  const alone = shared && s.capped !== 'time' ? ', or name one computer in `runners` to give it all of that' : '';
  if (cut.some(read)) lines.push(`Searched back to ${all(cut.filter(read), (c) => `${day(c.from!, now)} on ${c.name}`)} (${why}). Ask with \`until\` for older${alone}.`);
  if (none.some(read)) lines.push(`Not searched: ${all(none.filter(read), (c) => c.name)} (${why}). Ask with narrower dates${alone}.`);
  for (const c of [...cut, ...none].filter((x) => !read(x))) lines.push(`Part of ${c.name}'s index couldn't be read: anything there${c.none ? '' : ` before ${day(c.from!, now)}`} may be missing.`);
  for (const c of on.filter(quiet)) lines.push(`${c.name} was last heard from ${ago(now - c.heard!)} ago: anything there since ${clock(c.to!, now)} may be missing.`);
  for (const c of on.filter((x) => x.cant)) lines.push(`${c.name} ${c.cant === 'reading' ? 'is reading its threads in again' : "can't say now what of its is here"}${now - c.heard! > QUIET_MS ? ` (last heard from ${ago(now - c.heard!)} ago)` : ''}: anything there may be missing.`);
  for (const c of on.filter((x) => x.over)) lines.push(`${c.name}'s index is in more pieces than one search looks in: anything there may be missing.`);
  for (const c of on.filter((x) => x.again)) lines.push(`${c.name} is sending much of its text again: anything there may be missing.`);
  for (const c of on.filter((x) => x.gaps.length)) lines.push(`May be missing: anything on ${c.name} ${c.gaps.slice(-NAMES).map((g, i, all) => (g.from > 0 ? `${all[i - 1]?.from ? '' : 'from '}${clock(g.from, now)} to ${clock(g.to, now)}` : `before ${clock(g.to, now)}`)).join(', ')}${c.gaps.length > NAMES ? `, and ${c.gaps.length - NAMES} earlier stretches` : ''}.`);
  const missing = on.flatMap((c) => c.missing.map((m) => {
    const names = m.some.slice(0, NAMES).map((t) => t.title || t.id.slice(0, 8));
    if (m.n > names.length && names.length) names.push(`${m.n - names.length} more`);
    return `${m.n} thread${m.n === 1 ? '' : 's'} on ${c.name} ${WHY[m.why]?.[m.n === 1 ? 0 : 1] ?? WHY.sending![0]}${names.length ? ` (${names.join(', ')})` : ''}`;
  }));
  if (missing.length) lines.push(`May be missing: ${missing.join('; ')}.`);
  for (const c of on) {
    if (!c.moved) continue;
    const { n, more, some } = c.moved;
    const names = some.slice(0, NAMES).map((t) => t.title || t.id.slice(0, 8));
    if (n > names.length) names.push(`${more ? 'over ' : ''}${n - names.length} more`);
    else if (more && n) names.push('and more');
    lines.push(`May be missing: what was said before the move in ${n ? `${more ? 'over ' : ''}${n}` : 'some'} thread${n === 1 && !more ? '' : 's'} moved to ${c.name} from another computer${names.length ? ` (${names.join(', ')})` : ''}.`);
  }
  const unknown = on.filter((c) => c.heard === undefined);
  if (unknown.length) lines.push(`Not known what may be missing: ${all(unknown, (c) => c.name)}.`);
  if (!s.hits.length) for (const c of on.filter((x) => x.lost)) lines.push(`${c.lost} event${c.lost === 1 ? ' is' : 's are'} only in part in ${c.name}'s index.`);
  const off = s.computers.filter((c) => c.off);
  if (off.length) lines.push(`Not searched, as thread search is off or not allowed there: ${all(off, (c) => c.name)}.`);
  if (s.others) lines.push('Not every computer was searched, as there are too many: name some with `runners`.');
  if (s.unsure) lines.push(`${s.unsure} more that may match couldn't be checked${s.capped === 'time' ? ' in time' : s.capped ? ', as one search reads only so much text' : ''}.`);
  if (s.more) lines.push('There may be more: use more words, or dates.');
  if (s.leftOut.length) lines.push(`Not searched for, as too common, single letters or too many: ${s.leftOut.join(', ')}.`);
  for (const x of s.leftOutOn ?? []) {
    const c = on.find((c) => c.runnerId === x.runnerId);
    if (c) lines.push(`Not searched for on ${c.name}, as ${x.big ? shared ? "there's more of it there than its share of one search may read (named alone in `runners`, it has all of it)" : "there's more of it there than one search may read" : 'too common there'}: ${x.words.join(', ')}.`);
  }
  return lines;
}

/**
 * What Convex says of some computers, without the threads that are to be
 * told of nowhere here (`hide`: private on this computer, say): out of every
 * list and every count. `name`: which of the rest may be named.
 */
export function toldOf(computers: readonly Computer[], hide: (id: string) => boolean, name: (id: string) => boolean = () => true): Computer[] {
  const of = <T extends { n: number; more?: true; some: { id: string }[] }>(m: T): T[] => {
    const some = m.some.filter((t) => !hide(t.id));
    const n = m.n - (m.some.length - some.length);
    return n > 0 || m.more ? [{ ...m, n, some: some.filter((t) => name(t.id)) }] : [];
  };
  return computers.map(({ moved, ...c }) => {
    const left = moved && of(moved)[0];
    return { ...c, missing: c.missing.flatMap(of), ...(left ? { moved: left } : {}) };
  });
}

// What saidShort's details take together, at most; and one computer's, at least.
const SHORT = 1200;
const SHARE = 200;

/**
 * The same for an agent, of computers other than its own, in about SHORT
 * characters: first the computers that weren't searched, then those that
 * can't say what's missing, then what is, each computer within a share of its
 * own. What's cut is counted beside its computer, and the first line counts
 * all of it. `whole`: every one was searched and nothing may be missing.
 */
export function saidShort(s: Searched, now: number): { lines: string[]; whole: boolean } {
  const name = (c: Computer) => (c.name.length > 40 ? `${c.name.slice(0, 40)}…` : c.name);
  const names = (list: Computer[]) => list.map(name).join(', ');
  const on = s.computers.filter((c) => !c.off);
  const unread = (c: Computer) => s.unread.includes(c.runnerId);
  const late = (c: Computer) => c.heard !== undefined && now - c.heard > QUIET_MS;
  const none = on.filter((c) => c.none && c.segments);
  const cut = on.filter((c) => c.from !== undefined && !c.none);
  const cant = on.filter((c) => c.cant);
  const unknown = on.filter((c) => c.heard === undefined);
  const whole = on.filter((c) => !none.includes(c) && !cut.includes(c) && !cant.includes(c) && !unknown.includes(c));
  const more = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const lacks = (c: Computer) => c.missing.reduce((n, m) => n + m.n, 0) + (c.moved?.n ?? 0);
  // All that's lacking, whatever's cut below.
  const but = (c: Computer) => {
    const all = [c.gaps.length ? `${c.gaps.length} stretch${c.gaps.length === 1 ? '' : 'es'} of time` : '', lacks(c) ? `${c.moved?.more ? 'over ' : ''}${more(lacks(c), 'thread')}` : c.moved ? 'some threads' : ''].filter(Boolean);
    return all.length ? ` but for ${all.join(' and ')}` : '';
  };
  const lines: string[] = [];
  if (whole.length) lines.push(`Searched: ${whole.map((c) => `${name(c)}${c.to === undefined ? '' : ` to ${stamp(c.to, now)}`}${but(c)}`).join(', ')}.`);
  const good = lines.length;
  const off = s.computers.filter((c) => c.off);
  if (off.length) lines.push(`Not searched, as thread search is off or not allowed there: ${names(off)}.`);
  const why = s.capped === 'time' ? 'it ran out of time' : 'as far as one search reads';
  if (none.some((c) => !unread(c))) lines.push(`Not searched: ${names(none.filter((c) => !unread(c)))} (${why}). Ask with narrower dates.`);
  if (cut.some((c) => !unread(c))) lines.push(`Searched only back to ${cut.filter((c) => !unread(c)).map((c) => `${dayOf(c.from!)} on ${name(c)}`).join(', ')} (${why}). Ask with until for older.`);
  for (const c of [...cut, ...none].filter(unread)) lines.push(`Part of ${name(c)}'s index couldn't be read: anything there${c.none ? '' : ` before ${dayOf(c.from!)}`} may be missing.`);
  if (s.others) lines.push('Not every computer was searched, as there are too many.');
  if (cant.length) lines.push(`Can't say now what's missing: ${names(cant)}. Anything there may be.`);
  if (unknown.length) lines.push(`Not known what may be missing: ${names(unknown)}.`);
  for (const c of on.filter((x) => late(x) && !x.cant && x.to !== undefined)) lines.push(`${name(c)} was last heard from ${ago(now - c.heard!)} ago: anything there since ${stamp(c.to!, now)} may be missing.`);
  const [again, over] = [on.filter((c) => c.again), on.filter((c) => c.over)];
  if (again.length) lines.push(`Anything may be missing on ${names(again)}: much of the text there is being sent again.`);
  if (over.length) lines.push(`Anything may be missing on ${names(over)}: the index there is in more pieces than one search looks in.`);
  const short = on.filter((c) => c.gaps.length || c.missing.length || c.moved);
  let left = SHORT - lines.join('\n').length;
  for (const [i, c] of short.entries()) {
    const most = Math.max(SHARE, Math.floor(left / (short.length - i)));
    const line = shortOf(c, name(c), most, now);
    left -= line.length;
    lines.push(line);
  }
  if (!s.hits.length) for (const c of on.filter((x) => x.lost)) lines.push(`${more(c.lost!, 'event')} on ${name(c)} ${c.lost === 1 ? 'is' : 'are'} only in part in its index.`);
  // No number: a thread that's private here may be among them.
  if (s.unsure) lines.push(`Some there that may match couldn't be checked${s.capped === 'time' ? ' in time' : ''}.`);
  else if (s.capped && !cut.length && !none.length) lines.push(`The search there didn't get to all of it (${why}).`);
  if (s.more) lines.push('There may be more on other computers: use more words, or dates.');
  const words = new Set([...s.leftOut, ...(s.leftOutOn ?? []).filter((x) => on.some((c) => c.runnerId === x.runnerId)).flatMap((x) => x.words)]);
  if (words.size) lines.push(`Not searched for on ${s.leftOut.length ? 'other computers' : names(on.filter((c) => s.leftOutOn!.some((x) => x.runnerId === c.runnerId)))}, as too common there or too many: ${[...words].slice(0, 10).join(', ')}${words.size > 10 ? `, and ${words.size - 10} more` : ''}.`);
  return { lines, whole: lines.length === good && !whole.some(but) };
}

// What may be missing of one computer, in `most` characters: the latest
// stretch and the first of each kind of thread come before any more of either.
function shortOf(c: Computer, name: string, most: number, now: number): string {
  const title = (t: Named) => ((x) => (x.length > 50 ? `${x.slice(0, 50)}…` : x))(t.title || t.id.slice(0, 8));
  const gaps = [...c.gaps].reverse().map((g) => ({ text: g.from > 0 ? `${stamp(g.from, now)} to ${stamp(g.to, now)}` : `anything before ${stamp(g.to, now)}`, n: 1, over: false }));
  const threads = [...c.missing.map((m) => ({ ...m, over: false, why: WHY[m.why] ?? WHY.sending! })), ...(c.moved ? [{ n: c.moved.n, over: c.moved.more === true, some: c.moved.some, why: ['moved there, what was said before that', 'moved there, what was said before that'] as [string, string] }] : [])].map((m) => {
    const some = m.some.slice(0, 2).map(title);
    const rest = m.n - some.length;
    return { text: `${m.n ? `${m.over ? 'over ' : ''}${m.n} thread${m.n === 1 && !m.over ? '' : 's'}` : 'some threads'} ${m.why[m.n === 1 && !m.over ? 0 : 1]}${some.length ? ` (${some.join(', ')}${rest > 0 ? `, and ${m.over ? 'over ' : ''}${rest} more` : m.over ? ', and more' : ''})` : ''}`, n: m.n, over: m.over };
  });
  const said: string[] = [];
  let [size, cut] = [`May be missing on ${name}: `.length + ` and over 9999 more on ${name}.`.length, 0];
  // More of those than anyone counted.
  let over = false;
  // Threads and stretches by turns.
  for (const part of Array.from({ length: Math.max(gaps.length, threads.length) }, (_, i) => [threads[i], gaps[i]]).flat()) {
    if (!part) continue;
    if (cut || over || (said.length && size + part.text.length + 2 > most)) {
      cut += part.n;
      over ||= part.over;
    } else {
      said.push(part.text);
      size += part.text.length + 2;
    }
  }
  return `May be missing on ${name}: ${said.join('; ')}${cut || over ? `; and ${cut ? `${over ? 'over ' : ''}${cut} ` : ''}more on ${name}` : ''}.`;
}

// Times as search_threads and read_thread give them, in UTC; the hour alone, today.
export const dayOf = (ts: number) => new Date(ts).toISOString().slice(0, 10);
export function stamp(ts: number, now: number): string {
  const time = `${new Date(ts).toISOString().slice(11, 16)}Z`;
  return dayOf(ts) === dayOf(now) ? time : `${dayOf(ts)} ${time}`;
}

const two = (n: number) => String(n).padStart(2, '0');
// A day as people say it, by this computer's clock; its year when it isn't this one.
function day(ts: number, now: number): string {
  const d = new Date(ts);
  return `${d.getDate()} ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][d.getMonth()]}${d.getFullYear() === new Date(now).getFullYear() ? '' : ` ${d.getFullYear()}`}`;
}
function clock(ts: number, now: number): string {
  const d = new Date(ts);
  const time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  return d.toDateString() === new Date(now).toDateString() ? time : `${day(ts, now)}, ${time}`;
}
function ago(ms: number): string {
  const [n, what] = ms < 3_600_000 ? [ms / 60_000, 'minute'] : ms < 2 * 86_400_000 ? [ms / 3_600_000, 'hour'] : [ms / 86_400_000, 'day'];
  const k = Math.round(n);
  return `${k} ${what}${k === 1 ? '' : 's'}`;
}
