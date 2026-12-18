// A build of index segments (docs/archive-search-plan.md, stage 3), in the
// index's worker (archive-worker.ts), a slice at a time: steps 1, 2, 4 and 5
// of the outline's "A build" (the hold, forgetGone and the snapshot are
// ArchiveIndex.buildSnapshot; the nums are the runner's, archive:nums).
// Each period's segment is written into temporary files under the index's
// folder (`build/`), removed when the build ends, however it ends, and at
// the worker's start.
//
// Steps 3, 6 and 7 (Convex's live segments, the upload, putSegments and
// recording the periods clean) are piece B's: until then a finished build
// is thrown away and its periods stay dirty. Only `tb archive build` and
// tests start one: nothing schedules a build whose result goes nowhere.
//
// The rules it keeps, each where it's kept below:
// - only what Convex holds: seqs up to the thread's `through` (and no
//   further than this index built), none in a hole (a mixed one may hold
//   text, so it's indexed: a search shows only what Convex holds);
// - nothing private: an excluded thread has no rows, and one made private
//   mid-build aborts it (buildMark);
// - no known value (inv 5): a row known clean of every value known
//   (`ze` ≥ newestKnown) is used as it is, any other masked as chunk()
//   masks it, and found clean, stamped `ze = buildGen`, never above; at the
//   start of every slice, and at the end, a change to the values aborts it;
// - left-out notes and withheld rows (no text) aren't indexed.
import fs from 'node:fs';
import path from 'node:path';
import { isLeftOutNote, type ArchiveIndex, type BuildSnapshot, type Hole } from './archive-index.ts';
import type { Period } from './archive-periods.ts';
import { PART_BYTES, SegmentError } from './archive-segment.ts';
import { SegmentWriter, type SegmentStats } from './archive-segment-build.ts';
import { SCRUB_RULES_VERSION } from './redaction.ts';

// Rows read at a time, and bytes of a segment written at a time.
const ROWS = 256;
const WRITE_BYTES = 1 << 20;

export type PeriodBuilt = SegmentStats & { t0: number; t1: number | null; threads: number; noNum: number; masked: number; stamped: number; parts: number; ms: number };
type Out = { part: number; fd: number; inPart: number; buf: Uint8Array; used: number; g: Generator<void, { stats: SegmentStats }> };
export type BuildResult = { buildSeq: number; periods: PeriodBuilt[]; kept?: string } | { aborted: string } | { failed: string };

/** The build's folder: removed at the worker's start, and when a build ends. */
export function buildDir(dbFile: string): string {
  return path.join(path.dirname(dbFile), 'build');
}

export class SegmentBuild {
  private index: ArchiveIndex;
  private snap: BuildSnapshot;
  private dir: string;
  private runnerId: string;
  private keep?: string;
  private period = 0;
  private thread = 0;
  private after = -1;
  private writer?: SegmentWriter;
  private periodAt = 0;
  private stats = { masked: 0, stamped: 0, noNum: 0 };
  private done: PeriodBuilt[] = [];
  // Rows read ahead for the thread being built, last first.
  private rows: { id: number; ts: number; z: Uint8Array | null; ze: number }[] = [];
  // The period's segment being written out, and a row's words being read.
  private out?: Out;
  private adding?: Generator<void, void>;

  constructor(index: ArchiveIndex, snap: BuildSnapshot, o: { dir: string; runnerId: string; keep?: string }) {
    this.index = index;
    this.snap = snap;
    this.dir = o.dir;
    this.runnerId = o.runnerId;
    if (o.keep) this.keep = o.keep;
    fs.rmSync(this.dir, { recursive: true, force: true });
    fs.mkdirSync(this.dir, { recursive: true });
    // Each period's threads in num order (a segment keys them so); one with no num yet is left out, and said.
    for (const p of snap.periods) p.threads.sort((a, b) => (a.num ?? Infinity) - (b.num ?? Infinity));
  }

  /**
   * About `maxMs` of work: undefined while there's more, else how it ended.
   * Each piece of work is a row read and masked, 64K characters of its
   * words (SegmentWriter.adding), or a small piece of writing a period's
   * segment out (finishing), so a slice runs over by at most one; at least
   * one a slice, however short (tests give 0).
   */
  step(maxMs: number): BuildResult | undefined {
    const started = Date.now();
    try {
      // Values changed since the snapshot (or a thread made private): nothing of it may go anywhere.
      if (this.index.buildMark() !== this.snap.mark) return this.end({ aborted: 'the secret values (or the private threads) changed during the build' });
      const clean: number[] = [];
      try {
        do {
          const p = this.snap.periods[this.period];
          if (!p) return this.end({ buildSeq: this.snap.buildSeq, periods: this.done });
          // A big row's words, a stretch a piece of work.
          if (this.adding) {
            if (this.adding.next().done) this.adding = undefined;
            continue;
          }
          if (this.out) {
            const n = this.out.g.next();
            if (n.done) this.periodDone(n.value.stats);
            continue;
          }
          if (!this.writer) {
            this.writer = new SegmentWriter({ runnerId: this.runnerId, rules: SCRUB_RULES_VERSION, t0: p.t0, t1: p.t1, builtRev: 0, buildSeq: this.snap.buildSeq });
            this.periodAt = Date.now();
            this.stats = { masked: 0, stamped: 0, noNum: 0 };
          }
          const t = p.threads[this.thread];
          if (!t) {
            this.startOut(p);
            continue;
          }
          if (t.num === undefined) {
            this.stats.noNum++;
            this.thread++;
            continue;
          }
          if (this.after < 0) this.writer.thread(t.num);
          if (!this.rows.length) {
            // Read ahead, kept across slices: one row a piece of work.
            this.rows = this.index.periodRows(t.n, p, this.after, ROWS).reverse();
            if (!this.rows.length) {
              this.thread++;
              this.after = -1;
              continue;
            }
          }
          const r = this.rows.pop()!;
          this.after = r.id;
          const seq = Math.floor((r.id % 2 ** 32) / 256);
          if (seq > t.through || inHole(t.holes, seq) || !r.z) continue;
          const { raw, masked } = this.index.rowText(r.id, r.z);
          if (isLeftOutNote(raw)) continue;
          let text = raw;
          if (r.ze < this.snap.newestKnown) {
            text = masked();
            this.stats.masked++;
            if (text === raw) clean.push(r.id);
          }
          this.adding = this.writer.adding(seq, r.id % 256, r.ts, text);
        } while (Date.now() - started < maxMs);
      } finally {
        // Values unchanged since the snapshot (checked as the slice began;
        // nothing changes them within one): known clean of buildGen's.
        this.index.noteClean(clean, this.snap.buildGen);
        this.stats.stamped += clean.length;
      }
      return undefined;
    } catch (e) {
      return this.end({ failed: e instanceof SegmentError ? e.message : e instanceof Error ? e.message : String(e) });
    }
  }

