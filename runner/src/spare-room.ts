import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

// Room kept aside for when the disk fills up. A save that fails for want of
// space deletes one of these files and tries again, so what an agent says
// just then is on disk like everything else, rather than lost (seen on
// Andres Gutierrez's fork, 24 Dec 2026). Holding the words in memory until
// there's room was tried twice first: every stop, handover and update then
// had to know about them.
//
// Several files, each deleted whole: on a full APFS disk, making one file
// shorter fails with ENOSPC too, while deleting one works (28 Dec 2026).
const SPARE_FILES = 16;
const SPARE_BYTES = 4 * 1024 * 1024;
// Only kept while the disk has plenty more than this free.
const PLENTY = 1024 ** 3;
const TOP_UP_MS = 60_000;
// How long until it tries again when the disk had no room for one after all.
const REFUSED_MS = 10 * 60_000;
// What one save may use, so a delete that frees nothing (a snapshot still
// has the file, say) doesn't cost them all at once.
const PER_SAVE = 4;
const SETTLE_MS = [0, 10, 20];

const USING = 'Your disk is full. Threadbear is saving in a little space it keeps aside, which will run out, so free some up soon.';
const USED_UP = "Your disk is full or nearly full, and Threadbear has used up the space it keeps aside, so it may not be able to save what your agents say. Free some up now.";

const randomBytes = promisify(crypto.randomBytes);

const FULL = new Set(['ENOSPC', 'EDQUOT']);
// Node has no name for a quota's error on a Mac or Linux, only its number.
const QUOTA_ERRNO = process.platform === 'linux' ? -122 : process.platform === 'darwin' ? -69 : undefined;
const isFull = (e: unknown): boolean => {
  const { code, errno } = (e ?? {}) as NodeJS.ErrnoException;
  return FULL.has(code ?? '') || (errno !== undefined && errno === QUOTA_ERRNO);
};

export interface SpareRoomOptions {
  dir: string;
  // Called once each time the disk fills up, after a save it made room for
  // (or at start(), when that was before it).
  onUsed: () => void;
  // Whether this runner tops it up: not one that's handing over, as the new
  // one does.
  keeps?: () => boolean;
  files?: number;
  bytes?: number;
  freeBytes?: () => Promise<number>;
}

export class SpareRoom {
  private readonly files: number;
  private readonly bytes: number;
  private inUse = false;
  private given = 0;
  private stopped = false;
  // When the disk last filled up while setting files aside: a quota, say,
  // which the free space doesn't show.
  private refusedAt = -Infinity;
  private filling: Promise<void> | undefined;
  private timer: NodeJS.Timeout | undefined;
  private readonly opts: SpareRoomOptions;

  constructor(opts: SpareRoomOptions) {
    this.opts = opts;
    this.files = opts.files ?? SPARE_FILES;
    this.bytes = opts.bytes ?? SPARE_BYTES;
  }

  // What to tell him from when the disk fills up until it's all set aside again.
  get warning(): string | undefined {
    if (!this.inUse) return undefined;
    for (let i = 0; i < this.files; i++) if (fs.existsSync(this.file(i))) return USING;
    return USED_UP;
  }

  start(): void {
    if (this.inUse) this.opts.onUsed();
    void this.topUp();
    this.timer = setInterval(() => void this.topUp(), TOP_UP_MS);
    this.timer.unref();
  }

  // Sets no more aside. What's there can still be used.
  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
  }

  private file(i: number): string {
    return path.join(this.opts.dir, `spare-${i}`);
  }

  // Whether giving a file up could help a write of this size in this folder.
  helps(dir: string, bytes: number): boolean {
    if (bytes > this.bytes) return false;
    try {
      // A folder still to be made is on the disk of the one it goes in.
      let at = path.resolve(dir);
      while (!fs.existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
      return fs.statSync(at).dev === fs.statSync(this.opts.dir).dev;
    } catch {
      return false;
    }
  }

  // Deletes one file. False when there are none left.
  giveUpOne(): boolean {
    for (let i = this.files - 1; i >= 0; i--) {
      try {
        fs.unlinkSync(this.file(i));
      } catch {
        continue; // used already, or by the runner this one is taking over from
      }
      this.given++;
      return true;
    }
    return false;
  }

  // A save went through in the room given up.
  saved(): void {
    if (this.inUse) return;
    this.inUse = true;
    // Not in the middle of a save. Before start() there's nobody to tell.
    if (this.timer) setImmediate(() => this.opts.onUsed());
  }

  topUp(): Promise<void> {
    return (this.filling ??= this.fill().catch(() => {}).finally(() => { this.filling = undefined; }));
  }

  private async fill(): Promise<void> {
    const given = this.given;
    // Asked before each file: a handover or a full disk can come at any time.
    const carryOn = () => !this.stopped && performance.now() - this.refusedAt > REFUSED_MS && this.given === given && (this.opts.keeps?.() ?? true);
    const free = this.opts.freeBytes ?? (async () => {
      const s = await fsp.statfs(this.opts.dir);
      return s.bavail * s.bsize;
    });
    if (!carryOn()) return;
    await fsp.mkdir(this.opts.dir, { recursive: true });
    const added: string[] = [];
    for (let i = 0; i < this.files; i++) {
      const file = this.file(i);
      if ((await fsp.stat(file).catch(() => undefined))?.size === this.bytes) continue;
      if ((await free()) < PLENTY + this.bytes) return;
      // Random, as a filesystem that compresses would give zeros no room.
      const data = await randomBytes(this.bytes);
      if (!carryOn()) return;
      // Beside it first, so a save never deletes one still being written,
      // which gives nothing back. Named as removeTempFiles looks for.
      const tmp = path.join(this.opts.dir, `.spare-${i}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
      try {
        await fsp.writeFile(tmp, data, { mode: 0o600 });
        if (!carryOn()) return;
        fs.renameSync(tmp, file);
        added.push(file);
      } catch (e) {
        if (isFull(e)) {
          this.refusedAt = performance.now();
          for (const f of added) await fsp.rm(f, { force: true });
        }
        throw e;
      } finally {
        await fsp.rm(tmp, { force: true });
      }
    }
    // All there again, so the next time is news.
    if (carryOn()) this.inUse = false;
  }
}

let room: SpareRoom | undefined;

export function useSpareRoom(r: SpareRoom | undefined): void {
  room = r;
}

// Runs a write of `bytes` in `dir`. When the disk is full, spare files go and
// it runs again, so it must be safe to run again after failing part way.
export function withSpareRoom<T>(dir: string, bytes: number, write: () => T): T {
  let failed: unknown;
  try {
    return write();
  } catch (e) {
    if (!room || !isFull(e) || !room.helps(dir, bytes)) throw e;
    failed = e;
  }
  for (let used = 0; used < PER_SAVE && room.giveUpOne(); used++) {
    for (const ms of SETTLE_MS) {
      if (ms) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
      try {
        const out = write();
        room.saved();
        return out;
      } catch (e) {
        if (!isFull(e)) throw e;
        failed = e;
      }
    }
  }
  throw failed;
}
