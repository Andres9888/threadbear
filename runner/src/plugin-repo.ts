// The GitHub repo a plugin's folder was cloned from, for the links on its
// page (docs/protocol/plugins.md, "The page"). Read from the checkout's own
// git config, as a file: git itself never runs in a folder a stranger may
// have filled. A folder that was unzipped rather than cloned can name any
// repo there, so it's a link and never who a plugin is by.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readRegular } from './fsutil.ts';
import { parseGithubRepoUrl } from './github-pr.ts';
import { repoTop } from './module-scan.ts';
import { isInside } from './patches.ts';
import { trueName } from './plugin-suggestions.ts';

export type PluginRepo = { name: string; url: string };

const MAX_CONFIG = 256 * 1024;

export function pluginRepo(folder: string, home = os.homedir()): PluginRepo | undefined {
  const dir = trueName(folder);
  const top = repoTop(dir);
  // A home folder kept in git isn't where the plugins under it came from.
  if (isInside(trueName(home), top)) return undefined;
  const from = parseGithubRepoUrl(originOf(configOf(top) ?? '') ?? '');
  if (!from) return undefined;
  const name = `${from.owner}/${from.repo}`;
  // Always its files, even at the top: "login/device" reads as a repo, and
  // the page with only that much of an address is where GitHub signs you in.
  const at = path.relative(top, dir).split(path.sep).filter(Boolean).map((p) => `/${encodeURIComponent(p)}`);
  return { name, url: `https://github.com/${name}/tree/HEAD${at.join('')}` };
}

// Only the checkout's very own: a `.git` that's a file or a link names a
// place elsewhere, so a stranger's folder could name one of your private
// repos and have its address read out. A worktree has no link for that.
function configOf(top: string): string | undefined {
  const git = path.join(top, '.git');
  const config = path.join(git, 'config');
  try {
    if (!fs.lstatSync(git).isDirectory() || !fs.lstatSync(config).isFile()) return undefined;
    return readRegular(config, MAX_CONFIG, { noFollow: true, oneLink: true })?.toString('utf8');
  } catch {
    return undefined;
  }
}

// The address of its `origin`, the first where it has several, as that's
// what git fetches. A line at a time, with nothing that can go back over a
// long one. Files it includes aren't followed.
function originOf(config: string): string | undefined {
  let origin = false;
  for (const raw of config.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('[')) origin = /^\[remote "origin"\]$/i.test(line);
    else if (origin && /^url\s*=/i.test(line)) return line.slice(line.indexOf('=') + 1).trim().replace(/^"|"$/g, '');
  }
  return undefined;
}
