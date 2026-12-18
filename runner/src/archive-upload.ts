// The archive's text to Convex (docs/archive-search-plan.md, stage 2;
// the archiveSearch experiment): each thread's events, as this runner's
// thread index holds them (scrubbed, withheld tools as empty markers,
// private threads never), go up as files (archive-format.ts) with a row
// each in the user's own deployment (convex/archive.ts).
//
// The index is the only source, so the rules are its rules: what it would
// not hold, Convex never gets. Its writer (archive-worker.ts) builds the
// files from what it keeps; this side asks for them, uploads them through
// the archive's own route and records them, and moves the thread's
// "uploaded up to" mark, which lives in Convex (the truth after a restart
// or a move) and is only cached here.
//
// A stretch of a thread goes once nothing in it can change: up to the
// oldest tool still running (UploadState.settled). A thread being worked
// on goes when its turn ends, or after two minutes, or once a megabyte of
// text is waiting; threads from before (or caught up after a sleep) go a
// few stretches at a time, newest first. Whatever the index changes after
// it was uploaded (a tool withheld at last, a rewind, the file rewritten)
// is dropped from that seq in Convex and uploaded again, and so is a
// thread scrubbed under older rules, and one whose uploaded text holds a
// secret value learned since (the index looks, archive-worker.ts scans).
// What goes is masked again with the values known as it's built. A thread moved here keeps what the
// other runner uploaded: only what came after its "Moved from" note is
// this runner's to upload, as only the other runner knew its secrets.
import type { Logger } from './log.ts';
import type { UploadState } from './archive-index.ts';
import { ARCHIVE_FORMAT } from './archive-format.ts';
import { SCRUB_RULES_VERSION } from './redaction.ts';

// About this much text a file (a turn is about 90 KB of events; a file holds many).
const CHUNK_CHARS = 1024 * 1024;
// A file is at most this: under a runner key's 10 MiB an upload.
const MAX_FILE = 9 * 1024 * 1024 + 512 * 1024;
// A piece compressed bigger than this goes as a note.
const MAX_BLOCK = 9 * 1024 * 1024;
// What one event may put in Convex, compressed: past it the rest of it is
// a note (archive-index.ts chunk). With a stretch closing past MAX_FILE
// bytes, a stretch is at most about three files, far under the backend's
// MAX_PARTS.
const MAX_EVENT = 16 * 1024 * 1024;
// A thread being worked on goes this long after its first text waiting.
const CLOSE_MS = 2 * 60_000;
// How often it looks, and how soon after a turn ends.
const TICK_MS = 30_000;
const NUDGE_MS = 8_000;
// Stretches a look sends: of threads being worked on, and of the rest.
const LIVE_CHUNKS = 20;
const BACKFILL_CHUNKS = 4;
// Private threads whose text it makes sure is gone, a look.
const DROPS_A_LOOK = 50;
// dropText takes out a page of files a call (convex/archive.ts DROP_ROWS):
// called until it says there's no more, at most this many times.
const DROP_CALLS = 1000;
// Over the allowance or the cap, or not allowed yet: looked at again after this.
const PAUSE_MS = 15 * 60_000;
// After a failure: 30 s, doubling, up to half an hour.
const RETRY_MS = 30_000;
const RETRY_MAX_MS = 30 * 60_000;
// A thread the backend refused, or whose upload failed for a reason of its own, is left this long.
const REFUSED_MS = 60 * 60_000;
// Pages of marks read at the start, at most, and how often they're read
// again (a thread moved here brings the other runner's).
const MARK_PAGES = 400;
const MARKS_MS = 60 * 60_000;

