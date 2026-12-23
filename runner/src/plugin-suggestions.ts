// The plugins a repo suggests: `.threadbear/plugins.json` at the top of its
// main checkout, and your own: the same file in your home folder, where each
// says which project it's for (docs/protocol/plugins.md, "Requests"). Only
// ever read as data; looking at one loads its manifest and nothing more.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expandHome } from './config.ts';
import { realpath, repoTop } from './module-scan.ts';
import { worktreeOf } from './patch-trust.ts';
import { isInside } from './patches.ts';
import { isLocalPath } from './platform.ts';
import { mainProject } from './plugin-projects.ts';
import { shownLine } from './plugin-ui.ts';

const MAX_BYTES = 64 * 1024;
const MAX_ENTRIES = 20;
const MAX_REPOS = 200;
const MAX_IN_ALL = 40;

/** `repo` is where it's offered: the repo that suggests it, or for your `own` the project it's for. */
export type Suggestion = { repo: string; repoName: string; path: string; dir: string; why?: string; own?: true };

/** Your own, then each one once for the repos the folders are in. A file that can't be used suggests nothing. */
export function readSuggestions(folders: string[], home: string = os.homedir()): Suggestion[] {
  const repos = new Set<string>();
  for (const f of new Set(folders)) {
    if (repos.size >= MAX_REPOS) break;
    const real = realpath(f);
    const top = worktreeOf(real)?.main ?? repoTop(real);
    if (fs.existsSync(path.join(top, '.git'))) repos.add(top);
  }
  const mine = realpath(home);
  const suggested = [...repos].flatMap((repo) => {
    // `for` is only yours to say: in a repo it's a word this doesn't know.
    const entries = entriesIn(repo).filter((e) => repo !== mine || e.for === undefined);
    return entries.map(({ for: _, ...e }) => ({ repo, repoName: path.basename(repo), ...e }));
  });
  return [...ownIn(mine), ...suggested].slice(0, MAX_IN_ALL);
}

function ownIn(home: string): Suggestion[] {
  return entriesIn(home).flatMap(({ for: at, ...e }) => {
    const repo = typeof at === 'string' ? projectAt(expandHome(at.trim(), home)) : undefined;
    // A folder your home folder is in has every project of yours in it, so it isn't one.
    if (!repo || isInside(home, repo)) return [];
    return [{ repo, repoName: path.basename(repo), ...e, own: true as const }];
  });
}

// Nothing for one that isn't on this computer: the file can be shared by several.
function projectAt(folder: string): string | undefined {
  try {
    return path.isAbsolute(folder) && isLocalPath(folder) && fs.statSync(folder).isDirectory() ? mainProject(folder) : undefined;
  } catch {
    return undefined;
  }
}

type Entry = Pick<Suggestion, 'path' | 'dir' | 'why'> & { for?: unknown };

function entriesIn(top: string): Entry[] {
  const out: Entry[] = [];
  try {
    const file = path.join(top, '.threadbear', 'plugins.json');
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
    let text: string;
    try {
      if (!fs.fstatSync(fd).isFile()) return [];
      const bytes = Buffer.alloc(MAX_BYTES + 1);
      const got = fs.readSync(fd, bytes, 0, bytes.length, 0);
      if (got > MAX_BYTES) return [];
      text = bytes.toString('utf8', 0, got);
    } finally {
      fs.closeSync(fd);
    }
    const raw = JSON.parse(text) as { suggests?: unknown };
    if (!Array.isArray(raw?.suggests)) return [];
    for (const s of raw.suggests.slice(0, MAX_ENTRIES) as unknown[]) {
      const at = (s as { path?: unknown })?.path;
      if (typeof at !== 'string' || !at || path.isAbsolute(at)) continue;
      if (at.includes('\0') || !fs.existsSync(path.join(top, at))) continue;
      const dir = realpath(path.join(top, at));
      const rel = path.relative(top, dir);
      if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) || !fs.statSync(dir).isDirectory()) continue;
      if (out.some((o) => o.dir === dir)) continue;
      const why = shownLine((s as { why?: unknown }).why, 200);
      const project = (s as { for?: unknown }).for;
      out.push({ path: rel, dir, ...(why ? { why } : {}), ...(project === undefined ? {} : { for: project }) });
    }
  } catch {
    // no file, or not one that can be read
  }
  return out;
}
