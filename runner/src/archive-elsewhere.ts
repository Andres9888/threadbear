// The other computers' half of search_threads and read_thread (docs/
// archive-search-plan.md, stage 4, pieces 3 and 4): Convex asked for their
// threads alongside this computer's own index, what it found put in a list of
// its own, and always a line on what wasn't searched there. An answer never
// looks whole when it isn't, and nothing here throws: the local answer is
// given whatever becomes of this one.
//
// Nothing found is kept, so a switch turned off hides things at once. Only
// which computers share is, for a quarter of an hour, and only to make no
// search while none does.
//
// Never logged: a word of a query, an error's own message, a title or an id.
import { dayOf, saidShort, stamp, toldOf, type Searched } from './archive-said.ts';
import type { RangeAnswer } from './archive-index.ts';
import type { Logger } from './log.ts';

type FarHit = { runnerId: string; threadId: string; title: string; seq: number; ts: number; kind: string; tool?: string; snippet: string };
export type FarAnswer = Omit<Searched, 'hits'> & { hits: readonly FarHit[] };
export type FarQuery = { query: string; mode: 'ranked' | 'exact'; since?: number; until?: number };
/** archive:readText's answer (convex/archiveRead.ts). */
export type FarText = { computer: string; title: string; events: { seq: number; ts: number; kind: string; tool?: string; text: string; from?: number; big?: true }[]; next?: number; nextOffset?: number; holes: { from: number; to: number; some?: true }[]; through: number; stopped?: 'time' | 'text' | 'fault' | 'changing' };
export type FarRead = { threadId: string; fromSeq: number; toSeq?: number; charOffset?: number; maxChars?: number };
type Other = { name: string; shares: boolean };
/** Convex as sync has it (sync.ts archiveElsewhere), or why it can't be asked. */
export type FarBackend = {
  search: (a: FarQuery & { asker: { threadId: string }; elsewhere: true; withinMs: number }) => Promise<FarAnswer>;
  read: (a: FarRead & { asker: { threadId: string } }) => Promise<FarText | null>;
  others: () => Promise<{ computers: Other[]; more?: true }>;
};
export type Cant = 'off' | 'away' | 'tooOld' | 'notOwner';

/** Asked of Convex: it answers with what it has by then. */
const WITHIN_MS = 8_000;
/** And given up on here. */
const ANSWER_MS = 12_000;
// How long what's known of who shares is gone by while none does, and how old it is when it's asked for again.
const KNOWN_MS = 15 * 60_000;
const LOOK_MS = 10 * 60_000;
// Once a search got no answer in all that time, the next ones wait for none until this is over.
const AWAY_MS = 30_000;

const LEAVE_OUT = 'leave it out to look on other computers too';
const MISSING = 'Anything on other computers may be missing.';

// Why Convex gave no answer.
type Failed = { why: 'slow' | 'away' | 'words' | 'budget' | 'old' | 'outside' | 'key' | 'broke'; per?: string; again?: number };

/** What came of asking the other computers, for writeElsewhere. */
export type Elsewhere =
  // Not asked: only this computer's were wanted, or can be (`why`).
  | { kind: 'here'; why: 'here' | 'page' | 'folder' | 'project' }
  | { kind: 'cant'; why: Cant }
  | { kind: 'none'; computers: Other[]; at: number }
  | { kind: 'failed'; failed: Failed }
  | { kind: 'answer'; answer: FarAnswer };

class Slow extends Error {}

/** Asks the other computers, by way of Convex; one for a runner. */
export class ElsewhereSearch {
  private deps: {
    backend: () => FarBackend | Cant;
    log: Logger;
    now: () => number;
    // Tests' shorter one.
    answerMs?: number;
  };
  private known?: { at: number; computers: Other[] };
  private looking?: Promise<void>;
  private awayUntil = 0;
  // Changed as what's known is forgotten: a look on its way then says nothing.
  private turn = 0;

  constructor(deps: ElsewhereSearch['deps']) {
    this.deps = deps;
  }

