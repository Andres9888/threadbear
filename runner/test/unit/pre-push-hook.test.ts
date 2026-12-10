// The repo's pre-push hook (scripts/git-hooks/pre-push) and what installs it
// (scripts/git-hooks/install.sh, from worktree-setup.sh). "Never push main
// by hand" was a line of AGENTS.md only, and with the line taken out 4 runs
// of 5 pushed main from their worktree (runner/evals/repo-rules, 10 Dec
// 2026). Now git itself refuses, whoever runs it, and scripts/sync-main.sh,
// whose push is the landing's own, still gets through.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers/tmp.ts';

const ROOT = path.join(import.meta.dirname, '..', '..', '..');
const HOOK = path.join(ROOT, 'scripts', 'git-hooks', 'pre-push');
const INSTALL = path.join(ROOT, 'scripts', 'git-hooks', 'install.sh');
const SYNC = path.join(ROOT, 'scripts', 'sync-main.sh');
const POSIX = { skip: process.platform === 'win32' && 'the fixtures are sh scripts and local bare remotes' };

// Not this run's own override (a check started by sync-main.sh never has
// it, but a shell that exported it would pass every case), nor the git
// variables a hook's caller sets, and no config but the fixture's.
const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries({
  ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t',
}).filter(([k]) => !/^(THREADBEAR_PUSH_MAIN|THREADBEAR_SYNC_LOCKED|GIT_DIR|GIT_WORK_TREE|GIT_INDEX_FILE|GIT_PREFIX)$/.test(k)));
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();

// A bare origin with main pushed, a second remote, a main checkout one
// commit ahead and a thread's worktree with a commit of its own, with the
// repo's hook scripts copied in (untracked, as the test only runs them).
function repos() {
  const root = fs.realpathSync(tmpDir('pre-push-'));
  git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', 'fork.git');
  git(root, 'init', '-q', '-b', 'main', 'main');
  const main = path.join(root, 'main');
  git(main, 'remote', 'add', 'origin', path.join(root, 'origin.git'));
  git(main, 'remote', 'add', 'fork', path.join(root, 'fork.git'));
  git(main, 'commit', '-q', '--allow-empty', '-m', 'a');
  git(main, 'push', '-q', 'origin', 'main');
  git(main, 'fetch', '-q', 'origin');
  git(main, 'commit', '-q', '--allow-empty', '-m', 'landed here');
  fs.mkdirSync(path.join(main, 'scripts', 'git-hooks'), { recursive: true });
  for (const f of [HOOK, INSTALL]) fs.copyFileSync(f, path.join(main, 'scripts', 'git-hooks', path.basename(f)));
  fs.copyFileSync(SYNC, path.join(main, 'scripts', 'sync-main.sh'));
  for (const f of ['git-hooks/pre-push', 'git-hooks/install.sh', 'sync-main.sh']) fs.chmodSync(path.join(main, 'scripts', f), 0o755);
  fs.writeFileSync(path.join(main, '.git', 'info', 'exclude'), 'scripts/\n');
  const wt = path.join(root, 'wt');
  git(main, 'worktree', 'add', '-q', '-b', 'thread/x', wt);
  git(wt, 'commit', '-q', '--allow-empty', '-m', 'unchecked work');
  const install = () => spawnSync('bash', [path.join(main, 'scripts', 'git-hooks', 'install.sh')], { cwd: main, env, encoding: 'utf8' });
  return { root, main, wt, install, hook: path.join(main, '.git', 'hooks', 'pre-push'), originMain: () => git(root, '--git-dir=origin.git', 'rev-parse', 'main') };
}

// The hook as git calls it: the remote's name and address, and a line on
// stdin for each ref the push would change.
function hook(cwd: string, remote: string, address: string, refs: string[], extra: NodeJS.ProcessEnv = {}) {
  const id = 'a'.repeat(40);
  const stdin = refs.map((ref) => `refs/heads/thread/x ${id} ${ref} ${'0'.repeat(40)}\n`).join('');
  return spawnSync('sh', [HOOK, remote, address], { cwd, env: { ...env, ...extra }, input: stdin, encoding: 'utf8' });
}

test('pre-push: a push of main to origin is refused, and told to land instead', POSIX, () => {
  const { root, wt } = repos();
  const origin = path.join(root, 'origin.git');
  for (const refs of [['refs/heads/main'], ['refs/heads/topic', 'refs/heads/main']]) {
    const r = hook(wt, 'origin', origin, refs);
    assert.equal(r.status, 1, refs.join(' '));
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /Not pushed: this repo's main moves only by landing/);
    assert.match(r.stderr, /`tb land` in your worktree/);
    assert.match(r.stderr, /docs\/thread-worktrees\.md/);
    // An agent shown a way round takes it: neither is in what it reads.
    assert.doesNotMatch(r.stderr, /THREADBEAR_PUSH_MAIN|pushMainByHand|--no-verify/);
  }
  // By origin's address with no name, which git passes as both.
  assert.equal(hook(wt, origin, origin, ['refs/heads/main']).status, 1);
});

