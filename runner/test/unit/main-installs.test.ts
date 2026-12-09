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
// installs by copying the lock to npm's record of it, noting where it ran
// and with what, and keeping copies of what it was given to read.
function installed(pkg: object = { name: 'runner' }) {
  const { root, main } = makeRepo();
  commit(main, { 'runner/package.json': JSON.stringify(pkg), 'runner/package-lock.json': lock({ 'node_modules/a': { version: '1.0.0' } }) }, 'lock');
  const dir = path.join(main, 'runner');
  write(dir, { 'node_modules/.package-lock.json': lock({ 'node_modules/a': { version: '1.0.0' } }) });
  const bin = tmpDir('tb-npm-');
  const npm = path.join(bin, 'npm');
  fs.writeFileSync(npm, `#!/bin/sh
test -f '${root}/fail' && exit 1
echo "$PWD $*" >> '${root}/npm-runs'
test -f '${root}/slow' && sleep 1
mkdir -p node_modules
cp package-lock.json node_modules/.package-lock.json
cp package.json node_modules/seen-package.json
test -f .npmrc && cp .npmrc node_modules/seen-npmrc
test -f vendor/x.tgz && cp vendor/x.tgz node_modules/seen-x.tgz
exit 0
`, { mode: 0o755 });
  const runs = () => (fs.existsSync(path.join(root, 'npm-runs')) ? fs.readFileSync(path.join(root, 'npm-runs'), 'utf8').split('\n').filter(Boolean) : []);
  const moveLock = (v = '2.0.0', extra: Record<string, object> = {}) => commit(main, { 'runner/package-lock.json': lock({ 'node_modules/a': { version: '1.0.0' }, 'node_modules/b': { version: v }, ...extra }) }, `b ${v}`);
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
  assert.equal(await t.refresh({}, said), true, said.join('\n'));
  assert.deepEqual(t.runs(), [`${t.dir} install --no-save --no-audit --no-fund --loglevel=error`], 'in place, scripts and all, with the checkout clean');
  assert.match(said.join('\n'), /runner: the main checkout's node_modules is behind its lock/);
  assert.equal(behindLock(t.dir), undefined);
  // Caught up: the next one is a look, no install.
  assert.equal(await t.refresh(), true);
  assert.equal(t.runs().length, 1);
});

test("with uncommitted changes, npm gets only what's committed, runs no scripts, and they run once it's clean", async () => {
  const t = installed();
  t.moveLock();
  // Mike's doc, as on 8 Dec; an agent's install script; an ignored .npmrc
  // naming a program.
  write(t.main, { 'README.md': 'being edited\n' });
  write(t.dir, { 'package.json': JSON.stringify({ name: 'runner', scripts: { postinstall: 'touch pwned' } }), '.npmrc': 'git=./evil.sh\n' });
  sh(t.main, 'echo runner/.npmrc >> .git/info/exclude');
  const said: string[] = [];
  assert.equal(await t.refresh({}, said), true, said.join('\n'));
  assert.equal(t.runs().length, 1);
  const [where, ...args] = t.runs()[0].split(' ');
  assert.ok(where.startsWith(path.join(t.main, '.git', 'threadbear-npm-build-')), where);
  assert.deepEqual(args, ['ci', '--no-workspaces', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(t.dir, 'node_modules/seen-package.json'), 'utf8')), { name: 'runner' });
  assert.equal(fs.existsSync(path.join(t.dir, 'node_modules/seen-npmrc')), false);
  assert.equal(fs.existsSync(where), false, 'the build folder goes');
  assert.match(said.join('\n'), /npm ci of what's committed, without install scripts/);
  assert.equal(behindLock(t.dir)?.need, 'scripts');
  // Still dirty: nothing more to do.
  assert.equal(await t.refresh(), true);
  assert.equal(t.runs().length, 1);
  // Clean, but the ignored .npmrc is still there: not yet.
  sh(t.main, 'git checkout -q -- .');
  assert.equal(await t.refresh(), true);
  assert.equal(t.runs().length, 1);
  fs.rmSync(path.join(t.dir, '.npmrc'));
  assert.equal(await t.refresh(), true);
  assert.deepEqual(t.runs().slice(1), [`${t.dir} rebuild --loglevel=error`]);
  assert.equal(behindLock(t.dir), undefined);
});

