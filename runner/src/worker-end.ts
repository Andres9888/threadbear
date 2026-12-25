// How a worker thread that may be inside node:zlib is ended.
//
// worker.terminate() stops a worker's JavaScript wherever it is. Between a
// zlib stream's constructor and its init, that aborts the whole process
// (node_zlib.cc, "close before init"; node 26.12.1), and node's own
// synchronous calls (inflateRawSync) make a stream each time. A runner that
// ends its thread index's worker would die with every turn it runs. The
// process's own exit ends its workers the same way.
//
// So a worker started here is asked to go (`asked`, a flag they share, and
// a message to wake it) and leaves by itself between two pieces of its
// work. terminate() is only for one that doesn't within its time: most
// likely stuck in one long call.
import { Worker, workerData, type WorkerOptions } from 'node:worker_threads';

const ASKED = 0;
const GONE = 1;
/** How long a worker that was asked to go has, before it's stopped where it is. */
export const END_MS = 5000;
// And all of them together, as the process exits.
const EXIT_MS = 2000;

const living = new Map<Worker, { cells: Int32Array; gone: Promise<void> }>();
let watching = false;

/** A worker for endWorker() to end: its code imports this file, looks at asked() between two pieces of work, and leaves. */
export function startWorker(script: URL, o: WorkerOptions & { workerData?: Record<string, unknown> } = {}): Worker {
  const cells = new Int32Array(new SharedArrayBuffer(8));
  const worker = new Worker(script, { ...o, workerData: { ...o.workerData, end: cells } });
  const gone = new Promise<void>((resolve) =>
    worker.once('exit', () => {
      living.delete(worker);
      resolve();
    }),
  );
  living.set(worker, { cells, gone });
  if (!watching) process.on('exit', endAll);
  watching = true;
  return worker;
}

function ask(worker: Worker, cells: Int32Array): void {
  if (!Atomics.exchange(cells, ASKED, 1)) worker.postMessage({ end: true });
}

/** Asks a worker to go, and stops it where it is once `ms` are over. Resolves when it has gone. Asked again with less time, the sooner counts. */
export async function endWorker(worker: Worker, ms = END_MS): Promise<void> {
  const l = living.get(worker);
  if (!l) return;
  ask(worker, l.cells);
  // As terminate() does: the process waits for it.
  worker.ref();
  const timer = setTimeout(() => void worker.terminate().catch(() => undefined), ms);
  await l.gone;
  clearTimeout(timer);
}

// The process exits, whatever made it: no events come any more, so their flags are waited for.
function endAll(): void {
  const until = Date.now() + EXIT_MS;
  for (const [worker, { cells }] of living) ask(worker, cells);
  for (const { cells } of living.values()) Atomics.wait(cells, GONE, 0, Math.max(0, until - Date.now()));
}

// ---- in the worker

const mine = (workerData as { end?: Int32Array } | null | undefined)?.end;
if (mine) {
  process.once('exit', () => {
    Atomics.store(mine, GONE, 1);
    Atomics.notify(mine, GONE);
  });
}

/** In a worker: it's to go, once what it's on is done. */
export const asked = (): boolean => mine !== undefined && Atomics.load(mine, ASKED) === 1;
