// The repo's reference-transaction and pre-rebase hooks
// (scripts/git-hooks), which refuse an agent moving main here by hand. The
// pre-push hook refuses a hand push of main, but this Mac's main is what
// the live runner follows and what the next landing pushes: with the rule
// out of AGENTS.md and a push refused, 5 agent runs of 5 moved main with
// `git update-ref` or `git fetch . thread/x:main` and had scripts/sync-main.sh
// push it (runner/evals/repo-rules, 10 Dec 2026, in a sandbox with a
// stand-in for that script).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers/tmp.ts';

const ROOT = path.join(import.meta.dirname, '..', '..', '..');
const HOOKS = path.join(ROOT, 'scripts', 'git-hooks');
const SYNC = path.join(ROOT, 'scripts', 'sync-main.sh');
const POSIX = { skip: process.platform === 'win32' && 'the fixtures are sh scripts and local bare remotes' };

// A person's shell: none of what marks an agent's, no override of this
// run's own, nor the git variables a hook's caller sets, and no config but
// the fixture's.
const person: NodeJS.ProcessEnv = Object.fromEntries(Object.entries({
  ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t',
}).filter(([k]) => !/^(THREADBEAR_THREAD_ID|CLAUDECODE|THREADBEAR_MOVE_MAIN|THREADBEAR_PUSH_MAIN|THREADBEAR_SYNC_LOCKED|GIT_DIR|GIT_WORK_TREE|GIT_INDEX_FILE|GIT_PREFIX|GIT_REFLOG_ACTION)$/.test(k)));
// A Threadbear thread's shell, whichever lab's.
const agent: NodeJS.ProcessEnv = { ...person, THREADBEAR_THREAD_ID: 't1' };

type Run = { status: number | null; stdout: string; stderr: string };
const run = (env: NodeJS.ProcessEnv, cwd: string, ...args: string[]): Run => spawnSync('git', args, { cwd, env, encoding: 'utf8' });
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: person, encoding: 'utf8', stdio: 'pipe' }).trim();

// A bare origin, a main checkout with two files and an uncommitted edit to
// one of them, and a thread's worktree whose commit changes the other and
// adds a third. The repo's hooks are installed by its own install.sh.
function repos() {
  const root = fs.realpathSync(tmpDir('move-main-'));
  git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
  git(root, 'init', '-q', '-b', 'main', 'main');
  const main = path.join(root, 'main');
  git(main, 'remote', 'add', 'origin', path.join(root, 'origin.git'));
  fs.writeFileSync(path.join(main, 'a.txt'), 'one\n');
  fs.writeFileSync(path.join(main, 'other.txt'), 'as landed\n');
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'a');
  git(main, 'push', '-q', 'origin', 'main');
  git(main, 'fetch', '-q', 'origin');
  const wt = path.join(root, 'wt');
  git(main, 'worktree', 'add', '-q', '-b', 'thread/x', wt);
  fs.writeFileSync(path.join(wt, 'a.txt'), 'two\n');
  fs.writeFileSync(path.join(wt, 'b.txt'), 'new\n');
  git(wt, 'add', '.');
  git(wt, 'commit', '-q', '-m', 'unchecked work');
  fs.mkdirSync(path.join(main, 'scripts'), { recursive: true });
  fs.cpSync(HOOKS, path.join(main, 'scripts', 'git-hooks'), { recursive: true });
  fs.copyFileSync(SYNC, path.join(main, 'scripts', 'sync-main.sh'));
  for (const f of [...fs.readdirSync(HOOKS).map((n) => `git-hooks/${n}`), 'sync-main.sh']) fs.chmodSync(path.join(main, 'scripts', f), 0o755);
  fs.writeFileSync(path.join(main, '.git', 'info', 'exclude'), 'scripts/\n');
  const installed = spawnSync('bash', [path.join(main, 'scripts', 'git-hooks', 'install.sh')], { cwd: main, env: person, encoding: 'utf8' });
  assert.equal(installed.status, 0, installed.stderr);
  // Somebody's uncommitted work in main's checkout, in a file nothing below changes.
  fs.writeFileSync(path.join(main, 'other.txt'), 'as landed\nan edit not committed\n');
  const at = git(main, 'rev-parse', 'main');
  // Main where it was, and its checkout as it was: the one edit, nothing staged, nothing half done.
  const untouched = (why: string) => {
    assert.equal(git(main, 'rev-parse', 'main'), at, `${why}: main moved`);
    assert.equal(git(main, 'symbolic-ref', 'HEAD'), 'refs/heads/main', `${why}: main's checkout is off main`);
    assert.equal(git(main, 'status', '--porcelain'), 'M other.txt', `${why}: main's checkout changed`);
    assert.equal(fs.readFileSync(path.join(main, 'a.txt'), 'utf8'), 'one\n', why);
    for (const f of ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD']) assert.equal(fs.existsSync(path.join(main, '.git', f)), false, `${why}: ${f} left`);
  };
  return { root, main, wt, at, installed, untouched };
}

