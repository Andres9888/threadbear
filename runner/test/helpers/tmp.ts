import './clean-env.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const made: string[] = [];

// The plugin store's kept copies are read-only folders, which rmSync tries
// for a second each before it leaves them behind.
function unlockSnapshots(dir: string): void {
  const open = (at: string) => {
    fs.chmodSync(at, 0o700);
    for (const e of fs.readdirSync(at, { withFileTypes: true })) if (e.isDirectory()) open(path.join(at, e.name));
  };
  for (const at of [dir, path.join(dir, 'data')].map((d) => path.join(d, 'agent-plugins-snapshots'))) if (fs.existsSync(at)) open(at);
}
// One something still holds on Windows (a process a test left to be
// killed, still in it) stays in the temp folder: failing the whole file at
// exit for it fails tests that passed (patch-isolation, 19 Nov).
// A data folder's ask_secret answers go beside it (config.ts paths.answers),
// so that folder goes too.
// They share one wait: each waiting its own (private-home.ts's 10 retries,
// 5 s a folder) for a database this same process has open, which no wait can
// let go, held archive-upload's 325 passed tests up for 28 minutes on Windows
// (26 Dec 2026).
const EXIT_WAIT_MS = 3000;
process.on('exit', () => {
  let left: string[] = [];
  for (const d of made) {
    let real = path.resolve(d);
    try {
      real = fs.realpathSync(d);
    } catch {
      // the test removed it already: its answers may still be there
    }
    left.push(d, path.join(path.dirname(real), `.asked-${path.basename(real).replace(/^\.+/, '')}`));
  }
  const until = performance.now() + EXIT_WAIT_MS;
  for (;;) {
    left = left.filter((dir) => {
      if (!dir) return false;
      try {
        unlockSnapshots(dir);
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 0 });
        return false;
      } catch {
        return true;
      }
    });
    // What's still held is left for the system's temp cleanup.
    if (!left.length || performance.now() >= until) return;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  }
});

// Whether dir is inside a folder tmpDir() made in this process: what the
// worktree tests' commit() checks before it runs git there (worktrees-git.ts).
export function isMadeTmp(dir: string): boolean {
  const real = fs.realpathSync(dir);
  return made.some((d) => {
    const rel = path.relative(fs.realpathSync(d), real);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
}

// A temp folder that's removed when the test process exits. On Windows it is
// given by its real name: GitHub's runners spell TEMP in 8.3 short form
// (C:\Users\RUNNER~1) while git and the product compare by the long one, so
// a test building an expectation from the short form would differ from what
// it checks for no reason of its own. Elsewhere the path is left as it is
// (/var/folders is a link on macOS, and tests rely on that).
export function tmpDir(prefix = 'tb-test-'): string {
  const created = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const d = process.platform === 'win32' ? fs.realpathSync.native(created) : created;
  made.push(d);
  return d;
}