  /** Who shares, asked now and then (the archive's tick), so that a search made while none does waits for nothing. */
  async look(): Promise<void> {
    if (this.known && this.deps.now() - this.known.at < LOOK_MS) return;
    await this.lookNow();
  }

  /** A switch was changed here: what was known isn't any more. */
  forget(): void {
    this.known = undefined;
    this.looking = undefined;
    this.turn++;
  }

  private lookNow(): Promise<void> {
    if (this.looking) return this.looking;
    const b = this.deps.backend();
    if (typeof b === 'string') return Promise.resolve();
    const look = this.inTime(this.learn(b))
      .catch((e: unknown) => this.deps.log.debug("couldn't ask which computers share their threads", { why: failedBy(e).why }))
      .finally(() => {
        if (this.looking === look) this.looking = undefined;
      });
    return (this.looking = look);
  }

  private async learn(b: FarBackend): Promise<void> {
    const [turn, at] = [this.turn, this.deps.now()];
    const { computers, more } = await b.others();
    // More than it lists: one of the rest may.
    if (this.turn === turn) this.known = { at, computers: more ? [...computers, { name: 'others', shares: true }] : computers };
  }

  // What's known of who shares, unless it's too old to go by.
  private knownNow(): { at: number; computers: Other[] } | undefined {
    return this.known && this.deps.now() - this.known.at < KNOWN_MS ? this.known : undefined;
  }

  async search(selfId: string, q: FarQuery): Promise<Elsewhere> {
    const b = this.deps.backend();
    if (typeof b === 'string') return { kind: 'cant', why: b };
    const now = this.deps.now();
    if (now < this.awayUntil) return { kind: 'failed', failed: { why: 'slow' } };
    try {
      let over = false;
      const asked = (async (): Promise<Elsewhere> => {
        // Not known: that's asked first, and no search made for nothing.
        if (!this.knownNow()) await this.learn(b);
        const known = this.knownNow();
        if (known && !known.computers.some((c) => c.shares)) {
          if (now - known.at > 60_000) void this.lookNow();
          return { kind: 'none', ...known };
        }
        if (over) throw new Slow();
        const turn = this.turn;
        const answer = await b.search({ ...q, asker: { threadId: selfId }, elsewhere: true, withinMs: WITHIN_MS });
        const computers = answer.computers.map((c) => ({ name: c.name, shares: !c.off }));
        if (this.turn === turn && !answer.others) this.known = { at: now, computers };
        return answer.others || computers.some((c) => c.shares) ? { kind: 'answer', answer } : { kind: 'none', computers, at: now };
      })();
      return await this.inTime(asked).finally(() => (over = true));
    } catch (e) {
      return { kind: 'failed', failed: this.failed(e, 'search') };
    }
  }

  /** A thread of another computer's, or null when none may be read there. Throws in words an agent can read. */
  async read(selfId: string, a: FarRead): Promise<FarText | null> {
    const b = this.deps.backend();
    if (typeof b === 'string') throw new Error(`That thread isn't on this computer, and other computers' can't be read: ${CANT[b]}.`);
    try {
      return await this.inTime(b.read({ ...a, asker: { threadId: selfId } }));
    } catch (e) {
      throw new Error(`That thread isn't on this computer, and couldn't be read from Convex: ${because(this.failed(e, 'read'), this.deps.now())}.`);
    }
  }

  private failed(e: unknown, what: string): Failed {
    const failed = failedBy(e);
    if (failed.why === 'slow') this.awayUntil = this.deps.now() + AWAY_MS;
    this.deps.log.warn("other computers' threads weren't searched or read", { what, why: failed.why });
    return failed;
  }

  private async inTime<T>(p: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([p, new Promise<never>((_, no) => (timer = setTimeout(() => no(new Slow()), this.deps.answerMs ?? ANSWER_MS)))]);
    } finally {
      clearTimeout(timer);
    }
  }
}

