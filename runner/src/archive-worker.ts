// The thread index's worker threads (archive-search.ts has the runner's side
// and says why). node:sqlite is synchronous, so building the index and
// answering searches happen here, never on the runner's main thread, and in
// two workers: one that writes (role "index") and one that only reads and
// answers (role "query"), so a slow search never holds up indexing and a
// long catch-up never holds up a search.
//
// The index worker's queues, in order: a thread read_thread is waiting on,
// threads with new events (from the live stream), threads whose indexing
// failed and are due to be tried again, then the look for values the
// archive's text in Convex wasn't masked with (which gets at least one
// slice in SCAN_SHARE while threads are live), then the catch-up of
// everything else, newest first. Each turn indexes one thread for at most SLICE_MS and
// then lets messages in. The catch-up sleeps as long as it worked after each
// slice, so it takes at most half a core and leaves the machine to what
// Mike's doing.
import fs from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { ArchiveIndex, maskedEpoch, type BuildSnapshot, type Cut } from './archive-index.ts';
import { Looks } from './archive-looks.ts';
import { KnownValues } from './secret-values.ts';
import { redactSecrets, SCRUB_RULES_VERSION } from './redaction.ts';
import { packFiles } from './archive-format.ts';
import { buildDir, SegmentBuild, type BuildResult, type BuildStep } from './archive-build.ts';
import { plan, periodOf, stillPlanned } from './archive-periods.ts';
import type { ArchiveReply, ArchiveRequest } from './archive-search.ts';

const SLICE_MS = 50;
// A thread that failed is tried again after this, doubling each time, up to an hour.
const RETRY_MS = 30_000;
const RETRY_MAX_MS = 3600_000;

const role: 'index' | 'query' = (workerData as { role?: 'index' | 'query' } | undefined)?.role ?? 'index';
let index: ArchiveIndex | undefined;
let known: KnownValues | undefined;
const live = new Map<string, Cut[]>();
let backfill: { id: string; cuts: Cut[] }[] = [];
const failed = new Map<string, { cuts: Cut[]; tries: number; due: number; error: string }>();
const urgent: { id: number; threadId: string; cuts: Cut[]; until: number }[] = [];
let wake: (() => void) | undefined;
let statusDue = false;
// The looks through what the archive may hold in Convex for values it
// wasn't masked with (archive-looks.ts): where each is in its thread, and
// the values it looks for there, fixed as that thread's look began.
const looks = new Looks({ next: () => index!.scanNext(), step: (found, cursor, maxMs) => index!.scanStep(found, cursor, maxMs), found: scanFor });
// Of the slices while live threads are being indexed, the look gets at least one in this many.
const SCAN_SHARE = 4;
let liveTurns = 0;
// Each value known now and the epoch it was learned in (ArchiveIndex.noteValues).
let epochs = new Map<string, number>();
// The newest epoch of a value the scrub masked since the index last asked (maskedBy).
let maskedSince = 0;
// A build of index segments (archive-build.ts), one period at a time
// (archive-search.ts build()) from its snapshot (buildStart) to its end:
// its slices once the runner has its nums (buildRun, then buildMore, each
// answered when it's written, when it ended, or after RUN_CALL_MS with
// `going`, so a call's time limit only ever ends a worker that has
// stopped getting on), then the last check once the runner has sent its
// values and swept for private threads (buildEnd, `ready`, then `ending`
// while the snapshot's threads with something to read are read to their
// end, a slice at a time, answered as buildRun is). buildCancel, or the
// index opening again, ends one. `stopped`: how it ended between two
// calls, for the next. `ids`: the snapshot's threads. `heapPeak`: the most
// this worker's heap and buffers held over its slices.
let snapshot: BuildSnapshot | undefined;
// `reading`: the one it's started on and not finished (out of time, left out of the period's next tries).
// `leaveOut`: ones aborted on before reading (not the runner's to build any more), left out too.
type Ending = { toRead: Map<string, Cut[]>; unsure: Set<string>; keep?: string; threw: boolean; why?: string; leaveOut: Set<string>; reading?: string; until: number };
// The most a build's end reads its threads for: one that never gets to its
// end (a file growing as fast as it's read) aborts the period rather than
// keep it going for ever, its calls each told it's going on.
const END_MS = 60_000;
let building: { build: SegmentBuild; ids: Set<string>; id?: number; since: number; answerMs: number; sliceMs: number; ready?: boolean; ending?: Ending; stopped?: BuildStep | BuildResult } | undefined;
const RUN_CALL_MS = 20_000;
let heapPeak = 0;
function noteHeap(): void {
  const m = process.memoryUsage();
  heapPeak = Math.max(heapPeak, m.heapTotal + m.external);
}

