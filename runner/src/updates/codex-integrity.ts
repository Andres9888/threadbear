import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from 'node:worker_threads';

// Where an install keeps the official archives it was extracted from, one
// per pin target (`launcher`, `darwin-arm64`, ...).
export const ARCHIVES = 'archives';
// Which node_modules folder each target's archive extracts into.
export function codexPackageDir(target: string): string {
  return path.join('@openai', target === 'launcher' ? 'codex' : `codex-${target}`);
}

function inventory(folder: string, prefix = ''): string[] {
  const result: string[] = [];
  for (const entry of fs.readdirSync(path.join(folder, prefix), { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) throw new Error('A managed Codex package contains a symlink');
    if (entry.isDirectory()) result.push(...inventory(folder, relative));
    else if (entry.isFile()) result.push(relative);
    else throw new Error('A managed Codex package contains a special file');
  }
  return result.sort();
}

async function digestFileAsync(file: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1024 * 1024 })) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

function digest(file: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    let length: number;
    while ((length = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, length));
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}

// An archive's regular files by path below its first component (what
// `tar --strip-components=1` extracts), with their SHA-256, worked out from
// the tar bytes a piece at a time. Anything but files and folders (links,
// devices) or a path that climbs out rejects the archive, as extracting it
// would. Only a header and the entry being hashed are held, never the
// archive: Codex's darwin-arm64 one is 160 MB gzipped and 400 MB of tar, and
// holding all of it (with gunzipSync's chunks besides) took the runner past
// 1 GB at every start (ADEMark tb-A-4, 1 Dec 2026).
export class TarDigests {
  private files = new Map<string, string>();
  private header = Buffer.alloc(512);
  private headerHave = 0;
  // The entry being read: its body still to come, the padding after it,
  // and what's done with the body (hashed, or kept when it's a pax or GNU
  // long-name record, which are small).
  private bodyLeft = 0;
  private padLeft = 0;
  private hash?: crypto.Hash;
  private name = '';
  private meta?: { type: string; parts: Buffer[] };
  private longPath?: string;
  private paxSize?: number;
  private done = false;
  private total = 0;

  push(chunk: Buffer): void {
    this.total += chunk.length;
    if (this.total > MAX_TAR_BYTES) throw new Error('A Codex archive is too big');
    let off = 0;
    while (off < chunk.length && !this.done) {
      if (this.bodyLeft > 0) {
        const n = Math.min(this.bodyLeft, chunk.length - off);
        const piece = chunk.subarray(off, off + n);
        if (this.hash) this.hash.update(piece);
        else if (this.meta) this.meta.parts.push(Buffer.from(piece));
        this.bodyLeft -= n;
        off += n;
        if (this.bodyLeft === 0) this.entryDone();
      } else if (this.padLeft > 0) {
        const n = Math.min(this.padLeft, chunk.length - off);
        this.padLeft -= n;
        off += n;
      } else {
        const n = Math.min(512 - this.headerHave, chunk.length - off);
        chunk.copy(this.header, this.headerHave, off, off + n);
        this.headerHave += n;
        off += n;
        if (this.headerHave === 512) {
          this.headerHave = 0;
          this.startEntry(this.header);
        }
      }
    }
  }

  // The digests, once the whole archive has gone through push. Bytes after
  // the last whole header (none, in a real one) are left, as tar leaves them.
  end(): Map<string, string> {
    if (!this.done && (this.bodyLeft > 0 || this.hash || this.meta)) throw new Error('Truncated tar archive');
    return this.files;
  }

