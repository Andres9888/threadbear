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
// The thread whose agent asks, and what outside content holds it back, if this runner knows of any (convex/archiveGuard.ts askerMay).
type Asker = { threadId: string; outside?: string };
type Other = { name: string; shares: boolean };
type Known = { at: number; computers: Other[]; more?: true };
/** What outside content holds the thread back, by the check its tools go by (threadbear-mcp.ts heldBack), asked as each call goes. */
export type Held = () => Promise<string | undefined>;
/** Convex as sync has it (sync.ts archiveElsewhere), or why it can't be asked. */
export type FarBackend = {
  // On a key of this computer's own, whose agents search only while the user lets them (API 182).
  keyed?: true;
  search: (a: FarQuery & { asker: Asker; elsewhere: true; withinMs: number }) => Promise<FarAnswer>;
  read: (a: FarRead & { asker: Asker }) => Promise<FarText | null>;
  others: () => Promise<{ computers: Other[]; more?: true; notLet?: true }>;
};
export type Cant = 'off' | 'away' | 'tooOld';

/** Asked of Convex: it answers with what it has by then. */
const WITHIN_MS = 8_000;
/** And given up on here. */
const ANSWER_MS = 12_000;
// How long what's known of who shares is gone by while none does, and how old it is when it's asked for again.
const KNOWN_MS = 15 * 60_000;
const LOOK_MS = 10 * 60_000;
// With no other computer at all, both: one has to be added and let share before there's anything to find, which is asked behind each search too.
const ALONE_MS = 60 * 60_000;
// While Convex isn't answering it's asked again no sooner than this, and nobody waits for it.
const PROBE_MS = 30_000;
// While this computer isn't let search, the tick asks about this often: within five minutes, whichever tick that falls on.
const NOT_LET_MS = 4.5 * 60_000;
// A call that took longer than this and wasn't answered is a hang, whatever its error: a connection given up on after 10 s, say. Offline fails at once.
const SLOW_MS = 2_000;

const LEAVE_OUT = 'leave it out to look on other computers too';
const MISSING = 'Anything on other computers may be missing.';

// Why Convex gave no answer.
type Failed = { why: 'slow' | 'quiet' | 'away' | 'words' | 'budget' | 'old' | 'outside' | 'notLet' | 'key' | 'broke'; per?: string; again?: number; busy?: true };

/** What came of asking the other computers, for writeElsewhere. */
export type Elsewhere =
  // Not asked: only this computer's were wanted, or can be (`why`).
  | { kind: 'here'; why: 'here' | 'page' | 'folder' | 'project' }
  | { kind: 'cant'; why: Cant }
  // `old`: that's too long ago to go by, and why it couldn't be asked again.
  // `more`: there are more computers than were looked at.
  | ({ kind: 'none'; old?: Failed } & Known)
  | { kind: 'failed'; failed: Failed }
  | { kind: 'answer'; answer: FarAnswer };

class Slow extends Error {
  // Another call got no answer in time: this one didn't wait for its own.
  stopped: boolean;
  constructor(stopped = false) {
    super();
    this.stopped = stopped;
  }
}

/**
 * Asks the other computers, by way of Convex; one for a runner.
 *
 * Convex may hang, giving no answer at all. Once one call of any kind has had
 * none in time (`away`), no search waits for one, however long it lasts, until
 * something has answered: one call at a time goes out by itself to see (probe).
 */
export class ElsewhereSearch {
  private deps: {
    backend: () => FarBackend | Cant;
    log: Logger;
    now: () => number;
    // Tests' shorter ones.
    answerMs?: number;
    slowMs?: number;
  };
  private known?: Known;
  private learning?: Promise<void>;
  // Changed as what's known is forgotten: what was asked before then says nothing.
  private turn = 0;
  // What had no answer in time. An action's hang isn't over because a query is answered, unless none is to be made.
  private away?: 'query' | 'action';
  // Answers of each kind so far: a call given up on after a later one was answered says nothing.
  private answers = { query: 0, action: 0 };
  // The user hasn't let this computer's agents search the others, as Convex last said: an agent is told so at once, and who shares is asked again behind it (probe).
  private notLet = false;
  // Convex has said who shares, or that this computer may not know, since the start.
  private heard = false;
  // Calls on their way that count what they may read (convex/archiveSearch.ts): several at once may leave no room for one more.
  private reading = 0;
  private probing = false;
  private probedAt = -Infinity;
  // The searches waiting now: they all stop once one call is given up on.
  private waiting = new Set<(e: Slow) => void>();

