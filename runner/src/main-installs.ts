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
// npm reads more of a checkout than anyone can list (a parent workspace,
// .npmrc settings that name programs, local packages), and runs scripts, so
// no file that isn't committed may reach it (Codex's review, 7 Nov; Codex's
// and Gemini's of this, 9 Dec):
// - Everything committed (ignored .npmrc files and submodules counting as
//   not): npm install in place, scripts and all.
// - Otherwise: npm ci --ignore-scripts in a folder of its own, from the
//   committed package.json, lock, .npmrc and local tarballs alone, and that
//   node_modules swapped in. The scripts are owed: npm rebuild runs them once
//   the checkout is clean.
//
// Behind: the lock isn't the one this last installed (a stamp in
// node_modules), or, with no stamp yet, npm's own record of what it
// installed (node_modules/.package-lock.json) lacks a package the lock has.
// The stamp is written after any install npm finished, so a lock npm never
// fully installs (omit=dev, say) isn't installed again and again.
//
// One refresh at a time per repo: the work runs in a child of this file
// (`--locked`) under an OS lock (lockf, flock), so two landings, or a
// landing and a worktree's setup, each look again once they hold it.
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
const SELF = fileURLToPath(import.meta.url);

const readJson = (file: string): unknown => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};

const hashOf = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const lockHash = (dir: string): string | undefined => {
  try {
    return hashOf(fs.readFileSync(path.join(dir, 'package-lock.json')));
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

// Whether every file in the checkout `main` is as committed, as git says (a
// git that can't say counts as no). Ignored files aren't asked about, as
// node_modules is one, except .npmrc files; submodules (whose insides git
// status here doesn't look at) count as not clean.
async function checkoutClean(main: string, dir: string): Promise<boolean> {
  const status = await untrustedGit(main, ['status', '--porcelain', '--untracked-files=all']);
  if (!status.ok || status.stdout.trim() !== '') return false;
  const rel = path.relative(main, dir) || '.';
  const npmrc = await untrustedGit(main, ['status', '--porcelain', '--ignored', '--', '.npmrc', `${rel}/.npmrc`]);
  if (!npmrc.ok || npmrc.stdout.trim() !== '') return false;
  const staged = await untrustedGit(main, ['ls-files', '--stage']);
  return staged.ok && !/^160000 /m.test(staged.stdout) && !fs.existsSync(path.join(main, '.gitmodules'));
}

// A file as HEAD has it, or undefined when HEAD hasn't one.
async function committed(main: string, rel: string): Promise<Buffer | undefined> {
  const r = await untrustedGit(main, ['cat-file', 'blob', `HEAD:${rel}`], { bytes: true });
  return r.ok ? r.bytes : undefined;
}

export type RefreshOptions = {
  // Folders to look at, absolute or relative to `main`; left out, every
  // folder git tracks a package-lock.json in.
  dirs?: string[];
  // One that has no npm install counts as a failure (worktree setup then
  // installs its own) rather than nothing to do.
  strict?: boolean;
  log?: (line: string) => void;
  // The npm to run. Default: THREADBEAR_NPM, else the one beside this node.
  npm?: string;
  // How long the whole refresh may take, waiting for another included.
  timeoutMs?: number;
};

async function trackedLockDirs(main: string): Promise<string[]> {
  const r = await untrustedGit(main, ['ls-files', '-z', '--', ':(glob)**/package-lock.json']);
  if (!r.ok) return [];
  return r.stdout.split('\0').filter((f) => f && !f.split('/').includes('node_modules')).map((f) => path.join(main, path.dirname(f)));
}

// npm as a command: THREADBEAR_NPM, else the npm beside this node (its
// npm-cli.js on Windows, where a .cmd needs a shell).
function npmCommand(): string[] {
  if (process.env.THREADBEAR_NPM) return [process.env.THREADBEAR_NPM];
  const nodeDir = path.dirname(process.execPath);
  if (process.platform === 'win32') return [process.execPath, path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js')];
  const beside = path.join(nodeDir, 'npm');
  return [fs.existsSync(beside) ? beside : 'npm'];
}

// npm config from the caller's environment stays out (a script-shell or
// node-options), and so does NODE_ENV=production, which leaves devDependencies out.
const npmEnv = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_/i.test(k) && k !== 'NODE_ENV' && k !== 'THREADBEAR_NPM'));

function run(cmd: string[], cwd: string, env: NodeJS.ProcessEnv, onLine?: (line: string) => void, timeoutMs?: number): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    const p = spawn(cmd[0], cmd.slice(1), { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let out = '';
    let err = '';
    let partial = '';
    const take = (d: Buffer) => {
      out += d;
      if (!onLine) return;
      partial += d;
      const lines = partial.split('\n');
      partial = lines.pop()!;
      for (const l of lines) onLine(l);
    };
    p.stdout.on('data', take);
    p.stderr.on('data', (d: Buffer) => { out += d; err += d; });
    // The whole group: npm under lockf, and npm's own children.
    const timer = timeoutMs ? setTimeout(() => {
      try {
        if (p.pid) process.kill(process.platform === 'win32' ? p.pid : -p.pid, 'SIGKILL');
      } catch { /* gone */ }
    }, timeoutMs) : undefined;
    const done = (ok: boolean, extra = '') => {
      clearTimeout(timer);
      if (onLine && partial) onLine(partial);
      resolve({ ok, out: out + extra, err: err + extra });
    };
    p.once('error', (e) => done(false, e.message));
    p.once('close', (code) => done(code === 0));
  });
}