// By its kind alone: its message may quote what was asked for.
function failedBy(e: unknown): Failed {
  const data = (e as { data?: { kind?: unknown; per?: unknown; again?: unknown } } | null)?.data;
  const text = e instanceof Error ? `${e.name} ${e.message}` : '';
  if (e instanceof Slow || /TimeoutError/.test(text)) return { why: 'slow' };
  switch (data?.kind) {
    case 'rateLimited':
      return { why: 'budget', ...(data.per === 'day' ? { per: 'day' } : {}), ...(typeof data.again === 'number' ? { again: data.again } : {}) };
    case 'tooManyWords':
      return { why: 'words' };
    case 'outside':
      return { why: 'outside' };
    case 'auth':
    case 'forbidden':
      return { why: 'key' };
    case undefined:
      if (/could not find (public )?function|ArgumentValidationError|extra field/i.test(text)) return { why: 'old' };
      return { why: /Server Error/.test(text) ? 'broke' : 'away' };
    default:
      return { why: 'broke' };
  }
}

function because(f: Failed, now: number): string {
  switch (f.why) {
    case 'slow':
      return `no answer in ${ANSWER_MS / 1000} s`;
    case 'away':
      return "Convex can't be reached";
    case 'words':
      return 'the query has too many words for them';
    case 'budget':
      return `searches there have read all they may this ${f.per ?? 'hour'}${f.again ? `; again from ${stamp(f.again, now)}` : ''}`;
    case 'old':
      return 'the backend is to be updated first';
    case 'outside':
      return "this thread is held back by something from outside";
    case 'key':
      return "Convex didn't take this computer's key";
    case 'broke':
      return 'the search there failed';
  }
}

const CANT: Record<Cant, string> = {
  off: 'sync is off on this computer',
  away: "Convex can't be reached",
  tooOld: 'the backend is to be updated first',
  notOwner: "agents on this computer can't search the others yet",
};

type Blocks = { head: string; lines: string[] }[];
export type Writing = {
  mode: 'ranked' | 'exact';
  // Whether this computer has the thread, or may not say so: its own index has it, or it's private, or its record can't be read.
  here: (id: string) => boolean;
  // Masks this computer's values, on one line, cut short.
  brief: (text: string, n: number) => string;
  label: (kind: string, tool?: string) => string;
  now: number;
};
export type Written = {
  // How many threads (ranked) or events (exact) there are to show.
  found: number;
  // The first so many of them, in so many characters; and what's cut, said.
  list: (most: number, chars: number) => { text: string; shown: number; cut?: string };
  // What wasn't searched there, and why.
  lines: string[];
  // Every active computer was searched, and nothing may be missing.
  whole: boolean;
  // Said when nothing's found: what to leave out to look further.
  hint?: string;
  // Only this computer was asked about.
  hereOnly?: true;
};