  // A period's segment out into its parts, PART_BYTES each but the last, a
  // piece at a time (step).
  private startOut(p: Period): void {
    const out: Out = { part: -1, fd: -1, inPart: PART_BYTES, buf: new Uint8Array(WRITE_BYTES), used: 0, g: undefined! };
    out.g = this.writer!.finishing((bytes) => {
      for (let at = 0; at < bytes.length; ) {
        if (out.inPart >= PART_BYTES) {
          this.closeOut();
          out.fd = fs.openSync(path.join(this.dir, `${p.t0}.${++out.part}`), 'w');
          out.inPart = 0;
        }
        const n = Math.min(bytes.length - at, PART_BYTES - out.inPart, WRITE_BYTES - out.used);
        out.buf.set(bytes.subarray(at, at + n), out.used);
        out.used += n;
        at += n;
        out.inPart += n;
        if (out.used === WRITE_BYTES || out.inPart >= PART_BYTES) this.flushOut();
      }
    });
    this.out = out;
  }

  // Written a megabyte at a time: the postings come a group (a few hundred bytes) at a time.
  private flushOut(): void {
    const out = this.out!;
    if (out.used) fs.writeSync(out.fd, out.buf, 0, out.used);
    out.used = 0;
  }

  private periodDone(stats: SegmentStats): void {
    const p = this.snap.periods[this.period]!;
    const out = this.out!;
    this.closeOut();
    this.done.push({ ...stats, t0: p.t0, t1: p.t1, threads: p.threads.length, ...this.stats, parts: out.part + 1, ms: Date.now() - this.periodAt });
    this.out = undefined;
    this.period++;
    this.thread = 0;
    this.after = -1;
    this.writer = undefined;
  }

  private closeOut(): void {
    if (!this.out || this.out.fd < 0) return;
    this.flushOut();
    fs.closeSync(this.out.fd);
    this.out.fd = -1;
  }

  // However it ends, its files go (piece B uploads them first); `keep`
  // moves them to a folder of the caller's instead (tb archive build --keep).
  private end(r: BuildResult): BuildResult {
    this.closeOut();
    this.snap.periods = [];
    if (this.keep && 'periods' in r) {
      fs.mkdirSync(this.keep, { recursive: true });
      for (const f of fs.readdirSync(this.dir)) fs.renameSync(path.join(this.dir, f), path.join(this.keep, f));
      r = { ...r, kept: this.keep };
    }
    fs.rmSync(this.dir, { recursive: true, force: true });
    return r;
  }

  /** Stopped from outside (the index closing): its files go. */
  stop(): void {
    this.closeOut();
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}

function inHole(holes: Hole[], seq: number): boolean {
  return holes.some((h) => !h.mixed && h.from <= seq && seq <= h.to);
}

/** `tb archive build`'s lines: per period its sizes and timings, never its text. */
export function formatBuild(r: BuildResult): string {
  if ('aborted' in r) return `archive build: stopped, ${r.aborted} (built again three times; try again)`;
  if ('failed' in r) return `archive build: failed, ${r.failed}`;
  const day = (t: number) => new Date(t).toISOString().slice(0, 10);
  const mib = (n: number) => `${(n / 1024 ** 2).toFixed(2)} MiB`;
  const lines = [`archive build ${r.buildSeq}: ${r.periods.length} period${r.periods.length === 1 ? '' : 's'}, nothing uploaded (piece B)${r.kept ? `, files kept in ${r.kept}` : ''}`];
  for (const p of r.periods) {
    const span = p.t0 === 0 ? `undated..${day(p.t1!)}` : `${day(p.t0)}..${p.t1 === null ? 'now' : day(p.t1)}`;
    lines.push(
      `  ${span}: ${p.threads} threads${p.noNum ? ` (${p.noNum} with no number yet, left out)` : ''}, ${p.docs} rows, ${p.tokens} tokens, ${p.terms} terms`,
      `    ${mib(p.bytes)} in ${p.parts} part${p.parts === 1 ? '' : 's'} (postings ${mib(p.postingsBytes)}), dictionary ${p.slots} slots ${Math.round(p.dictFill * 100)}% full, packed ${p.packings}x`,
      `    ${p.masked} rows masked (${p.stamped} found clean), ${p.ms} ms`,
    );
  }
  return lines.join('\n');
}
