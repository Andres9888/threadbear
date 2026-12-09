// Keeps the main checkout's node_modules matching its package-lock.json
// (docs/thread-worktrees.md, "node_modules"). Threads' worktrees link their
// node_modules to the main checkout's (worktree-setup.sh), so an install
// there that's behind its lock breaks typecheck and lint in every one of
// them. On 8 Dec a landing added @tanstack/oracles and nothing installed it:
// worktree-setup.sh was the only thing that ever refreshed the main
// checkout's install, only for a new thread, and never with anything at all
// uncommitted there (an unrelated doc was). So it's done where main moves:
// after `tb land` (cli.ts), after scripts/sync-main.sh, and still from
// worktree-setup.sh, and each time only where the install is behind.
//
// Behind: a package the lock names that npm's record of what it installed
// (node_modules/.package-lock.json) hasn't, at another version, or one the
// lock has dropped. Optional packages npm skipped (other platforms') don't
// count. Reading the two is a few milliseconds, so it's asked every time.
//
// npm install runs scripts: the folder's own lifecycle scripts and its
// packages'. So the files npm reads for the folder must be as committed
// (package.json, its lock, .npmrc, binding.gyp, local packages it names), and
// when the committed package.json has lifecycle scripts of its own, which may
// run any file, the whole checkout must be. An agent that may only edit
// files never gets a command run that way (Codex's review, 7 Nov).
//
// Builtins and safe-git only, so it runs from a checkout whose own
// node_modules is the stale one: `node runner/src/main-installs.ts <main>
// [folder...]` (no folders: every folder git tracks a package-lock.json in
// that has an install).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { untrustedGit } from './safe-git.ts';

type Lock = { packages?: Record<string, { version?: string; optional?: boolean; link?: boolean; resolved?: string }> };

const readJson = (file: string): unknown => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};

// Whether `dir` (a folder with a package-lock.json) has an install of its
// own: a real node_modules folder, not a worktree's link to another's.
export function hasInstall(dir: string): boolean {
  try {
    return fs.lstatSync(path.join(dir, 'node_modules')).isDirectory() && fs.existsSync(path.join(dir, 'package-lock.json'));
  } catch {
    return false;
  }
}

// Why `dir`'s install is behind its package-lock.json, or undefined when it
// isn't.
export function behindLock(dir: string): string | undefined {
  const lock = (readJson(path.join(dir, 'package-lock.json')) as Lock | undefined)?.packages;
  if (!lock) return undefined;
  const had = (readJson(path.join(dir, 'node_modules', '.package-lock.json')) as Lock | undefined)?.packages;
  if (!had) return 'nothing says what npm installed';
  for (const [name, want] of Object.entries(lock)) {
    if (!name.startsWith('node_modules/')) continue;
    const got = had[name];
    if (!got) {
      if (!want.optional) return `${name.slice('node_modules/'.length)} isn't installed`;
    } else if (got.version !== want.version) {
      return `${name.slice('node_modules/'.length)} is ${got.version ?? '?'}, the lock says ${want.version ?? '?'}`;
    }
  }
  for (const name of Object.keys(had)) if (name.startsWith('node_modules/') && !lock[name]) return `${name.slice('node_modules/'.length)} is no longer in the lock`;
  return undefined;
}

// Scripts npm install runs from the folder's own package.json.
const LIFECYCLE = ['preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare', 'postprepare', 'dependencies'];

