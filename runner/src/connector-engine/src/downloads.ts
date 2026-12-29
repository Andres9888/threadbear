// Email attachments an agent asked for (gmail get_attachment), kept just long
// enough to fetch with curl, so a PDF doesn't pass through the model as base64.
// The built-in Gmail server writes them; the gateway hands each out once at
// GET /downloads/<id>. The id is the only key: it's 256 random bits, works
// once, and lasts ten minutes, as an agent has no Connectors token of its own
// to send. It's shaped like Threadbear's own tokens, so every scrubber takes it
// out of what threads' text is copied to (runner/src/redaction.ts), and no
// error here carries it, as errors are logged.
//
// One file each, state/downloads/<id>.bin, whose modified time is when it was
// saved. Two processes share the folder, so a step is one rename or one delete:
// <id>.part until it's whole, <id>.taken from when someone claims it until it's
// sent, so a slow reader's file still counts towards what's kept.

import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, createReadStream, fstatSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync, type ReadStream } from "node:fs";
import { join } from "node:path";

export const DOWNLOAD_TTL_MS = 10 * 60_000;
// All of them together, so a loop can't fill the disk, and how many, as every
// save reads the folder.
const MAX_DOWNLOADS_TOTAL_BYTES = 200 * 1024 * 1024;
const MAX_DOWNLOADS = 100;
// How long sending one may take. Past its time by this much, nobody can still
// be reading it.
export const SEND_MS = 2 * 60_000;

const ID = /^tb_[0-9a-f]{64}$/;
const FILE = /^tb_[0-9a-f]{64}\.(?:part|bin|taken)$/;

/** Deletes a file if it can. One that won't go is tried again by the next sweep. */
function remove(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // Its error would name it.
  }
}

/** Deletes what's past its time. Returns what's still kept. */
export function sweepDownloads(dir: string, now: number): { bytes: number; count: number } {
  const kept = { bytes: 0, count: 0 };
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => FILE.test(name));
  } catch {
    return kept;
  }
  for (const name of names) {
    try {
      const stat = statSync(join(dir, name));
      if (stat.mtimeMs + DOWNLOAD_TTL_MS + SEND_MS > now) {
        kept.bytes += stat.size;
        kept.count += 1;
      } else remove(join(dir, name));
    } catch {
      // Claimed or deleted since the folder was read.
    }
  }
  return kept;
}

export function saveDownload(dir: string, bytes: Buffer, now: number): { id: string; expiresAt: number } {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const kept = sweepDownloads(dir, now);
  if (kept.count >= MAX_DOWNLOADS || kept.bytes + bytes.length > MAX_DOWNLOADS_TOTAL_BYTES) {
    throw new Error("Too many attachments are waiting to be downloaded. Try again in ten minutes.");
  }
  const id = `tb_${randomBytes(32).toString("hex")}`;
  const file = join(dir, `${id}.bin`);
  const part = join(dir, `${id}.part`);
  try {
    writeFileSync(part, bytes, { mode: 0o600 });
    utimesSync(part, now / 1000, now / 1000);
    renameSync(part, file);
  } catch (error) {
    remove(part);
    throw new Error(`Couldn't save the attachment (${(error as NodeJS.ErrnoException).code ?? "unknown"}).`);
  }
  // One nobody fetches goes when its time is up, not at the gateway's daily tidy.
  setTimeout(() => remove(file), DOWNLOAD_TTL_MS + SEND_MS).unref();
  return { id, expiresAt: now + DOWNLOAD_TTL_MS };
}

/** The file, once, to read as it's sent. Undefined for anything but a live download's id. */
export function takeDownload(dir: string, id: string, now: number): { size: number; stream: ReadStream } | undefined {
  if (!ID.test(id)) return undefined;
  const taken = join(dir, `${id}.taken`);
  let fd: number | undefined;
  try {
    // Of two requests at once, only one can rename it.
    renameSync(join(dir, `${id}.bin`), taken);
    fd = openSync(taken, "r");
    const stat = fstatSync(fd);
    if (stat.mtimeMs + DOWNLOAD_TTL_MS <= now) {
      closeSync(fd);
      remove(taken);
      return undefined;
    }
    const stream = createReadStream("", { fd });
    // One that stalls is cut off, or enough of them would fill the folder for good.
    const slow = setTimeout(() => stream.destroy(), SEND_MS);
    slow.unref();
    stream.once("close", () => {
      clearTimeout(slow);
      remove(taken);
    });
    return { size: stat.size, stream };
  } catch {
    if (fd !== undefined) {
      closeSync(fd);
      remove(taken);
    }
    return undefined;
  }
}