  private startEntry(h: Buffer): void {
    if (h.every((b) => b === 0)) {
      this.done = true;
      return;
    }
    const field = (a: number, b: number) => { const t = h.subarray(a, b).toString('utf8'); const z = t.indexOf('\0'); return z < 0 ? t : t.slice(0, z); };
    const sizeText = field(124, 136).trim();
    if (!/^[0-7]*$/.test(sizeText)) throw new Error('Unsupported tar entry size');
    const size = sizeText ? parseInt(sizeText, 8) : 0;
    const type = h[156] === 0 ? '0' : String.fromCharCode(h[156]!);
    let name = field(0, 100);
    // POSIX ustar ("ustar\0") keeps a name prefix at 345; GNU's "ustar  "
    // header keeps times there instead.
    const prefix = h.subarray(257, 263).toString('latin1') === 'ustar\0' ? field(345, 500) : '';
    if (prefix) name = `${prefix}/${name}`;
    const length = this.paxSize ?? size;
    this.paxSize = undefined;
    this.bodyLeft = length;
    this.padLeft = Math.ceil(length / 512) * 512 - length;
    if (type === 'x' || type === 'L') {
      if (length > MAX_META_BYTES) throw new Error('A Codex archive has an oversized header record');
      this.meta = { type, parts: [] };
    } else if (type !== 'g') {
      const full = this.longPath ?? name;
      this.longPath = undefined;
      if (type !== '5') {
        if (type !== '0' && type !== '7') throw new Error(`A Codex archive contains a ${type} entry`);
        const parts = full.split('/').filter((p) => p && p !== '.');
        if (parts.length < 2 || parts.some((p) => p === '..' || p.includes('\\'))) throw new Error('A Codex archive entry escapes its package');
        this.name = parts.slice(1).join('/');
        this.hash = crypto.createHash('sha256');
      }
    }
    if (length === 0) this.entryDone();
  }

  private entryDone(): void {
    if (this.hash) {
      this.files.set(this.name, this.hash.digest('hex'));
      this.hash = undefined;
    } else if (this.meta) {
      const body = Buffer.concat(this.meta.parts);
      if (this.meta.type === 'x') {
        for (const m of body.toString('utf8').matchAll(/^\d+ (path|size)=(.*)$/gm)) {
          if (m[1] === 'path') this.longPath = m[2];
          else if (/^\d+$/.test(m[2]!)) this.paxSize = Number(m[2]);
          else throw new Error('Unsupported tar entry size');
        }
      } else {
        const z = body.indexOf(0);
        this.longPath = (z < 0 ? body : body.subarray(0, z)).toString('utf8');
      }
      this.meta = undefined;
    }
  }
}

// The most tar an archive may unpack to, as gunzipSync's limit was; and the
// most a pax or long-name record may hold.
const MAX_TAR_BYTES = 1024 * 1024 * 1024;
const MAX_META_BYTES = 1024 * 1024;

// A gzipped tarball held whole: for the small ones tests make. A real
// archive goes through digestArchive, which streams it.
export function archiveFileDigests(gz: Buffer): Map<string, string> {
  const tar = new TarDigests();
  tar.push(zlib.gunzipSync(gz, { maxOutputLength: MAX_TAR_BYTES }));
  return tar.end();
}

export type ArchiveDigests = { hash: string; files: Map<string, string> };

// An archive file's own SHA-256 and its files', read a megabyte at a time.
export async function digestArchive(file: string): Promise<ArchiveDigests> {
  const hash = crypto.createHash('sha256');
  const tar = new TarDigests();
  await pipeline(
    fs.createReadStream(file, { highWaterMark: 1024 * 1024 }),
    new Transform({ transform(chunk: Buffer, _enc, cb) { hash.update(chunk); cb(null, chunk); } }),
    zlib.createGunzip({ chunkSize: 256 * 1024 }),
    new Writable({ write(chunk: Buffer, _enc, cb) { try { tar.push(chunk); cb(); } catch (e) { cb(e as Error); } } }),
  );
  return { hash: hash.digest('hex'), files: tar.end() };
}

