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
// thread scrubbed under older rules. A thread moved here keeps what the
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
// A thread being worked on goes this long after its first text waiting.
const CLOSE_MS = 2 * 60_000;
// How often it looks, and how soon after a turn ends.
const TICK_MS = 30_000;
const NUDGE_MS = 8_000;
// Stretches a look sends: of threads being worked on, and of the rest.
const LIVE_CHUNKS = 20;
const BACKFILL_CHUNKS = 4;
// Over the allowance or the cap: looked at again after this.
const PAUSE_MS = 15 * 60_000;
// After a failure: 30 s, doubling, up to half an hour.
const RETRY_MS = 30_000;
const RETRY_MAX_MS = 30 * 60_000;
// A thread the backend refused for good is left this long.
const REFUSED_MS = 60 * 60_000;
// Pages of marks read at the start, at most, and how often they're read
// again (a thread moved here brings the other runner's).
const MARK_PAGES = 400;
const MARKS_MS = 60 * 60_000;

export type TextMark = { threadId: string; throughSeq: number; rules?: number };
// The archive's bytes in Convex: this runner's, and the deployment's against its cap.
type ArchiveUsage = { bytes: number; files: number; total: number; cap: number; allowance: number };
type TextFile = { storageId: string; sha256: string };
export type AddText = { threadId: string; fromSeq: number; toSeq: number; rules: number; format: number; events: number; files: TextFile[] };
// `stale`: the backend's mark is past fromSeq (an answer lost, or another runner's mark): its mark.
export type AddTextAnswer = { ok: true; throughSeq: number; usage?: ArchiveUsage } | { closed: true } | { stale: true; throughSeq: number } | { refused: string };
/** convex/archive.ts, as ConvexSync gives it (sync.ts archiveText). */
export type ArchiveTextBackend = {
  uploadUrl(): Promise<string>;
  upload(url: string, bytes: Uint8Array): Promise<string>;
  addText(a: AddText): Promise<AddTextAnswer>;
  dropText(threadId: string, fromSeq: number): Promise<{ throughSeq: number }>;
  marks(cursor?: string): Promise<{ marks: TextMark[]; next?: string; usage?: ArchiveUsage }>;
};
export type BuiltChunk = { fromSeq: number; toSeq: number; files: Uint8Array[]; events: number; chars: number; full: boolean; rules: number };
/** The thread index's writer (archive-worker.ts), as archive-search.ts asks it. */
export type TextSource = {
  state(): Promise<{ threads: UploadState[]; excluded: string[] }>;
  chunk(a: { threadId: string; from: number; to: number; maxChars: number; maxBlock: number; maxFile: number }): Promise<BuiltChunk | undefined>;
  clearRedo(threadId: string, redo: number): Promise<void>;
};
export type UploadStatus = {
  state: 'up' | 'starting' | 'over' | 'error' | 'tooOld' | 'off';
  sent: number;
  bytes: number;
  // Threads with text not uploaded yet, at the last look.
  behind: number;
  usage?: ArchiveUsage;
  error?: string;
  retryAt?: string;
};

type Live = { since: number; turnEnded: boolean };

