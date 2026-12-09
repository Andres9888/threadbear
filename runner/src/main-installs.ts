// Keeps the main checkout's node_modules matching its package-lock.json
// (docs/thread-worktrees.md, "node_modules"). Threads' worktrees link their
// node_modules to the main checkout's (worktree-setup.sh), so an install
// there that's behind its lock breaks typecheck and lint in every one of
// them. On 8 Dec a landing added @tanstack/oracles and nothing installed it:
// worktree-setup.sh was the only thing that refreshed the main checkout's
// install, only for a new thread, and never with anything at all
// uncommitted there (an unrelated doc was). So now it's done where main
// moves: after `tb land` (for the locks that landing changed), after
// scripts/sync-main.sh, and from worktree-setup.sh.
//
// npm install runs scripts (the folder's own and its packages'), and any
// file in the checkout may be one of them, so they run only when the whole
// checkout is as committed (Codex's review, 7 Nov). Otherwise it installs
// with --ignore-scripts, which runs nothing, and the scripts are owed: the
// next refresh with the checkout clean runs them (npm rebuild). Nobody who
// can only edit files gets a command run, and the packages are there.
//
// Behind: the lock isn't the one this last installed (a stamp in
// node_modules), or, with no stamp yet, npm's own record of what it
// installed (node_modules/.package-lock.json) lacks a package the lock has.
// After an install the stamp is written whatever npm made of it, so a lock
// npm never fully installs (omit=dev, say) isn't installed again and again.
//
// Builtins and safe-git only, so it runs from a checkout whose own
// node_modules is the stale one: `node runner/src/main-installs.ts <main>
// [folder...]` (no folders: every folder git tracks a package-lock.json in).
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { untrustedGit } from './safe-git.ts';

type Entry = { version?: string; optional?: boolean; link?: boolean; resolved?: string; integrity?: string };
type Lock = { packages?: Record<string, Entry> };
// What this last did in a folder: the lock's hash, and whether the scripts ran.
type Stamp = { lock: string; scripts: boolean };

const STAMP = '.threadbear-installed.json';

const readJson = (file: string): unknown => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};

const lockHash = (dir: string): string | undefined => {
  try {
    return createHash('sha256').update(fs.readFileSync(path.join(dir, 'package-lock.json'))).digest('hex');
  } catch {
    return undefined;
  }
};

const readStamp = (dir: string): Stamp | undefined => {
  const s = readJson(path.join(dir, 'node_modules', STAMP)) as Partial<Stamp> | undefined;
  return s && typeof s.lock === 'string' && typeof s.scripts === 'boolean' ? { lock: s.lock, scripts: s.scripts } : undefined;
};

const writeStamp = (dir: string, s: Stamp): void => {
  try {
    fs.writeFileSync(path.join(dir, 'node_modules', STAMP), JSON.stringify(s) + '\n');
  } catch {
    // Only costs an install that finds nothing to do next time.
  }
};

// Whether `dir` has an npm install of its own to keep up: a real
// node_modules folder (not a worktree's link to another's) that npm made
// (pnpm, yarn and bun leave no .package-lock.json there).
export function hasInstall(dir: string): boolean {
  try {
    if (!fs.lstatSync(path.join(dir, 'node_modules')).isDirectory()) return false;
  } catch {
    return false;
  }
  if (!fs.existsSync(path.join(dir, 'package-lock.json'))) return false;
  if (['pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'].some((f) => fs.existsSync(path.join(dir, f)))) return false;
  return fs.existsSync(path.join(dir, 'node_modules', '.package-lock.json')) || fs.existsSync(path.join(dir, 'node_modules', STAMP));
}

// Where npm's record of what it installed differs from the lock, or
// undefined. Only asked before there's a stamp.
export function recordBehind(dir: string): string | undefined {
  const lock = (readJson(path.join(dir, 'package-lock.json')) as Lock | undefined)?.packages;
  if (!lock) return undefined;
  const had = (readJson(path.join(dir, 'node_modules', '.package-lock.json')) as Lock | undefined)?.packages;
  if (!had) return 'nothing says what npm installed';
  const name = (k: string) => k.slice(k.lastIndexOf('node_modules/') + 'node_modules/'.length);
  for (const [k, want] of Object.entries(lock)) {
    if (!k.includes('node_modules/')) continue;
    const got = had[k];
    if (!got) {
      if (!want.optional) return `${name(k)} isn't installed`;
    } else if (got.version !== want.version || got.resolved !== want.resolved || got.integrity !== want.integrity) {
      return `${name(k)} is ${got.version ?? got.resolved ?? '?'}, the lock says ${want.version ?? want.resolved ?? '?'}`;
    }
  }
  for (const k of Object.keys(had)) if (k.includes('node_modules/') && !lock[k]) return `${name(k)} is no longer in the lock`;
  return undefined;
}

// What `dir`'s install needs: 'install' (with why), 'scripts' (installed
// without them), or nothing.
export function behindLock(dir: string): { need: 'install' | 'scripts'; why: string } | undefined {
  const hash = lockHash(dir);
  if (!hash) return undefined;
  const stamp = readStamp(dir);
  if (stamp) {
    if (stamp.lock !== hash) return { need: 'install', why: 'its package-lock.json changed since the last install' };
    return stamp.scripts ? undefined : { need: 'scripts', why: "its packages' install scripts haven't run" };
  }
  const why = recordBehind(dir);
  if (why) return { need: 'install', why };
  // Up to date by npm's record: stamped, so it's cheap from now on.
  writeStamp(dir, { lock: hash, scripts: true });
  return undefined;
}