// The same, answered synchronously for check(): the reading happens on a
// worker thread (codex-archive-worker.ts) while this one waits for it, so a
// check that comes before prepare() has finished still never holds an
// archive in memory. A look that hasn't finished in ARCHIVE_TIMEOUT_MS
// counts as a failed check.
const ARCHIVE_TIMEOUT_MS = 120_000;
type Job = { flag: Int32Array; port: MessagePort; worker: Worker; done: Promise<ArchiveDigests>; result?: ArchiveDigests | Error };
function startJob(file: string): Job {
  const flag = new Int32Array(new SharedArrayBuffer(4));
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(new URL('./codex-archive-worker.ts', import.meta.url), { workerData: { file, flag, port: port2 }, transferList: [port2], execArgv: [] });
  worker.unref();
  const job: Job = { flag, port: port1, worker, done: undefined as unknown as Promise<ArchiveDigests> };
  job.done = new Promise<ArchiveDigests>((resolve, reject) => {
    const settle = (m: WorkerReply) => {
      if (job.result === undefined) job.result = fromReply(m);
      void worker.terminate();
      port1.close();
      if (job.result instanceof Error) reject(job.result);
      else resolve(job.result);
    };
    port1.once('message', settle);
    worker.once('error', (e: Error) => settle({ ok: false, error: e.message }));
    // Its answer may still be on the port when it's gone.
    worker.once('exit', () => {
      if (job.result !== undefined) return settle({ ok: false, error: '' });
      settle((receiveMessageOnPort(port1)?.message as WorkerReply | undefined) ?? { ok: false, error: 'the archive check stopped' });
    });
  });
  // Nobody may be waiting on it (a sync check took the answer).
  job.done.catch(() => {});
  return job;
}
export type WorkerReply = { ok: true; hash: string; files: [string, string][] } | { ok: false; error: string };
function fromReply(m: WorkerReply): ArchiveDigests | Error {
  return m.ok ? { hash: m.hash, files: new Map(m.files) } : new Error(m.error);
}
function waitForJob(job: Job): ArchiveDigests {
  if (job.result === undefined) {
    if (Atomics.wait(job.flag, 0, 0, ARCHIVE_TIMEOUT_MS) === 'timed-out') {
      job.result = new Error('Reading a Codex archive took too long');
      void job.worker.terminate();
    } else {
      const m = receiveMessageOnPort(job.port);
      if (job.result === undefined) job.result = m ? fromReply(m.message as WorkerReply) : new Error('the archive check said nothing');
    }
  }
  if (job.result instanceof Error) throw job.result;
  return job.result;
}

// A cached install is trusted only when every file under node_modules is
// exactly what the archives it keeps say, and each archive matches the
// release digest pinned in this runner's own code. Nothing here is a secret
// a same-user process could read and use to vouch for altered bytes (r5).
// Hashes are re-taken only when a file's inode/size/mtime/ctime changes.
export class CodexIntegrity {
  private measured = new Map<string, { identity: string; hash: string }>();
  private archives = new Map<string, { identity: string; hash: string; files: Map<string, string> }>();

  private identity(stat: fs.BigIntStats): string {
    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
  }

  // Archives being read on a worker, by path and identity: prepare's and a
  // check's wait share one read.
  private jobs = new Map<string, Job>();

