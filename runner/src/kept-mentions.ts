// Whether some text is about work kept in a pool's folders (Pool.folders):
// it names a path inside one, or a repo that is checked out under one. A
// council (runner/council.ts) asks before it sends a question to other
// models. Its seats are picked by the asking thread's own folder, and on 22
// Dec 2026 two councils asked from an unrelated folder, about a private
// repo's pull request, put that repo's diff in front of logins outside the
// pool its folder is kept for.
//
// It guards against an accident by an honest user or agent, not someone set
// on getting round it: ordinary ways to write a path or a repo's address.
//
// It only ever reads: folder listings and each checkout's git config, never
// git itself, so nothing a repo's config names is run. All of it is
// asynchronous, with limits on how many folders, how big a file and how
// long. When one is hit, or something can't be read, it says so
// (`incomplete`) rather than answering "none". One limit is not said: a
// checkout more than DEPTH folders under a kept folder isn't found by its
// repo's name (its path still is), as every deep folder would otherwise
// stop every council.
import { constants } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

type KeptFolder = { poolId: string; folder: string };

// path: a path in a kept folder, or in a worktree of a repo kept in one.
// repo: one checked out under a kept folder. holds: the thread's own
// checkout has a kept folder inside it, so a copy of it would too.
// poolIds: whose folders it is under. Two only for a repo checked out under
// both: a path or a folder in two pools' folders is a mention for each.
// folder: the kept folder, and `at` where the thing is, a folder a thread
// could work in. worktree: the path isn't in the kept folder itself.
export type KeptMention = { kind: 'path' | 'repo' | 'holds'; said: string; poolIds: string[]; folder: string; at: string; worktree?: true };

export type KeptMentions = { mentions: KeptMention[]; incomplete?: string };

export type KeptMentionsOptions = {
  text: string;
  folders: readonly KeptFolder[];
  // The thread's own folders: checked like a path in the text, and so is the
  // whole checkout around each. Its repo is the user's own when that isn't
  // kept, so its name in the text says nothing about a kept copy of it.
  own?: readonly string[];
  // Folders of the user's projects: a repo checked out at one is their own in
  // the same way.
  projects?: readonly string[];
  // What `../x` and `work/x` in the text are relative to.
  cwd?: string;
  home?: string;
  timeoutMs?: number;
  maxFolders?: number;
};

const TIMEOUT_MS = 8_000;
// Every worktree under a kept folder is looked through too: about 10,000
// folders in Mike's, in a third of a second (24 Dec 2026).
const MAX_FOLDERS = 60_000;
const MAX_TEXT_CHARS = 100_000;
const MAX_PATHS = 500;
// A real config is a few KB; one of a repo with thousands of branches, more.
const MAX_CONFIG_BYTES = 2 * 1024 * 1024;
// How far under a kept folder a checkout is looked for: <kept>/pr1/app is 2.
const DEPTH = 4;
const AT_ONCE = 32;
// Installed packages and build output: thousands of folders, and some a
// tool made that can't be read. One that is itself a checkout still counts.
const NOT_LOOKED_IN = new Set(['node_modules', '.venv', 'venv', '__pycache__', 'target', 'build', 'dist', 'out', 'DerivedData', 'Pods', '.next', '.cache', '.gradle', '.turbo']);
// Case doesn't tell two folders apart on a Mac's or Windows' usual disk.
const FOLDS_CASE = process.platform === 'darwin' || process.platform === 'win32';

type Root = KeptFolder & { lexical: string; real: string };

class Incomplete extends Error {}
// A folder that can't be looked in at all.
class Shut extends Incomplete {}

function codeOf(e: unknown): string {
  return (e as NodeJS.ErrnoException)?.code ?? String(e);
}

function isGone(e: unknown): boolean {
  // ELOOP: a link that only leads to itself, so there is nothing there.
  return ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(codeOf(e));
}

function same(p: string): string {
  return FOLDS_CASE ? p.toLowerCase() : p;
}