// Why npm install mustn't run in `dir` of the checkout `main` now, or
// undefined when it may.
export async function npmInputsUncommitted(main: string, dir: string): Promise<string | undefined> {
  const rel = path.relative(main, dir) || '.';
  const at = (f: string) => (rel === '.' ? f : `${rel}/${f}`);
  const inputs = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', '.npmrc', 'binding.gyp'].map(at);
  // Local packages the lock installs from: a tarball's scripts run, and a
  // linked folder's too.
  const lock = (readJson(path.join(dir, 'package-lock.json')) as Lock | undefined)?.packages ?? {};
  for (const [name, p] of Object.entries(lock)) {
    const local = p.link ? p.resolved : p.resolved?.startsWith('file:') ? p.resolved.slice('file:'.length) : undefined;
    if (!local && name && !name.startsWith('node_modules/') && !name.includes('/node_modules/')) {
      // A workspace member, named by its path.
      inputs.push(path.relative(main, path.resolve(dir, name)));
    }
    if (local) inputs.push(path.relative(main, path.resolve(dir, local)));
  }
  if (inputs.some((p) => p.startsWith('..') || path.isAbsolute(p))) return 'its lock installs from outside the checkout';
  const status = await untrustedGit(main, ['status', '--porcelain', '--ignored', '--untracked-files=all', '--', ...new Set(inputs)]);
  if (!status.ok) return "git couldn't say whether what npm reads there is committed";
  const changed = status.stdout.split('\n').filter((l) => l && !l.endsWith('/node_modules/') && !/^!! (.*\/)?node_modules\//.test(l));
  if (changed.length) return `${changed[0].slice(3)} isn't as committed`;
  const pkg = readJson(path.join(dir, 'package.json')) as { scripts?: Record<string, unknown>; workspaces?: unknown; gypfile?: unknown } | undefined;
  if (!pkg) return "its package.json can't be read";
  const own = LIFECYCLE.filter((s) => pkg.scripts?.[s] !== undefined);
  if (own.length || pkg.workspaces !== undefined || pkg.gypfile) {
    const all = await untrustedGit(main, ['status', '--porcelain']);
    if (!all.ok || all.stdout.trim()) return `its package.json runs ${own[0] ?? 'other folders\' scripts'} on install, and the checkout has uncommitted changes`;
  }
  return undefined;
}

// One install at a time in a checkout: a lock folder in its .git (the one
// worktree-setup.sh has always used), with the holder's pid, so one left by
// a process that has gone is taken over.
async function withNpmLock<T>(main: string, fn: () => Promise<T>, waitMs: number): Promise<T | undefined> {
  const lock = path.join(main, '.git', 'threadbear-npm.lock');
  const end = Date.now() + waitMs;
  for (;;) {
    try {
      fs.mkdirSync(lock);
      fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return undefined;
      const pid = Number(fs.readFileSync(path.join(lock, 'pid'), { encoding: 'utf8', flag: 'a+' }).trim());
      let alive = true;
      if (Number.isInteger(pid) && pid > 0) {
        try {
          process.kill(pid, 0);
        } catch (err) {
          alive = (err as NodeJS.ErrnoException).code === 'EPERM';
        }
      } else {
        // No pid yet: worktree-setup.sh's (which writes none), or one just
        // made. Gone after a minute counts as left behind.
        try {
          alive = Date.now() - fs.statSync(lock).mtimeMs < 60_000;
        } catch {
          alive = false;
        }
      }
      if (!alive) {
        fs.rmSync(lock, { recursive: true, force: true });
        continue;
      }
      if (Date.now() > end) return undefined;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  try {
    return await fn();
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

export type RefreshOptions = {
  // Folders to look at, absolute or relative to `main`; left out, every
  // folder git tracks a package-lock.json in that has an install.
  dirs?: string[];
  log?: (line: string) => void;
  // The npm to run (tests: a stand-in). Default: the one beside this node.
  npm?: string;
  // How long to wait for another install there.
  waitMs?: number;
};

async function trackedLockDirs(main: string): Promise<string[]> {
  const r = await untrustedGit(main, ['ls-files', '-z', '--', 'package-lock.json', '*/package-lock.json']);
  if (!r.ok) return [];
  return r.stdout.split('\0').filter((f) => f && !f.split('/').includes('node_modules')).map((f) => path.join(main, path.dirname(f)));
}

function npmInstall(npm: string, dir: string): Promise<{ ok: boolean; out: string }> {
  // npm config from the caller's environment stays out: a script-shell or
  // node-options there would run something else.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_/i.test(k)));
  return new Promise((resolve) => {
    const p = spawn(npm, ['install', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.once('error', (e) => resolve({ ok: false, out: e.message }));
    p.once('close', (code) => resolve({ ok: code === 0, out }));
  });
}

const defaultNpm = (): string => {
  const beside = path.join(path.dirname(process.execPath), process.platform === 'win32' ? 'npm.cmd' : 'npm');
  return fs.existsSync(beside) ? beside : 'npm';
};

// Brings each install in the main checkout `main` up to its lock where it's
// behind. True when none is left behind.
export async function refreshMainInstalls(main: string, opts: RefreshOptions = {}): Promise<boolean> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const dirs = opts.dirs ? opts.dirs.map((d) => path.resolve(main, d)) : await trackedLockDirs(main);
  let ok = true;
  for (const dir of dirs) {
    if (!hasInstall(dir) || !behindLock(dir)) continue;
    const name = path.relative(main, dir) || '.';
    const done = await withNpmLock(main, async () => {
      // Asked again: another install may have done it while this waited.
      const why = behindLock(dir);
      if (!why) return true;
      const refused = await npmInputsUncommitted(main, dir);
      if (refused) {
        log(`${name}: the main checkout's node_modules is behind its lock (${why}), but ${refused}, so no npm install there. Commit or move that, then run npm install in ${dir}.`);
        return false;
      }
      log(`${name}: the main checkout's node_modules is behind its lock (${why}); npm install there`);
      const r = await npmInstall(opts.npm ?? defaultNpm(), dir);
      const still = behindLock(dir);
      if (r.ok && !still) return true;
      log(`${name}: npm install in ${dir} ${r.ok ? `left it behind (${still})` : `failed: ${r.out.trim().split('\n').slice(-3).join(' / ')}`}`);
      return false;
    }, opts.waitMs ?? 5 * 60_000);
    if (done === undefined) log(`${name}: waited for another npm install in the main checkout, so none here; run npm install in ${dir}.`);
    ok &&= done === true;
  }
  return ok;
}

const runDirectly = (): boolean => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};
if (runDirectly()) {
  const [main, ...dirs] = process.argv.slice(2);
  if (!main) {
    console.error('Usage: node runner/src/main-installs.ts <main checkout> [folder...]');
    process.exit(2);
  }
  process.exit((await refreshMainInstalls(path.resolve(main), dirs.length ? { dirs } : {})) ? 0 : 1);
}
