// A runner's schedule of index segments under a clock the test moves
// (archive-schedule*.test.ts): its real worker, the text backend's fake
// (archive-text-backend.ts) and Convex's own segment functions (segment-backend.ts).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { setEnvironmentData } from 'node:worker_threads';
import { tmpDir } from './tmp.ts';
import { FakeBackend } from './archive-text-backend.ts';
import { convexSegments } from './segment-backend.ts';
import { ArchiveIndex } from '../../src/archive-index.ts';
import { endWorker, startWorker } from '../../src/worker-end.ts';
import { ArchiveSearch, type IndexedThread } from '../../src/archive-search.ts';
import { dayStart, periodSpan, plan, type Period } from '../../src/archive-periods.ts';
import type { IndexStatus } from '../../src/archive-progress.ts';
import type { Last, PeriodState } from '../../src/archive-schedule.ts';
import type { Live, LiveSegment } from '../../src/archive-put.ts';
import { OLDER_SHARE, type Free } from '../../src/archive-limits.ts';
import { partsReader, SegmentReader } from '../../src/archive-segment.ts';
import type { Cant, Report } from '../../src/archive-report.ts';
import type { ArchiveTextBackend } from '../../src/archive-upload.ts';
import { KnownValues } from '../../src/secret-values.ts';
import { nullLogger } from '../../src/log.ts';
import { PATIENCE_MS } from './patience.ts';
import { ThreadStore, type ThreadRecord } from '../../src/store.ts';

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;
export const A = '11111111-aaaa-4000-8000-000000000001';
export const B = '22222222-bbbb-4000-8000-000000000002';
export const span = periodSpan;
export const spans = (ps: readonly Period[]) => ps.map(span);

// ---- what's due (pure)

export const NOW = Date.UTC(2026, 11, 22, 0, 16);
// plan(NOW)'s periods, all covered and clean, and Convex holding each.
export const MIB = 1024 * 1024;
export const put = (at: number, mib = 1): Last => ({ at, fails: 0, dseq: 0, needs: mib * MIB, put: at });
export const ANY: Free = { recent: Infinity, older: Infinity };
export type Q = { periods: PeriodState[]; live: Live; free: Free };
export function quiet(now = NOW): Q {
  const periods = plan(now).map((p): PeriodState => ({ ...p, covered: true, held: true, last: put(now - 7 * DAY) }));
  return { periods, live: { segments: periods.map((p, i) => ({ id: `s${i}`, t0: p.t0, t1: p.t1, bytes: MIB })), more: false }, free: ANY };
}
export const at = (q: { periods: PeriodState[] }, name: string) => q.periods.find((p) => span(p) === name)!;
export const TODAY = '2026-12-22..now';
export const BLOCK = '2026-12-15..2026-12-22';
export const NOV = '2026-11-01..2026-12-01';
export const OCT = '2026-10-01..2026-11-01';

// Its parts at 13:20: two of six hours, 12:00 to 13:00, and the open hour; all but `name` as they are.
export const AFTER = Date.UTC(2026, 11, 22, 13, 20);
export const SIX = '2026-12-22T06:00..2026-12-22T12:00';
export const OPEN = '2026-12-22T13:00..now';

// ---- what the index stores