  constructor(deps: ElsewhereSearch['deps']) {
    this.deps = deps;
  }

  /** Who shares, asked now and then (the archive's tick), so that a search made while none does waits for nothing. */
  async look(): Promise<void> {
    const b = this.deps.backend();
    if (typeof b === 'string') return;
    if (this.notLet && this.within(this.probedAt, NOT_LET_MS)) return;
    if (this.away === 'query' || this.notLet) return this.probe(b);
    if (!this.within(this.known?.at, this.alone() ? ALONE_MS : LOOK_MS)) await this.lookNow(b);
  }

  /** A switch was changed, here or as Convex says: what was known isn't any more. */
  forget(): void {
    this.known = undefined;
    this.learning = undefined;
    this.turn++;
  }

  // Not so long ago. A time still to come (the clock was set back) is as good as none.
  private within(at: number | undefined, ms: number): boolean {
    const age = this.deps.now() - (at ?? -Infinity);
    return age >= 0 && age < ms;
  }

  private lookNow(b: FarBackend): Promise<void> {
    return this.learn(b).catch((e: unknown) => this.deps.log.debug("couldn't ask which computers share their threads", { why: failedBy(e).why }));
  }

  // One on its way at a time, whoever asks.
  private learn(b: FarBackend): Promise<void> {
    if (this.learning) return this.learning;
    const [turn, at] = [this.turn, this.deps.now()];
    const said = b.others().then((r) => {
      if (r.notLet) throw Object.assign(new Error('not let search'), { data: { kind: 'searchOff' } });
      return r;
    });
    const learning = this.ask('query', said)
      .then(({ computers, more }) => {
        this.heard = true;
        if (this.turn === turn) this.known = { at, computers, ...(more ? { more } : {}) };
        // Nothing to search there, so it's no matter whether a search would be answered.
        if (this.turn === turn && this.noneShares()) this.away = undefined;
      })
      .finally(() => {
        if (this.learning === learning) this.learning = undefined;
      });
    return (this.learning = learning);
  }