export type TextMark = { threadId: string; throughSeq: number; rules?: number };
// The archive's bytes in Convex: this runner's, and (once it may upload) the deployment's against its cap.
type ArchiveUsage = { bytes: number; files: number; total?: number; cap: number; allowance: number };
type TextFile = { storageId: string; sha256: string };
// `gap`: it starts past the mark on purpose (a thread moved here: the
// other runner's stretch before it isn't this one's), recorded as a hole.
export type AddText = { threadId: string; fromSeq: number; toSeq: number; rules: number; format: number; events: number; files: TextFile[]; gap?: boolean };
// `stale`: the backend's mark is past fromSeq (an answer lost, or another
// runner's mark): its mark. `notAllowed`: a runner key the owner hasn't
// allowed. `over`: past the cap or the allowance now. `refused`: for good,
// for this thread (not its own, or a stretch it can't take).
export type AddTextAnswer = { ok: true; throughSeq: number; usage?: ArchiveUsage } | { closed: true } | { stale: true; throughSeq: number } | { refused: string } | { notAllowed: true } | { over: true };
// `more`: there's more to take out, in another call. `refused`: not this runner's thread.
export type DropAnswer = { throughSeq: number; more: boolean } | { refused: string };
/** convex/archive.ts, as ConvexSync gives it (sync.ts archiveText). */
export type ArchiveTextBackend = {
  uploadUrl(): Promise<string>;
  upload(url: string, bytes: Uint8Array): Promise<string>;
  addText(a: AddText): Promise<AddTextAnswer>;
  dropText(threadId: string, fromSeq: number): Promise<DropAnswer>;
  marks(cursor?: string): Promise<{ marks: TextMark[]; next?: string; usage?: ArchiveUsage }>;
};
export type BuiltChunk = { fromSeq: number; toSeq: number; files: Uint8Array[]; events: number; chars: number; full: boolean; rules: number };
/** The thread index's writer (archive-worker.ts), as archive-search.ts asks it. */
export type TextSource = {
  state(): Promise<{ threads: UploadState[]; excluded: string[] }>;
  chunk(a: { threadId: string; from: number; to: number; maxChars: number; maxBlock: number; maxFile: number; maxEvent: number }): Promise<BuiltChunk | undefined>;
  clearRedo(threadId: string, redo: number): Promise<void>;
  // How far Convex holds each: what a value learned later is looked for in.
  sent(marks: [string, number][]): Promise<void>;
};
export type UploadStatus = {
  state: 'up' | 'starting' | 'over' | 'error' | 'tooOld' | 'off' | 'notAllowed';
  sent: number;
  bytes: number;
  // Threads with text not uploaded yet, at the last look.
  behind: number;
  // Threads left for now, each for a reason of its own (the last one's).
  skipped?: number;
  skipReason?: string;
  usage?: ArchiveUsage;
  error?: string;
  retryAt?: string;
};

type Live = { since: number; turnEnded: boolean };

// What stops the whole look: not allowed yet (a clean pause, not a failure).
class NotAllowed extends Error {}
// A thread's own problem: it's left an hour, the rest go on.
class ThreadFault extends Error {}

export class ArchiveUploader {
  private deps: {
    // The experiment on, the index up and this runner its writer.
    on: () => boolean;
    // undefined: sync off or not connected yet; 'tooOld': the backend can't take it.
    backend: () => ArchiveTextBackend | 'tooOld' | undefined;
    source: TextSource;
    sha256: (bytes: Uint8Array) => string;
    log: Logger;
    // Whether a thread is private now (its folder, or one it came from):
    // asked just before each stretch goes, not only by the minute's sweep.
    isPrivate?: (threadId: string) => boolean;
    // This runner's threads now: a private one among them is made sure gone from Convex.
    mine?: () => Set<string>;
    now?: () => number;
    limits?: { tickMs?: number; nudgeMs?: number; chunkChars?: number; maxFile?: number; maxEvent?: number };
  };
  private marks?: Map<string, TextMark>;
  private marksAt = 0;
  private live = new Map<string, Live>();
  private refused = new Map<string, number>();
  // Private threads made sure gone from Convex since this started.
  private cleared = new Set<string>();
  private skips = new Map<string, string>();
  private busy = false;
  private again = false;
  private timer?: NodeJS.Timeout;
  private nudgeTimer?: NodeJS.Timeout;
  private pausedUntil = 0;
  private failures = 0;
  private closed = false;
  private stat: UploadStatus = { state: 'starting', sent: 0, bytes: 0, behind: 0 };

  constructor(deps: ArchiveUploader['deps']) {
    this.deps = deps;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  start(): void {
    const tick = () => {
      if (this.closed) return;
      void this.run();
      this.timer = setTimeout(tick, this.deps.limits?.tickMs ?? TICK_MS);
      this.timer.unref();
    };
    this.timer = setTimeout(tick, this.deps.limits?.tickMs ?? TICK_MS);
    this.timer.unref();
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.nudgeTimer) clearTimeout(this.nudgeTimer);
  }

  status(): UploadStatus {
    return { ...this.stat };
  }