  private archiveStat(file: string): string {
    const stat = fs.lstatSync(file, { bigint: true });
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n || stat.size > 256n * 1024n * 1024n) throw new Error('Bad archive');
    return this.identity(stat);
  }

  // A read's answer kept only when the file is still the one it was when the
  // read started.
  private keep(file: string, identity: string, d: ArchiveDigests): ArchiveDigests {
    if (this.archiveStat(file) !== identity) throw new Error('A Codex archive changed while it was read');
    const known = { identity, ...d };
    this.archives.set(file, known);
    return known;
  }

  private job(file: string, identity: string): Job {
    const key = `${file}\0${identity}`;
    let job = this.jobs.get(key);
    if (!job) {
      const made = startJob(file);
      this.jobs.set(key, made);
      made.done.finally(() => { if (this.jobs.get(key) === made) this.jobs.delete(key); }).catch(() => {});
      job = made;
    }
    return job;
  }

  private archive(file: string): ArchiveDigests {
    const identity = this.archiveStat(file);
    const known = this.archives.get(file);
    if (known?.identity === identity) return known;
    return this.keep(file, identity, waitForJob(this.job(file, identity)));
  }

  // Reads the archives `check` will need without holding this thread up, so
  // the first check after a start (the first Codex process) doesn't wait
  // seconds for them. Never fails: a check that finds no answer reads again.
  async prepare(folder: string, pins: Record<string, string> | undefined): Promise<void> {
    for (const target of Object.keys(pins ?? {})) {
      const file = path.join(folder, ARCHIVES, `${target}.tgz`);
      try {
        const identity = this.archiveStat(file);
        if (this.archives.get(file)?.identity === identity) continue;
        this.keep(file, identity, await this.job(file, identity).done);
      } catch {
        // check() says what's wrong, if anything is.
      }
    }
    // And the installed files' hashes (Codex's own binary is 300 MB), a
    // megabyte at a time between other work.
    const root = path.join(folder, 'node_modules');
    let names: string[];
    try {
      names = inventory(root);
    } catch {
      return;
    }
    for (const rel of names) {
      const name = path.join(root, rel);
      try {
        const identity = this.identity(fs.lstatSync(name, { bigint: true }));
        if (this.measured.get(name)?.identity === identity) continue;
        const hash = await digestFileAsync(name);
        if (this.identity(fs.lstatSync(name, { bigint: true })) === identity) this.measured.set(name, { identity, hash });
      } catch {
        // As above.
      }
    }
  }

  // pins: the target -> archive digest map for this version and platform.
  check(folder: string, pins: Record<string, string> | undefined): boolean {
    try {
      if (!pins || !Object.keys(pins).length) return false;
      if (!fs.lstatSync(folder).isDirectory() || fs.lstatSync(folder).isSymbolicLink()) return false;
      const root = path.join(folder, 'node_modules');
      if (!fs.lstatSync(root).isDirectory() || fs.lstatSync(root).isSymbolicLink()) return false;
      const expected = new Map<string, string>();
      for (const [target, pin] of Object.entries(pins)) {
        const a = this.archive(path.join(folder, ARCHIVES, `${target}.tgz`));
        if (a.hash !== pin) return false;
        const dir = codexPackageDir(target).split(path.sep).join('/');
        for (const [rel, hash] of a.files) expected.set(`${dir}/${rel}`, hash);
      }
      const names = inventory(root);
      if (JSON.stringify(names) !== JSON.stringify([...expected.keys()].sort())) return false;
      for (const rel of names) {
        const name = path.join(root, rel);
        const stat = fs.lstatSync(name, { bigint: true });
        // One link only: a hard link made elsewhere (say /tmp) by a process
        // that could write here once would stay writable through that name.
        if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n) return false;
        const identity = this.identity(stat);
        let known = this.measured.get(name);
        if (known?.identity !== identity) {
          known = { identity, hash: digest(name) };
          this.measured.set(name, known);
        }
        if (known.hash !== expected.get(rel)) return false;
      }
      return true;
    } catch { return false; }
  }
}

// Tests only (CodexCopies' injected installer): a plain record of what was
// installed, so tests of updating and switching versions can tell an intact
// copy from a changed one. It vouches for nothing a same-user process
// couldn't rewrite, which is why production installs never use it.
const TEST_STAMP = 'test-install.json';
// npm's own installs (the tests') have .bin links, so links count here by target.
function testEntries(root: string, prefix = ''): [string, string][] {
  const out: [string, string][] = [];
  for (const entry of fs.readdirSync(path.join(root, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(root, rel);
    if (entry.isSymbolicLink()) out.push([rel, `link:${fs.readlinkSync(full)}`]);
    else if (entry.isDirectory()) out.push(...testEntries(root, rel));
    else out.push([rel, digest(full)]);
  }
  return out.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}
export function recordTestInstall(folder: string): void {
  fs.writeFileSync(path.join(folder, TEST_STAMP), JSON.stringify(testEntries(path.join(folder, 'node_modules'))));
}
export function testInstallIntact(folder: string): boolean {
  try {
    const recorded = fs.readFileSync(path.join(folder, TEST_STAMP), 'utf8');
    return recorded === JSON.stringify(testEntries(path.join(folder, 'node_modules')));
  } catch { return false; }
}