// Whether every file in the checkout `main` is as committed, as git says
// (git that can't say counts as no). Ignored files aren't asked about, as
// node_modules is one; submodules count as not clean, as git status here
// doesn't look into them.
async function checkoutClean(main: string): Promise<boolean> {
  if (fs.existsSync(path.join(main, '.gitmodules'))) return false;
  const r = await untrustedGit(main, ['status', '--porcelain', '--untracked-files=all']);
  return r.ok && r.stdout.trim() === '';
}

export type RefreshOptions = {
  // Folders to look at, absolute or relative to `main`; left out, every
  // folder git tracks a package-lock.json in.
  dirs?: string[];
  log?: (line: string) => void;
  // False: never run scripts, even with the checkout clean (a landing a
  // thread below Full access asked for, approved as a landing, not as an
  // install).
  scripts?: boolean;
  // The npm to run. Default: THREADBEAR_NPM, else the one beside this node.
  npm?: string;
  timeoutMs?: number;
};

async function trackedLockDirs(main: string): Promise<string[]> {
  const r = await untrustedGit(main, ['ls-files', '-z', '--', ':(glob)**/package-lock.json']);
  if (!r.ok) return [];
  return r.stdout.split('\0').filter((f) => f && !f.split('/').includes('node_modules')).map((f) => path.join(main, path.dirname(f)));
}

const defaultNpm = (): string => {
  if (process.env.THREADBEAR_NPM) return process.env.THREADBEAR_NPM;
  const beside = path.join(path.dirname(process.execPath), process.platform === 'win32' ? 'npm.cmd' : 'npm');
  return fs.existsSync(beside) ? beside : 'npm';
};

// npm in `dir`, one at a time per repo: under an OS lock on a file in the
// repo's common git dir (lockf on a Mac, flock on Linux), let go however
// it exits.
function npmRun(npm: string, args: string[], dir: string, lockFile: string | undefined, timeoutMs: number): Promise<{ ok: boolean; out: string }> {
  // npm config from the caller's environment stays out (a script-shell or
  // node-options), and so does NODE_ENV=production, which leaves devDependencies out.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_/i.test(k) && k !== 'NODE_ENV'));
  const waitS = String(Math.ceil(timeoutMs / 1000));
  const [cmd, all] = !lockFile || process.platform === 'win32'
    ? [npm, args]
    : process.platform === 'darwin'
      ? ['/usr/bin/lockf', ['-k', '-t', waitS, lockFile, npm, ...args]]
      : ['flock', ['-x', '-w', waitS, lockFile, npm, ...args]];
  return new Promise((resolve) => {
    const p = spawn(cmd, all, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    const timer = setTimeout(() => p.kill('SIGTERM'), timeoutMs * 2);
    p.once('error', (e) => { clearTimeout(timer); resolve({ ok: false, out: e.message }); });
    p.once('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, out }); });
  });
}

// A lock that installs from git: npm builds those packages, scripts and
// all, so it isn't installed without scripts either.
const fromGit = (dir: string): boolean => Object.values((readJson(path.join(dir, 'package-lock.json')) as Lock | undefined)?.packages ?? {})
  .some((p) => /^(git\+|git:|github:|gitlab:|bitbucket:)/.test(p.resolved ?? ''));

// Brings each npm install in the main checkout `main` up to its lock where
// it's behind. True when none is left behind.
export async function refreshMainInstalls(main: string, opts: RefreshOptions = {}): Promise<boolean> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const dirs = opts.dirs ? opts.dirs.map((d) => path.resolve(main, d)) : await trackedLockDirs(main);
  const timeoutMs = opts.timeoutMs ?? 15 * 60_000;
  let ok = true;
  let clean: boolean | undefined;
  let common: string | undefined;
  for (const dir of dirs) {
    if (!hasInstall(dir)) continue;
    const behind = behindLock(dir);
    if (!behind) continue;
    clean ??= opts.scripts !== false && (await checkoutClean(main));
    if (behind.need === 'scripts' && !clean) continue;
    const name = path.relative(main, dir) || '.';
    if (!clean && fromGit(dir)) {
      log(`${name}: the main checkout's node_modules is behind its lock (${behind.why}), but it installs packages from git, which run scripts, and the checkout has uncommitted changes. Commit or move them, then run npm install in ${dir}.`);
      ok = false;
      continue;
    }
    common ??= await (async () => {
      const r = await untrustedGit(main, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
      return r.ok ? r.stdout.trim() : undefined;
    })();
    const hash = lockHash(dir)!;
    const args = behind.need === 'scripts'
      ? ['rebuild', '--loglevel=error']
      : ['install', '--no-save', '--no-audit', '--no-fund', '--loglevel=error', ...(clean ? [] : ['--ignore-scripts'])];
    log(`${name}: the main checkout's node_modules is behind its lock (${behind.why}); npm ${args[0]} there${clean || behind.need === 'scripts' ? '' : ", without install scripts as the checkout has uncommitted changes (they run once it's clean)"}`);
    const r = await npmRun(opts.npm ?? defaultNpm(), args, dir, common && path.join(common, 'threadbear-npm-install.lock'), timeoutMs);
    if (!r.ok) {
      log(`${name}: npm ${args[0]} in ${dir} failed: ${r.out.trim().split('\n').slice(-3).join(' / ')}`);
      ok = false;
      continue;
    }
    writeStamp(dir, { lock: hash, scripts: clean });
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
