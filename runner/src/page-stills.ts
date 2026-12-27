// Pictures of a design review's HTML pages, made with their scripts run.
//
// Quick Look never runs a script, so a mockup whose script draws it came out as
// an empty sheet in thumbnails, on phones and on the website, which show this
// picture. Here WebKit draws each page as it looks a moment after it opens,
// sealed (page-stills/draw.jxa). Mac only: anywhere else, or if it fails,
// review-media.ts makes the still as before.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PageSize } from './review-media.ts';

// Time for a page to draw itself after it loads.
const SETTLE_MS = 800;
// A page whose script loops is given up on, and the others still come.
const PAGE_MS = 8_000;
// draw.jxa runs six pages at a time.
const AT_ONCE = 6;
const START_MS = 20_000;
// A page can't open an app or write to the clipboard (draw.jxa says why it's done here).
const SANDBOX = '(version 1)(allow default)(deny lsopen)(deny mach-lookup (global-name-prefix "com.apple.pasteboard") (global-name-prefix "com.apple.pboard"))';
const UNSIZED: PageSize = { width: 1024, height: 1024 };

// failed: a script on the page threw. blank: one flat colour.
export type PageProblem = 'blank' | 'failed' | 'undrawn';
export type DrawnPage = { still: string; problem?: PageProblem; error?: string };

/** Draws pages, each to a PNG in `out`, keyed by the page's path. One it can't draw is left out. */
export async function drawPages(out: string, pages: { file: string; size?: PageSize }[], px: number): Promise<Map<string, DrawnPage>> {
  const drawn = new Map<string, DrawnPage>();
  if (!pages.length) return drawn;
  const jobs = pages.map(({ file, size }, i) => ({ file, out: path.join(out, `still-${i}.png`), px, ...(size ?? UNSIZED) }));
  const list = path.join(out, 'pages.json');
  fs.writeFileSync(list, JSON.stringify({ settleMs: SETTLE_MS, pageMs: PAGE_MS, pages: jobs }));
  const script = fileURLToPath(new URL('./page-stills/draw.jxa', import.meta.url));
  const timeout = START_MS + PAGE_MS * Math.ceil(pages.length / AT_ONCE);
  const said = await new Promise<string>((resolve, reject) => {
    // What it said before it was cut short still counts.
    execFile('/usr/bin/sandbox-exec', ['-p', SANDBOX, '/usr/bin/osascript', '-l', 'JavaScript', script, list], { encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => (err && !stdout ? reject(err) : resolve(stdout)));
  });
  for (const line of said.split('\n')) {
    let result: { i: number; ok: boolean; error?: string; tiny?: string };
    try {
      result = JSON.parse(line) as typeof result;
    } catch {
      continue;
    }
    const job = jobs[result.i];
    if (!job || !result.ok || !fs.existsSync(job.out)) continue;
    const problem = result.error ? 'failed' : result.tiny && oneColour(Buffer.from(result.tiny, 'base64')) ? 'blank' : undefined;
    // WebKit says only "Script error." of a page opened from a file.
    const error = result.error && !/^script error\.?$/i.test(result.error) ? result.error : undefined;
    drawn.set(job.file, { still: job.out, ...(problem ? { problem } : {}), ...(error ? { error } : {}) });
  }
  return drawn;
}

/** Whether a small 32-bit BMP is one flat colour. Averaged down from the page, a line of text still moves a pixel by more than this. */
export function oneColour(bmp: Buffer): boolean {
  if (bmp.length < 58 || bmp.toString('latin1', 0, 2) !== 'BM') return false;
  const at = bmp.readUInt32LE(10);
  for (let i = at + 4; i + 4 <= bmp.length; i += 4) for (let c = 0; c < 4; c++) if (Math.abs(bmp[i + c]! - bmp[at + c]!) > 1) return false;
  return bmp.length >= at + 8;
}