export class ArchiveUploader {
  private deps: {
    // The experiment on, the index up and this runner its writer.
    on: () => boolean;
    // undefined: sync off or not connected yet; 'tooOld': the backend can't take it.
    backend: () => ArchiveTextBackend | 'tooOld' | undefined;
    source: TextSource;
    sha256: (bytes: Uint8Array) => string;
    log: Logger;
    now?: () => number;
    limits?: { tickMs?: number; nudgeMs?: number; chunkChars?: number; maxFile?: number };
  };
  private marks?: Map<string, TextMark>;
  private marksAt = 0;
  private live = new Map<string, Live>();
  private refused = new Map<string, number>();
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
    const { threads, excluded } = await this.deps.source.state();
    // Private now: nothing of it stays in Convex.
    for (const id of excluded) {
      if (!marks.has(id)) continue;
      await b.dropText(id, 0);
      marks.delete(id);
    }
    let behind = 0;
    let live = LIVE_CHUNKS;
    let backfill = BACKFILL_CHUNKS;
    const now = this.now();
    // Threads being worked on first, then the rest newest first (state's order).
    const order = [...threads.filter((t) => this.live.has(t.id)), ...threads.filter((t) => !this.live.has(t.id))];
    for (const t of order) {
      if (this.closed || !this.deps.on()) return;
      if ((this.refused.get(t.id) ?? 0) > now) continue;
      let mark = marks.get(t.id);
      // Uploaded under older rules (the index was built again under these): again.
      let redo = t.redo;
      const own = Math.max(0, t.movedIn);
      if (mark && (mark.rules ?? 0) < SCRUB_RULES_VERSION && mark.throughSeq >= own) redo = Math.min(redo ?? Infinity, own);
      if (redo !== undefined) {
        if (mark && redo <= mark.throughSeq) {
          const r = await b.dropText(t.id, redo);
          mark = { threadId: t.id, throughSeq: r.throughSeq, ...(mark.rules !== undefined ? { rules: mark.rules } : {}) };
          if (r.throughSeq < 0) marks.delete(t.id);
          else marks.set(t.id, mark);
        }
        if (t.redo !== undefined) await this.deps.source.clearRedo(t.id, t.redo);
      }
      // Only what's this runner's own: after a move, what came after it.
      let from = Math.max((mark?.throughSeq ?? -1) + 1, t.movedIn, 0);
      if (t.settled < from) {
        if (!(this.live.get(t.id)?.turnEnded === false)) this.live.delete(t.id);
        continue;
      }
      behind++;
      const l = this.live.get(t.id);
      while (from <= t.settled) {
        const share = l ? live : backfill;
        if (share <= 0) break;
        const c = await this.deps.source.chunk({ threadId: t.id, from, to: t.settled, maxChars: this.deps.limits?.chunkChars ?? CHUNK_CHARS, maxBlock: MAX_BLOCK, maxFile: this.deps.limits?.maxFile ?? MAX_FILE });
        if (!c) break;
        // Still being worked on, under a megabyte and two minutes: it waits.
        if (l && !l.turnEnded && !c.full && now - l.since < CLOSE_MS) break;
        const answer = await this.send(b, t.id, c);
        if (l) live--;
        else backfill--;
        if ('closed' in answer) break;
        if ('refused' in answer) {
          this.deps.log.warn('the archive refused a thread\'s text', { threadId: t.id, why: answer.refused });
          this.refused.set(t.id, now + REFUSED_MS);
          break;
        }
        const through = answer.throughSeq;
        marks.set(t.id, { threadId: t.id, throughSeq: through, rules: c.rules });
        if ('ok' in answer && answer.usage) this.stat.usage = answer.usage;
        from = Math.max(through + 1, t.movedIn, 0);
      }
      if (from > t.settled) {
        behind--;
        if (l) {
          if (l.turnEnded) this.live.delete(t.id);
          else l.since = now;
        }
      }
    }
    this.failures = 0;
    this.stat = { ...this.stat, state: 'up', behind, error: undefined, retryAt: undefined };
  }

  private async send(b: ArchiveTextBackend, threadId: string, c: BuiltChunk): Promise<AddTextAnswer> {
    const files: TextFile[] = [];
    let bytes = 0;
    // A fresh URL for each file, each time: a ticket is good for an hour, and a sleep outlasts it.
    for (const f of c.files) {
      const url = await b.uploadUrl();
      files.push({ storageId: await b.upload(url, f), sha256: this.deps.sha256(f) });
      bytes += f.length;
    }
    const answer = await b.addText({ threadId, fromSeq: c.fromSeq, toSeq: c.toSeq, rules: c.rules, format: ARCHIVE_FORMAT, events: c.events, files });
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
    this.marks = marks;
    this.marksAt = this.now();
  }

  private failed(e: unknown): void {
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

// Over the archive's allowance or cap, or too many uploads this hour (a 429
// from the route, convexUploader's retryLater; or the backend's own).
function isLater(e: unknown): boolean {
  const kind = (e as { data?: { kind?: unknown } } | null)?.data?.kind;
  return kind === 'retryLater' || kind === 'rateLimited' || /"kind"\s*:\s*"(retryLater|rateLimited)"/.test(String((e as Error | null)?.message ?? ''));
}

/** tb status's line. */
export function formatArchiveUpload(s: UploadStatus): string {
  const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
  const usage = s.usage ? `; ${mb(s.usage.total)} of the deployment's ${mb(s.usage.cap)} archive cap in use` : '';
  const sent = `${s.sent} files (${mb(s.bytes)}) sent since start, ${s.behind} threads behind`;
  switch (s.state) {
    case 'off':
      return '  archive upload: off';
    case 'tooOld':
      return '  archive upload: waiting, the Convex backend is too old for it (it deploys with the next update)';
    case 'starting':
      return '  archive upload: waiting for sync';
    case 'over':
      return `  archive upload: paused, over the archive's allowance or cap until ${s.retryAt ?? 'later'}; ${sent}${usage}`;
    case 'error':
      return `  archive upload: failing (${s.error ?? 'unknown'}), trying again at ${s.retryAt ?? 'soon'}; ${sent}${usage}`;
    default:
      return `  archive upload: ${sent}${usage}`;
  }
}
