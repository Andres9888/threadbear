import fs from 'node:fs';
import path from 'node:path';
import { mock } from 'node:test';

// Fails appends to `file` part way through, as a full disk does, until
// `on` is false. restore() puts the real append back.
function partialDisk(file: string, code = 'ENOSPC'): { on: boolean; restore(): void } {
  const real = fs.appendFileSync;
  const disk = { on: true, restore: () => m.mock.restore() };
  const m = mock.method(fs, 'appendFileSync', (f: fs.PathOrFileDescriptor, data: string | Uint8Array, opts?: fs.WriteFileOptions) => {
    if (!disk.on || f !== file) return real(f, data, opts);
    real(f, Buffer.from(data as string).subarray(0, 10));
    throw Object.assign(new Error(`${code}: no space left on device, write`), { code });
  });
  return disk;
}


// A disk with no room left for files under `home`, until something is
// deleted from `spare`: appends and writes there get part way, then fail as
// a full disk's do. Stop it with restore().
export function fullDisk(file: string, code?: 'EACCES' | 'ENOSPC'): ReturnType<typeof partialDisk>;
export function fullDisk(home: string, spare: string): { room: number; restore(): void };
export function fullDisk(home: string, spare?: string) {
  if (!spare || spare === 'EACCES' || spare === 'ENOSPC') return partialDisk(home, spare);
  const real = { append: fs.appendFileSync, write: fs.writeSync, open: fs.openSync, unlink: fs.unlinkSync };
  const ours = new Set<number>();
  // Node's own append may go through the open and write below.
  let appending = false;
  const append = (f: string, data: Buffer, opts?: fs.WriteFileOptions) => {
    appending = true;
    try {
      real.append(f, data, opts);
    } finally {
      appending = false;
    }
  };
  const disk = {
    room: 0,
    restore: () => {
      fs.appendFileSync = real.append;
      fs.writeSync = real.write;
      fs.openSync = real.open;
      fs.unlinkSync = real.unlink;
    },
  };
  const full = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  const under = (f: unknown) => typeof f === 'string' && f.startsWith(home + path.sep);
  fs.appendFileSync = ((f: string, data: Buffer, opts?: fs.WriteFileOptions) => {
    if (!under(f)) return real.append(f, data, opts);
    if (data.length > disk.room) {
      append(f, data.subarray(0, 10));
      throw full();
    }
    disk.room -= data.length;
    append(f, data, opts);
  }) as typeof fs.appendFileSync;
  fs.openSync = ((f: string, ...rest: [fs.OpenMode, fs.Mode?]) => {
    const fd = real.open(f, ...rest);
    if (!appending && under(f) && rest[0] !== 'r') ours.add(fd);
    else ours.delete(fd);
    return fd;
  }) as typeof fs.openSync;
  fs.writeSync = ((fd: number, data: Buffer, at: number, len: number) => {
    if (ours.has(fd)) {
      if (len > disk.room) throw full();
      disk.room -= len;
    }
    return real.write(fd, data, at, len);
  }) as typeof fs.writeSync;
  fs.unlinkSync = ((f: string) => {
    const size = String(f).startsWith(spare + path.sep) ? fs.statSync(f).size : 0;
    real.unlink(f);
    disk.room += size;
  }) as typeof fs.unlinkSync;
  return disk;
}