function undefinedIfShut(e: unknown): undefined {
  if (e instanceof Shut) return undefined;
  throw e;
}

function isInside(file: string, dir: string): boolean {
  const f = same(file);
  const d = same(dir);
  return f === d || f.startsWith(d.endsWith(path.sep) ? d : d + path.sep);
}

function escapeForRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

// A folder as a text may spell it: on Windows with either slash.
function spelling(dir: string): string {
  const re = escapeForRegex(dir);
  return process.platform === 'win32' ? re.replace(/\\[\\/]/g, () => '[\\\\/]') : re;
}

function expandHome(p: string, home: string): string {
  return p.replace(/^(?:~|\$HOME|\$\{HOME\})(?=$|[\\/])/, () => home);
}

// Where a path really is: links and `..` followed as the disk has them, for
// as much of it as exists, and the rest as written.
async function realPath(p: string): Promise<string> {
  let head = p;
  let rest = '';
  for (;;) {
    try {
      return path.resolve(await fsp.realpath(head), rest);
    } catch {
      // The top of a drive or a network share that isn't there.
      if (head === path.parse(head).root) return path.resolve(p);
      const above = head.replace(/[\\/]+[^\\/]*[\\/]*$/, '') || path.parse(p).root;
      const up = /^[A-Za-z]:$/.test(above) ? above + path.sep : above;
      if (up === head) return path.resolve(p);
      rest = path.join(head.slice(up.length).replace(/^[\\/]+/, ''), rest);
      head = up;
    }
  }
}

// The places a path written with `..` could be. Windows takes `link\..` out of
// a path before it looks, so there it is beside the link; Git Bash, which
// models run there, follows the link first, as other systems do. So on
// Windows it is both, but Git Bash can't go up from a folder that isn't there.
async function realPaths(p: string): Promise<string[]> {
  const found = await realPath(p);
  if (process.platform !== 'win32') return [found];
  let followed = path.parse(p).root;
  const parts = p.slice(followed.length).split(/[\\/]+/);
  if (!parts.includes('..')) return [found];
  for (const part of parts) {
    if (part !== '..') {
      followed = path.join(followed, part);
      continue;
    }
    const real = await fsp.realpath(followed).catch(() => undefined);
    if (real === undefined) return [found];
    followed = path.dirname(real);
  }
  return [...new Set([found, await realPath(followed)])];
}

// The kept folder that has `file`: the deepest, as poolForFolder picks. More
// than one when two pools keep that same folder.
function rootsOf(file: string, roots: readonly Root[]): Root[] {
  const depth = (r: Root) => Math.max(0, ...[r.lexical, r.real].filter((dir) => isInside(file, dir)).map((dir) => dir.length));
  const deepest = Math.max(0, ...roots.map(depth));
  return deepest ? roots.filter((r) => depth(r) === deepest) : [];
}

// ------------------------------------------------------------------ paths

const PATH_START = String.raw`(?:~|\$HOME|\$\{HOME\}|\.\.?)?/|[A-Za-z]:[\\/]`;
const QUOTED = new RegExp(String.raw`(["'${'`'}])((?:${PATH_START})[^\n]{0,1000}?)\1`, 'gu');
const BARE = new RegExp(String.raw`(?<![\p{L}\p{N}_.~/}-])(?:${PATH_START})(?:\\ |[^\s"'${'`'}<>|*?]){0,1000}`, 'gu');

// The paths a text names, as written: absolute, from the home folder, or
// relative ones that say so (`../x`).
function pathsIn(text: string, roots: readonly Root[], home: string): string[] {
  const out = new Set<string>();
  const add = (p: string) => out.add(p.replace(/\\ /g, ' '));
  for (const m of text.matchAll(QUOTED)) add(m[2]!);
  for (const m of text.matchAll(BARE)) add(m[0].replace(/[),.;:!\]}]+$/, ''));
  for (const p of ['~', '$HOME']) if (new RegExp(`(?<![\\w./~-])${escapeForRegex(p)}(?![\\w/~-])`, 'u').test(text)) out.add(p);
  // A kept folder with a space in its name, written with no quotes: looked
  // for by its own spellings.
  const plain = text.replace(/\\ /g, ' ');
  for (const root of roots) {
    const spelled = new Set([root.folder, root.lexical, root.real]);
    for (const dir of [root.lexical, root.real]) if (isInside(dir, home)) for (const h of ['~', '$HOME', '${HOME}']) spelled.add(h + dir.slice(home.length));
    for (const dir of spelled) {
      const re = new RegExp(`(?<![\\p{L}\\p{N}_.~-])${spelling(dir.replace(/[\\/]+$/, ''))}(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}_])([\\\\/][^\\s"'\`<>|*?]{0,1000})?`, FOLDS_CASE ? 'giu' : 'gu');
      for (const m of plain.matchAll(re)) out.add(m[0].replace(/[),.;:!\]}]+$/, ''));
    }
  }
  return [...out];
}