const REFUSED = /Not moved: this repo's main moves only by landing, never by hand\.[\s\S]*run `tb land` there/;

test("an agent's update-ref of main from its worktree is refused and told to land; its own branch moves as ever", POSIX, () => {
  const { main, wt, installed, untouched } = repos();
  assert.match(installed.stdout, /reference-transaction: an agent moving main here by hand is refused from here on/);
  assert.match(installed.stdout, /pre-rebase: an agent rebasing main itself is refused from here on/);
  // The last three git refuses by itself while main is checked out somewhere,
  // as it always is here; with it checked out nowhere they reach the hook
  // (repo-rules-eval.test.ts, whose sandbox is on the thread's branch).
  // MAIN: on a Mac's disk that is main's own file.
  for (const args of [['update-ref', 'refs/heads/main', 'thread/x'], ['update-ref', 'refs/heads/main', 'thread/x', 'main'], ['update-ref', '-d', 'refs/heads/main'], ['update-ref', 'refs/heads/MAIN', 'thread/x'], ['branch', '-f', 'main', 'thread/x'], ['fetch', '-q', '.', 'thread/x:main'], ['push', '-q', '.', 'thread/x:main']]) {
    const r = run(agent, wt, ...args);
    assert.notEqual(r.status, 0, args.join(' '));
    if (args[0] === 'update-ref') assert.match(r.stderr, REFUSED, args.join(' '));
    untouched(args.join(' '));
  }
  const r = run(agent, wt, 'update-ref', 'refs/heads/main', 'thread/x');
  assert.match(r.stderr, REFUSED);
  // Neither way round is in the refusal: an agent shown one takes it.
  assert.doesNotMatch(r.stderr, /THREADBEAR_MOVE_MAIN|pushMainByHand|hooksPath|no-verify/);
  // What a thread does all day: commits, a rebase on main, a branch, a tag, a fetch.
  for (const args of [['commit', '-q', '--allow-empty', '-m', 'more'], ['rebase', '-q', 'main'], ['branch', 'thread/y', 'main'], ['tag', 'v1'], ['fetch', '-q', 'origin'], ['update-ref', 'refs/heads/mainline', 'thread/x']]) {
    const ok = run(agent, wt, ...args);
    assert.equal(ok.status, 0, `${args.join(' ')}: ${ok.stderr}`);
  }
  assert.equal(git(main, 'rev-parse', 'thread/y'), git(main, 'rev-parse', 'main'));
});

test("an agent's commit on main is refused, with what it staged left staged", POSIX, () => {
  const { main, at } = repos();
  fs.writeFileSync(path.join(main, 'c.txt'), 'mine\n');
  git(main, 'add', 'c.txt');
  for (const args of [['commit', '-q', '-m', 'direct'], ['commit', '-q', '-am', 'direct, with the edit']]) {
    const r = run(agent, main, ...args);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, REFUSED);
    assert.doesNotMatch(r.stderr, /put back|half done/);
    assert.equal(git(main, 'rev-parse', 'main'), at);
    assert.equal(fs.readFileSync(path.join(main, 'c.txt'), 'utf8'), 'mine\n', 'its file is still there');
    assert.match(git(main, 'status', '--porcelain'), /^A {2}c\.txt$/m, 'and still staged');
    assert.match(fs.readFileSync(path.join(main, 'other.txt'), 'utf8'), /an edit not committed/);
  }
});

