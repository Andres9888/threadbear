// The thread index's worker threads (archive-search.ts has the runner's side
// and says why). node:sqlite is synchronous, so building the index and
// answering searches happen here, never on the runner's main thread, and in
// two workers: one that writes (role "index") and one that only reads and
// answers (role "query"), so a slow search never holds up indexing and a
// long catch-up never holds up a search.
//
// The index worker's queues, in order: a thread read_thread is waiting on,
// threads with new events (from the live stream), threads whose indexing
// failed and are due to be tried again, then the catch-up of everything
// else, newest first. Each turn indexes one thread for at most SLICE_MS and
// then lets messages in. The catch-up sleeps as long as it worked after each
// slice, so it takes at most half a core and leaves the machine to what
// Mike's doing.
import crypto from 'node:crypto';
import { parentPort, workerData } from 'node:worker_threads';
import { ArchiveIndex, type Cut } from './archive-index.ts';
import { KnownValues } from './secret-values.ts';
import { redactSecrets, SCRUB_RULES_VERSION } from './redaction.ts';
import { packFiles } from './archive-format.ts';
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
// Values learned since text went up: each batch looked for in what the
// archive may hold (ArchiveIndex.scanSent), in turn. `hashes` is what's
// remembered once it's done (meta 'scanned': sha256s, never the values).
const scans: { matcher: KnownValues; hashes: string[]; cursor?: { n: number; id: number } }[] = [];
const hashOf = (v: string) => crypto.createHash('sha256').update(v).digest('hex');

function scanned(): Set<string> {
  const row = index!.db.prepare("SELECT value FROM meta WHERE key = 'scanned'").get() as { value?: string } | undefined;
  return new Set(row?.value ? (JSON.parse(row.value) as string[]) : []);
}
function saveScanned(set: Set<string>): void {
  index!.db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES('scanned', ?)").run(JSON.stringify([...set]));
}

// The values now: those not looked for yet are queued. One no longer known
// is forgotten, so if it's learned again it's looked for again.
function noteValues(values: string[]): void {
  if (role !== 'index' || !index) return;
  const now = new Map(values.map((v) => [hashOf(v), v]));
  const done = scanned();
  for (const h of done) if (!now.has(h)) done.delete(h);
  saveScanned(done);
  const queued = new Set(scans.flatMap((x) => x.hashes));
  const fresh = [...now].filter(([h]) => !done.has(h) && !queued.has(h));
  if (!fresh.length) return;
  const matcher = new KnownValues({ env: {}, folders: false });
  matcher.adopt(fresh.map(([, v]) => v));
  scans.push({ matcher, hashes: fresh.map(([h]) => h) });
  statusDue = true;
}

function post(m: ArchiveReply): void {
  parentPort!.postMessage(m);
}

function scrub(text: string): string {
  if (!known) throw new Error('no secret values yet');
  return redactSecrets(known.mask(text)).text;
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

function fail(id: string, cuts: Cut[], e: unknown): void {
  const was = failed.get(id);
  const tries = (was?.tries ?? 0) + 1;
  const error = e instanceof Error ? e.message : String(e);
  failed.set(id, { cuts, tries, due: Date.now() + Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** (tries - 1)), error });
  live.delete(id);
  backfill = backfill.filter((b) => b.id !== id);
  post({ log: `indexing a thread failed (try ${tries}): ${error}`, threadId: id });
  statusDue = true;
}

function indexed(id: string): void {
  failed.delete(id);
  live.delete(id);
  backfill = backfill.filter((b) => b.id !== id);
  statusDue = true;
}

function open(req: Extract<ArchiveRequest, { kind: 'init' }>): void {
  index?.close();
  index = undefined;
  index = new ArchiveIndex({ dbFile: req.dbFile, threadsDir: req.threadsDir, scrub, mask, readOnly: role === 'query' });
  scans.length = 0;
  if (known) noteValues(known.values());
}