// The values of each epoch and before, as a matcher of their own (maskedEpoch).
const upTo = new Map<number, KnownValues>();
function masksUpTo(epoch: number): (text: string) => string {
  let m = upTo.get(epoch);
  if (!m) {
    m = new KnownValues({ env: {}, folders: false });
    m.adopt([...epochs].filter(([, e]) => e <= epoch).map(([v]) => v));
    upTo.set(epoch, m);
  }
  const matcher = m;
  return (text) => matcher.mask(text);
}

// The values now, to the index: a new one is given an epoch, which every
// thread the archive holds text of is behind, so it's looked at for it.
function noteValues(values: string[]): void {
  if (role !== 'index' || !index) return;
  index.noteValues(values);
  epochs = new Map(values.map((v) => [v, index!.epochOf(v) ?? index!.valuesEpoch()]));
  upTo.clear();
  looks.changed();
  statusDue = true;
}

// The values a thread's look looks for: those known now newer than its `cov`.
function scanFor(cov: number): (text: string, before: string, after: string) => boolean {
  const matcher = new KnownValues({ env: {}, folders: false });
  matcher.adopt([...epochs].filter(([, e]) => e > cov).map(([v]) => v));
  return (text, before, after) => matcher.maskBetween(text, before, after) !== text;
}

function post(m: ArchiveReply): void {
  parentPort!.postMessage(m);
}

function scrub(text: string): string {
  if (!known) throw new Error('no secret values yet');
  const masked = known.mask(text);
  if (masked !== text) maskedSince = Math.max(maskedSince, maskedEpoch(text, masked, epochs, index!.valuesEpoch(), masksUpTo));
  return redactSecrets(masked).text;
}

function maskedBy(): number {
  const e = maskedSince;
  maskedSince = 0;
  return e;
}

function mask(text: string, before: string, after: string): string {
  if (!known) throw new Error('no secret values yet');
  return known.maskBetween(text, before, after);
}

function pending(): number {
  const ids = new Set(live.keys());
  for (const b of backfill) ids.add(b.id);
  for (const id of failed.keys()) ids.add(id);
  return ids.size;
}

function stats() {
  return { pending: pending(), failed: failed.size, ...index!.stats() };
}

// Threads a build's snapshot leaves out (the rule's (d), archive-build.ts):
// the main thread's `unsure` (cuts not yet sent, or held), and the worker's
// failed, backfill and urgent ones. Live ones aren't: whatever's in their
// files is read at the build's end (buildEnd).
function pendingIds(unsure: Iterable<string>): Set<string> {
  const ids = new Set(unsure);
  for (const id of failed.keys()) ids.add(id);
  for (const b of backfill) ids.add(b.id);
  for (const u of urgent) ids.add(u.threadId);
  return ids;
}

function fail(id: string, cuts: Cut[], e: unknown): void {
  const was = failed.get(id);
  const tries = (was?.tries ?? 0) + 1;
  const error = e instanceof Error ? e.message : String(e);
  failed.set(id, { cuts, tries, due: Date.now() + Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** (tries - 1)), error });
  live.delete(id);
  backfill = backfill.filter((b) => b.id !== id);
  // A parked look on it waits no more: it's looked at again once it's read whole.
  looks.stop(id);
  post({ log: `indexing a thread failed (try ${tries}): ${error}`, threadId: id });
  statusDue = true;
}

function indexed(id: string): void {
  failed.delete(id);
  live.delete(id);
  backfill = backfill.filter((b) => b.id !== id);
  statusDue = true;
  // All of it in: one the look passed over (not all in yet) may be due
  // now, and its own look, parked, goes on first.
  looks.changed(id);
}

