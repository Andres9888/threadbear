// The main checkout's node_modules catches up with its package-lock.json
// (main-installs.ts). On 8 Dec a landing added a package, nothing installed
// it, and typecheck and lint broke in every worktree linking to it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { behindLock, hasInstall, recordBehind, refreshMainInstalls } from '../../src/main-installs.ts';
import { commit, makeRepo, sh, write } from '../helpers/worktrees-git.ts';
import { tmpDir } from '../helpers/tmp.ts';

const lock = (packages: Record<string, object>) => JSON.stringify({ name: 'proj', lockfileVersion: 3, packages: { '': { name: 'proj' }, ...packages } }, null, 2);

// A main checkout with runner/ installed from its lock, and an npm that
// installs by copying the lock to npm's record of it, noting each run's
// arguments (`fail` there: it fails instead).
function installed(pkg: object = { name: 'runner' }) {
  const { root, main } = makeRepo();
  commit(main, { 'runner/package.json': JSON.stringify(pkg), 'runner/package-lock.json': lock({ 'node_modules/a': { version: '1.0.0' } }) }, 'lock');
  const dir = path.join(main, 'runner');
  write(dir, { 'node_modules/.package-lock.json': lock({ 'node_modules/a': { version: '1.0.0' } }) });
  const bin = tmpDir('tb-npm-');
  const npm = path.join(bin, 'npm');
  fs.writeFileSync(npm, `#!/bin/sh\ntest -f '${root}/fail' && exit 1\necho "$*" >> '${root}/npm-runs'\ncp package-lock.json node_modules/.package-lock.json\n`, { mode: 0o755 });
  const runs = () => (fs.existsSync(path.join(root, 'npm-runs')) ? fs.readFileSync(path.join(root, 'npm-runs'), 'utf8').split('\n').filter(Boolean) : []);
  const moveLock = (v = '2.0.0') => commit(main, { 'runner/package-lock.json': lock({ 'node_modules/a': { version: '1.0.0' }, 'node_modules/b': { version: v } }) }, `b ${v}`);
  const refresh = (o: Parameters<typeof refreshMainInstalls>[1] = {}, said: string[] = []) => refreshMainInstalls(main, { npm, log: (l) => said.push(l), ...o });
  return { root, main, dir, runs, moveLock, refresh };
}

