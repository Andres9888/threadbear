// The plugins a repo suggests: `.threadbear/plugins.json` at the top of its
// main checkout (docs/protocol/plugins.md, "Requests"). Only ever read as
// data; looking at one loads its manifest and nothing more.
import fs from 'node:fs';
import path from 'node:path';
import { realpath, repoTop } from './module-scan.ts';
import { worktreeOf } from './patch-trust.ts';
import { shownLine } from './plugin-ui.ts';

const MAX_BYTES = 64 * 1024;
const MAX_ENTRIES = 20;
const MAX_REPOS = 200;
const MAX_IN_ALL = 40;

export type Suggestion = { repo: string; repoName: string; path: string; dir: string; why?: string };

/** Each one once, for the repos the folders are in. A file that can't be used suggests nothing. */
export function readSuggestions(folders: string[]): Suggestion[] {
  const repos = new Set<string>();
  for (const f of new Set(folders)) {
    if (repos.size >= MAX_REPOS) break;
    const real = realpath(f);
    const top = worktreeOf(real)?.main ?? repoTop(real);
    if (fs.existsSync(path.join(top, '.git'))) repos.add(top);
  }
  return [...repos].flatMap(suggestedBy).slice(0, MAX_IN_ALL);
}

function suggestedBy(repo: string): Suggestion[] {
  const out: Suggestion[] = [];
  try {
    const file = path.join(repo, '.threadbear', 'plugins.json');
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
      let dir: string;
      try {
        dir = fs.realpathSync(path.join(repo, at));
      } catch {
        continue;
      }
      const rel = path.relative(repo, dir);
      if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) || !fs.statSync(dir).isDirectory()) continue;
      if (out.some((o) => o.dir === dir)) continue;
      const why = shownLine((s as { why?: unknown }).why, 200);
      out.push({ repo, repoName: path.basename(repo), path: rel, dir, ...(why ? { why } : {}) });
    }
  } catch {
    // no file, or not one that can be read
  }
  return out;
}
