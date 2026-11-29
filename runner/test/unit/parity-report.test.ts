import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const nightly = fileURLToPath(new URL('../../../scripts/parity/nightly.sh', import.meta.url));
const quota = 'no Claude login with room in the small-model pool';

test('nightly parity reports a quota block once and keeps reporting new failures', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'parity-report-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  // Allow only the host probe. The check reads completed galleries locally.
  fs.writeFileSync(path.join(home, 'ssh'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const galleries = path.join(home, 'Library', 'Caches', 'Threadbear', 'parity');
  let day = 0;
  const report = (lookErrors: string[], failures: string[] = [], looked = true) => {
    const gallery = path.join(galleries, `2026-11-${String(++day).padStart(2, '0')}-0400`);
    fs.mkdirSync(gallery, { recursive: true });
    const file = path.join(gallery, 'results.json');
    const results = JSON.stringify({ failures, differences: [], looked, lookErrors });
    fs.writeFileSync(file, results);
    const out = execFileSync('bash', [nightly, '--check'], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, PATH: `${home}:${process.env.PATH}`, THREADBEAR_PARITY_HOST: 'fixture' },
    });
    assert.equal(fs.readFileSync(file, 'utf8'), results, 'the gallery keeps the full warning');
    assert.ok(fs.existsSync(path.join(gallery, '.reported')));
    return out;
  };
  assert.match(report([quota]), /no Claude login with room/);
  assert.equal(report([quota]), '');
  const next = report([quota, 'judge timed out'], ['missing phone picture']);
  assert.match(next, /missing phone picture/);
  assert.match(next, /judge timed out/);
  assert.doesNotMatch(next, /no Claude login with room/);
  assert.equal(report([], [], false), '', 'an unjudged gallery does not end the block');
  assert.equal(report([quota]), '');
  assert.equal(report([]), '', 'the judge is back');
  assert.match(report([quota]), /no Claude login with room/);
});