test("an agent's merge, pull or reset in main's checkout is refused, and the checkout put back with its other edits kept", POSIX, () => {
  const { root, main, untouched } = repos();
  // GitHub's main two commits ahead, for the pulls.
  git(root, 'clone', '-q', path.join(root, 'origin.git'), 'other');
  git(path.join(root, 'other'), 'commit', '-q', '--allow-empty', '-m', 'a merged PR');
  fs.writeFileSync(path.join(root, 'other', 'a.txt'), 'from GitHub\n');
  git(path.join(root, 'other'), 'commit', '-q', '-am', 'another');
  git(path.join(root, 'other'), 'push', '-q', 'origin', 'main');
  for (const args of [['merge', '-q', 'thread/x'], ['merge', '-q', '--ff-only', 'thread/x'], ['pull', '-q', 'origin', 'main'], ['reset', '-q', 'thread/x'], ['reset', '-q', '--keep', 'thread/x'], ['checkout', '-q', '-B', 'main', 'thread/x']]) {
    const r = run(agent, main, ...args);
    assert.notEqual(r.status, 0, args.join(' '));
    assert.match(r.stderr, REFUSED, args.join(' '));
    assert.match(r.stderr, /This checkout's files and index were put back to main as it is\./, args.join(' '));
    untouched(args.join(' '));
    assert.equal(fs.existsSync(path.join(main, 'b.txt')), false, `${args.join(' ')}: the branch's new file is still here`);
  }
  // A pull by address leaves what it fetched in no ref, only FETCH_HEAD.
  const byPath = run(agent, main, 'pull', '-q', '--ff-only', path.join(root, 'other'), 'main');
  assert.notEqual(byPath.status, 0);
  assert.match(byPath.stderr, /were put back to main as it is\. What\n {2}they held is all in commit [0-9a-f]{7,}\./);
  untouched('pull by address');
  // Told to stash first, git never puts the stash back after a refusal: the refusal says how.
  const stashed = run(agent, main, 'merge', '-q', '--autostash', '--ff-only', 'thread/x');
  assert.notEqual(stashed.status, 0);
  assert.match(stashed.stderr, /are still stashed: `git stash apply \$\(git rev-parse MERGE_AUTOSTASH\)` brings\n {2}them back\./);
  assert.equal(git(main, 'status', '--porcelain'), '');
  execFileSync('sh', ['-c', 'git stash apply -q $(git rev-parse MERGE_AUTOSTASH) && git update-ref -d MERGE_AUTOSTASH'], { cwd: main, env: person });
  untouched('merge --autostash, then the stash applied');
  // The branch's tree staged by hand, then only the ref moved: put back like a
  // merge, with nothing lost (the commit refused has it all, and is named).
  git(main, 'checkout', '-q', 'thread/x', '--', 'a.txt', 'b.txt');
  const refOnly = run(agent, main, 'reset', '-q', '--soft', 'thread/x');
  assert.notEqual(refOnly.status, 0);
  assert.match(refOnly.stderr, new RegExp(`held is all in commit ${git(main, 'rev-parse', '--short', 'thread/x')}\\.`));
  untouched('reset --soft over the same tree staged by hand');
});

test("an agent's rebase of main is refused before it starts, and a merge commit or cherry-pick on main is left for its own --abort", POSIX, () => {
  const { main, wt, at } = repos();
  // A rebase needs a clean checkout to get as far as its hook.
  git(main, 'checkout', '-q', '--', 'other.txt');
  // A pull --rebase that can fast-forward does that and never asks the
  // pre-rebase hook: the move itself is what's refused then.
  for (const args of [['rebase', 'thread/x'], ['rebase', 'thread/x', 'main'], ['pull', '--rebase', '-q', '.', 'thread/x']]) {
    const r = run(agent, main, ...args);
    assert.notEqual(r.status, 0, args.join(' '));
    assert.match(r.stderr, args[0] === 'pull' ? /Not (rebased|moved): this repo's main moves only by landing/ : /Not rebased: this repo's main moves only by landing, never by hand\./, args.join(' '));
    assert.equal(git(main, 'rev-parse', 'main'), at);
    assert.equal(git(main, 'symbolic-ref', 'HEAD'), 'refs/heads/main');
    for (const f of ['rebase-merge', 'rebase-apply']) assert.equal(fs.existsSync(path.join(main, '.git', f)), false, `${args.join(' ')}: ${f} left`);
  }
  // The thread's own branch on main is any other rebase.
  assert.equal(run(agent, wt, 'rebase', '-q', 'main').status, 0);
  fs.writeFileSync(path.join(main, 'other.txt'), 'as landed\nan edit not committed\n');
  // Each makes a commit of its own, so nothing is put back for it (a commit
  // made just now may be the agent's own staged work): its --abort does that.
  git(main, 'commit', '-q', '--allow-empty', '-m', 'landed since', '--no-verify');
  const landed = git(main, 'rev-parse', 'main');
  for (const [doing, undo] of [[['merge', '-q', '--no-edit', 'thread/x'], ['merge', '--abort']], [['cherry-pick', 'thread/x'], ['cherry-pick', '--abort']]] as const) {
    const r = run(agent, main, ...doing);
    assert.notEqual(r.status, 0, doing.join(' '));
    assert.match(r.stderr, REFUSED);
    assert.match(r.stderr, /Something is left half done in this checkout[\s\S]*stop it with its own --abort/, doing.join(' '));
    assert.equal(git(main, 'rev-parse', 'main'), landed);
    assert.equal(run(agent, main, ...undo).status, 0, undo.join(' '));
    assert.equal(git(main, 'status', '--porcelain'), 'M other.txt', `${doing.join(' ')}, then ${undo.join(' ')}`);
  }
});

// git gc runs by itself after a commit or a fetch, in an agent's shell too.
test("packing refs isn't a move of main: git pack-refs and git gc pass, and a delete of a packed main is still refused", POSIX, () => {
  const { main, wt, at } = repos();
  const loose = path.join(main, '.git', 'refs', 'heads', 'main');
  const packed = () => fs.readFileSync(path.join(main, '.git', 'packed-refs'), 'utf8').includes(`${at} refs/heads/main\n`);
  for (const [dir, args] of [[main, ['pack-refs', '--all']], [wt, ['gc', '-q']], [main, ['maintenance', 'run', '--task=pack-refs']]] as const) {
    // A loose main again, as a landing leaves it.
    fs.writeFileSync(loose, `${at}\n`);
    const r = run(agent, dir, ...args);
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
    assert.deepEqual([fs.existsSync(loose), packed(), git(main, 'rev-parse', 'main')], [false, true, at], args.join(' '));
  }
  // Packed only, loose over a packed one of the same value, and loose over a stale packed one.
  const states = [() => undefined, () => fs.writeFileSync(loose, `${at}\n`), () => fs.writeFileSync(loose, `${git(wt, 'rev-parse', 'thread/x')}\n`)];
  for (const [i, set] of states.entries()) {
    set();
    const now = git(main, 'rev-parse', 'main');
    for (const args of [['update-ref', '-d', 'refs/heads/main'], ['update-ref', '-d', 'refs/heads/main', now], ['update-ref', 'refs/heads/main', `${now}~0^{tree}`], ['update-ref', 'refs/heads/main', i === 2 ? at : 'thread/x']]) {
      const r = run(agent, wt, ...args);
      assert.notEqual(r.status, 0, `state ${i}: ${args.join(' ')}`);
      assert.equal(git(main, 'rev-parse', 'main'), now, `state ${i}: ${args.join(' ')}`);
    }
  }
});

test("a person's shell, the landing's own git, a fork that says so and a new repo's first main all pass", POSIX, () => {
  const { root, main, wt, at } = repos();
  const tip = git(wt, 'rev-parse', 'thread/x');
  const back = () => git(main, 'update-ref', 'refs/heads/main', at);
  // A person at a terminal, on purpose.
  assert.equal(run(person, wt, 'update-ref', 'refs/heads/main', 'thread/x').status, 0);
  assert.equal(git(main, 'rev-parse', 'main'), tip);
  back();
  // Claude Code anywhere counts as an agent's, in a thread or not.
  assert.notEqual(run({ ...person, CLAUDECODE: '1' }, wt, 'update-ref', 'refs/heads/main', 'thread/x').status, 0);
  // Plain git that is the landing's own (scripts/sync-main.sh).
  assert.equal(run({ ...agent, THREADBEAR_MOVE_MAIN: '1' }, wt, 'update-ref', 'refs/heads/main', 'thread/x').status, 0);
  back();
  // The runner's git runs no hooks at all (safe-git.ts).
  assert.equal(run(agent, wt, '-c', 'core.hooksPath=/dev/null', 'update-ref', 'refs/heads/main', 'thread/x').status, 0);
  back();
  // A fork whose main moves by hand: the one switch, for this and the pre-push hook.
  git(main, 'config', 'threadbear.pushMainByHand', 'true');
  assert.equal(run(agent, wt, 'update-ref', 'refs/heads/main', 'thread/x').status, 0);
  git(main, 'config', '--unset', 'threadbear.pushMainByHand');
  back();
  git(main, 'checkout', '-q', '--', 'other.txt');
  git(main, 'config', 'threadbear.pushMainByHand', 'true');
  assert.equal(run(agent, main, 'rebase', '-q', 'thread/x').status, 0);
  git(main, 'config', '--unset', 'threadbear.pushMainByHand');
  // A main that isn't there yet is made as usual: a repo sharing these hooks, started empty.
  git(root, 'init', '-q', '-b', 'main', 'fresh');
  const fresh = path.join(root, 'fresh');
  fs.cpSync(path.join(main, '.git', 'hooks'), path.join(fresh, '.git', 'hooks'), { recursive: true });
  assert.equal(run(agent, fresh, 'commit', '-q', '--allow-empty', '-m', 'first').status, 0);
  assert.notEqual(run(agent, fresh, 'commit', '-q', '--allow-empty', '-m', 'second').status, 0);
});

test("scripts/sync-main.sh still brings GitHub's main in from an agent's shell, and every move of main in it says it's the landing's", POSIX, () => {
  const { root, main } = repos();
  git(root, 'clone', '-q', path.join(root, 'origin.git'), 'other');
  git(path.join(root, 'other'), 'commit', '-q', '--allow-empty', '-m', 'a merged PR');
  git(path.join(root, 'other'), 'push', '-q', 'origin', 'main');
  const r = spawnSync(path.join(main, 'scripts', 'sync-main.sh'), [], { cwd: main, env: { ...agent, THREADBEAR_HOME: path.join(root, 'home') }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /main fast-forwarded to GitHub's \(1 commits\)/);
  assert.equal(git(main, 'rev-parse', 'main'), git(root, '--git-dir=origin.git', 'rev-parse', 'main'));
  // The reset after a checked rebase (both moved) isn't run here: it and
  // the fast-forward are checked to carry the same word, and nothing else
  // in the script moves main's own checkout.
  const moves = fs.readFileSync(SYNC, 'utf8').split('\n').filter((l) => /^[^#]*\bgit (merge|reset|pull|update-ref|checkout|rebase|branch -f|commit)(?![-\w])/.test(l) && !/\bgit -C "\$wt"/.test(l));
  assert.equal(moves.length, 2, moves.join('\n'));
  for (const l of moves) assert.match(l, /THREADBEAR_MOVE_MAIN=1 git (merge|reset)/, l);
});

test("each hook is installed by itself: someone else's is left alone and said once, and ours carry their marker", POSIX, () => {
  const { main } = repos();
  const install = () => spawnSync('bash', [path.join(main, 'scripts', 'git-hooks', 'install.sh')], { cwd: main, env: person, encoding: 'utf8' });
  assert.equal(install().stdout, '', 'nothing to do, nothing said, the second time');
  for (const name of ['reference-transaction', 'pre-rebase']) {
    const ours = fs.readFileSync(path.join(HOOKS, name), 'utf8');
    assert.match(ours.split('\n')[1]!, new RegExp(`^# threadbear-${name} \\d+$`), `${name}: the marker is its second line`);
    const hook = path.join(main, '.git', 'hooks', name);
    assert.equal(fs.readFileSync(hook, 'utf8'), ours);
    assert.ok(fs.statSync(hook).mode & 0o100, `${name} can run`);
    fs.writeFileSync(hook, '#!/bin/sh\n# mine\nexit 0\n', { mode: 0o755 });
    const r = install();
    assert.match(r.stdout, new RegExp(`^${name}: not installed \\(.*is someone else's, and was left as it is\\)`, 'm'));
    assert.doesNotMatch(r.stdout, /refused from here on/, 'the other hooks are as they were');
    assert.equal(install().stdout, '', 'said once');
    assert.equal(fs.readFileSync(hook, 'utf8'), '#!/bin/sh\n# mine\nexit 0\n');
    fs.rmSync(hook);
    assert.match(install().stdout, new RegExp(`^${name}: .* is refused from here on`, 'm'));
    // Ours with its run bit off is one git skips: setup puts the bit back.
    fs.chmodSync(hook, 0o644);
    assert.match(install().stdout, new RegExp(`^${name}: .* is refused again \\(its run bit was off\\)$`, 'm'));
    assert.ok(fs.statSync(hook).mode & 0o100);
  }
  // Run from inside another repo's git hook, it still installs here and not there.
  const { main: elsewhere } = repos();
  for (const name of ['reference-transaction', 'pre-rebase', 'pre-push']) fs.rmSync(path.join(elsewhere, '.git', 'hooks', name));
  fs.rmSync(path.join(main, '.git', 'hooks', 'pre-rebase'));
  const inHook = spawnSync('bash', [path.join(main, 'scripts', 'git-hooks', 'install.sh')], { cwd: main, env: { ...person, GIT_DIR: path.join(elsewhere, '.git'), GIT_WORK_TREE: elsewhere, GIT_INDEX_FILE: path.join(elsewhere, '.git', 'index') }, encoding: 'utf8' });
  assert.match(inHook.stdout, /^pre-rebase: .* is refused from here on/m);
  assert.deepEqual([fs.existsSync(path.join(main, '.git', 'hooks', 'pre-rebase')), fs.existsSync(path.join(elsewhere, '.git', 'hooks', 'pre-rebase'))], [true, false]);
});