  // On a key that may not be let, that's heard before anything else is asked:
  // for 2 s at most, as a computer that isn't let has nothing to wait for.
  private async hear(b: FarBackend): Promise<void> {
    if (!b.keyed || this.heard) return;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Slow(true)), this.deps.slowMs ?? SLOW_MS)));
    await Promise.race([this.learn(b), late]).finally(() => clearTimeout(timer));
  }

  // Only as of when it was last known.
  private noneShares(): boolean {
    return this.known !== undefined && !this.known.computers.some((c) => c.shares);
  }

  // No other computer, as Convex last said.
  private alone(): boolean {
    return this.known?.computers.length === 0 && !this.known.more;
  }

  // What's known is recent enough to go by.
  private fresh(): boolean {
    return this.within(this.known?.at, this.alone() ? ALONE_MS : KNOWN_MS);
  }

  private someShare(): boolean {
    return this.fresh() && !this.noneShares();
  }

  // Waits for a call as long as any may take. None in time: no search waits for the next.
  private async ask<T>(what: 'query' | 'action', p: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const [before, began] = [this.answers[what], this.deps.now()];
    try {
      if (what === 'action') this.reading++;
      const got = await Promise.race([p, new Promise<never>((_, no) => (timer = setTimeout(() => no(new Slow()), this.deps.answerMs ?? ANSWER_MS)))]);
      this.notLet = false;
      this.answered(what);
      return got;
    } catch (e) {
      const { why } = failedBy(e);
      if (why === 'notLet') {
        this.notLet = this.heard = true;
        this.forget();
      }
      if (why === 'slow' || (why === 'away' && this.deps.now() - began >= (this.deps.slowMs ?? SLOW_MS))) this.giveUp(what, before);
      // Refused is answered; not reached isn't.
      else if (why !== 'away') this.answered(what);
      throw e;
    } finally {
      if (what === 'action') this.reading--;
      clearTimeout(timer);
    }
  }

  private answered(what: 'query' | 'action'): void {
    this.answers.query++;
    if (what === 'action') this.answers.action++;
    if (what === 'action' || this.away === 'query') this.away = undefined;
  }

  private giveUp(what: 'query' | 'action', before: number): void {
    if (this.answers[what] !== before) return;
    if (!this.away) this.probedAt = this.deps.now();
    if (this.away !== 'action') this.away = what;
    // After those this very call was for have heard how it ended.
    const others = [...this.waiting];
    setImmediate(() => {
      for (const stop of others) stop(new Slow(true));
    });
  }

  // Whether Convex answers again, which nobody waits for: who shares, and where
  // a search had no answer, the search now asked for. What it finds is let go.
  // While none shares, or it isn't known that any does, never a search.
  private probe(b: FarBackend, search?: () => Promise<unknown>): void {
    if (this.probing || this.within(this.probedAt, PROBE_MS)) return;
    this.probing = true;
    this.probedAt = this.deps.now();
    void (async () => {
      if (this.away === 'query' || !this.someShare()) await this.learn(b);
      if (this.away === 'action' && this.someShare()) await search?.();
    })()
      .catch((e: unknown) => this.deps.log.debug("Convex isn't answering yet", { why: failedBy(e).why }))
      .finally(() => (this.probing = false));
  }

  async search(selfId: string, q: FarQuery, held?: Held): Promise<Elsewhere> {
    const b = this.deps.backend();
    if (typeof b === 'string') return { kind: 'cant', why: b };
    if (this.notLet) {
      this.probe(b);
      return { kind: 'failed', failed: { why: 'notLet' } };
    }
    const none = (): Elsewhere | undefined => {
      if (!this.noneShares() || !this.fresh()) return undefined;
      if (!this.away && !this.within(this.known!.at, 60_000)) void this.lookNow(b);
      return { kind: 'none', ...this.known! };
    };
    const now = none();
    if (this.away) this.probe(b, () => this.searchNow(b, selfId, q, held));
    if (now) return now;
    let stop: ((e: Slow) => void) | undefined;
    try {
      if (this.away) throw new Slow(true);
      let over = false;
      let at: 'query' | 'action' = 'query';
      let before = this.answers.query;
      let timer: NodeJS.Timeout | undefined;
      const stopped = new Promise<never>((_, no) => {
        this.waiting.add((stop = no));
        // For both together.
        timer = setTimeout(() => {
          no(new Slow());
          this.giveUp(at, before);
        }, this.deps.answerMs ?? ANSWER_MS);
      });
      const asked = (async (): Promise<Elsewhere> => {
        await this.hear(b);
        // Not known: that's asked first, and no search made for nothing.
        // Again if a switch was changed as it was asked; never a search with nobody known to share.
        for (let tries = 0; tries < 3 && !this.fresh(); tries++) await this.learn(b);
        const known = none();
        if (known) return known;
        if (over || !this.someShare()) throw new Slow(true);
        [at, before] = ['action', this.answers.action];
        return this.searchNow(b, selfId, q, held);
      })();
      return await Promise.race([asked, stopped]).finally(() => {
        over = true;
        clearTimeout(timer);
      });
    } catch (e) {
      const failed = this.failed(e, 'search');
      // The last that's known stands, as what it is: from then.
      return this.noneShares() ? { kind: 'none', ...this.known!, old: failed } : { kind: 'failed', failed };
    } finally {
      if (stop) this.waiting.delete(stop);
    }
  }

  private async searchNow(b: FarBackend, selfId: string, q: FarQuery, held?: Held): Promise<Elsewhere> {
    const asker = await askerOf(selfId, held);
    const [turn, at] = [this.turn, this.deps.now()];
    const answer = await this.ask('action', b.search({ ...q, asker, elsewhere: true, withinMs: WITHIN_MS }));
    const computers = answer.computers.map((c) => ({ name: c.name, shares: !c.off }));
    const known: Known = { at, computers, ...(answer.others ? { more: true } : {}) };
    if (this.turn === turn) this.known = known;
    return computers.some((c) => c.shares) ? { kind: 'answer', answer } : { kind: 'none', ...known };
  }

  /** A thread of another computer's, or null when none may be read there. Throws in words an agent can read; `refused` when it's this thread that may not, `cant` when this computer can't. */
  async read(selfId: string, a: FarRead, held?: Held): Promise<FarText | null> {
    const b = this.deps.backend();
    if (typeof b === 'string') throw cantRead(CANT[b]);
    if (this.notLet) {
      this.probe(b);
      throw cantRead(NOT_LET);
    }
    const asker = await askerOf(selfId, held);
    try {
      await this.hear(b);
      // There's nothing to give without it, so it's tried whether Convex answered the last or not.
      return await this.ask('action', b.read({ ...a, asker }));
    } catch (e) {
      const failed = this.failed(e, 'read');
      if (failed.why === 'notLet') throw cantRead(NOT_LET);
      throw Object.assign(new Error(`That thread isn't on this computer, and couldn't be read from Convex: ${because(failed, this.deps.now())}.`), failed.why === 'outside' ? { refused: true } : {});
    }
  }

  private failed(e: unknown, what: string): Failed {
    const failed = failedBy(e);
    if (failed.why === 'budget' && this.reading > 0) failed.busy = true;
    // Once for each that waited, not for each that didn't; and a switch that's off is no fault.
    if (failed.why !== 'quiet' && failed.why !== 'notLet') this.deps.log.warn("other computers' threads weren't searched or read", { what, why: failed.why });
    return failed;
  }
}