const tail = (out: string) => out.trim().split('\n').slice(-3).join(' / ');

// npm ci --ignore-scripts from what HEAD has, in a folder beside the repo's
// git data (the same disk, so the swap is two renames), then swapped in.
async function installCommitted(main: string, dir: string, common: string, log: (line: string) => void, name: string): Promise<boolean> {
  const rel = path.relative(main, dir);
  const at = (f: string) => (rel ? `${rel}/${f}` : f);
  const lockBytes = await committed(main, at('package-lock.json'));
  const pkgBytes = await committed(main, at('package.json'));
  if (!lockBytes || !pkgBytes) {
    log(`${name}: HEAD has no package.json and package-lock.json there, so no install.`);
    return false;
  }
  if (lockHash(dir) !== hashOf(lockBytes)) {
    log(`${name}: its package-lock.json has uncommitted changes, so the main checkout's node_modules is left as it is.`);
    return false;
  }
  const build = fs.mkdtempSync(path.join(common, 'threadbear-npm-build-'));
  try {
    fs.writeFileSync(path.join(build, 'package.json'), pkgBytes);
    fs.writeFileSync(path.join(build, 'package-lock.json'), lockBytes);
    for (const f of ['.npmrc', 'npm-shrinkwrap.json']) {
      const b = await committed(main, at(f));
      if (b) fs.writeFileSync(path.join(build, f), b);
    }
    // Local packages: tarballs as committed; a linked folder can't come
    // without the rest of the checkout.
    const lock = (JSON.parse(lockBytes.toString('utf8')) as Lock).packages ?? {};
    for (const [k, p] of Object.entries(lock)) {
      if (p.link || (k && !k.includes('node_modules/'))) {
        log(`${name}: its lock links a folder of the checkout (${p.resolved ?? k}), which can't be installed apart from it, and the checkout has uncommitted changes. Commit or move them, then run npm install in ${dir}.`);
        return false;
      }
      if (!p.resolved?.startsWith('file:')) continue;
      const f = decodeURIComponent(p.resolved.slice('file:'.length));
      const local = path.relative(main, path.resolve(dir, f));
      const into = path.resolve(build, f);
      if (local.startsWith('..') || path.isAbsolute(local) || path.relative(build, into).startsWith('..')) {
        log(`${name}: its lock installs ${f} from outside its folder, so no install.`);
        return false;
      }
      const b = await committed(main, local.split(path.sep).join('/'));
      if (!b) {
        log(`${name}: HEAD hasn't ${local}, which its lock installs, so no install.`);
        return false;
      }
      fs.mkdirSync(path.dirname(into), { recursive: true });
      fs.writeFileSync(into, b);
    }
    // --no-workspaces: the build folder is inside the checkout's .git, and
    // npm would otherwise look up the folders for a workspace's root.
    const r = await run([...npmCommand(), 'ci', '--no-workspaces', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'], build, npmEnv());
    if (!r.ok) {
      log(`${name}: npm ci of what's committed failed: ${tail(r.out)}`);
      return false;
    }
    const target = path.join(dir, 'node_modules');
    const old = path.join(build, 'old-node_modules');
    fs.renameSync(target, old);
    try {
      fs.renameSync(path.join(build, 'node_modules'), target);
    } catch (e) {
      fs.renameSync(old, target);
      throw e;
    }
    writeStamp(dir, { lock: hashOf(lockBytes), scripts: false });
    return true;
  } finally {
    fs.rmSync(build, { recursive: true, force: true });
  }
}

// One folder, holding the lock: looks again, then does what it needs.
async function refreshOne(main: string, dir: string, common: string, log: (line: string) => void): Promise<boolean> {
  if (!hasInstall(dir)) return true;
  const behind = behindLock(dir);
  if (!behind) return true;
  const name = path.relative(main, dir) || '.';
  const clean = await checkoutClean(main, dir);
  if (behind.need === 'scripts' && !clean) return true;
  if (!clean) {
    log(`${name}: the main checkout's node_modules is behind its lock (${behind.why}); the checkout has uncommitted changes, so npm ci of what's committed, without install scripts (they run once it's clean)`);
    return installCommitted(main, dir, common, log, name);
  }
  const hash = lockHash(dir)!;
  const args = behind.need === 'scripts' ? ['rebuild', '--loglevel=error'] : ['install', '--no-save', '--no-audit', '--no-fund', '--loglevel=error'];
  log(`${name}: the main checkout's node_modules is behind its lock (${behind.why}); npm ${args[0]} there`);
  const r = await run([...npmCommand(), ...args], dir, npmEnv());
  if (!r.ok) {
    log(`${name}: npm ${args[0]} in ${dir} failed: ${tail(r.out)}`);
    return false;
  }
  writeStamp(dir, { lock: hash, scripts: true });
  return true;
}

async function commonDir(main: string): Promise<string | undefined> {
  const r = await untrustedGit(main, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return r.ok ? r.stdout.trim() : undefined;
}

// Brings each npm install in the main checkout `main` up to its lock where
// it's behind. True when none is left behind.
export async function refreshMainInstalls(main: string, opts: RefreshOptions = {}): Promise<boolean> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const dirs = opts.dirs ? opts.dirs.map((d) => path.resolve(main, d)) : await trackedLockDirs(main);
  // A look first, without the lock: most of the time there's nothing to do.
  const missing = opts.strict && dirs.some((d) => !hasInstall(d));
  const todo = dirs.filter((d) => hasInstall(d) && behindLock(d));
  if (!todo.length) return !missing;
  const common = await commonDir(main);
  if (!common) {
    log(`Couldn't find ${main}'s git folder, so its node_modules wasn't brought up to its lock.`);
    return false;
  }
  const timeoutMs = opts.timeoutMs ?? 20 * 60_000;
  const lockFile = path.join(common, 'threadbear-npm-install.lock');
  const child = [process.execPath, SELF, '--locked', main, ...todo];
  const cmd = process.platform === 'darwin'
    ? ['/usr/bin/lockf', '-k', '-t', String(Math.ceil(timeoutMs / 1000)), lockFile, ...child]
    : process.platform === 'win32' ? child : ['flock', '-x', '-w', String(Math.ceil(timeoutMs / 1000)), lockFile, ...child];
  const env = { ...process.env, ...(opts.npm ? { THREADBEAR_NPM: opts.npm } : {}) };
  const r = await run(cmd, main, env, log, timeoutMs + 60_000);
  if (!r.ok && r.err.trim()) log(`The main checkout's node_modules wasn't brought up to its lock: ${tail(r.err)}`);
  else if (!r.ok && !r.out.trim()) log("The main checkout's node_modules wasn't brought up to its lock (stopped, or waited too long for another refresh).");
  return r.ok && !missing;
}

const runDirectly = (): boolean => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(SELF);
  } catch {
    return false;
  }
};
if (runDirectly()) {
  const args = process.argv.slice(2);
  if (args[0] === '--locked') {
    const [, main, ...dirs] = args;
    const common = (await commonDir(main))!;
    let ok = true;
    for (const dir of dirs) {
      try {
        ok = (await refreshOne(main, dir, common, (l) => console.log(l))) && ok;
      } catch (e) {
        console.log(`${path.relative(main, dir) || '.'}: ${(e as Error).message}`);
        ok = false;
      }
    }
    process.exit(ok ? 0 : 1);
  }
  const [main, ...dirs] = args;
  if (!main) {
    console.error('Usage: node runner/src/main-installs.ts <main checkout> [folder...]');
    process.exit(2);
  }
  process.exit((await refreshMainInstalls(path.resolve(main), dirs.length ? { dirs, strict: true } : {})) ? 0 : 1);
}