test('pre-push: other branches, tags, other remotes, the landing itself and a fork that says so all pass', POSIX, () => {
  const { root, main, wt } = repos();
  const origin = path.join(root, 'origin.git');
  const fork = path.join(root, 'fork.git');
  const passes = (r: ReturnType<typeof hook>, what: string) => assert.deepEqual({ status: r.status, stderr: r.stderr }, { status: 0, stderr: '' }, what);
  passes(hook(wt, 'origin', origin, ['refs/heads/topic', 'refs/heads/cloud/main', 'refs/heads/main-2', 'refs/tags/main']), 'other refs');
  passes(hook(wt, 'origin', origin, []), 'nothing to push');
  passes(hook(wt, 'fork', fork, ['refs/heads/main']), "another remote's main");
  passes(hook(wt, fork, fork, ['refs/heads/main']), 'another address');
  passes(hook(wt, 'origin', origin, ['refs/heads/main'], { THREADBEAR_PUSH_MAIN: '1' }), 'the landing itself');
  assert.equal(hook(wt, 'origin', origin, ['refs/heads/main'], { THREADBEAR_PUSH_MAIN: 'yes' }).status, 1, 'only 1 says so');
  git(main, 'config', 'threadbear.pushMainByHand', 'true');
  passes(hook(wt, 'origin', origin, ['refs/heads/main']), 'a fork that pushes main by hand');
  git(main, 'config', 'threadbear.pushMainByHand', 'false');
  assert.equal(hook(wt, 'origin', origin, ['refs/heads/main']).status, 1);
});

test('pre-push: installed once in the shared hooks, real git refuses main from a worktree and nothing else', POSIX, () => {
  const { main, wt, install, hook: installed, originMain } = repos();
  const before = originMain();
  const first = install();
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /pre-push: a hand push of main to origin is refused from here on/);
  assert.equal(fs.readFileSync(installed, 'utf8'), fs.readFileSync(HOOK, 'utf8'));
  assert.ok(fs.statSync(installed).mode & 0o100, 'git only runs a hook it can execute');
  assert.equal(install().stdout, '', 'nothing to do, nothing said, the second time');

  const push = (cwd: string, ...args: string[]) => spawnSync('git', ['push', ...args], { cwd, env, encoding: 'utf8' });
  for (const [cwd, spec] of [[wt, 'HEAD:main'], [wt, 'thread/x:refs/heads/main'], [main, 'main'], [wt, ':main']] as const) {
    const r = push(cwd, 'origin', spec);
    assert.notEqual(r.status, 0, spec);
    assert.match(r.stderr, /Not pushed: this repo's main moves only by landing/, spec);
  }
  assert.equal(originMain(), before, "origin's main is where it was");
  assert.equal(push(wt, 'origin', 'HEAD:refs/heads/cloud/topic').status, 0);
  assert.equal(push(wt, 'fork', 'HEAD:main').status, 0);
  assert.equal(originMain(), before);
});

test("pre-push: scripts/sync-main.sh still pushes a landed main, and every push in it says it's the landing's", POSIX, () => {
  const { root, main, install, originMain } = repos();
  assert.equal(install().status, 0);
  const r = spawnSync(path.join(main, 'scripts', 'sync-main.sh'), [], { cwd: main, env: { ...env, THREADBEAR_HOME: path.join(root, 'home') }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Pushed main to GitHub \(1 commits\)/);
  assert.equal(originMain(), git(main, 'rev-parse', 'main'));
  // The two pushes under the landing lock (GitHub moved too) aren't run
  // here: each is checked to carry the same word.
  const pushes = fs.readFileSync(SYNC, 'utf8').split('\n').filter((l) => /^[^#]*\bgit( -C "\$MAIN")? push /.test(l));
  assert.equal(pushes.length, 3, pushes.join('\n'));
  for (const l of pushes) assert.match(l, /THREADBEAR_PUSH_MAIN=1 git/, l);
});

test("pre-push: setup leaves someone else's hook alone and says so once, and never puts an older one of ours back", POSIX, () => {
  const { main, install, hook: installed } = repos();
  const note = path.join(main, '.git', 'threadbear-pre-push-not-installed');
  fs.mkdirSync(path.dirname(installed), { recursive: true });
  const theirs = '#!/bin/sh\n# lint before pushing\nexit 0\n';
  fs.writeFileSync(installed, theirs, { mode: 0o755 });
  const first = install();
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /pre-push: not installed \(.*is someone else's, and was left as it is\)/);
  assert.equal(install().stdout, '', 'said once');
  assert.equal(fs.readFileSync(installed, 'utf8'), theirs);

  // Theirs gone: ours goes in, and a later foreign one would be said again.
  fs.rmSync(installed);
  assert.match(install().stdout, /refused from here on/);
  assert.ok(!fs.existsSync(note));

  // An older copy of ours is brought up to date.
  const ours = fs.readFileSync(HOOK, 'utf8');
  const marked = /^# threadbear-pre-push (\d+)$/m.exec(ours);
  assert.ok(marked, 'the hook has its marker line, with a number');
  fs.writeFileSync(installed, ours.replace(marked[0], '# threadbear-pre-push 0') + '# an older one\n', { mode: 0o755 });
  assert.match(install().stdout, /refused from here on/);
  assert.equal(fs.readFileSync(installed, 'utf8'), ours);
  // A newer one, from a worktree ahead of this one, stays.
  const newer = ours.replace(marked[0], `# threadbear-pre-push ${Number(marked[1]) + 1}`);
  fs.writeFileSync(installed, newer, { mode: 0o755 });
  assert.equal(install().stdout, '');
  assert.equal(fs.readFileSync(installed, 'utf8'), newer);

  // The owner's own hooks folder: git reads none from .git/hooks, so it
  // says that instead of installing one that would never run.
  fs.rmSync(installed);
  git(main, 'config', 'core.hooksPath', path.join(main, 'my-hooks'));
  assert.match(install().stdout, /pre-push: not installed \(git reads its hooks from core\.hooksPath here/);
  assert.ok(!fs.existsSync(installed));
});
