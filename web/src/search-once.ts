// The sidebar's question to the backend (phone:search): asked once typing
// pauses, not a live query, which would run again on every message any thread
// writes, as it looks in messages too. No React here, so the tests can run it
// bare. Android has the same (ThreadAsk in its kit's Search.kt).
//
// The answer has each thread as it was when asked, so a thread's row in it is
// used only while no list here has the thread. Once one that had it lets it go
// (archived, say, or deleted), the row waits for a fresh answer, and the same
// words are asked again. Nothing is remembered past that answer: a list that
// was out of date costs one more question, never a missing thread.
//
//   want ──pause──▶ out ──answer──▶ answered ──a found thread left its list──▶ want
//                    └─no connection, no answer in 10 s, an error──▶ trouble
//                                       (a late answer still counts) ──back──▶ want
export const TROUBLE = {
  offline: "Offline, so older messages weren't searched",
  failed: "Couldn't search older messages",
};

/** Where the words are in a thread, when it's a message that has them: its number, a line of it, who said it and when. */
export type Hit = { seq: number; line: string; who?: 'you' | 'agent' | 'tool'; at: string };

const WHY_API = 185;

/** What phone:search is asked. A backend from before `why` refuses the whole question over it, so it's left out there. */
export function searchArgs(token: string, text: string, apiVersion: number | undefined) {
  return { token, text, everywhere: true, ...(apiVersion !== undefined && apiVersion >= WHY_API ? { why: true } : {}) };
}

type Listed = { threadId: string; hit?: Hit };
export type Found<T> = {
  text: string;
  // Undefined until these words have had an answer. An older one to the same words stays while they're asked again.
  rows?: T[];
  // The answer's, by thread: a row that takes the place of one in `rows` has none.
  hits: ReadonlyMap<string, Hit>;
  // A question is wanted or out. With `trouble`, why there's nothing to wait for.
  asking: boolean;
  trouble?: keyof typeof TROUBLE;
  // What the lists had when last told, and the rows waiting for a fresh answer.
  listed: ReadonlySet<string>;
  left: ReadonlySet<string>;
};

const PAUSE_MS = 250;
// Between two questions with the same words, so threads coming and going all the time ask no more than this.
const GAP_MS = 2_000;
const LATE_MS = 10_000;
// A connection still being made, or made again on coming back, isn't called offline.
const OFFLINE_MS = 2_000;

// The found rows to place: those no list has, or had a moment ago. `listed` is what the lists have
// now, which `found` may not have been told yet.
export function unlisted<T extends Listed>(found: Found<T> | undefined, listed: ReadonlySet<string>): T[] {
  return (found?.rows ?? []).filter((r) => !listed.has(r.threadId) && !found!.listed.has(r.threadId) && !found!.left.has(r.threadId));
}

const NONE: ReadonlySet<string> = new Set();
const NO_HITS: ReadonlyMap<string, Hit> = new Map();

export class SearchOnce<T extends Listed> {
  private now: Found<T> = { text: '', hits: NO_HITS, asking: false, listed: NONE, left: NONE };
  private online = true;
  // Without a connection for OFFLINE_MS.
  private offline = false;
  private away: ReturnType<typeof setTimeout> | undefined;
  private out = false;
  // The last one failed, or has had no answer in time.
  private broken = false;
  // Each question's number: the same words can be asked twice, and only the last is waited for.
  private asked = 0;
  private askedAt = -Infinity;
  // Those that left a list while the question was out, so its answer may be from before.
  private leftSince = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private late: ReturnType<typeof setTimeout> | undefined;

  private ask: (text: string) => Promise<T[]>;
  private heard: (found: Found<T>) => void;

  constructor(ask: (text: string) => Promise<T[]>, heard: (found: Found<T>) => void) {
    this.ask = ask;
    this.heard = heard;
  }