// One newest cuts per thread: the message that came last (update, threads,
// buildEnd) says them, and every queue holding the thread, a build's end's
// list too, takes them, so none reads it later with older ones (taking
// back what the newer cut, and redoing it twice in Convex).
function newest(cutsOf: (id: string) => Cut[] | undefined): void {
  for (const [id, was] of live) live.set(id, cutsOf(id) ?? was);
  for (const [id, f] of failed) f.cuts = cutsOf(id) ?? f.cuts;
  for (const b of backfill) b.cuts = cutsOf(b.id) ?? b.cuts;
  for (const u of urgent) u.cuts = cutsOf(u.threadId) ?? u.cuts;
  const toRead = building?.ending?.toRead;
  if (toRead) for (const [id, was] of toRead) toRead.set(id, cutsOf(id) ?? was);
}

function open(req: Extract<ArchiveRequest, { kind: 'init' }>): void {
  // First, so no look of the old database survives a new one that fails to open.
  looks.reset();
  stopBuild('the index opened again');
  index?.close();
  index = undefined;
  // A build's files left by a runner that stopped mid-build: never kept.
  if (role === 'index') fs.rmSync(buildDir(req.dbFile), { recursive: true, force: true });
  dbFile = req.dbFile;
  index = new ArchiveIndex({ dbFile: req.dbFile, threadsDir: req.threadsDir, scrub, mask, maskedBy, readOnly: role === 'query' });
  if (known) noteValues(known.values());
}

