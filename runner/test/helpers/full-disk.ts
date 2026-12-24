import fs from 'node:fs';
import { mock } from 'node:test';

// Fails appends to `file` part way through, as a full disk does, until
// `on` is false. restore() puts the real append back.
export function fullDisk(file: string, code = 'ENOSPC'): { on: boolean; restore(): void } {
  const real = fs.appendFileSync;
  const disk = { on: true, restore: () => m.mock.restore() };
  const m = mock.method(fs, 'appendFileSync', (f: fs.PathOrFileDescriptor, data: string | Uint8Array, opts?: fs.WriteFileOptions) => {
    if (!disk.on || f !== file) return real(f, data, opts);
    real(f, Buffer.from(data as string).subarray(0, 10));
    throw Object.assign(new Error(`${code}: no space left on device, write`), { code });
  });
  return disk;
}
