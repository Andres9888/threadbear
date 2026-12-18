// The thread index's worker thread (archive-search.ts has the runner's side
// and says why). node:sqlite is synchronous, so building the index and
// answering searches happen here, never on the runner's main thread.
//
// Two queues: threads with new events (from the live stream), then the
// catch-up of everything else, newest first. Each turn indexes one thread
// for at most SLICE_MS and then lets messages in, so a search waits at most
// that long. The catch-up sleeps as long as it worked after each slice, so
// it takes at most half a core and leaves the machine to what Mike's doing.
import { parentPort } from 'node:worker_threads';
import { ArchiveIndex, type Cut } from './archive-index.ts';
import { KnownValues } from './secret-values.ts';
import { redactSecrets } from './redaction.ts';
import type { ArchiveReply, ArchiveRequest } from './archive-search.ts';

const SLICE_MS = 50;
const RANGE_CATCH_UP_MS = 5000;

let index: ArchiveIndex | undefined;
let known: KnownValues | undefined;
const live = new Map<string, Cut[]>();
let backfill: { id: string; cuts: Cut[] }[] = [];
let wake: (() => void) | undefined;
let statusDue = false;

function post(m: ArchiveReply): void {
  parentPort!.postMessage(m);
}

function scrub(text: string): string {
  if (!known) throw new Error('no secret values yet');
  return redactSecrets(known.mask(text)).text;
}

function pending(): number {
  const ids = new Set(live.keys());
  for (const b of backfill) ids.add(b.id);
  return ids.size;
}

function status(): void {
  if (!index) return;
  post({ status: { pending: pending(), ...index.stats() } });
}

function answer(req: ArchiveRequest): unknown {
  switch (req.kind) {
    case 'init':
      index = new ArchiveIndex({ dbFile: req.dbFile, threadsDir: req.threadsDir, scrub });
      return undefined;
    case 'values':
      known ??= new KnownValues({ env: {}, folders: false });
      known.adopt(req.values);
      return undefined;
    case 'threads': {
      // Every thread that's this runner's now, newest first: anything else
      // leaves the index, and each one behind is caught up.
      const keep = new Set(req.threads.map((t) => t.id));
      for (const id of index!.ids()) if (!keep.has(id)) index!.drop(id);
      backfill = req.threads.filter((t) => index!.needs(t.id, t.cuts));
      statusDue = true;
      return undefined;
    }
    case 'update':
      for (const t of req.threads) live.set(t.id, t.cuts);
      statusDue = true;
      return undefined;
    case 'drop':
      live.delete(req.threadId);
      backfill = backfill.filter((b) => b.id !== req.threadId);
      index!.drop(req.threadId);
      statusDue = true;
      return undefined;
    case 'search':
      return { ...index!.search(req.options), pending: pending() };
    case 'range': {
      // Whatever's new in it first, so a hit just found can be opened; a
      // thread not reached yet gets a few seconds, and what's in by then.
      const end = Date.now() + RANGE_CATCH_UP_MS;
      let done = false;
      while (!done && Date.now() < end) done = index!.catchUp(req.threadId, req.cuts, SLICE_MS * 4).done;
      if (done) live.delete(req.threadId);
      return index!.range(req.threadId, req.fromSeq, req.toSeq, req.maxChars, req.charOffset);
    }
    case 'status':
      return { pending: pending(), ...index!.stats() };
  }
}

parentPort?.on('message', (req: ArchiveRequest) => {
  let reply: ArchiveReply;
  try {
    reply = { id: req.id, ok: true, value: answer(req) };
  } catch (e) {
    reply = { id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  post(reply);
  wake?.();
});

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const yieldNow = () => new Promise<void>((r) => setImmediate(r));

async function pump(): Promise<void> {
  for (;;) {
    if (statusDue) {
      statusDue = false;
      status();
    }
    if (!index || !known || (!live.size && !backfill.length)) {
      await new Promise<void>((r) => (wake = r));
      wake = undefined;
      continue;
    }
    const started = Date.now();
    if (live.size) {
      const [id, cuts] = live.entries().next().value!;
      live.delete(id);
      try {
        if (!index.catchUp(id, cuts, SLICE_MS).done) live.set(id, cuts);
      } catch (e) {
        post({ log: `indexing a thread failed: ${(e as Error).message}`, threadId: id });
      }
      if (!live.has(id)) {
        backfill = backfill.filter((b) => b.id !== id);
        statusDue = true;
      }
      await yieldNow();
      continue;
    }
    const next = backfill[0]!;
    let done = true;
    try {
      done = index.catchUp(next.id, next.cuts, SLICE_MS).done;
    } catch (e) {
      post({ log: `indexing a thread failed: ${(e as Error).message}`, threadId: next.id });
    }
    if (done && backfill[0] === next) {
      backfill.shift();
      statusDue = true;
    }
    // Low priority: as long asleep as it worked.
    await sleep(Math.max(5, Date.now() - started));
  }
}

void pump();
post({ ready: true });
