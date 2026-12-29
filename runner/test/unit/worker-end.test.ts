// Workers that may be inside zlib are asked to go, never stopped where they
// are (worker-end.ts): node aborts the whole process for that. So each of
// these runs in a child, which has to come out of it alive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ArchiveSearch } from '../../src/archive-search.ts';
import { KnownValues } from '../../src/secret-values.ts';
import { nullLogger } from '../../src/log.ts';
import { tmpDir } from '../helpers/tmp.ts';
import { endWorker, startWorker } from '../../src/worker-end.ts';
import { digestArchive, lookAtCopy } from '../../src/updates/codex-integrity.ts';

const SRC = new URL('../../src/', import.meta.url);
const BUSY = `import zlib from 'node:zlib';
import { parentPort } from 'node:worker_threads';
import { asked } from '${new URL('worker-end.ts', SRC).href}';
const z = zlib.deflateRawSync('x'.repeat(300));
parentPort.postMessage('up');
const slice = () => {
  for (let i = 0; i < 200; i++) zlib.inflateRawSync(z);
  if (!asked()) setImmediate(slice);
};
slice();
`;

function write(name: string, code: string): string {
  const file = path.join(tmpDir(), name);
  fs.writeFileSync(file, code);
  return file;
}

async function run(code: string): Promise<{ code: number | null; signal: string | null; out: string; ms: number }> {
  const from = Date.now();
  const child = spawn(process.execPath, [write('main.mjs', `import { endWorker, startWorker } from '${new URL('worker-end.ts', SRC).href}';\n${code}`)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (out += d));
  const [exit, signal] = await new Promise<[number | null, string | null]>((r) => child.once('close', (c, s) => r([c, s])));
  return { code: exit, signal, out, ms: Date.now() - from };
}
const fine = (r: Awaited<ReturnType<typeof run>>) => assert.deepEqual([r.code, r.signal], [0, null], r.out.slice(0, 2000));

test('a worker busy with zlib is ended a few hundred times, at any moment, and the process lives', async () => {
  const worker = write('busy.mjs', BUSY);
  fine(
    await run(`import { once } from 'node:events';
const one = async () => {
  for (let i = 0; i < 75; i++) {
    const w = startWorker(new URL(${JSON.stringify(pathToFileURL(worker).href)}));
    await once(w, 'message');
    await new Promise((r) => setTimeout(r, Math.random() * 4));
    await endWorker(w);
  }
};
await Promise.all([one(), one(), one(), one()]);
`),
  );
});

test('a process that exits with workers busy in zlib exits as it meant to', async () => {
  const worker = write('busy.mjs', BUSY);
  const code = `import { once } from 'node:events';
const all = Array.from({ length: 6 }, () => startWorker(new URL(${JSON.stringify(pathToFileURL(worker).href)})));
await Promise.all(all.map((w) => once(w, 'message')));
setTimeout(() => process.exit(0), Math.random() * 5);
`;
  for (let i = 0; i < 6; i++) fine(await run(code));
});

test('a real thread index worker is stopped while it reads threads in, and the process lives', async () => {
  const home = tmpDir();
  for (let t = 0; t < 4; t++) {
    const id = `${t}1111111-aaaa-4000-8000-000000000001`;
    fs.mkdirSync(path.join(home, 'threads', id), { recursive: true });
    fs.writeFileSync(path.join(home, 'threads', id, 'events.ndjson'), Array.from({ length: 8000 }, (_, i) => `${JSON.stringify({ seq: i + 1, ts: new Date(1.78e12 + i * 1000).toISOString(), threadId: id, type: 'user.message', text: `some words ${i} of ${t}`, images: [] })}\n`).join(''));
  }
  fine(
    await run(`import { ArchiveSearch } from '${new URL('archive-search.ts', SRC).href}';
import { KnownValues } from '${new URL('secret-values.ts', SRC).href}';
import fs from 'node:fs';
const home = ${JSON.stringify(home)};
const log = { info() {}, warn() {}, error() {}, debug() {} };
const recs = fs.readdirSync(home + '/threads').map((id) => ({ id, title: id, cwd: '/tmp', project: 'p', lastActivityAt: '2026-10-07T00:00:00Z' }));
for (let i = 0; i < 25; i++) {
  const s = new ArchiveSearch({ home, log, on: () => true, known: new KnownValues({ env: {}, folders: false }), scrub: (t) => t, threads: () => recs, thread: (id) => recs.find((r) => r.id === id) });
  s.start();
  while (!s.index.ready) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 5 + Math.random() * 40));
  await (i % 2 ? s.close() : s.stopWriting());
  if (!(i % 2)) await s.close();
  if (fs.existsSync(home + '/archive-search/writer.lock')) throw new Error('still locked');
}
`),
  );
});

test('one that never looks, or is stuck in one call, is stopped once its time is over; asked again, the sooner counts', async () => {
  const worker = startWorker(pathToFileURL(write('deaf.mjs', "import { parentPort } from 'node:worker_threads'; parentPort.postMessage('up'); for (;;);")), { execArgv: [] });
  await new Promise((r) => worker.once('message', r));
  const from = Date.now();
  const long = endWorker(worker, 60_000);
  await endWorker(worker, 200);
  await long;
  assert.ok(Date.now() - from >= 190 && Date.now() - from < 20_000);
  // Gone already.
  await endWorker(worker);
});

// A worker of the index that says when it starts, and hangs when told to: in JavaScript, or in a call nothing can end.
const HANGS = `import { parentPort, workerData } from 'node:worker_threads';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { asked } from '${new URL('worker-end.ts', SRC).href}';
let dir;
parentPort.on('message', (m) => {
  if (asked()) process.exit(0);
  if (m.kind === 'init') {
    dir = path.dirname(m.dbFile);
    fs.appendFileSync(path.join(dir, workerData.role + '.starts'), 'x');
  }
  const go = dir && path.join(dir, 'go');
  if (m.kind === 'hang') while (!fs.existsSync(go)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  if (m.kind === 'dead') spawnSync(process.execPath, ['-e', 'const t = setInterval(() => require("fs").existsSync(process.argv[1]) && clearInterval(t), 5)', go]);
  if (m.id) parentPort.postMessage({ id: m.id, ok: true, value: m.kind === 'init' ? [] : undefined });
});
parentPort.postMessage({ ready: true });
`;
type Inside = { index: { ready: boolean; send: (ask: { kind: string }, ms: number) => Promise<unknown> }; locked: boolean };
async function hanging(f: (s: ArchiveSearch, inside: Inside, dir: string, starts: () => number) => Promise<void>): Promise<void> {
  const home = tmpDir();
  const dir = path.join(home, 'archive-search');
  const s = new ArchiveSearch({ home, log: nullLogger, on: () => true, known: new KnownValues({ env: {}, folders: false }), scrub: (t) => t, threads: () => [], thread: () => undefined, script: pathToFileURL(write('hangs.mjs', HANGS)), limits: { endMs: 200 } });
  const inside = s as unknown as Inside;
  try {
    s.start();
    await until(() => inside.index.ready, 'up');
    await f(s, inside, dir, () => fs.readFileSync(path.join(dir, 'index.starts'), 'utf8').length);
  } finally {
    fs.writeFileSync(path.join(dir, 'go'), '');
    await s.close();
  }
}
async function until(done: () => boolean, what: string): Promise<void> {
  for (const end = Date.now() + 30_000; !done(); ) {
    assert.ok(Date.now() < end, what);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('a writer that stopped answering keeps the lock till it has gone, and no other starts beside it', () =>
  hanging(async (_s, { index }, dir, starts) => {
    const lock = path.join(dir, 'writer.lock');
    await assert.rejects(index.send({ kind: 'hang' }, 50), /took too long/);
    let refused = 0;
    const { retryAt } = index as unknown as { retryAt: number };
    // Tried again a few times meanwhile.
    await until(() => (index as unknown as { retryAt: number }).retryAt > retryAt + 1000 * refused && ++refused > 1, 'tried');
    assert.deepEqual([starts(), fs.existsSync(lock)], [1, true]);
    fs.writeFileSync(path.join(dir, 'go'), '');
    await until(() => index.ready, 'started again');
    assert.deepEqual([starts(), fs.existsSync(lock)], [2, true]);
  }));

test('one given up on that would go on for a minute is ended sooner by a handover', () =>
  hanging(async (s, { index }, dir) => {
    await assert.rejects(index.send({ kind: 'hang' }, 50), /took too long/);
    await s.stopWriting();
    await until(() => !fs.existsSync(path.join(dir, 'writer.lock')), 'let go of');
  }));

test('one that never answers as it starts is ended soon, so another can start', async () => {
  const home = tmpDir();
  const lock = path.join(home, 'archive-search', 'writer.lock');
  const s = new ArchiveSearch({ home, log: nullLogger, on: () => true, known: new KnownValues({ env: {}, folders: false }), scrub: (t) => t, threads: () => [], thread: () => undefined, script: pathToFileURL(write('hangs.mjs', HANGS)), limits: { endMs: 200 } });
  const { index } = s as unknown as { index: Inside['index'] & { leaving: boolean; failures: number } };
  const send = index.send.bind(index);
  let hung = false;
  index.send = async (ask, ms) => {
    if (hung) return send(ask, ms);
    hung = true;
    send(ask, ms).catch(() => {}); // given up on with the hang, when the machine is too slow to answer it first
    return send({ kind: 'hang' }, 50);
  };
  try {
    s.start();
    await until(() => index.failures > 0, 'failed');
    await until(() => !index.leaving && !fs.existsSync(lock), 'ended');
  } finally {
    fs.writeFileSync(path.join(home, 'archive-search', 'go'), '');
    await s.close();
  }
});

for (const when of ['as it is handed over', 'before it'] as const)
  test(`a handover isn't held up by a writer in a call nothing ends, which keeps the lock till it has gone (stuck ${when})`, () =>
    hanging(async (s, { index }, dir) => {
      const lock = path.join(dir, 'writer.lock');
      const dead = assert.rejects(index.send({ kind: 'dead' }, when === 'before it' ? 50 : 60_000));
      if (when === 'before it') await dead;
      const from = Date.now();
      await s.stopWriting();
      await dead;
      assert.ok(Date.now() - from < 10_000);
      assert.ok(fs.existsSync(lock), 'its database is open');
      fs.writeFileSync(path.join(dir, 'go'), '');
      await until(() => !fs.existsSync(lock), 'let go of');
    }));

test('one with nothing to do goes at once', async () => {
  const home = tmpDir();
  const s = new ArchiveSearch({ home, log: nullLogger, on: () => true, known: new KnownValues({ env: {}, folders: false }), scrub: (t) => t, threads: () => [], thread: () => undefined, limits: { endMs: 30_000 } });
  const inside = s as unknown as Inside & { query: { ready: boolean } };
  s.start();
  await until(() => inside.index.ready && inside.query.ready, 'up');
  const from = Date.now();
  await s.close();
  assert.ok(Date.now() - from < 10_000);
  assert.ok(!fs.existsSync(path.join(home, 'archive-search', 'writer.lock')));
});

// A copy of Codex whose two archives match their pins, each of one long file.
function codexCopy(): { folder: string; pins: Record<string, string> } {
  const folder = tmpDir();
  fs.mkdirSync(path.join(folder, 'node_modules'));
  fs.mkdirSync(path.join(folder, 'archives'));
  // A tar of one long file (ustar: its name, its size and kind, its checksum).
  const header = Buffer.alloc(512);
  const body = crypto.randomBytes(12 * 1024 * 1024);
  header.write('package/a');
  header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124);
  header.write('0', 156);
  header.write('ustar\x0000', 257);
  header.write(' '.repeat(8), 148);
  header.write(`${header.reduce((n, b) => n + b, 0).toString(8).padStart(6, '0')}\0 `, 148);
  const gz = zlib.gzipSync(Buffer.concat([header, body, Buffer.alloc(1024)]), { level: 1 });
  const pins: Record<string, string> = {};
  for (const target of ['launcher', 'darwin-arm64']) {
    fs.writeFileSync(path.join(folder, 'archives', `${target}.tgz`), gz);
    pins[target] = crypto.createHash('sha256').update(gz).digest('hex');
  }
  return { folder, pins };
}

test('a look at a Codex copy asked to stop reads no more of an archive, nor the next', async () => {
  const { folder, pins } = codexCopy();
  const [first] = Object.entries(pins)[0]!;
  let looks = 0;
  await assert.rejects(digestArchive(path.join(folder, 'archives', `${first}.tgz`), 'sha256', () => ++looks >= 3), /stopped/);
  assert.equal(looks, 3);
  looks = 0;
  assert.deepEqual(await lookAtCopy(folder, pins, () => ++looks >= 3), { archives: [], files: [] });
  // Nor opens one, once asked.
  looks = 0;
  await lookAtCopy(folder, pins, () => ++looks > 0);
  assert.equal(looks, 1);
});

test('a look at a Codex copy is ended while it unpacks, and the process lives', async () => {
  const { folder, pins } = codexCopy();
  fine(
    await run(`import { startJob } from '${new URL('updates/codex-integrity.ts', SRC).href}';
import { once } from 'node:events';
const one = async () => {
  for (let i = 0; i < 25; i++) {
    const job = startJob(${JSON.stringify(folder)}, ${JSON.stringify(pins)});
    await once(job.worker, 'online');
    await new Promise((r) => setTimeout(r, 20 + Math.random() * 60));
    // Over already, on a fast one: nothing to stop.
    if (job.result) continue;
    const gone = once(job.worker, 'exit');
    job.end(new Error('stopped'));
    await job.done.catch(() => undefined);
    await gone;
  }
};
await Promise.all([one(), one(), one(), one()]);
`),
  );
});

test('one switched off and on again while it waits for the secret values takes the lock again before it starts, or leaves it to the runner that has it', async () => {
  const home = tmpDir();
  const lock = path.join(home, 'archive-search', 'writer.lock');
  const known = new KnownValues({ env: {}, folders: false });
  let read = () => {};
  let waiting = false;
  known.settled = () => new Promise((r) => ((waiting = true), (read = () => r(true))));
  let on = true;
  const s = new ArchiveSearch({ home, log: nullLogger, on: () => on, known, scrub: (t) => t, threads: () => [], thread: () => undefined, alive: () => true });
  const inside = s as unknown as Inside & { stopAll: (why: string) => Promise<void>; starting?: Promise<void> };
  const other = String(process.pid + 1);
  try {
    s.start();
    await until(() => waiting, 'waits');
    on = false;
    await inside.stopAll('switched off');
    assert.ok(!fs.existsSync(lock), 'let go of');
    fs.writeFileSync(lock, other);
    on = true;
    const starting = inside.starting;
    known.settled = async () => true;
    read();
    await starting;
    assert.equal(inside.index.ready, false);
    assert.equal(fs.readFileSync(lock, 'utf8'), other);
    // It goes, and this one takes it.
    fs.rmSync(lock);
    await until(() => inside.index.ready, 'started');
    assert.equal(fs.readFileSync(lock, 'utf8'), String(process.pid));
  } finally {
    await s.close();
  }
});

test('every worker is started by worker-end.ts, but the ones that never read anything compressed', () => {
  // One whose code is given as words, in a test, isn't this app's.
  const raw = (dir: string) => fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && /node:worker_threads/.test(fs.readFileSync(path.join(dir, f), 'utf8')) && /new Worker\((?!\s*['"`])/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
  assert.deepEqual(raw(fileURLToPath(SRC)).sort(), ['trust-off-thread.ts', 'worker-end.ts']);
  assert.deepEqual(raw(fileURLToPath(new URL('../', import.meta.url))), []);
});
