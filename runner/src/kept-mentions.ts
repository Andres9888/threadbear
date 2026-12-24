// Whether some text is about work kept in a pool's folders (Pool.folders):
// it names a path inside one, or a repo that is checked out under one. A
// council (runner/council.ts) asks before it sends a question to other
// models. Its seats are picked by the asking thread's own folder, and on 22
// Dec 2026 two councils asked from an unrelated folder, about a private
// repo's pull request, put that repo's diff in front of logins outside the
// pool its folder is kept for.
//
// It only ever reads: folder listings and each checkout's git config, never
// git itself, so nothing a repo's config names is run. All of it is
// asynchronous, with limits on how deep, how many folders and how long. When
// a limit is hit it says so (`incomplete`) rather than answering "none".
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { repoKey } from './move-git.ts';

export type KeptFolder = { poolId: string; folder: string };

// poolIds: whose folders it is under (a repo may be checked out under two).
// folder: the kept folder, and `at` where the thing is, a folder a thread
// could work in.
export type KeptMention = { kind: 'path' | 'repo'; said: string; poolIds: string[]; folder: string; at: string };

export type KeptMentions = { mentions: KeptMention[]; incomplete?: string };

export type KeptMentionsOptions = {
  text: string;
  folders: readonly KeptFolder[];
  // Paths to check besides the ones in the text (the thread's own folder).
  paths?: readonly string[];
  // What `../x` in the text is relative to.
  cwd?: string;
  home?: string;
  timeoutMs?: number;
  maxFolders?: number;
};

const TIMEOUT_MS = 8_000;
const MAX_FOLDERS = 20_000;
const MAX_TEXT_CHARS = 100_000;
const MAX_PATHS = 500;
// How far under a kept folder a checkout is looked for: <kept>/pr1/app is 2.
const DEPTH = 4;
// Under a kept folder that is itself a checkout, whose folders are mostly
// its own code.
const DEPTH_IN_CHECKOUT = 2;
const AT_ONCE = 32;
// Case doesn't tell two folders apart on a Mac's or Windows' usual disk.
const FOLDS_CASE = process.platform === 'darwin' || process.platform === 'win32';

type Root = KeptFolder & { lexical: string; real: string };

class Incomplete extends Error {}

function codeOf(e: unknown): string {
  return (e as NodeJS.ErrnoException)?.code ?? String(e);
}

function isGone(e: unknown): boolean {
  return ['ENOENT', 'ENOTDIR'].includes(codeOf(e));
}

function same(p: string): string {
  return FOLDS_CASE ? p.toLowerCase() : p;
}

function isInside(file: string, dir: string): boolean {
  const f = same(file);
  const d = same(dir);
  return f === d || f.startsWith(d.endsWith(path.sep) ? d : d + path.sep);
}

function escapeForRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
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
      const above = head.replace(/[\\/]+[^\\/]*[\\/]*$/, '') || path.parse(p).root;
      const up = /^[A-Za-z]:$/.test(above) ? above + path.sep : above;
      if (up === head) return path.resolve(p);
      rest = path.join(head.slice(up.length).replace(/^[\\/]+/, ''), rest);
      head = up;
    }
  }
}

// The kept folder that has `file`: the deepest, as poolForFolder picks.
function rootOf(file: string, roots: readonly Root[]): Root | undefined {
  let best: { root: Root; length: number } | undefined;
  for (const root of roots) {
    for (const dir of [root.lexical, root.real]) {
      if (isInside(file, dir) && (!best || dir.length > best.length)) best = { root, length: dir.length };
    }
  }
  return best?.root;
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
      const re = new RegExp(`(?<![\\p{L}\\p{N}_.~-])${escapeForRegex(dir.replace(/[\\/]+$/, ''))}(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}_])([\\\\/][^\\s"'\`<>|*?]{0,1000})?`, FOLDS_CASE ? 'giu' : 'gu');
      for (const m of plain.matchAll(re)) out.add(m[0].replace(/[),.;:!\]}]+$/, ''));
    }
  }
  return [...out];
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