  /** An event of a thread: it's being worked on. A turn's end sends it soon. */
  noteEvent(threadId: string, type: string | undefined): void {
    if (this.closed) return;
    let l = this.live.get(threadId);
    if (!l) this.live.set(threadId, (l = { since: this.now(), turnEnded: false }));
    if (type !== 'turn.completed') return;
    l.turnEnded = true;
    if (this.nudgeTimer) return;
    this.nudgeTimer = setTimeout(() => {
      this.nudgeTimer = undefined;
      void this.run();
    }, this.deps.limits?.nudgeMs ?? NUDGE_MS);
    this.nudgeTimer.unref();
  }

  /** One look: what's settled and not uploaded goes, within this look's share. */
  async run(): Promise<void> {
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    try {
      do {
        this.again = false;
        await this.pass();
      } while (this.again && !this.closed);
    } catch (e) {
      this.failed(e);
    } finally {
      this.busy = false;
    }
  }

  private isPrivate(id: string): boolean {
    return this.deps.isPrivate?.(id) === true;
  }

  private skip(id: string, why: string): void {
    this.deps.log.warn("the archive left a thread's text for now", { threadId: id, why });
    this.refused.set(id, this.now() + REFUSED_MS);
    this.skips.set(id, why);
  }

  private async pass(): Promise<void> {
    if (!this.deps.on()) {
      this.stat = { ...this.stat, state: 'off' };
      return;
    }
    const b = this.deps.backend();
    if (b === 'tooOld') {
      this.stat = { ...this.stat, state: 'tooOld' };
      return;
    }
    if (!b) {
      this.stat = { ...this.stat, state: 'starting' };
      return;
    }
    if (this.now() < this.pausedUntil) return;
    if (!this.marks || this.now() - this.marksAt > MARKS_MS) await this.loadMarks(b);
    const marks = this.marks!;
    const now = this.now();
    for (const [id, until] of this.refused) {
      if (until > now) continue;
      this.refused.delete(id);
      this.skips.delete(id);
    }
    const { threads, excluded } = await this.deps.source.state();
    // Private now: nothing of it stays in Convex. Asked of the backend once
    // for each of this runner's, whatever the cached marks say (a thread
    // moved here brings its files before its mark shows here).
    const mine = this.deps.mine?.();
    let drops = DROPS_A_LOOK;
    for (const id of excluded) {
      if (this.cleared.has(id) || (this.refused.get(id) ?? 0) > now) continue;
      if (mine ? !mine.has(id) : !marks.has(id)) continue;
      if (drops-- <= 0) break;
      const r = await this.drop(b, id, 0);
      if (r === 'refused') {
        this.refused.set(id, now + REFUSED_MS);
        continue;
      }
      marks.delete(id);
      this.cleared.add(id);
    }
    // A runner key the owner hasn't allowed: drops only, nothing new goes.
    const mayUpload = this.stat.usage?.allowance !== 0;
    let behind = 0;
    let live = LIVE_CHUNKS;
    let backfill = BACKFILL_CHUNKS;
    // Threads being worked on first, then the rest newest first (state's order).
    const order = [...threads.filter((t) => this.live.has(t.id)), ...threads.filter((t) => !this.live.has(t.id))];
    for (const t of order) {
      if (this.closed || !this.deps.on()) return;
      if ((this.refused.get(t.id) ?? 0) > now) continue;
      try {
        const share = { live, backfill };
        const left = await this.thread(b, t, marks, share, mayUpload, now);
        live = share.live;
        backfill = share.backfill;
        if (left) behind++;
      } catch (e) {
        if (!(e instanceof ThreadFault) && !isThreadFault(e)) throw e;
        this.skip(t.id, (e as Error)?.message ?? String(e));
      }
    }
    this.failures = 0;
    if (!mayUpload) {
      // Asked again after a pause: the marks' usage says when it's allowed.
      this.pausedUntil = this.now() + PAUSE_MS;
      this.marks = undefined;
      this.stat = { ...this.stat, state: 'notAllowed', behind, error: undefined, retryAt: new Date(this.pausedUntil).toISOString() };
      return;
    }
    this.stat = { ...this.stat, state: 'up', behind, error: undefined, retryAt: undefined, skipped: this.skips.size, skipReason: [...this.skips.values()].at(-1) };
    if (!this.skips.size) delete this.stat.skipReason;
  }