// The main thread's private threads that init gave, still to take out
// (archive-search.ts begin()): recorded before the runner counts this worker
// ready, a few seconds' worth a call (init, then initMore), so many big
// threads made private while no worker ran never keep a start from ending
// inside its call's time. Nothing reads the index meanwhile: the runner
// sends nothing else until the last answer, and the pump waits.
let excluding: string[] = [];
let excludeMs = 10_000;
function excludeSome(): unknown {
  const end = Date.now() + excludeMs;
  // At least one a call, so each makes progress.
  for (let id = excluding.shift(); id !== undefined; id = Date.now() < end ? excluding.shift() : undefined) {
    try {
      index!.exclude(id);
    } catch (e) {
      // The start fails, and so does each after it while this does (the
      // id isn't skipped: failing closed): said as this step, so tb status
      // names what keeps the index from starting.
      throw new Error(`taking a private thread out of the index failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  // The whole list back once they're all in.
  return excluding.length ? { more: true } : index!.excludedIds();
}

function answer(req: ArchiveRequest): unknown {
  if (req.kind === 'init') {
    open(req);
    excluding = role === 'index' ? [...(req.exclude ?? [])] : [];
    excludeMs = req.excludeMs ?? excludeMs;
    return excludeSome();
  }
  if (req.kind === 'initMore') return excludeSome();
  if (req.kind === 'values') {
    known ??= new KnownValues({ env: {}, folders: false });
    known.adopt(req.values);
    noteValues(req.values);
    return undefined;
  }
  if (!index) throw new Error('the index is not open');
  switch (req.kind) {
    case 'threads': {
      // Every thread that's this runner's now, newest first: anything else
      // leaves the index, and each one behind is caught up.
      // Held ones (their folder's secrets not read yet) stay, but wait.
      const keep = new Set(req.threads.map((t) => t.id));
      const hold = new Set(req.hold ?? []);
      const cuts = new Map(req.threads.map((t) => [t.id, t.cuts]));
      newest((id) => cuts.get(id));
      for (const id of index.ids()) {
        if (keep.has(id)) continue;
        // Out of a build's end's list too, never read back in by it.
        building?.ending?.toRead.delete(id);
        index.drop(id);
        index.noteRefusal(id, undefined);
        looks.stop(id);
      }
      for (const id of failed.keys()) if (!keep.has(id)) failed.delete(id);
      backfill = req.threads.filter((t) => !hold.has(t.id) && !failed.has(t.id) && index!.needs(t.id, t.cuts));
      statusDue = true;
      return undefined;
    }
    case 'update': {
      const cuts = new Map(req.threads.map((t) => [t.id, t.cuts]));
      newest((id) => cuts.get(id));
      for (const t of req.threads) {
        const f = failed.get(t.id);
        // A failed one waits its turn to be tried again.
        if (f) f.cuts = t.cuts;
        else live.set(t.id, t.cuts);
      }
      statusDue = true;
      return undefined;
    }
    case 'drop':
    case 'exclude':
      live.delete(req.threadId);
      failed.delete(req.threadId);
      backfill = backfill.filter((b) => b.id !== req.threadId);
      // Out of a build's end's list too: its rows going is a removal, so the end aborts.
      building?.ending?.toRead.delete(req.threadId);
      if (req.kind === 'exclude') {
        try {
          index.exclude(req.threadId);
        } catch (e) {
          // Not recorded (a full disk, a lock held too long): this worker
          // ends, so the runner starts another, whose init records it before
          // anything reads the thread. Left running, it would go on serving
          // the thread's rows while the runner counts it out for good.
          post({ log: `taking a private thread out of the index failed, so the index is started again: ${e instanceof Error ? e.message : String(e)}`, threadId: req.threadId });
          process.exit(1);
        }
      } else {
        index.drop(req.threadId);
        index.noteRefusal(req.threadId, undefined);
      }
      looks.stop(req.threadId);
      statusDue = true;
      return undefined;
    case 'search':
      return index.search(req.options);
    case 'range':
      return index.range(req.threadId, req.fromSeq, req.toSeq, req.maxChars, req.charOffset);
    case 'status':
      return stats();
    case 'uploadState':
      return { threads: index.uploadState(), excluded: index.excludedIds(), uncleared: index.unclearedIds(), holdMs: index.holdLeft() };
    case 'refusal':
      index.noteRefusal(req.threadId, req.refusal);
      return undefined;
    case 'clearRedo':
      index.clearRedo(req.threadId, req.redo, req.again);
      return undefined;
    case 'cleared':
      index.noteCleared(req.threadId);
      return undefined;
    case 'sent':
      for (const [id, through] of req.marks) index.noteSent(id, through, req.doubt);
      looks.changed();
      return undefined;
    case 'buildPlan':
      // Step 1: every dirty period, or the one holding `at`, as laid out now:
      // only ever periods of plan(now), whatever the layout was when their days were touched.
      return req.at !== undefined ? [periodOf(plan(Date.now()), req.at)] : index.dirtyPeriods(Date.now());
    case 'buildStart': {
      // Step 2 for one period, as the build laid it out (buildPlan): one
      // no longer in plan(now) is stale, never built as another.
      if (building || snapshot) throw new Error('a build is already running');
      // Before the values arrive every row would look clean of them: nothing is built.
      if (!known) throw new Error('no secret values yet');
      const period = { t0: req.t0, t1: req.t1 };
      if (!stillPlanned(period, Date.now())) return { stale: true };
      const s = index.buildSnapshot([period], pendingIds(req.unsure));
      if ('wait' in s) return s;
      snapshot = s;
      heapPeak = 0;
      noteHeap();
      return { buildSeq: s.buildSeq, periods: s.periods.length, needNums: [...new Set(s.periods.flatMap((p) => p.threads.filter((t) => t.num === undefined).map((t) => t.id)))] };
    }
    case 'buildRun': {
      // Step 4's nums in, then step 5, a slice at a time (pump), answered as it ends.
      if (!snapshot || building) throw new Error('no build to run');
      index.noteNums(req.nums);
      const nums = new Map(req.nums.map((x) => [x.threadId, x.num]));
      for (const p of snapshot.periods) for (const t of p.threads) t.num ??= nums.get(t.id);
      building = { build: new SegmentBuild(index, snapshot, { dir: buildDir(dbFile!), runnerId: req.runnerId }), ids: new Set(snapshot.periods.flatMap((p) => p.threads.map((t) => t.id))), id: req.id, since: Date.now(), answerMs: req.answerMs ?? RUN_CALL_MS, sliceMs: req.sliceMs ?? SLICE_MS };
      snapshot = undefined;
      return LATER;
    }
    case 'buildMore': {
      // The same build going on: how it ended since the last call, or answered as buildRun is.
      if (!building) throw new Error('no build to run');
      if (building.stopped) {
        const r = building.stopped;
        building = undefined;
        return r;
      }
      if (building.ready && !building.ending) return { ready: true } satisfies BuildStep;
      building.id = req.id;
      building.since = Date.now();
      return LATER;
    }
    case 'buildEnd': {
      // The rule's last check (SegmentBuild.finish), after the runner's
      // values and private sweep, and once the snapshot's threads with
      // something to read are read (pump, endStep).
      if (!building?.ready || building.ending) throw new Error('no build to end');
      // Every one of the snapshot's threads whose file is past what's read
      // of it, found here, not from the runner: an event can take back
      // text Convex holds (a withhold of a tool given out at its turn's
      // end, DocBuilder's retract; a newer move-in note), and the runner
      // may have heard it and not yet sent it on. The runner writes each
      // event to the file before it says so (Runner.emit; a draining
      // runner's, forwarded by handover.ts, were written by it first), so
      // what's in the file now is all it's heard. Each is read as any
      // thread is, till catchUp first says it's done (at its file's end
      // then): what's written after is after the end.
      //
      // Cuts (rewinds, withheldSeqs) live in the runner's records, not the
      // files: it sends every thread's now (`cuts`), newer than any it sent
      // before, so they're what every queue reads the thread with from here
      // (newest); one read with others is read again with these, which takes
      // back what they cut (a removal, so finish aborts and the period is
      // built again). Unsure ones aren't read (their folder's secrets may
      // not be): they abort the period below. So does one the runner didn't
      // list but the index still holds (made private in the sweep's yields,
      // or moved away before its drop came): not read, and left out of the
      // period's next tries.
      const unsure = new Set(req.unsure);
      newest((id) => (req.cuts[id] === undefined ? undefined : (JSON.parse(req.cuts[id]) as Cut[])));
      const toRead = new Map<string, Cut[]>();
      const leaveOut = new Set<string>();
      for (const id of building.ids) {
        if (unsure.has(id)) continue;
        const state = index.unread(id);
        if (!state) continue;
        const now = req.cuts[id];
        if (now === undefined) leaveOut.add(id);
        else if (state.more || now !== state.cuts) toRead.set(id, JSON.parse(now) as Cut[]);
      }
      building.ending = { toRead, unsure, ...(req.keep ? { keep: req.keep } : {}), threw: leaveOut.size > 0, ...(leaveOut.size ? { why: 'a thread it holds is no longer one to build' } : {}), leaveOut, until: Date.now() + (req.endMs ?? END_MS) };
      building.id = req.id;
      building.since = Date.now();
      return LATER;
    }
    case 'buildCancel':
      stopBuild('cancelled');
      return undefined;
    case 'confirm':
      index.confirm(req.marks, { ...(req.stretch ? { stretch: req.stretch } : {}), ...(req.complete ? { complete: true } : {}) });
      return undefined;
    case 'chunk': {
      // The archive's files for one stretch of the thread (archive-format.ts),
      // masked with the values known now. A failure is that thread's own
      // (a block that won't fit, a row that won't inflate): said as such.
      if (!known) throw new Error('no secret values yet');
      try {
        const c = index.chunk(req.threadId, req.from, req.to, { maxChars: req.maxChars, maxBlock: req.maxBlock, maxBytes: req.maxFile, maxEvent: req.maxEvent });
        if (!c) return undefined;
        // Nothing in it (events that make no document): no file, only the mark moves.
        const files = !c.blocks.length ? [] : packFiles({ rules: SCRUB_RULES_VERSION, threadId: req.threadId, fromSeq: c.fromSeq, toSeq: c.toSeq, ...(c.cut ? { cut: c.cut } : {}) }, c.blocks, req.maxFile);
        return { fromSeq: c.fromSeq, toSeq: c.toSeq, files, events: new Set(c.blocks.map((b) => b.seq)).size, chars: c.chars, full: c.full, rules: SCRUB_RULES_VERSION };
      } catch (e) {
        return { fault: e instanceof Error ? e.message : String(e) };
      }
    }
    case 'catchUp':
      // Answered by the pump, when it's done or out of time.
      urgent.push({ id: req.id, threadId: req.threadId, cuts: req.cuts, until: Date.now() + req.maxMs });
      return LATER;
  }
}
const LATER = Symbol('later');
let dbFile: string | undefined;

function stopBuild(why: string): void {
  snapshot = undefined;
  if (!building) return;
  if (building.ending) handBack(building.ending);
  building.build.stop();
  if (building.id !== undefined) post({ id: building.id, ok: true, value: { aborted: why } satisfies BuildResult });
  building = undefined;
}

parentPort?.on('message', (req: ArchiveRequest) => {
  let reply: ArchiveReply | undefined;
  try {
    const value = answer(req);
    if (value !== LATER) reply = { id: req.id, ok: true, value };
  } catch (e) {
    reply = { id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  if (reply) post(reply);
  wake?.();
});

// A slice of a build's end: one of the snapshot's threads with something
// in its file still to read (or other cuts), read on as any thread is, till
// catchUp says it's done. A withhold or rewind among it takes rows back (a
// removal: buildMark moves, and finish aborts); new rows are no removal,
// so a thread that streams all through never stops a build ending. Then,
// all read, the last check: a thread of it that couldn't be read (or not
// in END_MS), failed, unsure or unlisted aborts the period. A thread that
// failed stays in `failed` (fail): that's what makes the retry's snapshot
// leave it out, where forgetting it would build the next try from the
// rows the failed read never got to change.
function endStep(b: NonNullable<typeof building>, e: Ending): void {
  const next = e.threw ? undefined : e.toRead.entries().next().value;
  if (next) {
    // Its newest cuts: any message since buildEnd has put its own here (newest).
    const [id, cuts] = next;
    try {
      if (index!.catchUp(id, cuts, b.sliceMs).done) {
        e.toRead.delete(id);
        e.reading = undefined;
        // Read whole with the cuts every queue holds: done with, failed
        // or not before, unless it's grown since; then the rest waits its
        // turn as a live thread's would.
        if (index!.needs(id, cuts)) {
          failed.delete(id);
          live.set(id, cuts);
        } else indexed(id);
      } else e.reading = id;
    } catch (err) {
      fail(id, cuts, err);
      e.threw = true;
    }
  }
  const late = Date.now() >= e.until;
  if (e.toRead.size && !e.threw && !late) return;
  const pend = new Set([...e.unsure, ...failed.keys()]);
  let r: BuildResult;
  if (e.threw || e.toRead.size || [...b.ids].some((x) => pend.has(x))) {
    b.build.stop();
    // Left out of the period's next tries (archive-search.ts buildPeriod):
    // the one it was reading when its time ran out, or one not to build.
    const slow = [...e.leaveOut, ...(late && !e.threw && e.reading ? [e.reading] : [])];
    const why = e.why ?? (e.toRead.size && late && !e.threw ? "a thread it holds couldn't be read to its end in time" : 'a thread it holds had changes still to read');
    r = { aborted: why, ...(slow.length ? { slow } : {}) };
    handBack(e);
  } else {
    r = b.build.finish(e.keep);
    noteHeap();
    if ('periods' in r) r = { ...r, heapPeak };
  }
  if (b.id !== undefined) {
    post({ id: b.id, ok: true, value: r });
    building = undefined;
  } else b.stopped = r;
}

// The threads an end stopped before reading with other cuts than the
// index has, read with them as live ones are: the runner's list may be all
// that says them (one failed has them already, and waits its turn). New
// events alone need nothing: the runner's update for them is queued or coming.
function handBack(e: Ending): void {
  for (const [id, cuts] of e.toRead) {
    const was = index?.unread(id)?.cuts;
    if (!failed.has(id) && was !== undefined && was !== JSON.stringify(cuts)) live.set(id, cuts);
  }
  e.toRead.clear();
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const yieldNow = () => new Promise<void>((r) => setImmediate(r));

async function pump(): Promise<void> {
  for (;;) {
    if (statusDue && index) {
      statusDue = false;
      try {
        post({ status: stats() });
      } catch {
        // Asked again next time.
      }
    }
    const now = Date.now();
    for (const [id, f] of failed) if (f.due <= now && !live.has(id)) live.set(id, f.cuts);
    const scanning = index && known ? looks.due() : false;
    if (!index || !known || excluding.length || (!urgent.length && !live.size && !backfill.length && !scanning && !(building && !building.stopped && (!building.ready || building.ending)))) {
      // Woken for a thread due to be tried again, or a parked look due to go on.
      const nextDue = Math.min(...[...failed.values()].map((f) => f.due), looks.nextAt() ?? Infinity);
      await Promise.race([new Promise<void>((r) => (wake = r)), ...(Number.isFinite(nextDue) ? [sleep(Math.max(10, nextDue - Date.now()))] : [])]);
      wake = undefined;
      continue;
    }
    const started = Date.now();
    // A build call waiting is told it's going on, whatever this turn does
    // (a long look, a catch-up), so its time limit ends only a stuck worker.
    if (building?.id !== undefined && !building.stopped && Date.now() - building.since >= building.answerMs) {
      post({ id: building.id, ok: true, value: { going: true } });
      building.id = undefined;
    }
    const u = urgent[0];
    if (u) {
      let done = false;
      let error: string | undefined;
      try {
        done = index.catchUp(u.threadId, u.cuts, SLICE_MS * 2).done;
        if (done) indexed(u.threadId);
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
        fail(u.threadId, u.cuts, e);
      }
      if (done || error || Date.now() >= u.until) {
        urgent.shift();
        // Out of time, part read: read to the end with the live ones.
        if (!done && !error) live.set(u.threadId, u.cuts);
        post({ id: u.id, ok: true, value: { done, ...(error ? { error } : {}) } });
      }
      await yieldNow();
      continue;
    }
    // A build's end: its threads with events to read, each to its end.
    if (building?.ending && !building.stopped) {
      endStep(building, building.ending);
      await yieldNow();
      continue;
    }
    // Live threads first, but a look that's due gets a slice in SCAN_SHARE.
    if (live.size && !(scanning && ++liveTurns >= SCAN_SHARE)) {
      const [id, cuts] = live.entries().next().value!;
      live.delete(id);
      try {
        if (index.catchUp(id, cuts, SLICE_MS).done) indexed(id);
        else live.set(id, cuts);
      } catch (e) {
        fail(id, cuts, e);
      }
      await yieldNow();
      continue;
    }
    // Values the archive's text in Convex may not have been masked with,
    // before the backfill: until it's looked, Convex may hold one.
    if (scanning) {
      liveTurns = 0;
      try {
        if (looks.step(SLICE_MS)) statusDue = true;
      } catch (e) {
        post({ log: `looking for newly learned values failed: ${e instanceof Error ? e.message : String(e)}` });
        await sleep(RETRY_MS);
      }
      // With nothing live, low priority: as long asleep as it worked.
      if (live.size) await yieldNow();
      else await sleep(Math.max(5, Date.now() - started));
      continue;
    }
    // A build (tb archive build), before the backfill: a slice, then as long asleep as it worked.
    if (building && !building.ready && !building.stopped) {
      const b = building;
      const r = b.build.step(b.sliceMs);
      noteHeap();
      if (r) {
        if ('ready' in r) b.ready = true;
        else b.stopped = r;
      }
      // Answered when it's written or ended, or that it's going on after RUN_CALL_MS.
      if (b.id !== undefined && (r || Date.now() - b.since >= b.answerMs)) {
        post({ id: b.id, ok: true, value: r ?? { going: true } });
        b.id = undefined;
        if (r && !('ready' in r)) building = undefined;
      }
      if (live.size) await yieldNow();
      else await sleep(Math.max(5, Date.now() - started));
      continue;
    }
    const next = backfill[0]!;
    try {
      if (index.catchUp(next.id, next.cuts, SLICE_MS).done) indexed(next.id);
    } catch (e) {
      fail(next.id, next.cuts, e);
    }
    // Low priority: as long asleep as it worked.
    await sleep(Math.max(5, Date.now() - started));
  }
}

if (role === 'index') void pump();
post({ ready: true });
