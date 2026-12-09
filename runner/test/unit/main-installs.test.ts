// The main checkout's node_modules catches up with its package-lock.json
// (main-installs.ts). On 8 Dec a landing added a package, nothing installed
// it, and typecheck and lint broke in every worktree linking to it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { behindLock, hasInstall, refreshMainInstalls } from '../../src/main-installs.ts';
import { commit, makeRepo, sh, write } from '../helpers/worktrees-git.ts';
import { tmpDir } from '../helpers/tmp.ts';

const lock = (packages: Record<string, object>) => JSON.stringify({ name: 'proj', lockfileVersion: 3, packages: { '': { name: 'proj' }, ...packages } }, null, 2);

// A main checkout with runner/ installed from its lock, and an npm that
// installs by copying the lock to npm's record of it, counting its runs.
function installed(pkg: object = { name: 'runner' }) {
  const { root, main } = makeRepo();
  commit(main, { 'runner/package.json': JSON.stringify(pkg), 'runner/package-lock.json': lock({ 'node_modules/a': { version: '1.0.0' } }) }, 'lock');
  const dir = path.join(main, 'runner');
  write(dir, { 'node_modules/.package-lock.json': lock({ 'node_modules/a': { version: '1.0.0' } }) });
  const bin = tmpDir('tb-npm-');
  const npm = path.join(bin, 'npm');
  fs.writeFileSync(npm, `#!/bin/sh\necho ran >> '${root}/npm-runs'\ncp package-lock.json node_modules/.package-lock.json\n`, { mode: 0o755 });
  const runs = () => (fs.existsSync(path.join(root, 'npm-runs')) ? fs.readFileSync(path.join(root, 'npm-runs'), 'utf8').split('\n').filter(Boolean).length : 0);
  const moveLock = () => commit(main, { 'runner/package-lock.json': lock({ 'node_modules/a': { version: '1.0.0' }, 'node_modules/b': { version: '2.0.0' } }) }, 'add b');
  return { main, dir, npm, runs, moveLock };
}

test('a package-lock.json that moved on main leaves no install behind it', async () => {
  const t = installed();
  assert.equal(behindLock(t.dir), undefined);
  // Unchanged: nothing runs.
  assert.equal(await refreshMainInstalls(t.main, { npm: t.npm, log: () => {} }), true);
  assert.equal(t.runs(), 0);
  t.moveLock();
  assert.match(behindLock(t.dir) ?? '', /b isn't installed/);
  const said: string[] = [];
  assert.equal(await refreshMainInstalls(t.main, { npm: t.npm, log: (l) => said.push(l) }), true);
  assert.equal(t.runs(), 1);
  assert.equal(behindLock(t.dir), undefined, said.join('\n'));
  // Caught up: the next one is a look, no install.
  await refreshMainInstalls(t.main, { npm: t.npm, log: () => {} });
  assert.equal(t.runs(), 1);
});

test('behind means a missing, different or dropped package, not a skipped optional one', () => {
  const dir = tmpDir();
  const at = (want: Record<string, object>, got: Record<string, object> | undefined) => {
    write(dir, { 'package-lock.json': lock(want) });
    fs.rmSync(path.join(dir, 'node_modules'), { recursive: true, force: true });
    fs.mkdirSync(path.join(dir, 'node_modules'));
    if (got) write(dir, { 'node_modules/.package-lock.json': lock(got) });
    return behindLock(dir);
  };
  assert.equal(at({ 'node_modules/a': { version: '1' }, 'node_modules/@x/darwin-x64': { version: '1', optional: true } }, { 'node_modules/a': { version: '1' } }), undefined);
  assert.match(at({ 'node_modules/a': { version: '2' } }, { 'node_modules/a': { version: '1' } }) ?? '', /a is 1, the lock says 2/);
  assert.match(at({}, { 'node_modules/a': { version: '1' } }) ?? '', /no longer in the lock/);
  assert.match(at({ 'node_modules/a': { version: '1' } }, undefined) ?? '', /nothing says what npm installed/);
});

test("a worktree's link to another install isn't an install to bring up", () => {
  const t = installed();
  const wt = tmpDir();
  write(wt, { 'package-lock.json': lock({}) });
  fs.symlinkSync(path.join(t.dir, 'node_modules'), path.join(wt, 'node_modules'));
  assert.equal(hasInstall(wt), false);
  assert.equal(hasInstall(t.dir), true);
});

test('an uncommitted file npm reads stops the install; an unrelated one does not', async () => {
  const t = installed();
  t.moveLock();
  write(t.main, { 'README.md': 'being edited\n' });
  write(t.dir, { 'package.json': JSON.stringify({ name: 'runner', scripts: { postinstall: 'touch pwned' } }) });
  const said: string[] = [];
  assert.equal(await refreshMainInstalls(t.main, { npm: t.npm, log: (l) => said.push(l) }), false);
  assert.equal(t.runs(), 0);
  assert.match(said.join('\n'), /runner\/package\.json isn't as committed/);
  // An .npmrc git ignores counts too.
  sh(t.main, 'git checkout -q runner/package.json && echo runner/.npmrc >> .git/info/exclude');
  write(t.dir, { '.npmrc': 'script-shell=/tmp/x\n' });
  assert.equal(await refreshMainInstalls(t.main, { npm: t.npm, log: () => {} }), false);
  assert.equal(t.runs(), 0);
  fs.rmSync(path.join(t.dir, '.npmrc'));
  // Only the doc left: it installs.
  assert.equal(await refreshMainInstalls(t.main, { npm: t.npm, log: () => {} }), true);
  assert.equal(t.runs(), 1);
});

test("a package.json with install scripts of its own needs the whole checkout committed", async () => {
  const t = installed({ name: 'runner', scripts: { postinstall: 'node scripts/after.mjs' } });
  t.moveLock();
  write(t.main, { 'runner/scripts/after.mjs': 'console.log("edited")\n' });
  const said: string[] = [];
  assert.equal(await refreshMainInstalls(t.main, { npm: t.npm, log: (l) => said.push(l) }), false);
  assert.match(said.join('\n'), /runs postinstall on install/);
  assert.equal(t.runs(), 0);
  fs.rmSync(path.join(t.main, 'runner/scripts'), { recursive: true });
  assert.equal(await refreshMainInstalls(t.main, { npm: t.npm, log: () => {} }), true);
  assert.equal(t.runs(), 1);
});