test('a package-lock.json that moved on main leaves no install behind it', async () => {
  const t = installed();
  assert.equal(behindLock(t.dir), undefined);
  // Unchanged: nothing runs.
  assert.equal(await t.refresh(), true);
  assert.deepEqual(t.runs(), []);
  t.moveLock();
  assert.equal(behindLock(t.dir)?.need, 'install');
  const said: string[] = [];
  assert.equal(await t.refresh({}, said), true);
  assert.equal(t.runs().length, 1);
  assert.match(t.runs()[0], /^install --no-save/);
  assert.doesNotMatch(t.runs()[0], /ignore-scripts/, 'a clean checkout runs the scripts');
  assert.match(said.join('\n'), /runner: the main checkout's node_modules is behind its lock/);
  assert.equal(behindLock(t.dir), undefined);
  // Caught up: the next one is a look, no install.
  assert.equal(await t.refresh(), true);
  assert.equal(t.runs().length, 1);
});

test('uncommitted changes in the checkout install without scripts, and the scripts run once it is clean', async () => {
  const t = installed();
  t.moveLock();
  // Mike's doc, as on 8 Dec, and an agent's install script.
  write(t.main, { 'README.md': 'being edited\n' });
  write(t.dir, { 'package.json': JSON.stringify({ name: 'runner', scripts: { postinstall: 'touch pwned' } }) });
  const said: string[] = [];
  assert.equal(await t.refresh({}, said), true);
  assert.deepEqual(t.runs(), ['install --no-save --no-audit --no-fund --loglevel=error --ignore-scripts']);
  assert.match(said.join('\n'), /without install scripts/);
  assert.equal(behindLock(t.dir)?.need, 'scripts');
  // Still dirty: nothing more to do.
  assert.equal(await t.refresh(), true);
  assert.equal(t.runs().length, 1);
  sh(t.main, 'git checkout -q -- .');
  assert.equal(await t.refresh(), true);
  assert.deepEqual(t.runs().slice(1), ['rebuild --loglevel=error']);
  assert.equal(behindLock(t.dir), undefined);
});

test('a landing approved on a card never runs install scripts, clean or not', async () => {
  const t = installed();
  t.moveLock();
  assert.equal(await t.refresh({ scripts: false }), true);
  assert.match(t.runs()[0], /--ignore-scripts$/);
});

test('untracked files and submodules count as uncommitted', async () => {
  const t = installed();
  t.moveLock();
  write(t.main, { 'runner/binding.gyp': '{}\n' });
  await t.refresh();
  assert.match(t.runs()[0], /--ignore-scripts$/);
  fs.rmSync(path.join(t.main, 'runner/binding.gyp'));
  t.moveLock('3.0.0');
  commit(t.main, { '.gitmodules': '' }, 'modules');
  await t.refresh();
  assert.match(t.runs()[1], /--ignore-scripts$/);
});

test('a failed install is tried again; one npm leaves short of the lock is not', async () => {
  const t = installed();
  t.moveLock();
  fs.writeFileSync(path.join(t.root, 'fail'), '');
  const said: string[] = [];
  assert.equal(await t.refresh({}, said), false);
  assert.match(said.join('\n'), /npm install in .* failed/);
  fs.rmSync(path.join(t.root, 'fail'));
  // npm that leaves b out (omit=dev, say): stamped, so not installed again.
  fs.writeFileSync(path.join(t.root, 'npm-runs'), '');
  const npm = path.join(t.root, 'short-npm');
  fs.writeFileSync(npm, `#!/bin/sh\necho "$*" >> '${t.root}/npm-runs'\n`, { mode: 0o755 });
  assert.equal(await t.refresh({ npm }), true);
  assert.equal(await t.refresh({ npm }), true);
  assert.equal(t.runs().length, 1);
});

test('installs from git wait for a clean checkout', async () => {
  const t = installed();
  commit(t.main, { 'runner/package-lock.json': lock({ 'node_modules/a': { version: '1.0.0' }, 'node_modules/g': { version: '1.0.0', resolved: 'git+ssh://git@github.com/x/g.git#abc' } }) }, 'git dep');
  write(t.main, { 'README.md': 'being edited\n' });
  const said: string[] = [];
  assert.equal(await t.refresh({}, said), false);
  assert.deepEqual(t.runs(), []);
  assert.match(said.join('\n'), /installs packages from git/);
});

test("npm's record: a missing, different or dropped package is behind, a skipped optional one isn't", () => {
  const dir = tmpDir();
  const at = (want: Record<string, object>, got: Record<string, object> | undefined) => {
    write(dir, { 'package-lock.json': lock(want) });
    fs.rmSync(path.join(dir, 'node_modules'), { recursive: true, force: true });
    fs.mkdirSync(path.join(dir, 'node_modules'));
    if (got) write(dir, { 'node_modules/.package-lock.json': lock(got) });
    return recordBehind(dir);
  };
  assert.equal(at({ 'node_modules/a': { version: '1' }, 'node_modules/@x/darwin-x64': { version: '1', optional: true } }, { 'node_modules/a': { version: '1' } }), undefined);
  assert.match(at({ 'node_modules/a': { version: '2' } }, { 'node_modules/a': { version: '1' } }) ?? '', /a is 1, the lock says 2/);
  assert.match(at({ 'node_modules/a': { version: '1', integrity: 'sha512-new' } }, { 'node_modules/a': { version: '1', integrity: 'sha512-old' } }) ?? '', /^a is/);
  assert.match(at({ 'packages/ui/node_modules/a': { version: '2' } }, { 'packages/ui/node_modules/a': { version: '1' } }) ?? '', /^a is 1/);
  assert.match(at({}, { 'node_modules/a': { version: '1' } }) ?? '', /no longer in the lock/);
  assert.match(at({ 'node_modules/a': { version: '1' } }, undefined) ?? '', /nothing says what npm installed/);
});

test("only npm's own installs: not a worktree's link, nor pnpm's or yarn's", () => {
  const t = installed();
  const wt = tmpDir();
  write(wt, { 'package-lock.json': lock({}) });
  fs.symlinkSync(path.join(t.dir, 'node_modules'), path.join(wt, 'node_modules'));
  assert.equal(hasInstall(wt), false);
  assert.equal(hasInstall(t.dir), true);
  write(t.dir, { 'yarn.lock': '' });
  assert.equal(hasInstall(t.dir), false);
});
