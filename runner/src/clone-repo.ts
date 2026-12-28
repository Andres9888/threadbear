// Which repo a folder on this Mac is, for Cloud to clone (cloud-starts.ts,
// docs/protocol/cloud-start.md): its origin as an https address without
// credentials, the folder's path in it, and the branch to start from.
import { untrustedGit } from './safe-git.ts';
import path from 'node:path';
import { ErrorCode, RpcError } from './protocol.ts';
import { cloneableUrl, originUrl, withoutCredentials } from './move-git.ts';
import { realpath } from './worktrees.ts';

export type Repo = { origin: string; subfolder: string; baseBranch: string };

const bad = (message: string) => new RpcError(ErrorCode.badParams, message);

function git(cwd: string, args: string[]): Promise<string | undefined> {
  // Through safe-git.ts: a thread's repo's .git runs nothing.
  return untrustedGit(cwd, args, { timeoutMs: 10_000 }).then((r) => (r.ok ? r.stdout.trim() || undefined : undefined));
}

// GitHub's names: an owner and a repo, letters, digits, `.`, `_` and `-`.
const GH_PATH = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})$/;

/**
 * The address a box clones an origin from, or undefined when a box can't
 * reach it (Codex's review of slice 5, 6). A box clones over https only,
 * with no ssh key of Mike's: an https address the box's clone takes
 * (move-git.ts cloneableUrl, as cloneRepo checks it there), or GitHub's ssh
 * forms (`git@github.com:o/r.git`, `ssh://git@github.com/o/r.git`) as their
 * https address. A folder, `file://`, plain http, git:// and another host's
 * ssh are refused.
 */
export function boxOrigin(url: string): string | undefined {
  const s = url.trim();
  if (/^https:\/\//i.test(s)) return cloneableUrl(s) ? s : undefined;
  const ssh = /^ssh:\/\/(?:git@)?github\.com\/(.+)$/i.exec(s) ?? (s.includes('://') ? null : /^(?:git@)?github\.com:(.+)$/i.exec(s));
  if (!ssh) return undefined;
  const p = GH_PATH.exec(ssh[1]!);
  if (!p) return undefined;
  const https = `https://github.com/${p[1]}/${p[2]}`;
  return cloneableUrl(https) ? https : undefined;
}

const lower = (who: string) => (who === 'A box' ? 'a box' : who);

/**
 * Which repo a folder on this Mac is, for a box to clone: its origin without
 * credentials (one with none is refused), the folder's path from the repo's
 * top, and the branch to start from: the current branch's upstream on
 * origin, else origin's default branch, else main.
 */
export async function repoOf(cwd: string, who = 'A box'): Promise<Repo> {
  const r = await untrustedGit(cwd, ['rev-parse', '--show-toplevel'], { timeoutMs: 10_000 });
  const top = r.ok ? r.stdout.trim() : '';
  if (!top) {
    const reason = r.stderr.split('\n').map((l) => l.replace(/^(fatal|error): /, '').trim()).find(Boolean) ?? 'git failed';
    if (r.ok || /not a git repository/i.test(reason)) throw bad(`${cwd} isn't in a git repo, so ${lower(who)} can't clone it. Pick a repo's folder.`);
    throw bad(`${who} can't start from ${cwd}: ${reason}`);
  }
  const raw = await originUrl(top);
  const origin = raw ? withoutCredentials(raw) : '';
  if (!origin) throw bad(`${path.basename(top)} has no origin ${lower(who)} can clone from. Push it somewhere first.`);
  const reachable = boxOrigin(origin);
  if (!reachable) throw bad(`${who} can't reach ${origin}: it clones over https. Use a repo whose origin is an https address, or on GitHub.`);
  const rel = path.relative(realpath(top), realpath(cwd)).split(path.sep).join('/');
  const upstream = await git(top, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  const fromOrigin = (ref: string | undefined) => (ref?.startsWith('origin/') ? ref.slice('origin/'.length) : undefined);
  const baseBranch = fromOrigin(upstream) ?? fromOrigin(await git(top, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])) ?? 'main';
  return { origin: reachable, subfolder: rel === '' || rel === '.' ? '' : rel, baseBranch };
}
