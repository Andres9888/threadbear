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
  return [...repos].flatMap(suggestedBy);
}

function suggestedBy(repo: string): Suggestion[] {
  const out: Suggestion[] = [];
  try {
    const file = path.join(repo, '.threadbear', 'plugins.json');
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_BYTES) return [];
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { suggests?: unknown };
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