export const user = (text: string) => ({ type: 'user.message', text, images: [] });
export const turnEnd = { type: 'turn.completed', turnId: 't' };
export class Thread {
  seq = 0;
  file: string;
  id: string;
  constructor(dir: string, id: string) {
    this.id = id;
    this.file = path.join(dir, id, 'events.ndjson');
    fs.mkdirSync(path.join(dir, id, 'blobs'), { recursive: true });
  }
  add(ts: number, ...evs: Record<string, unknown>[]): number {
    for (const e of evs) fs.appendFileSync(this.file, JSON.stringify({ seq: ++this.seq, ts: new Date(ts).toISOString(), threadId: this.id, ...e }) + '\n');
    return this.seq;
  }
}
export function openIndex() {
  const home = tmpDir();
  const threadsDir = path.join(home, 'threads');
  const clock = { now: NOW };
  const dbFile = path.join(home, 'archive-search', 'index.db');
  const known = new KnownValues({ env: {}, folders: false });
  const make = () => {
    const x = new ArchiveIndex({ dbFile, threadsDir, scrub: (t) => t, holdMs: 0, clock: () => clock.now });
    x.noteValues(known.values());
    return x;
  };
  return opened();
  function opened() {
    const index = make();
    const catchUp = (id: string, cuts: { from: number; to: number }[] = []) => {
      while (!index.catchUp(id, cuts, 1000).done);
    };
    const state = (name: string, live: Period[] = []) => index.periodStates(live).periods.find((p) => span(p) === name)!;
    // Closed, and opened again.
    const again = (between?: () => void) => (index.close(), between?.(), opened());
    return { index, dbFile, threadsDir, clock, catchUp, state, make, again };
  }
}

// ---- end to end

