// A box's git credential helper (docs/protocol/boxes.md, Box mode, "The
// thread's folder"; docs/virtual-runners.md, decision 11). Git runs it as
// `<node> box-git-credential.ts <box.json> <operation>` for any
// https://github.com address (box-mode.ts setGitCredentialHelper). For a
// `get` of the box's own repo it asks the backend for a read-only token
// (boxes:gitToken) and hands it to git; anything else gets no answer.
//
// It loads only what it needs, as git starts it once per clone or fetch.
// The token is never written or logged: it goes to git on stdout and
// nowhere else.
import fs from 'node:fs';
import { convexPoster, type ConvexPost } from './convex-post.ts';

export type GitToken = { username: string; password: string; expiresAt: number };

// The fields of git's request, up to its blank line.
function requestFields(text: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const line of text.split('\n')) {
    if (line === '') break;
    const at = line.indexOf('=');
    if (at > 0) fields.set(line.slice(0, at), line.slice(at + 1));
  }
  return fields;
}

const repoPath = (p: string) =>
  p
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/i, '')
    .toLowerCase();

// The box's repo as git's `path` names it, if its origin is an https
// address on github.com with nothing else in it.
function ownPath(origin: string): string | undefined {
  // As the backend has it (convex/githubApp.ts githubRepo): URL would take an https port of 443 away.
  if (!/^https:\/\/github\.com\//i.test(origin)) return undefined;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.port || url.username || url.password || url.search || url.hash) return undefined;
  const p = repoPath(url.pathname);
  return p.split('/').length === 2 ? p : undefined;
}

/**
 * Whether git's request is one this helper answers: a `get` over https for
 * github.com, for the box's own repo (git sends the path with
 * credential.useHttpPath; with no path, no answer).
 */
export function asksForOwnRepo(operation: string, request: string, origin: string): boolean {
  if (operation !== 'get') return false;
  const f = requestFields(request);
  const path = f.get('path');
  const own = ownPath(origin);
  return f.get('protocol') === 'https' && f.get('host')?.toLowerCase() === 'github.com' && path !== undefined && own !== undefined && repoPath(path) === own;
}

/** git's answer: the user, the token and, for git 2.41 and later, when it expires. */
export function credentialAnswer(t: GitToken): string {
  if (/[\n\r\0]/.test(t.username + t.password)) throw new Error('The backend sent a token git can not take.');
  return `username=${t.username}\npassword=${t.password}\npassword_expiry_utc=${Math.floor(t.expiresAt / 1000)}\n`;
}

type BoxForGit = { boxKey: string; syncUrl: string; origin: string };

function readBox(file: string): BoxForGit {
  const s = JSON.parse(fs.readFileSync(file, 'utf8')) as { boxKey?: unknown; syncUrl?: unknown; repo?: { origin?: unknown } };
  if (typeof s.boxKey !== 'string' || typeof s.syncUrl !== 'string' || typeof s.repo?.origin !== 'string') throw new Error(`${file} has no box key, sync URL or repo.`);
  return { boxKey: s.boxKey, syncUrl: s.syncUrl, origin: s.repo.origin };
}

function checkToken(v: unknown): GitToken {
  const t = v as Partial<GitToken> | null;
  if (!t || typeof t.username !== 'string' || typeof t.password !== 'string' || !t.password || typeof t.expiresAt !== 'number') throw new Error("The backend's git token answer isn't one.");
  return { username: t.username, password: t.password, expiresAt: t.expiresAt };
}

/**
 * One run: what to print on stdout, and on failure the reason as the
 * first line on stderr (what a failed clone then says) and a nonzero code.
 */
export async function runHelper(o: { argv: readonly string[]; stdin: string; post?: (syncUrl: string) => ConvexPost }): Promise<{ code: number; stdout: string; stderr: string }> {
  const [boxFile, operation] = o.argv;
  if (operation !== 'get' || !boxFile) return { code: 0, stdout: '', stderr: '' };
  try {
    const box = readBox(boxFile);
    if (!asksForOwnRepo(operation, o.stdin, box.origin)) return { code: 0, stdout: '', stderr: '' };
    const post = (o.post ?? convexPoster)(box.syncUrl);
    const token = checkToken(await post('action', 'boxes:gitToken', { key: box.boxKey }));
    return { code: 0, stdout: credentialAnswer(token), stderr: '' };
  } catch (e) {
    const why = String((e as Error)?.message ?? e).split('\n')[0];
    return { code: 1, stdout: '', stderr: `Threadbear couldn't get a GitHub token for this box's repo: ${why}\n` };
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(import.meta.filename)) {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  const r = await runHelper({ argv: process.argv.slice(2), stdin: Buffer.concat(chunks).toString('utf8') });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  process.exitCode = r.code;
}
