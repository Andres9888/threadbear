// scripts/packages-stale.sh, which check.sh asks before each npm ci. It used
// to install only when node_modules was missing, so a worktree's own older
// install outlived a merge that changed package-lock.json: Mike's 10 Dec
// release added @tanstack/oracles to runner/, and a bring-in's landing failed
// the runner typecheck on the old packages until npm ci was run by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers/tmp.ts';

const SCRIPT = path.join(import.meta.dirname, '..', '..', '..', 'scripts', 'packages-stale.sh');

const needsPackages = (dir: string): boolean =>
  spawnSync('bash', ['-c', '. "$1" && needs_packages "$2"', 'bash', SCRIPT, dir], { encoding: 'utf8' }).status === 0;

// A folder with a package-lock.json written at `lock` and an npm install
// whose hidden lock file was written at `installed` (seconds since 1970).
function folder(lock: number, installed?: number): string {
  const dir = tmpDir('packages-stale-');
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}\n');
  fs.utimesSync(path.join(dir, 'package-lock.json'), lock, lock);
  if (installed !== undefined) {
    fs.mkdirSync(path.join(dir, 'node_modules'));
    fs.writeFileSync(path.join(dir, 'node_modules', '.package-lock.json'), '{}\n');
    fs.utimesSync(path.join(dir, 'node_modules', '.package-lock.json'), installed, installed);
  }
  return dir;
}

const BEFORE = 1_765_000_000;
const AFTER = BEFORE + 3600;

test('no node_modules needs an install', () => {
  assert.equal(needsPackages(folder(BEFORE)), true);
});

test('an install made after package-lock.json last changed is kept', () => {
  assert.equal(needsPackages(folder(BEFORE, AFTER)), false);
});

test('an install older than package-lock.json (a merge brought new packages) needs npm ci again', () => {
  assert.equal(needsPackages(folder(AFTER, BEFORE)), true);
});

test("a link to another checkout's node_modules is left to the link check", { skip: process.platform === 'win32' && 'symlinks need an admin on Windows' }, () => {
  const other = folder(BEFORE, BEFORE);
  const dir = folder(AFTER);
  fs.symlinkSync(path.join(other, 'node_modules'), path.join(dir, 'node_modules'));
  assert.equal(needsPackages(dir), false);
});

test("the main checkout's install, stamped by main-installs.ts, is left to it", () => {
  const dir = folder(AFTER, BEFORE);
  fs.writeFileSync(path.join(dir, 'node_modules', '.threadbear-installed.json'), '{"lock":"x"}\n');
  assert.equal(needsPackages(dir), false);
});

test("a node_modules npm didn't make (no hidden lock file) is left alone", () => {
  const dir = folder(AFTER, BEFORE);
  fs.rmSync(path.join(dir, 'node_modules', '.package-lock.json'));
  assert.equal(needsPackages(dir), false);
});
