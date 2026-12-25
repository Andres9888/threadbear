// The clipboard as another app sees it. The app answers its own read of a copy
// from memory on Linux, so for months a copied picture passed there and could
// be pasted nowhere else (24 Dec).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { okValue } from './driver.ts';
import type { ThreadbearWorld } from './world.ts';

const run = promisify(execFile);

/** What xclip gets, or nothing if the copy isn't offered as that. */
async function xclip(world: ThreadbearWorld, type: string): Promise<Buffer> {
  try {
    const { stdout } = await run('xclip', ['-selection', 'clipboard', '-target', type, '-out'], {
      env: { ...process.env, DISPLAY: world.app.screen() }, encoding: 'buffer', maxBuffer: 64 << 20, timeout: 10_000,
    });
    return stdout;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Reading the clipboard as another app does needs xclip: apt install xclip');
    return Buffer.alloc(0);
  }
}

/** How many bytes of picture another app gets. */
export async function pastedPicture(world: ThreadbearWorld): Promise<number> {
  if (process.platform === 'linux') return (await xclip(world, 'image/png')).length;
  return Number(okValue(await world.app.do({ cmd: 'clipboard', type: 'image' })));
}

/** The path of the file another app gets, or ''. */
export async function pastedFile(world: ThreadbearWorld): Promise<string> {
  if (process.platform === 'linux') {
    const [first] = (await xclip(world, 'text/uri-list')).toString().split('\r\n');
    return first ? fileURLToPath(first) : '';
  }
  if (process.platform === 'win32') {
    // It fails while another program has the clipboard open, so the caller asks again.
    const got = await run('powershell.exe', ['-NoProfile', '-STA', '-Command', '(Get-Clipboard -Format FileDropList).FullName'], { timeout: 30_000 }).catch(() => ({ stdout: '' }));
    return got.stdout.trim();
  }
  return okValue(await world.app.do({ cmd: 'clipboard', type: 'file' }));
}