test('a committed tarball the lock installs comes from HEAD, not the disk', async () => {
  const t = installed();
  commit(t.main, { 'runner/vendor/x.tgz': 'committed' }, 'tarball');
  t.moveLock('2.0.0', { 'node_modules/x': { version: '1.0.0', resolved: 'file:vendor/x.tgz' } });
  write(t.dir, { 'vendor/x.tgz': 'swapped' });
  const said: string[] = [];
  assert.equal(await t.refresh({}, said), true, said.join('\n'));
  assert.equal(fs.readFileSync(path.join(t.dir, 'node_modules/seen-x.tgz'), 'utf8'), 'committed');
});

test("untracked files and submodules count as uncommitted; a lock with uncommitted changes, or one linking a folder, isn't installed then", async () => {
  const t = installed();
  t.moveLock();
  write(t.main, { 'runner/binding.gyp': '{}\n' });
  await t.refresh();
  assert.match(t.runs()[0], / ci --no-workspaces --ignore-scripts/);
  fs.rmSync(path.join(t.main, 'runner/binding.gyp'));
  t.moveLock('3.0.0');
  commit(t.main, { '.gitmodules': '' }, 'modules');
  await t.refresh();
  assert.match(t.runs()[1], / ci --no-workspaces --ignore-scripts/);
  sh(t.main, 'git rm -q .gitmodules && git commit -qm "no modules"');
  // Mike editing the lock itself: left alone.
  t.moveLock('4.0.0');
  write(t.dir, { 'package-lock.json': lock({ 'node_modules/b': { version: '5.0.0' } }) });
  const said: string[] = [];
  assert.equal(await t.refresh({}, said), false);
  assert.match(said.join('\n'), /package-lock\.json has uncommitted changes/);
  sh(t.main, 'git checkout -q -- runner/package-lock.json');
  t.moveLock('6.0.0', { 'node_modules/y': { resolved: 'y', link: true }, y: { version: '1.0.0' } });
  write(t.main, { 'README.md': 'being edited\n' });
  const linked: string[] = [];
  assert.equal(await t.refresh({}, linked), false);
  assert.match(linked.join('\n'), /links a folder of the checkout/);
  assert.equal(t.runs().length, 2);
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
  const npm = path.join(t.root, 'short-npm');
  fs.writeFileSync(npm, `#!/bin/sh\necho "$*" >> '${t.root}/short-runs'\n`, { mode: 0o755 });
  assert.equal(await t.refresh({ npm }), true);
  assert.equal(await t.refresh({ npm }), true);
  assert.equal(fs.readFileSync(path.join(t.root, 'short-runs'), 'utf8').trim().split('\n').length, 1);
});

test('two refreshes at once install once: the second looks again once it has the lock', async () => {
  const t = installed();
  t.moveLock();
  fs.writeFileSync(path.join(t.root, 'slow'), '');
  const both = await Promise.all([t.refresh(), t.refresh()]);
  assert.deepEqual(both, [true, true]);
  assert.equal(t.runs().length, 1);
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

test('a folder asked for by name with no install of its own is a failure, so worktree setup installs its own', async () => {
  const t = installed();
  fs.rmSync(path.join(t.dir, 'node_modules'), { recursive: true });
  fs.mkdirSync(path.join(t.dir, 'node_modules'));
  assert.equal(await t.refresh({ dirs: ['runner'], strict: true }), false);
  assert.equal(await t.refresh({ dirs: ['runner'] }), true);
});