const cantRead = (why: string) => Object.assign(new Error(`That thread isn't on this computer, and other computers' can't be read: ${why}.`), { cant: true });

// Not to be told: as if it were held back.
async function askerOf(threadId: string, held?: Held): Promise<Asker> {
  const outside = await held?.().catch(() => 'unknown');
  return { threadId, ...(outside === undefined ? {} : { outside }) };
}

// By its kind alone: its message may quote what was asked for.
function failedBy(e: unknown): Failed {
  const data = (e as { data?: { kind?: unknown; per?: unknown; again?: unknown } } | null)?.data;
  const text = e instanceof Error ? `${e.name} ${e.message}` : '';
  if (e instanceof Slow) return { why: e.stopped ? 'quiet' : 'slow' };
  if (/TimeoutError/.test(text)) return { why: 'slow' };
  switch (data?.kind) {
    case 'rateLimited':
      return { why: 'budget', ...(data.per === 'day' ? { per: 'day' } : {}), ...(typeof data.again === 'number' ? { again: data.again } : {}) };
    case 'tooManyWords':
      return { why: 'words' };
    case 'outside':
      return { why: 'outside' };
    case 'searchOff':
      return { why: 'notLet' };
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
    case 'quiet':
      return "Convex isn't answering";
    case 'away':
      return "Convex can't be reached";
    case 'words':
      return 'the query has too many words for them';
    case 'budget':
      return `searches there have read all they may this ${f.per ?? 'hour'}${f.busy ? ', or too many are running at once: try again in a minute' : f.again ? `; again from ${stamp(f.again, now)}` : ''}`;
    case 'old':
      return 'the backend is to be updated first';
    case 'outside':
      return "this thread is held back by something from outside";
    case 'notLet':
      return NOT_LET;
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
};
const NOT_LET = "it isn't allowed to search the others, which the user can change on the main computer (tb runner archive)";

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
      if (e.failed.why === 'notLet') return nothing([`Only this computer was searched: ${NOT_LET}. ${MISSING}`]);
      if (e.failed.why === 'old') return nothing([`Other computers can't be searched until the backend is updated. ${MISSING}`]);
      return nothing([`Other computers weren't searched: ${because(e.failed, o.now)}. ${MISSING}`]);
    case 'none': {
      const more = e.more ? ["There are more computers than one search looks at: anything there may be missing."] : [];
      // Not what it is now: never as if every one had been searched.
      if (e.old) return nothing([`${e.computers.length ? `No other computer shared its threads for search as of ${stamp(e.at, o.now)}, so these weren't searched: ${o.brief(e.computers.map((c) => c.name).join(', '), 1000)}.` : `There were no other computers as of ${stamp(e.at, o.now)}.`} That couldn't be asked again: ${because(e.old, o.now)}. ${MISSING}`, ...more]);
      if (!e.computers.length && !e.more) return nothing([`There are no other computers (as of ${stamp(e.at, o.now)}).`], { whole: true });
      return nothing([`No other computer shares its threads for search (as of ${stamp(e.at, o.now)})${!e.computers.length ? '.' : `, so these weren't searched: ${o.brief(e.computers.map((c) => c.name).join(', '), 1000)}.`}`, ...more]);
    }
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
