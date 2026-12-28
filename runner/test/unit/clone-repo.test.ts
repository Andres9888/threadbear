// Which repo a folder on this Mac is, for Cloud to clone (clone-repo.ts):
// its origin without credentials as an address a clone over https can reach,
// its subfolder and its branch, or why it can't be cloned.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cloudOrigin, repoOf } from '../../src/clone-repo.ts';

function tmp(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
}

// A repo with an origin (a bare one next to it, its address carrying a token as some do).
function repo(): { dir: string; bare: string } {
  const root = tmp('tb-vr-');
  const bare = path.join(root, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'trunk', bare]);
  const dir = path.join(root, 'work');
  execFileSync('git', ['init', '-q', '-b', 'trunk', dir]);
  fs.mkdirSync(path.join(dir, 'runner', 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'runner', 'src', 'a.ts'), 'x');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-q', '-m', 'one');
  sh(dir, 'remote', 'add', 'origin', bare);
  sh(dir, 'push', '-q', '-u', 'origin', 'trunk');
  return { dir, bare };
}

test('a folder on this Mac is the repo its origin names, without credentials, its subfolder and its upstream branch', async () => {
  const { dir } = repo();
  sh(dir, 'remote', 'set-url', 'origin', 'https://mike:ghp_SECRETSECRETSECRET@github.com/mikecann/threadbear.git');
  assert.deepEqual(await repoOf(path.join(dir, 'runner')), { origin: 'https://github.com/mikecann/threadbear.git', subfolder: 'runner', baseBranch: 'trunk' });
  assert.deepEqual(await repoOf(dir), { origin: 'https://github.com/mikecann/threadbear.git', subfolder: '', baseBranch: 'trunk' });
  // A branch with no upstream: origin's default branch, else main.
  sh(dir, 'checkout', '-q', '-b', 'local-only');
  assert.equal((await repoOf(dir)).baseBranch, 'main');
  sh(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
  assert.equal((await repoOf(dir)).baseBranch, 'trunk');
});

// Codex's review of slice 5 (6): a box clones over https with no ssh key of
// Mike's, so only what it can reach starts a thread; GitHub's ssh forms go as
// its https address; anything else is refused before the backend hears of it.
test('only an origin a box can clone over https starts one; GitHub ssh addresses go as https', async () => {
  assert.equal(cloudOrigin('https://github.com/mikecann/threadbear.git'), 'https://github.com/mikecann/threadbear.git');
  assert.equal(cloudOrigin('https://gitlab.com/a/b'), 'https://gitlab.com/a/b');
  assert.equal(cloudOrigin('git@github.com:mikecann/threadbear.git'), 'https://github.com/mikecann/threadbear.git');
  assert.equal(cloudOrigin('github.com:mikecann/threadbear'), 'https://github.com/mikecann/threadbear');
  assert.equal(cloudOrigin('ssh://git@github.com/mikecann/threadbear.git'), 'https://github.com/mikecann/threadbear.git');
  for (const bad of ['/Users/me/repos/source.git', 'file:///Users/me/repos/source.git', '../source', 'git@gitlab.com:a/b.git', 'ssh://git@example.com/a/b.git', 'http://github.com/a/b', 'git://github.com/a/b', 'https://-x/a', '', 'git@github.com:a/b/c'])
    assert.equal(cloudOrigin(bad), undefined, bad);
});

test("a repo whose origin a box can't reach is refused before anything is started, saying so", async () => {
  const { dir } = repo();
  await assert.rejects(repoOf(dir), /Cloud can't reach .*origin\.git: it clones over https/i);
  sh(dir, 'remote', 'set-url', 'origin', 'git@gitlab.com:a/b.git');
  await assert.rejects(repoOf(dir), /Cloud can't reach git@gitlab\.com:a\/b\.git/i);
});

test("a folder that isn't a repo, or has no origin, is refused saying why", async () => {
  await assert.rejects(repoOf(tmp('tb-vr-plain-')), /isn't in a git repo/);
  const dir = tmp('tb-vr-noorigin-');
  execFileSync('git', ['init', '-q', dir]);
  await assert.rejects(repoOf(dir), /has no origin/);
});

test('a repo git refuses says git\'s own reason instead of claiming it is not a repo', async () => {
  const dir = tmp('tb-vr-refused-');
  execFileSync('git', ['init', '-q', dir]);
  execFileSync('git', ['-C', dir, 'config', 'pager.log', 'less']);
  await assert.rejects(repoOf(dir), (e: Error) => /pager\.log/.test(e.message) && !/isn't in a git repo/.test(e.message));
});