export const meta = (id: string): IndexedThread => ({ id, title: id.slice(0, 4), cwd: '/tmp/repo', lastActivityAt: new Date(0).toISOString() });
export async function until(f: () => Promise<boolean> | boolean, what: string): Promise<void> {
  const end = Date.now() + PATIENCE_MS;
  while (Date.now() < end) {
    if (await f()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail(what);
}

// `span`: a part of the day it was put in as that day's `..now`, as most of
// these tests are about other things than how today is laid out; `exact`: as put.
export type Put = { t0: number; span: string; exact: string; at: number; words: boolean; replaced: number; t1: number | null };
export const folded = (p: Period, now: number): string => (p.t0 >= dayStart(now) ? span({ t0: dayStart(now), t1: null }) : span(p));
// One after another the same, once.
export const once = (names: readonly string[]) => names.filter((x, i) => x !== names[i - 1]);
export type Extra = { share?: false; start?: number; tickMs?: number; maxSegment?: number; kept?: () => string[]; handingOver?: () => string | undefined; disk?: true; answers?: string };
// A kept thread's thread.json, as the runner that keeps it writes it.
export const record = (home: string, id: string, more: Partial<ThreadRecord> = {}) => fs.writeFileSync(path.join(home, 'threads', id, 'thread.json'), JSON.stringify({ ...meta(id), status: 'idle', permissionMode: 'ask', ...more }));
// The runner's side over a clock that runs on from `start`, moved by
// `advance`: how far ahead it is is in memory the worker shares (not in a file:
// Windows doesn't let one be replaced while the worker reads it).
export async function runner(extra: Extra = {}) {
  const home = tmpDir();
  const threadsDir = path.join(home, 'threads');
  const workerFile = path.join(tmpDir(), 'worker.mjs');
  const shared = new BigInt64Array(new SharedArrayBuffer(16));
  setEnvironmentData(workerFile, shared.buffer);
  let ahead = (extra.start ?? NOW) - Date.now();
  const write = () => void Atomics.store(shared, 0, BigInt(ahead));
  write();
  const now = () => Date.now() + ahead;
  const src = new URL('../../src/', import.meta.url).href;
  // While its second number is 1, the worker reads a long file a little at a time, longer than a slice for each.
  fs.writeFileSync(workerFile, `import fs from 'node:fs';\nimport { getEnvironmentData } from 'node:worker_threads';\nconst ahead = new BigInt64Array(getEnvironmentData(${JSON.stringify(workerFile)}));\nconst real = Date.now;\nDate.now = () => real() + Number(Atomics.load(ahead, 0));\nconst read = fs.readSync;\nfs.readSync = (fd, buf, at, len, pos) => {\n  if (len <= 65536 || Atomics.load(ahead, 1) !== 1n) return read(fd, buf, at, len, pos);\n  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120);\n  return read(fd, buf, at, 65536, pos);\n};\nawait import('${src}archive-worker.ts');\n`);
  const cs = await convexSegments();
  const be = new FakeBackend();
  const recs = new Map<string, IndexedThread>([[A, meta(A)], [B, meta(B)]]);
  const secret = new Set<string>();
  const stuck = new Set<string>();
  const threads: Record<string, Thread> = { [A]: new Thread(threadsDir, A), [B]: new Thread(threadsDir, B) };
  const puts: Put[] = [];
  const said: string[] = [];
  const told: string[] = [];
  // `reports`: each thing it says of its index to the other computers, when, and whether Convex takes it.
  const reports: { at: number; report: Report | null }[] = [];
  // Each time it said it can't.
  const cants: { at: number; cant: Cant }[] = [];
  // Convex's own row of it, amended as text goes (a put's taking out is counted there too).
  be.noted = cs.took;
  be.neverName = cs.unname;
  Object.defineProperty(be, 'taken', { get: cs.taken, set: () => undefined });
  const sw = { on: true, share: true, sync: true, segments: true, owner: true, tooOld: false, nums: true, reports: true };
  if (extra.share === false) sw.share = false;
  cs.hooks.put = (a) => (puts.push({ t0: a.span.t0, t1: a.span.t1, span: folded(a.span, now()), exact: span(a.span), at: now(), words: Boolean(a.segment), replaced: a.replaces.length }), undefined);
  const kinds: string[] = [];
  const known = { now: new KnownValues({ env: {}, folders: false, ...(extra.answers ? { answersDir: extra.answers } : {}) }) };
  // `disk`: B isn't this runner's, but the older one's, read from its files as main.ts does.
  const store = new ThreadStore(home);
  if (extra.disk) {
    recs.delete(B);
    record(home, B);
  }
  const load = (id: string) => (extra.disk && !recs.has(id) ? store.load(id) : undefined);
  const keptRec = (id: string): IndexedThread | undefined => {
    const rec = extra.kept?.().includes(id) ? load(id) : undefined;
    return rec && !rec.wasPrivate ? { ...meta(id), ...(rec.rewinds ? { rewinds: rec.rewinds } : {}) } : undefined;
  };
  const keptIds = () => (extra.disk ? extra.kept!().filter((id) => !recs.has(id)) : []);
  const make = () => {
    const s = new ArchiveSearch({
      home,
      log: { ...nullLogger, info: (m: string) => void (m.includes('put into Convex') && told.push(m)), warn: (m: string, x?: object) => void said.push(`${m} ${JSON.stringify(x ?? {})}`) },
      on: () => sw.on,
      share: () => sw.share,
      known: known.now,
      scrub: (t) => t.replaceAll('hunter2', '[masked]'),
      stuck: () => [...stuck],
      threads: () => [...recs.values(), ...keptIds().flatMap((id) => keptRec(id) ?? [])],
      thread: (id) => (secret.has(id) ? undefined : (recs.get(id) ?? keptRec(id))),
      ids: () => [...recs.keys(), ...keptIds()],
      isPrivate: (id) => (secret.has(id) ? true : !extra.disk || recs.has(id) ? false : ((r) => r && Boolean(r.wasPrivate))(load(id))),
      now,
      script: new URL(`file://${workerFile}`),
      limits: { tickMs: extra.tickMs ?? 3_600_000, putRetryMs: 0, ...(extra.maxSegment ? { buildMaxSegment: extra.maxSegment } : {}) },
      ...(extra.kept ? { kept: extra.kept } : {}),
      ...(extra.handingOver ? { handingOver: extra.handingOver } : {}),
      text: {
        backend: (): ArchiveTextBackend | 'tooOld' | undefined =>
          !sw.sync ? undefined : sw.tooOld ? 'tooOld' : { ...be.api, runnerId: 'laptop000001', usage: cs.usage, nums: async (ids) => (sw.nums ? ids.map((threadId) => ({ threadId, num: threadId === A ? 1 : 2 })) : Promise.reject(new Error('no answer'))), ...(sw.segments && sw.owner ? { segments: cs.api } : {}), ...(sw.segments ? { report: async (report, taken, after) => {
            if (!sw.reports) throw new Error('no answer');
            const r = await cs.word(report, taken, after);
            if (r && 'stale' in r) return r;
            if (report && 'cant' in report) cants.push({ at: now(), cant: report.cant });
            else reports.push({ at: now(), report });
            return r;
          } } : {}), ...(sw.owner ? {} : { segmentsOwnerOnly: true as const }) },
        sha256: (x) => crypto.createHash('sha256').update(x).digest('hex'),
      },
    });
    const inner = s as unknown as { index: { ready: boolean; call: <T>(ask: unknown, ms: number) => Promise<T> }; ensure: () => Promise<void> };
    return { s, inner };
  };
  const c = { ...make(), reports, cants, secret, stuck, known, cs, be, recs, puts, said, told, sw, kinds, now };
  const up = async () => {
    c.s.start();
    await until(() => c.inner.index.ready, 'the worker up');
    const call = c.inner.index.call.bind(c.inner.index);
    c.inner.index.call = (ask, ms) => (kinds.push((ask as { kind: string }).kind), call(ask, ms));
  };
  await up();
  const advance = (ms: number) => ((ahead += ms), write());
  // What's in Convex of the thread's text: all of it.
  const uploaded = async (id: string) => {
    await until(async () => {
      await c.s.range(id, { fromSeq: Math.max(1, threads[id]!.seq - 1) });
      await c.s.uploadNow();
      return (be.stored.get(id)?.throughSeq ?? -1) >= threads[id]!.seq;
    }, 'uploaded');
    // But one whose file can't be read (atRandom).
    await until(async () => ((x) => x.pending === x.failed)(await c.inner.index.call<{ pending: number; failed: number }>({ kind: 'status' }, 10_000)), 'nothing pending');
  };
  return Object.assign(c, {
    home,
    threads,
    advance,
    slowly: (on: boolean) => void Atomics.store(shared, 1, on ? 1n : 0n),
    uploaded,
    // Words said now (or at `ts`) and uploaded.
    say: async (id: string, words: string, ts = now()) => {
      threads[id]!.add(ts, user(words), turnEnd);
      await uploaded(id);
    },
    // The time going on for `ms`, the schedule asked every `step`: the puts made.
    pass: async (ms = 0, step = 5 * MIN) => {
      const from = puts.length;
      await c.s.scheduleNow();
      for (let t = 0; t < ms; t += step) {
        advance(step);
        await c.s.scheduleNow();
      }
      return puts.slice(from);
    },
    live: async () => once((await cs.live()).segments.map((s) => folded(s, now()))),
    exactly: async () => spans((await cs.live()).segments),
    // Another runner's side, not started, the last one closed.
    again: () => void Object.assign(c, make()),
    builds: () => kinds.filter((k) => k === 'buildStart').length,
    // `between`: what something else does to the index.
    restart: async (between?: (db: DatabaseSync) => void) => {
      await c.s.close();
      if (between) {
        const db = new DatabaseSync(path.join(home, 'archive-search', 'index.db'));
        between(db);
        db.close();
      }
      Object.assign(c, make());
      await up();
    },
    // The live segments that answer for a word, one name each: today twice is two files with it.
    find: async (word: string) => (await holders(word)).map((x) => folded(x, now())),
    holders,
    reader,
  });
  async function reader(id: string): Promise<SegmentReader> {
    const files = cs.b.rows('archiveSegmentFiles').filter((f) => f.segmentId === id).sort((p, q) => p.part - q.part);
    return SegmentReader.open(partsReader(async (part, start, end) => new Uint8Array(cs.blobs.get(files[part]!.storageId)!.subarray(start, end))));
  }
  async function holders(word: string) {
    const out: LiveSegment[] = [];
    for (const x of (await cs.live()).segments) if (await (await reader(x.id)).lookup(word)) out.push(x);
    return out;
  }
}
export type Runner = Awaited<ReturnType<typeof runner>>;
export async function using(extra: Extra, f: (c: Runner) => Promise<void>): Promise<void> {
  const c = await runner(extra);
  try {
    await f(c);
  } finally {
    await c.s.close();
  }
}
export const spanOf = (ps: Put[]) => once(ps.map((p) => p.span));

// The words of A's first event in an older period cut out of it (a rewind), and gone from Convex.
export async function cutFirst(c: Runner, to = 1): Promise<void> {
  c.recs.set(A, { ...c.recs.get(A)!, rewinds: [{ from: 1, to }] });
  await c.s.range(A, { fromSeq: to + 1 });
  await c.uploaded(A);
}

// The index in Convex, as much as leaves periods before this week `free` bytes (today and the week 31.5 MiB more).
export async function indexFree(c: Runner, free: number, files = 1): Promise<void> {
  const row = c.cs.b.rows('archiveUsage').find((u) => u.runnerId === 'other0000001');
  const mine = (await c.cs.live()).segments.reduce((n, s) => n + (s.bytes ?? 0), 0);
  const fields = { bytes: 0, files, indexBytes: Math.floor(OLDER_SHARE * 450 * MIB) - free - mine };
  if (row) await c.cs.b.ctx.db.patch(row._id, fields);
  else await c.cs.b.ctx.db.insert('archiveUsage', { runnerId: 'other0000001', ...fields });
}
export const reasons = (c: Runner, what: string) => c.said.filter((m) => m.includes(what)).length;
export const refusal = (kind: string) => ({ throw: Object.assign(new Error(kind), { data: { kind } }) });

// Room for a segment of 50 such messages (31 KB), not of 100 (56 KB).
export const SMALL = 43_000;
export const hundred = (k: string) => Array.from({ length: 100 }, (_, i) => `${k}word${i}`).join(' ');
export const fifty = (c: Runner, k: string, day: number) => {
  for (let i = 0; i < 50; i++) c.threads[A]!.add(Date.UTC(2026, 11, day, 1, i), user(hundred(k)));
};
// A thread's first message taken out (in inDays A's is `out`, on the 9th).
export const cutOut = async (c: Runner, id = A) => {
  c.recs.set(id, { ...c.recs.get(id)!, rewinds: [{ from: 1, to: 1 }] });
  await c.s.range(id, { fromSeq: 2 });
  await c.uploaded(id);
};

// ---- something taken out of today, held to the time a whole day in one segment took (S7's rules)

// A word said in `id` at `ts` and uploaded; the event it's in.
export async function word(c: Runner, id: string, w: string, ts = c.now()): Promise<number> {
  await c.say(id, w, ts);
  return c.threads[id]!.seq - 1;
}
export async function takeOut(c: Runner, id: string, seq: number): Promise<void> {
  cutTo(c, id, seq, seq);
  await c.s.range(id, { fromSeq: seq + 1 });
  await c.uploaded(id);
}
// Minutes till no live segment has it.
export async function gone(c: Runner, w: string, most = 130): Promise<number> {
  for (let m = 0; m <= most; m++) {
    await c.pass(0);
    if (!(await c.find(w)).length) return m;
    c.advance(MIN);
  }
  return Infinity;
}
// What's kept of each part put since `from` made as big as `mib` says (their real words are a few).
export function sized(c: Runner, mib: (p: Period) => number): void {
  const db = new DatabaseSync(path.join(c.home, 'archive-search', 'index.db'), { timeout: 10_000 });
  try {
    for (const r of db.prepare('SELECT t0, t1 FROM seg_tries WHERE t0 >= ? AND needs > 0 AND needs < 1000000 AND fails = 0').all(dayStart(c.now())) as { t0: number; t1: number | null }[]) db.prepare('UPDATE seg_tries SET needs = ? WHERE t0 = ?').run(Math.round(mib(r) * MIB), r.t0);
  } finally {
    db.close();
  }
}
export const clockAt = (h: number, m = 0) => Date.UTC(2026, 11, 22, h, m);

export const noAnswer = () => ({ throw: new Error('fetch failed') });

// Threads an older runner still finishes (S7b). `recs` is their records on
// disk: what that runner changes there is heard only where a test says so.
export const cutTo = (c: Runner, id: string, from: number, to: number) => c.recs.set(id, { ...c.recs.get(id)!, rewinds: [...(c.recs.get(id)!.rewinds ?? []), { from, to }] });
export const heard = (c: Runner, id: string) => c.s.notify({ method: 'thread.updated', params: { thread: { id } } });
// What the index was told of (every posted change is in before a call's answer).
export const flushed = (c: Runner) => (c.s as unknown as { flush: () => Promise<void> }).flush();

// The index worker on its own.
// `late`: one look at its clock in 25 comes 60 ms on, as on a busy Mac, so a read of a few lines often stops part way.
export function worker(late = false) {
  const src = new URL('../../src/archive-worker.ts', import.meta.url);
  const slow = path.join(tmpDir(), 'worker.mjs');
  if (late) fs.writeFileSync(slow, `const real = Date.now;\nlet n = 0;\nlet on = 0;\nDate.now = () => real() + (++n % 25 ? on : (on += 60));\nawait import('${src.href}');\n`);
  const w = startWorker(late ? pathToFileURL(slow) : src, { workerData: { role: 'index' }, execArgv: [] });
  const waits = new Map<number, (v: unknown) => void>();
  let id = 0;
  w.on('message', (m: { id?: number; value?: unknown }) => (m.id && waits.get(m.id)?.(m.value), waits.delete(m.id ?? 0)));
  const call = (ask: object) => new Promise<unknown>((res) => (waits.set(++id, res), w.postMessage({ ...ask, id })));
  return { call, close: () => endWorker(w) };
}

export const cutsNow = (c: Runner, id: string) => (c.recs.get(id)!.rewinds ?? []).map(({ from, to }) => ({ from, to }));
export const wholeNow = async (c: Runner, id: string) => (await c.inner.index.call<{ threads: { id: string; whole: boolean }[] }>({ kind: 'uploadState' }, 60_000)).threads.find((t) => t.id === id)!.whole;
export const sql = (c: Runner, run: string) => {
  const d = new DatabaseSync(path.join(c.home, 'archive-search', 'index.db'), { timeout: 10_000 });
  d.exec(run);
  d.close();
};

// A cut the index hasn't been sent, there as each build's snapshot is taken
// (of a message held back and not in the file yet, so it takes out no row).
export function cutAtEach(c: Runner, on: () => boolean = () => true) {
  const s = c.s as unknown as { sweepForBuild: () => Promise<void> };
  const sweep = s.sweepForBuild.bind(c.s);
  let seq = 1000;
  s.sweepForBuild = async () => {
    await sweep();
    if (on()) cutTo(c, A, ++seq, seq);
  };
}

// What the index has of the last try at the period starting at `t0` (-1: the last failure that was none's own).
export function tryOf(c: { home: string }, t0: number) {
  const db = new DatabaseSync(path.join(c.home, 'archive-search', 'index.db'), { readOnly: true });
  try {
    return db.prepare('SELECT at, fails, dseq, needs, put, early, lost FROM seg_tries WHERE t0 = ?').get(t0) as { at: number; fails: number; dseq: number; needs: number | null; put: number | null; early: number | null; lost: number | null } | undefined;
  } finally {
    db.close();
  }
}

// As a computer in that time zone has it.
export function inZone(zone: string, f: () => void): void {
  const was = process.env.TZ;
  process.env.TZ = zone;
  try {
    f();
  } finally {
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  }
}

// tb status's own words, the worker asked first (as each minute's tick does).
export async function status(c: Runner): Promise<IndexStatus> {
  await (c.s as unknown as { lookAtIndex: () => Promise<void> }).lookAtIndex();
  return said(c);
}
export function said(c: Runner): IndexStatus {
  const s = c.s.status()!.index;
  assert.ok(s && !('none' in s), JSON.stringify(s));
  return s;
}