/** The second list and what's said of it. */
export function writeElsewhere(e: Elsewhere, o: Writing): Written {
  const nothing = (lines: string[], more: Partial<Written> = {}): Written => ({ found: 0, list: () => ({ text: '', shown: 0 }), lines, whole: false, ...more });
  switch (e.kind) {
    case 'here': {
      const why = { here: 'as `here` asks', page: 'as on every page after the first', folder: 'as `folder` is of this computer', project: 'as `project` is of this computer' }[e.why];
      return nothing([`Only this computer was searched, ${why}.`], { hereOnly: true, ...(e.why === 'page' ? {} : { hint: `With \`${e.why}\`, only this computer is searched: ${LEAVE_OUT}.` }) });
    }
    case 'cant':
      if (e.why === 'tooOld') return nothing([`Other computers can't be searched until the backend is updated. ${MISSING}`]);
      return nothing([`Only this computer was searched: ${CANT[e.why]}. ${MISSING}`]);
    case 'failed':
      if (e.failed.why === 'away') return nothing([`Only this computer was searched: ${CANT.away}. ${MISSING}`]);
      if (e.failed.why === 'old') return nothing([`Other computers can't be searched until the backend is updated. ${MISSING}`]);
      return nothing([`Other computers weren't searched: ${because(e.failed, o.now)}. ${MISSING}`]);
    case 'none':
      if (!e.computers.length) return nothing([`There are no other computers (as of ${stamp(e.at, o.now)}).`], { whole: true });
      return nothing([`No other computer shares its threads for search (as of ${stamp(e.at, o.now)}), so these weren't searched: ${o.brief(e.computers.map((c) => c.name).join(', '), 1000)}.`]);
    case 'answer':
      break;
  }
  // Never a thread that's here, which the first list goes by, nor one that's
  // private here, whatever Convex says: not named, and not counted.
  const { hits, computers, ...rest } = e.answer;
  const mine = hits.filter((h) => !o.here(h.threadId));
  const { lines, whole } = saidShort({ ...rest, hits: mine, computers: toldOf(computers, o.here) }, o.now);
  const names = new Map(computers.map((c) => [c.runnerId, c.name]));
  const byThread = new Map<string, FarHit[]>();
  for (const h of mine) {
    const its = byThread.get(h.threadId);
    if (its) its.push(h);
    else byThread.set(h.threadId, [h]);
  }
  const blocks: Blocks = [...byThread].map(([id, its]) => ({
    head: `${id}  ${o.brief(its[0]!.title, 200) || '(untitled)'}  [on ${o.brief(names.get(its[0]!.runnerId) ?? its[0]!.runnerId, 60)}; ${dayOf(Math.max(...its.map((h) => h.ts)))}]`,
    lines: its.map((h) => `   #${h.seq} ${o.brief(o.label(h.kind, h.tool), 120)}, ${stamp(h.ts, 0)}: ${o.brief(h.snippet, 400)}`),
  }));
  const found = o.mode === 'exact' ? mine.length : blocks.length;
  return {
    found,
    list: (most, chars) => {
      const out: string[] = [];
      let [size, shown] = [0, 0];
      for (const b of blocks) {
        if (shown >= most) break;
        const lines: string[] = [];
        let at = size + b.head.length + 2;
        for (const l of b.lines) {
          if (at + l.length + 1 > chars || (o.mode === 'exact' && shown + lines.length >= most)) break;
          lines.push(l);
          at += l.length + 1;
        }
        // A thread goes with all it was found by, or waits.
        if (!lines.length || (o.mode === 'ranked' && lines.length < b.lines.length)) break;
        out.push([b.head, ...lines].join('\n'));
        size = at;
        shown += o.mode === 'exact' ? lines.length : 1;
      }
      const what = o.mode === 'exact' ? 'event' : 'thread';
      return { text: out.join('\n\n'), shown, ...(shown < found ? { cut: `Showing ${shown} of ${found} ${what}s found on other computers. Use more words or dates.` } : {}) };
    },
    lines: lines.map((l) => o.brief(l, 2000)),
    whole,
  };
}

/** What's said after a read of another computer's thread, up to `to`: the events Convex has no text for, where its text ends, and why it stopped. */
export function farNotes(t: FarText, to: number, asked: number): string[] {
  const holes = t.holes.filter((h) => h.from <= to).map((h) => ({ ...h, to: Math.min(h.to, t.through) }));
  const some = holes.slice(0, 10).map((h) => `${h.some ? 'some of ' : ''}${h.from === h.to ? h.from : `${h.from} to ${h.to}`}`);
  const why = { time: 'It ran out of time there.', text: '', fault: "Some of its text couldn't be read just now: try again.", changing: 'Its text is being sent again or taken out, so it stops here: try again in a few minutes.' };
  return [
    ...(some.length ? [`Convex holds no text for events ${some.join(', ')}${holes.length > some.length ? `, and ${holes.length - some.length} more stretches` : ''}.`] : []),
    ...(t.stopped && why[t.stopped] ? [why[t.stopped]] : []),
    ...(t.next === undefined && asked > t.through ? [`Events after ${t.through} aren't in Convex yet. Leave fromSeq out to read its latest messages.`] : []),
  ];
}

/** A read's events as the local index gives its own. */
export function farRange(t: FarText): RangeAnswer {
  return {
    events: t.events.map(({ big, ...e }) => (big ? { ...e, text: '(More text than can be read from here.)' } : e)),
    ...(t.next === undefined ? {} : { next: t.next }),
    ...(t.nextOffset === undefined ? {} : { nextOffset: t.nextOffset }),
  };
}