  // One thread's look: its redo, then what's settled past its mark. True: some is still to go.
  private async thread(b: ArchiveTextBackend, t: UploadState, marks: Map<string, TextMark>, share: { live: number; backfill: number }, mayUpload: boolean, now: number): Promise<boolean> {
    let mark = marks.get(t.id);
    // Uploaded under older rules (the index was built again under these): again.
    let redo = t.redo;
    const own = Math.max(0, t.movedIn);
    if (mark && (mark.rules ?? 0) < SCRUB_RULES_VERSION && mark.throughSeq >= own) redo = Math.min(redo ?? Infinity, own);
    if (redo !== undefined) {
      // Asked of the backend whatever the cached mark says, and to the end:
      // nothing the index no longer holds as it was may stay.
      const r = await this.drop(b, t.id, redo);
      if (r === 'refused') throw new ThreadFault("its text couldn't be dropped: not this runner's thread");
      if (r.throughSeq < 0) {
        marks.delete(t.id);
        mark = undefined;
      } else {
        mark = { threadId: t.id, throughSeq: r.throughSeq, ...(mark?.rules !== undefined ? { rules: mark.rules } : {}) };
        marks.set(t.id, mark);
      }
      if (t.redo !== undefined) await this.deps.source.clearRedo(t.id, t.redo);
    }
    // Only what's this runner's own: after a move, what came after it.
    let from = Math.max((mark?.throughSeq ?? -1) + 1, t.movedIn, 0);
    if (t.settled < from) {
      if (!(this.live.get(t.id)?.turnEnded === false)) this.live.delete(t.id);
      return false;
    }
    if (!mayUpload) return true;
    const l = this.live.get(t.id);
    const maxFile = this.deps.limits?.maxFile ?? MAX_FILE;
    while (from <= t.settled) {
      const key = l ? 'live' : 'backfill';
      if (share[key] <= 0) break;
      if (this.isPrivate(t.id)) return false;
      const c = await this.deps.source.chunk({ threadId: t.id, from, to: t.settled, maxChars: this.deps.limits?.chunkChars ?? CHUNK_CHARS, maxBlock: MAX_BLOCK, maxFile, maxEvent: this.deps.limits?.maxEvent ?? MAX_EVENT });
      if (!c) break;
      // Still being worked on, under a megabyte and two minutes: it waits.
      if (l && !l.turnEnded && !c.full && now - l.since < CLOSE_MS) break;
      // Checked on the bytes, before any goes: the route refuses one over.
      for (const f of c.files) if (f.length > maxFile) throw new ThreadFault(`a file of ${f.length} bytes, over ${maxFile}`);
      // Private since the stretch was built: it doesn't go.
      if (this.isPrivate(t.id)) return false;
      const gap = from > (mark?.throughSeq ?? -1) + 1;
      const answer = await this.send(b, t.id, c, gap);
      share[key]--;
      if ('closed' in answer) break;
      if ('notAllowed' in answer) throw new NotAllowed('not allowed');
      if ('over' in answer) throw Object.assign(new Error("over the archive's cap or allowance"), { data: { kind: 'retryLater' } });
      if ('refused' in answer) throw new ThreadFault(`the archive refused it: ${answer.refused}`);
      const through = answer.throughSeq;
      mark = { threadId: t.id, throughSeq: through, rules: c.rules };
      marks.set(t.id, mark);
      if ('ok' in answer && answer.usage) this.stat.usage = answer.usage;
      from = Math.max(through + 1, t.movedIn, 0);
    }
    if (from <= t.settled) return true;
    if (l) {
      if (l.turnEnded) this.live.delete(t.id);
      else l.since = now;
    }
    return false;
  }

  // Takes out a thread's text from `from` on, every page of it, before anything forgets it should.
  private async drop(b: ArchiveTextBackend, id: string, from: number): Promise<{ throughSeq: number } | 'refused'> {
    for (let i = 0; i < DROP_CALLS; i++) {
      const r = await b.dropText(id, from);
      if ('refused' in r) return 'refused';
      if (!r.more) return r;
    }
    throw new Error(`dropping a thread's archive text didn't finish in ${DROP_CALLS} calls`);
  }