// Words with a slash in them and nothing that says they are a path:
// `work/app/x.ts`, and just as well `and/or`. Only one that leads somewhere
// real counts (leadsSomewhere).
const RELATIVE = /(?<![\p{L}\p{N}_.~/@:}-])[\p{L}\p{N}_][\p{L}\p{N}_.-]*\/[^\s"'`<>|*?()[\],;]*/gu;

// The same in quotes, which may have spaces.
const RELATIVE_QUOTED = /(["'`])([\p{L}\p{N}_][^\n"'`/]{0,200}\/[^\n"'`]{0,800})\1/gu;

function relativeIn(text: string, roots: readonly Root[], cwd: string): string[] {
  const plain = text.replace(/\\ /g, ' ');
  const found = [...plain.matchAll(RELATIVE)].map((m) => m[0]);
  for (const m of plain.matchAll(RELATIVE_QUOTED)) found.push(m[2]!);
  // A kept folder with a space in its name, with no quotes.
  for (const root of roots) {
    for (const dir of new Set([root.lexical, root.real])) {
      const rel = isInside(dir, cwd) ? path.relative(cwd, dir) : '';
      if (!rel.includes(' ')) continue;
      for (const m of plain.matchAll(new RegExp(`(?<![\\p{L}\\p{N}_.~/-])${spelling(rel)}[\\\\/][^\\s"'\`<>|*?]{0,1000}`, FOLDS_CASE ? 'giu' : 'gu'))) found.push(m[0]);
    }
  }
  return [...new Set(found.map((x) => x.replace(/(?::\d+){1,2}$|#.*$/, '').replace(/[.:!}]+$/, '')))];
}

async function isThere(file: string): Promise<boolean> {
  return fsp.lstat(file).then(() => true, () => false);
}

// Whether `file`, in a kept folder, is more than two words that happen to
// spell its name ("work/life" from the folder above ~/work): it is the kept
// folder itself, or the first thing under it is there. Or starts a name with
// a space in it that is, as what follows a space was left off.
async function leadsSomewhere(file: string, root: Root): Promise<boolean> {
  const top = isInside(file, root.real) ? root.real : root.lexical;
  const first = path.relative(top, file).split(path.sep)[0];
  if (!first || (await isThere(path.join(top, first)))) return true;
  return (await fsp.readdir(top).catch(() => [])).some((name) => same(name).startsWith(same(`${first} `)));
}

// The folder a thread could work in for `file`: the checkout it is in, else
// the kept folder itself.
async function workFolder(file: string, root: Root): Promise<string> {
  const top = isInside(file, root.lexical) ? root.lexical : root.real;
  for (let dir = file; isInside(dir, top); dir = path.dirname(dir)) {
    try {
      await fsp.lstat(path.join(dir, '.git'));
      return dir;
    } catch {
      // Not the top of one.
    }
    if (dir === path.dirname(dir)) break;
  }
  return top;
}

// ------------------------------------------------------------------ repos

// Every remote's address in a git config, and each initialised submodule's.
// Files it includes aren't followed. Read a line at a time with no pattern
// that can go back over it: a config is somebody else's file.
export function remoteUrls(config: string): string[] {
  const out: string[] = [];
  let section = '';
  for (const raw of config.split('\n')) {
    let line = raw.trim();
    if (line.startsWith('[')) {
      const end = line.indexOf(']');
      section = line.slice(1, end < 0 ? undefined : end).trim().split(/[\s"]/, 1)[0]!.toLowerCase();
      line = end < 0 ? '' : line.slice(end + 1).trim();
    }
    if (section !== 'remote' && section !== 'submodule') continue;
    const eq = line.indexOf('=');
    if (eq < 0 || !['url', 'pushurl'].includes(line.slice(0, eq).trim().toLowerCase())) continue;
    const value = line.slice(eq + 1).trim();
    const url = value.startsWith('"') ? value.slice(1).split('"', 1)[0]! : value.split(/[#;]/, 1)[0]!.trim();
    if (url) out.push(url);
  }
  return out;
}

// A repo's address read out of a word: `host` when it says one, and what
// comes after it, small letters ("acme/app/pull/7").
type Address = { host?: string; rest: string };

const GITHUB = /(?:^|\.)github(?:usercontent)?\.com$/;
// `github.com-work`: a second login's name for the host, in ~/.ssh/config.
const HOST_ALIAS = /^((?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^/@:]*@)?(?:github\.com|gitlab\.com|bitbucket\.org))[-_][\w.-]*(?=[:/])/;
// `github.work`: another, or a company's own GitHub. Which isn't known.
const SOME_GITHUB = /(?:^|\.)github\./;

function readAddress(word: string, labelled = false): Address | undefined {
  // `pr:https://...`: from the link on.
  const link = /(?:https?|ssh|git(?:\+ssh)?):\/\//i.exec(word)?.index ?? 0;
  const w = word.slice(link).toLowerCase().replace(HOST_ALIAS, '$1');
  const named = (host: string, rest: string): Address => {
    const gh = GITHUB.test(host);
    const at = rest.replace(/^\/+/, '');
    if (!gh && SOME_GITHUB.test(host)) return { rest: at };
    return { host: gh ? 'github.com' : host.replace(/^www\./, ''), rest: gh ? at.replace(/^repos\//, '') : at };
  };
  // A path of GitHub's API, as `gh api` takes it.
  if (/^\/repos\/[^/]+\/[^/]/.test(w)) return { rest: w.slice('/repos/'.length) };
  const url = /^([a-z][a-z0-9+.-]*):\/\/(?:[^/@]*@)?([^/:@]+)(?::\d*)?\/(.+)$/.exec(w);
  if (url) return url[1] === 'file' ? undefined : named(url[2]!, url[3]!);
  if (/^[/\\.~$@]|^[a-z]:[\\/]/.test(w)) return undefined;
  const hosted = /^(?:[\w.-]+@)?([\w-]+(?:\.[\w-]+)*\.[a-z]{2,})(?::\d+(?=\/))?[:/](.+)$/.exec(w);
  if (hosted) return named(hosted[1]!, hosted[2]!);
  // `repo:acme/app`, or a name of the user's own for a host in ~/.ssh/config:
  // which host isn't said.
  const label = /^([\w.-]+@)?[\w.-]{2,}:(?!\/\/)(.+)$/.exec(w);
  // `pr:github.com/acme/app` still says which.
  if (label && !label[1] && !labelled) return readAddress(label[2]!, true);
  return { rest: (label ? label[2]! : w).replace(/^repos\//, '') };
}

export type Repo = { host?: string; name: string };

// The repo a remote's address is of; undefined for a folder on this disk or
// an address with no owner.
export function repoOf(url: string): Repo | undefined {
  const a = readAddress(url.trim());
  const name = a?.rest.replace(/\/+$/, '').replace(/\.git$/, '');
  return a && name && /^[^\s/]+(?:\/[^\s/]+)+$/.test(name) ? { ...(a.host ? { host: a.host } : {}), name } : undefined;
}

// Two words with a slash that are only ever prose.
const PROSE = /^(?:and\/or|either\/or|he\/she|she\/he|his\/her|s\/he|yes\/no|on\/off|true\/false|pass\/fail|read\/write|input\/output|client\/server|before\/after|win\/loss|ci\/cd|tcp\/ip|w\/o|n\/a|\w\/\w|\d+\/\d+)$/;

// The addresses in a text that could name a repo: links, ssh and git@ forms,
// `-R owner/repo`, `--repo=host/owner/repo`, `owner/repo#12`, or bare. Not a
// package (`@owner/repo`), nor a path that says it is one.
export function addressesIn(text: string): Address[] {
  const out: Address[] = [];
  const add = (word: string) => {
    const a = readAddress(word);
    if (a && /^[\w.-]+\/[\w.-]/.test(a.rest)) out.push(a);
  };
  // What `gh` is told is a repo is one, whatever it spells.
  const rest = text.replace(/(?<![\w-])(?:-R[\s=]*|--repo[\s=]+)["'`]?([\w.:/@-]+\/[\w.-]+)/g, (_, repo: string) => {
    add(repo.replace(/\.+$/, ''));
    return ' ';
  });
  for (const m of rest.matchAll(/[\p{L}\p{N}_.~$@:/\\+#-]+/gu)) {
    const bare = m[0].replace(/^[:+#-]+/, '');
    const marks = /^_*/.exec(bare)![0].length;
    const said = bare.slice(marks);
    // A repo's name can end in `-` or `_`, and in a link or a path of GitHub's
    // API that is what it is.
    // Not the `_` of `_acme/app_`, in italics, nor, for bare words, the end of
    // a longer run in italics or a dash.
    const link = said.includes('://') || /^\/?repos\/[^/]+\/[^/]/i.test(said) || readAddress(said)?.host !== undefined;
    let word = said.replace(link ? /[.:#]+$/ : /[.:#-]+$/, '');
    if (marks) word = word.replace(new RegExp(`_{1,${Math.min(marks, 3)}}$`), '').replace(/[.:#]+$/, '');
    else if (!link && word.endsWith('_') && /(?:^|[\s(*])_[^\s_][^\n]*$/.test(rest.slice(Math.max(0, m.index - 300), m.index))) word = word.replace(/_+$/, '');
    if (word.includes('/') && !PROSE.test(word.toLowerCase())) add(word);
  }
  return out;
}

export function namesRepo(addresses: readonly Address[], repo: Repo): boolean {
  return addresses.some((a) => {
    if (a.host && repo.host && a.host !== repo.host) return false;
    if (!a.rest.startsWith(repo.name)) return false;
    // `.git`, `/pull/7`, `#12`, `@main`, or the end: not `app-two` or `app.js`.
    return /^(?:\.git)?\.*(?![\w.-])/.test(a.rest.slice(repo.name.length));
  });
}

async function readIfThere(file: string): Promise<string | undefined> {
  let handle;
  try {
    // Not waiting on a pipe somebody left there.
    handle = await fsp.open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const stat = await handle.stat();
    if (!stat.isFile()) return undefined;
    if (stat.size > MAX_CONFIG_BYTES) throw new Incomplete(`${file} is too big to check`);
    return await handle.readFile('utf8');
  } catch (e) {
    if (e instanceof Incomplete) throw e;
    if (isGone(e)) return undefined;
    throw new Incomplete(`${file} couldn't be read (${codeOf(e)})`);
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

// A checkout: its top, and the git folder that has its config, which for a
// worktree is its main checkout's.
type Checkout = { top: string; common: string };

// The checkout whose top is `dir`, following a worktree's or submodule's
// `.git` file. Undefined when there is none.
async function checkoutAt(dir: string): Promise<Checkout | undefined> {
  const dotGit = path.join(dir, '.git');
  let stat;
  try {
    stat = await fsp.stat(dotGit);
  } catch (e) {
    if (isGone(e)) return undefined;
    throw new Shut(`${dotGit} couldn't be read (${codeOf(e)})`);
  }
  // Really where it is: git writes the path a worktree was made by, which may
  // go through a link.
  if (stat.isDirectory()) return { top: dir, common: await realPath(dotGit) };
  const line = (await readIfThere(dotGit))?.split('\n').find((l) => l.startsWith('gitdir:'));
  const to = line?.slice('gitdir:'.length).trim();
  if (!to) return undefined;
  const gitDir = path.resolve(dir, to);
  const common = (await readIfThere(path.join(gitDir, 'commondir')))?.trim();
  return { top: dir, common: await realPath(common ? path.resolve(gitDir, common) : gitDir) };
}

// The checkout `file` is in, looking up from it. `pastShut`: a folder that
// can't be looked in is passed over.
async function checkoutAround(file: string, seen: Map<string, Promise<Checkout | undefined>>, pastShut = false): Promise<Checkout | undefined> {
  for (let dir = file; ; dir = path.dirname(dir)) {
    let at = seen.get(dir);
    if (!at) seen.set(dir, (at = checkoutAt(dir)));
    const found = await (pastShut ? at.catch(undefinedIfShut) : at);
    if (found || dir === path.dirname(dir)) return found;
  }
}

// A checkout's main one: itself, unless it is a worktree. A bare repo's
// worktrees have only its git folder.
function mainOf(c: Checkout): string {
  return path.basename(c.common) === '.git' ? path.dirname(c.common) : c.common;
}

async function reposOf(gitDir: string): Promise<Repo[]> {
  return remoteUrls((await readIfThere(path.join(gitDir, 'config'))) ?? '').flatMap((url) => repoOf(url) ?? []);
}

// The repos of a checkout's initialised submodules, and of theirs: git keeps
// each one's config in a folder of its name (`libs/thing` is two) under
// `modules` in its parent's git folder.
async function submodulesIn(modules: string, visit: () => void, deeper = 6): Promise<Repo[]> {
  const out: Repo[] = [];
  for (const e of await list(modules)) {
    if (!e.isDirectory()) continue;
    visit();
    const at = path.join(modules, e.name);
    const isGit = (await list(at)).some((x) => x.name === 'config');
    if (isGit) out.push(...(await reposOf(at)));
    if (deeper > 0) out.push(...(await submodulesIn(isGit ? path.join(at, 'modules') : at, visit, deeper - 1)));
  }
  return out;
}

async function list(dir: string) {
  try {
    return await fsp.readdir(dir, { withFileTypes: true });
  } catch (e) {
    if (isGone(e)) return [];
    throw new Incomplete(`${dir} couldn't be read (${codeOf(e)})`);
  }
}

// Every repo checked out under a kept folder, with where: one inside another
// too, as an ordinary clone in its vendor/ is no submodule.
// `read`: the repos of each git folder read so far, as worktrees share one.
async function reposUnder(root: Root, visit: () => void, read: Map<string, Promise<Repo[]>>): Promise<{ repo: Repo; dir: string }[]> {
  const out: { repo: Repo; dir: string }[] = [];
  const take = async (dir: string, checkout: Checkout | undefined) => {
    if (!checkout) return;
    const { common } = checkout;
    let repos = read.get(common);
    if (!repos) read.set(common, (repos = Promise.all([reposOf(common), submodulesIn(path.join(common, 'modules'), visit)]).then((x) => x.flat())));
    for (const repo of await repos) out.push({ repo, dir });
  };
  type Next = { dir: string; depth: number; within?: boolean };
  // within: in a checkout, whose folders are mostly its own code. The deepest
  // are only asked whether they are one, not read.
  const look = async ({ dir, depth, within }: Next): Promise<Next[]> => {
    visit();
    if (within && depth === DEPTH) {
      await take(dir, await checkoutAt(dir));
      return [];
    }
    const entries = await list(dir);
    const checkout = entries.some((e) => e.name === '.git') ? await checkoutAt(dir) : undefined;
    await take(dir, checkout);
    const next: Next[] = [];
    for (const e of entries) {
      if (e.name === '.git') continue;
      const at = path.join(dir, e.name);
      if (NOT_LOOKED_IN.has(e.name)) await take(at, await checkoutAt(at).catch(undefinedIfShut));
      // A link to a checkout counts as one here. Any other isn't followed:
      // it could lead anywhere.
      else if (e.isSymbolicLink()) await take(at, await checkoutAt(at));
      // A bare clone (app.git).
      else if (e.isDirectory() && e.name.toLowerCase().endsWith('.git')) await take(at, { top: at, common: at });
      else if (e.isDirectory() && depth < DEPTH) next.push({ dir: at, depth: depth + 1, within: within || Boolean(checkout) });
    }
    return next;
  };
  let left: Next[] = [{ dir: root.real, depth: 0 }];
  while (left.length) {
    const now = left.splice(0, AT_ONCE);
    left = left.concat((await Promise.all(now.map((x) => look(x)))).flat());
  }
  return out;
}

// ---------------------------------------------------------------- the check

// `%2F` and the like as what they stand for, a run at a time, so one that
// isn't text doesn't cost the rest.
function decoded(text: string): string {
  return text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

async function find(o: KeptMentionsOptions, stopped: () => boolean): Promise<KeptMention[]> {
  const home = o.home ?? os.homedir();
  const cwd = o.cwd ?? home;
  const at = (p: string) => path.resolve(cwd, expandHome(p, home));
  if (o.text.length > MAX_TEXT_CHARS) throw new Incomplete('it is too long to check');
  const roots: Root[] = [];
  for (const f of o.folders) {
    if (!f.folder.trim()) continue;
    const lexical = at(f.folder.trim());
    roots.push({ ...f, lexical, real: await realPath(lexical) });
  }
  const mentions: KeptMention[] = [];
  const add = (m: KeptMention) => {
    // A repo in two pools' folders may go to either's logins. A place in both
    // may not: what is read or copied there is each one's.
    const had = mentions.find((x) => x.kind === m.kind && x.said === m.said && (m.kind === 'repo' || x.poolIds[0] === m.poolIds[0]));
    if (!had) mentions.push(m);
    else had.poolIds = [...new Set([...had.poolIds, ...m.poolIds])];
  };
  const seen = new Map<string, Promise<Checkout | undefined>>();
  const addPath = async (said: string, file: string, worktree = false) => {
    for (const root of rootsOf(file, roots)) add({ kind: 'path', said, poolIds: [root.poolId], folder: root.folder, at: await workFolder(file, root), ...(worktree ? { worktree: true as const } : {}) });
  };
  // `file`, and the repo it is a worktree of. A folder that can't be looked
  // in is no use to a model run here either, but one whose git files can't be
  // read may be anyone's.
  const addWithMain = async (said: string, file: string) => {
    await addPath(said, file);
    const around = await checkoutAround(file, seen, true);
    if (around) await addPath(said, mainOf(around), true);
  };

  // The thread's own folder. A copy of it is of the whole checkout around it.
  const theirs: Repo[] = [];
  const ownRepos = async (checkout: Checkout) => {
    if (rootsOf(checkout.top, roots).length || rootsOf(mainOf(checkout), roots).length) return;
    theirs.push(...(await reposOf(checkout.common)));
  };
  for (const said of o.own ?? []) {
    const file = await realPath(at(said));
    await addPath(said, at(said));
    await addPath(said, file);
    const around = await checkoutAround(file, seen);
    if (!around) continue;
    const { top } = around;
    await addPath(said, top);
    await addPath(said, mainOf(around), true);
    for (const root of roots) {
      // In a worktree it is at the same place as in the main checkout.
      const main = mainOf(around);
      const inMain = isInside(root.real, main) && root.real !== main;
      const here = isInside(root.real, top) ? root.real : inMain ? path.join(top, path.relative(main, root.real)) : undefined;
      if (here && !isInside(top, root.real) && (await isThere(here))) add({ kind: 'holds', said, poolIds: [root.poolId], folder: root.folder, at: root.real });
    }
    await ownRepos(around);
  }

  const text = decoded(o.text).replace(/\\\//g, '/');
  // Windows takes either slash, so there paths are read as if all were `/`.
  // `\ ` is a space in a name, or the end of a folder's: read both ways. A
  // repo's address is read from the text as it is.
  const readings = process.platform === 'win32' ? [text.replace(/\\(?! )/g, '/'), text.replaceAll('\\', '/')] : [text];
  const named = [...new Set(readings.flatMap((t) => pathsIn(t, roots, home)))];
  if (named.length > MAX_PATHS) throw new Incomplete(`it names more than ${MAX_PATHS} paths`);
  for (const said of named) {
    if (stopped()) return mentions;
    // A network share on Windows, which only looking at would connect to.
    if (process.platform === 'win32' && /^[\\/]{2}/.test(said)) continue;
    const raw = expandHome(said, home);
    await addPath(said, at(said));
    // Not resolved first: `link/..` is wherever the link goes.
    for (const file of await realPaths(path.isAbsolute(raw) ? raw : `${cwd}${path.sep}${raw}`)) await addWithMain(said, file);
  }
  // Most start with nothing that is in the folder, so that is looked up once
  // for each first word.
  const starts = new Map<string, boolean>();
  for (const said of new Set(readings.flatMap((t) => relativeIn(t, roots, cwd)))) {
    if (stopped()) return mentions;
    const first = said.split('/')[0]!;
    if (!starts.has(first)) starts.set(first, await isThere(path.join(cwd, first)));
    if (!starts.get(first)) continue;
    for (const file of await realPaths(`${cwd}${path.sep}${said}`)) {
      const root = rootsOf(file, roots)[0];
      if (!root || (await leadsSomewhere(file, root))) await addWithMain(said, file);
    }
  }

  const addresses = addressesIn(text);
  if (!addresses.length) return mentions;
  for (const dir of o.projects ?? []) {
    // One that can't be read only leaves its repo counted as kept.
    const checkout = await checkoutAt(await realPath(at(dir))).catch(() => undefined);
    if (checkout) await ownRepos(checkout).catch(() => undefined);
  }
  const isTheirs = (r: Repo) => theirs.some((x) => x.name === r.name && (!x.host || !r.host || x.host === r.host));
  let visited = 0;
  const visit = () => {
    if (stopped()) throw new Incomplete('it took too long');
    if (++visited > (o.maxFolders ?? MAX_FOLDERS)) throw new Incomplete(`there are more than ${o.maxFolders ?? MAX_FOLDERS} folders to look through`);
  };
  const read = new Map<string, Promise<Repo[]>>();
  for (const root of roots) {
    for (const { repo, dir } of await reposUnder(root, visit, read)) {
      // One in a kept folder inside this one is that folder's.
      if (namesRepo(addresses, repo) && !isTheirs(repo) && rootsOf(dir, roots).includes(root)) add({ kind: 'repo', said: repo.name, poolIds: [root.poolId], folder: root.folder, at: dir });
    }
  }
  return mentions;
}

/** What `text` names that is kept in one of `folders`. Never throws. */
export async function findKeptMentions(o: KeptMentionsOptions): Promise<KeptMentions> {
  if (!o.folders.length) return { mentions: [] };
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<KeptMentions>((resolve) => {
    timer = setTimeout(() => {
      stopped = true;
      resolve({ mentions: [], incomplete: 'it took too long' });
    }, o.timeoutMs ?? TIMEOUT_MS);
  });
  const found = find(o, () => stopped).then(
    (mentions): KeptMentions => ({ mentions }),
    (e: unknown): KeptMentions => ({ mentions: [], incomplete: e instanceof Incomplete ? e.message : `the check failed (${codeOf(e)})` }),
  );
  try {
    return await Promise.race([found, late]);
  } finally {
    clearTimeout(timer);
  }
}