  want(text: string): void {
    if (text === this.now.text) return;
    this.drop();
    this.now = { ...this.now, text, rows: undefined, hits: NO_HITS, asking: false, trouble: undefined, left: NONE };
    if (text) this.again(0);
    else this.say();
  }

  // Every thread the lists here have.
  lists(ids: Iterable<string>): void {
    const listed = new Set(ids);
    const gone = [...this.now.listed].filter((id) => !listed.has(id));
    if (!gone.length && listed.size === this.now.listed.size) return;
    for (const id of gone) this.leftSince.add(id);
    this.now = { ...this.now, listed };
    this.waitFor(gone);
    this.say();
  }

  // Whether there's a connection. Nothing is sent without one, and what's still wanted goes once it's back.
  connected(online: boolean): void {
    if (online === this.online) return;
    this.online = online;
    this.offline = false;
    clearTimeout(this.away);
    if (!online) {
      this.away = setTimeout(() => {
        this.offline = true;
        this.say();
      }, OFFLINE_MS);
    }
    if (!this.now.asking) return;
    this.drop();
    if (online) this.again(GAP_MS);
    else this.say();
  }

  // A thread's own row, from its open page: newer than the answer's.
  fresher(row: T): void {
    const { rows } = this.now;
    if (!rows?.some((r) => r.threadId === row.threadId && r !== row)) return;
    this.now = { ...this.now, rows: rows.map((r) => (r.threadId === row.threadId ? row : r)) };
    this.say();
  }

  // Gone: nothing is asked, and an answer on its way is dropped.
  stop(): void {
    this.drop();
    clearTimeout(this.away);
    this.now = { ...this.now, text: '' };
  }

  private drop(): void {
    clearTimeout(this.timer);
    clearTimeout(this.late);
    this.timer = undefined;
    this.asked++;
    this.out = false;
    this.broken = false;
  }

  // Of the threads that left a list, the found ones wait for a fresh answer.
  private waitFor(gone: Iterable<string>): void {
    const { rows, left, listed } = this.now;
    const more = [...gone].filter((id) => !left.has(id) && !listed.has(id) && rows?.some((r) => r.threadId === id));
    if (!more.length) return;
    this.now = { ...this.now, left: new Set([...left, ...more]) };
    this.again(GAP_MS);
  }

  // The words are wanted (again), after a pause and `gap` from the last question.
  private again(gap: number): void {
    this.now = { ...this.now, asking: true };
    // One about to go will do. One that's out may be from before, which its answer sees to.
    if (this.online && !this.timer && (!this.out || this.broken)) {
      const wait = Math.max(PAUSE_MS, Math.min(gap, this.askedAt + gap - Date.now()));
      this.timer = setTimeout(() => void this.look(), wait);
    }
    this.say();
  }

  private async look(): Promise<void> {
    this.timer = undefined;
    this.out = true;
    this.broken = false;
    clearTimeout(this.late);
    const number = ++this.asked;
    this.askedAt = Date.now();
    this.leftSince.clear();
    this.say();
    const fail = () => {
      if (this.asked !== number) return;
      this.broken = true;
      this.say();
    };
    this.late = setTimeout(fail, LATE_MS);
    let rows: T[];
    try {
      rows = await this.ask(this.now.text);
    } catch {
      if (this.asked !== number) return;
      clearTimeout(this.late);
      this.out = false;
      return fail();
    }
    // Something else has been typed since, or it's been asked again.
    if (this.asked !== number) return;
    // It may have been late, with another about to go.
    this.drop();
    const hits = new Map(rows.flatMap((r) => (r.hit ? [[r.threadId, r.hit] as const] : [])));
    this.now = { ...this.now, rows, hits, asking: false, left: NONE };
    this.waitFor(this.leftSince);
    this.say();
  }

  private say(): void {
    const trouble = !this.now.asking ? undefined : this.offline ? 'offline' : this.broken ? 'failed' : undefined;
    this.now = { ...this.now, trouble };
    this.heard(this.now);
  }
}