  private async send(b: ArchiveTextBackend, threadId: string, c: BuiltChunk, gap: boolean): Promise<AddTextAnswer> {
    const files: TextFile[] = [];
    let bytes = 0;
    // A fresh URL for each file, each time: a ticket is good for an hour, and a sleep outlasts it.
    for (const f of c.files) {
      let url: string;
      try {
        url = await b.uploadUrl();
      } catch (e) {
        if (kindOf(e) === 'forbidden') throw new NotAllowed('not allowed');
        throw e;
      }
      files.push({ storageId: await b.upload(url, f), sha256: this.deps.sha256(f) });
      bytes += f.length;
    }
    const answer = await b.addText({ threadId, fromSeq: c.fromSeq, toSeq: c.toSeq, rules: c.rules, format: ARCHIVE_FORMAT, events: c.events, files, ...(gap ? { gap: true } : {}) });
    if ('ok' in answer) {
      this.stat.sent += files.length;
      this.stat.bytes += bytes;
    }
    return answer;
  }

  private async loadMarks(b: ArchiveTextBackend): Promise<void> {
    const marks = new Map<string, TextMark>();
    let cursor: string | undefined;
    for (let page = 0; page < MARK_PAGES; page++) {
      const r = await b.marks(cursor);
      for (const m of r.marks) marks.set(m.threadId, m);
      if (r.usage) this.stat.usage = r.usage;
      if (!r.next) break;
      cursor = r.next;
    }
    // The index looks for a value learned later in what Convex holds.
    if (marks.size) await this.deps.source.sent([...marks.values()].map((m) => [m.threadId, m.throughSeq]));
    this.marks = marks;
    this.marksAt = this.now();
  }

  private failed(e: unknown): void {
    if (e instanceof NotAllowed) {
      this.pausedUntil = this.now() + PAUSE_MS;
      this.marks = undefined;
      this.stat = { ...this.stat, state: 'notAllowed', error: undefined, retryAt: new Date(this.pausedUntil).toISOString() };
      return;
    }
    const later = isLater(e);
    const wait = later ? PAUSE_MS : Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** this.failures++);
    this.pausedUntil = this.now() + wait;
    const error = (e as Error)?.message ?? String(e);
    if (!later) this.deps.log.warn('archive upload failed', { error });
    // What the backend has may not be what's cached (an answer lost): read again.
    if (!later) this.marks = undefined;
    this.stat = { ...this.stat, state: later ? 'over' : 'error', error, retryAt: new Date(this.pausedUntil).toISOString() };
  }
}

function kindOf(e: unknown): unknown {
  return (e as { data?: { kind?: unknown } } | null)?.data?.kind;
}

// Over the archive's allowance or cap, or too many uploads this hour (a 429
// from the route, convexUploader's retryLater; or the backend's own).
function isLater(e: unknown): boolean {
  const kind = kindOf(e);
  return kind === 'retryLater' || kind === 'rateLimited' || /"kind"\s*:\s*"(retryLater|rateLimited)"/.test(String((e as Error | null)?.message ?? ''));
}

// The route refusing a file for good (403, 413: convexUploader's tooMany),
// or the backend refusing a stretch's arguments: that thread's, not the rest's.
function isThreadFault(e: unknown): boolean {
  const kind = kindOf(e);
  return kind === 'tooMany' || kind === 'badArgs';
}

/** tb status's line. */
export function formatArchiveUpload(s: UploadStatus): string {
  const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
  const usage = s.usage?.total !== undefined ? `; ${mb(s.usage.total)} of the deployment's ${mb(s.usage.cap)} archive cap in use` : '';
  const skipped = s.skipped ? `, ${s.skipped} left for an hour (${s.skipReason ?? 'refused'})` : '';
  const sent = `${s.sent} files (${mb(s.bytes)}) sent since start, ${s.behind} threads behind${skipped}`;
  switch (s.state) {
    case 'off':
      return '  archive upload: off';
    case 'tooOld':
      return '  archive upload: waiting, the Convex backend is too old for it (it deploys with the next update)';
    case 'starting':
      return '  archive upload: waiting for sync';
    case 'notAllowed':
      return "  archive upload: waiting, the main Mac hasn't allowed this runner to upload archive text (archive:allowTextUploads)";
    case 'over':
      return `  archive upload: paused, over the archive's allowance or cap until ${s.retryAt ?? 'later'}; ${sent}${usage}`;
    case 'error':
      return `  archive upload: failing (${s.error ?? 'unknown'}), trying again at ${s.retryAt ?? 'soon'}; ${sent}${usage}`;
    default:
      return `  archive upload: ${sent}${usage}`;
  }
}