function answer(req: ArchiveRequest): unknown {
  if (req.kind === 'init') {
    open(req);
    return undefined;
  }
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
      for (const id of index.ids()) if (!keep.has(id)) index.drop(id);
      for (const id of failed.keys()) if (!keep.has(id)) failed.delete(id);
      backfill = req.threads.filter((t) => !hold.has(t.id) && !failed.has(t.id) && index!.needs(t.id, t.cuts));
      statusDue = true;
      return undefined;
    }
    case 'update':
      for (const t of req.threads) {
        const f = failed.get(t.id);
        // A failed one waits its turn to be tried again.
        if (f) f.cuts = t.cuts;
        else live.set(t.id, t.cuts);
      }
      statusDue = true;
      return undefined;
    case 'drop':
    case 'exclude':
      live.delete(req.threadId);
      failed.delete(req.threadId);
      backfill = backfill.filter((b) => b.id !== req.threadId);
      if (req.kind === 'exclude') index.exclude(req.threadId);
      else index.drop(req.threadId);
      statusDue = true;
      return undefined;
    case 'excluded':
      return index.excludedIds();
    case 'search':
      return index.search(req.options);
    case 'range':
      return index.range(req.threadId, req.fromSeq, req.toSeq, req.maxChars, req.charOffset);
    case 'status':
      return stats();
    case 'uploadState':
      return { threads: index.uploadState(), excluded: index.excludedIds() };
    case 'clearRedo':
      index.clearRedo(req.threadId, req.redo);
      return undefined;
    case 'sent':
      for (const [id, through] of req.marks) index.noteSent(id, through);
      return undefined;
    case 'chunk': {
      // The archive's files for one stretch of the thread (archive-format.ts),
      // masked with the values known now.
      if (!known) throw new Error('no secret values yet');
      const c = index.chunk(req.threadId, req.from, req.to, { maxChars: req.maxChars, maxBlock: req.maxBlock, maxBytes: req.maxFile, maxEvent: req.maxEvent });
      if (!c) return undefined;
      // Nothing in it (events that make no document): no file, only the mark moves.
      const files = !c.blocks.length ? [] : packFiles({ rules: SCRUB_RULES_VERSION, threadId: req.threadId, fromSeq: c.fromSeq, toSeq: c.toSeq, ...(c.cut ? { cut: c.cut } : {}) }, c.blocks, req.maxFile);
      return { fromSeq: c.fromSeq, toSeq: c.toSeq, files, events: new Set(c.blocks.map((b) => b.seq)).size, chars: c.chars, full: c.full, rules: SCRUB_RULES_VERSION };
    }
    case 'catchUp':
      // Answered by the pump, when it's done or out of time.
      urgent.push({ id: req.id, threadId: req.threadId, cuts: req.cuts, until: Date.now() + req.maxMs });
      return LATER;
  }
}
const LATER = Symbol('later');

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
    if (!index || !known || (!urgent.length && !live.size && !backfill.length && !scans.length)) {
      const nextDue = Math.min(...[...failed.values()].map((f) => f.due));
      await Promise.race([new Promise<void>((r) => (wake = r)), ...(Number.isFinite(nextDue) ? [sleep(Math.max(10, nextDue - Date.now()))] : [])]);
      wake = undefined;
      continue;
    }
    const started = Date.now();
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
        post({ id: u.id, ok: true, value: { done, ...(error ? { error } : {}) } });
      }
      await yieldNow();
      continue;
    }
    if (live.size) {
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
    // Values learned since text went up, before the backfill: until it's
    // looked, Convex may hold one (the upload masks what it sends from now).
    const scan = scans[0];
    if (scan) {
      try {
        scan.cursor = index.scanSent((text, before, after) => scan.matcher.maskBetween(text, before, after) !== text, scan.cursor, SLICE_MS);
        if (!scan.cursor) {
          scans.shift();
          const done = scanned();
          for (const h of scan.hashes) done.add(h);
          saveScanned(done);
          statusDue = true;
        }
      } catch (e) {
        post({ log: `looking for newly learned values failed: ${e instanceof Error ? e.message : String(e)}` });
        await sleep(RETRY_MS);
      }
      await sleep(Math.max(5, Date.now() - started));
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