// Every remote's address in a git config, and each submodule's. Files it
// includes aren't followed.
export function remoteUrls(config: string): string[] {
  const out: string[] = [];
  let section = '';
  for (const line of config.split(/\r?\n/)) {
    const head = /^\s*\[\s*([A-Za-z0-9.-]+)/.exec(line);
    if (head) section = head[1]!.toLowerCase();
    if (section !== 'remote' && section !== 'submodule') continue;
    const m = /(?:^|\])\s*(?:push)?url\s*=\s*(.+?)\s*$/i.exec(line);
    if (m) out.push(m[1]!.replace(/^"(.*)"$/, '$1'));
  }
  return out;
}

// "owner/repo", small letters, from a remote's address in any of git's
// forms; undefined for a folder on this disk or an address with no owner.
export function repoName(url: string): string | undefined {
  if (/^(?:[/\\.~]|file:|[A-Za-z]:[\\/])/i.test(url)) return undefined;
  const key = repoKey(url);
  const name = key.slice(key.indexOf('/') + 1).replace(/^\/+/, '');
  return key.includes('/') && /^[^\s/]+(?:\/[^\s/]+)+$/.test(name) ? name : undefined;
}

// Whether a text names a repo, by its owner and name together: in an
// address (https, ssh, git@), `-R owner/repo`, `owner/repo#12`, or bare. Not
// a package (`@owner/repo`), nor a folder of that name on the way through a
// local path.
export function namesRepo(text: string, repo: string): boolean {
  const re = new RegExp(`(?:(?<![\\w.@-])|(?<=(?:^|\\s)-R))${escapeForRegex(repo)}(?:\\.git)?(?![\\w-]|\\.\\w)`, 'gi');
  for (const m of text.matchAll(re)) {
    if (m.index === 0 || text[m.index - 1] !== '/') return true;
    const before = /[^\s"'`<>()[\]]*$/.exec(text.slice(Math.max(0, m.index - 300), m.index - 1))![0];
    if (/^file:/i.test(before)) continue;
    if (before.includes('://') || /(?:^|\/)repos$/i.test(before) || /(?:^|[/@])(?:[\w-]+\.)+[a-z]{2,}$/i.test(before)) return true;
  }
  return false;
}

async function readIfThere(file: string): Promise<string | undefined> {
  try {
    return await fsp.readFile(file, 'utf8');
  } catch (e) {
    if (isGone(e)) return undefined;
    throw new Incomplete(`${file} couldn't be read (${codeOf(e)})`);
  }
}

// The git config of the checkout whose top is `dir`, following a
// worktree's or submodule's `.git` file. Undefined when there is none.
async function configOf(dir: string): Promise<string | undefined> {
  const dotGit = path.join(dir, '.git');
  const kind = await fsp.stat(dotGit).catch(() => undefined);
  if (!kind) return undefined;
  if (kind.isDirectory()) return readIfThere(path.join(dotGit, 'config'));
  const link = await readIfThere(dotGit);
  const to = /^gitdir:\s*(.+?)\s*$/m.exec(link ?? '')?.[1];
  if (!to) return undefined;
  const gitDir = path.resolve(dir, to);
  const common = (await readIfThere(path.join(gitDir, 'commondir')))?.trim();
  return readIfThere(path.join(common ? path.resolve(gitDir, common) : gitDir, 'config'));
}

// Every repo checked out under a kept folder, with where. A checkout isn't
// looked inside, but for a kept folder that is one itself.
async function reposUnder(root: Root, o: { visit: () => void }): Promise<{ repo: string; dir: string }[]> {
  const out: { repo: string; dir: string }[] = [];
  const take = async (dir: string, config: Promise<string | undefined>) => {
    for (const url of remoteUrls((await config) ?? '')) {
      const repo = repoName(url);
      if (repo) out.push({ repo, dir });
    }
  };
  const look = async (dir: string, depth: number, deepest: number): Promise<{ dir: string; depth: number; deepest: number }[]> => {
    o.visit();
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (e) {
      if (isGone(e)) return [];
      throw new Incomplete(`${dir} couldn't be read (${codeOf(e)})`);
    }
    const checkout = entries.some((e) => e.name === '.git');
    if (checkout) await take(dir, configOf(dir));
    if (checkout && depth > 0) return [];
    if (checkout) deepest = DEPTH_IN_CHECKOUT;
    const next = [];
    for (const e of entries) {
      if (e.name === '.git' || e.name === 'node_modules') continue;
      const at = path.join(dir, e.name);
      // A link to a checkout counts as one here. Any other isn't followed:
      // it could lead anywhere.
      if (e.isSymbolicLink()) await take(at, configOf(at));
      // A bare clone (app.git).
      else if (e.isDirectory() && e.name.endsWith('.git')) await take(at, readIfThere(path.join(at, 'config')));
      else if (e.isDirectory() && depth < deepest) next.push({ dir: at, depth: depth + 1, deepest });
    }
    return next;
  };
  let left = [{ dir: root.real, depth: 0, deepest: DEPTH }];
  while (left.length) {
    const now = left.splice(0, AT_ONCE);
    left = left.concat((await Promise.all(now.map((x) => look(x.dir, x.depth, x.deepest)))).flat());
  }
  return out;
}

// ---------------------------------------------------------------- the check

async function find(o: KeptMentionsOptions, stopped: () => boolean): Promise<KeptMention[]> {
  const home = o.home ?? os.homedir();
  const at = (p: string) => path.resolve(o.cwd ?? home, expandHome(p, home));
  if (o.text.length > MAX_TEXT_CHARS) throw new Incomplete('it is too long to check');
  const roots: Root[] = [];
  for (const f of o.folders) {
    if (!f.folder.trim()) continue;
    const lexical = at(f.folder.trim());
    roots.push({ ...f, lexical, real: await realPath(lexical) });
  }
  const mentions: KeptMention[] = [];
  const add = (m: KeptMention) => {
    const had = mentions.find((x) => x.kind === m.kind && x.said === m.said);
    if (!had) mentions.push(m);
    else had.poolIds = [...new Set([...had.poolIds, ...m.poolIds])];
  };

  const named = [...new Set([...(o.paths ?? []), ...pathsIn(o.text, roots, home)])];
  if (named.length > MAX_PATHS) throw new Incomplete(`it names more than ${MAX_PATHS} paths`);
  for (const said of named) {
    if (stopped()) return mentions;
    // A network share on Windows, which only looking at would connect to.
    if (process.platform === 'win32' && /^[\\/]{2}/.test(said)) continue;
    const raw = expandHome(said, home);
    const lexical = at(said);
    // Not resolved first: `link/..` is wherever the link goes.
    const real = await realPath(path.isAbsolute(raw) ? raw : `${o.cwd ?? home}${path.sep}${raw}`);
    for (const file of new Set([lexical, real])) {
      const root = rootOf(file, roots);
      if (root) add({ kind: 'path', said, poolIds: [root.poolId], folder: root.folder, at: await workFolder(file, root) });
    }
  }

  const text = o.text.replace(/%2f/gi, '/').replace(/\\\//g, '/');
  if (!/[\w-]\/[\w.-]/.test(text)) return mentions;
  let visited = 0;
  const visit = () => {
    if (stopped()) throw new Incomplete('it took too long');
    if (++visited > (o.maxFolders ?? MAX_FOLDERS)) throw new Incomplete(`there are more than ${o.maxFolders ?? MAX_FOLDERS} folders to look through`);
  };
  for (const root of roots) {
    const names = new Map<string, boolean>();
    for (const { repo, dir } of await reposUnder(root, { visit })) {
      if (!names.has(repo)) names.set(repo, namesRepo(text, repo));
      // One in a kept folder inside this one is that folder's.
      if (names.get(repo) && rootOf(dir, roots) === root) add({ kind: 'repo', said: repo, poolIds: [root.poolId], folder: root.folder, at: dir });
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
