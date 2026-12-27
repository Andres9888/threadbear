import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { tmpDir } from '../helpers/tmp.ts';

const helper = pathToFileURL(path.resolve(import.meta.dirname, '../helpers/tmp.ts')).href;

// Runs a script that makes temp folders, as a test file does, and says which
// it made and how long it took to end.
function run(body: string): { made: string[]; ms: number } {
  const file = path.join(tmpDir(), 'makes-folders.ts');
  fs.writeFileSync(file, `import fs from 'node:fs';\nimport { execFileSync } from 'node:child_process';\nimport { DatabaseSync } from 'node:sqlite';\nimport { tmpDir } from ${JSON.stringify(helper)};\n${body}`);
  const r = spawnSync(process.execPath, [file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim()) as { made: string[]; at: number };
  return { made: out.made, ms: Date.now() - out.at };
}

test('temp folders go when the process ends', () => {
  const { made } = run(`const made = [tmpDir(), tmpDir()];
for (const d of made) fs.writeFileSync(d + '/file', 'x');
console.log(JSON.stringify({ made, at: Date.now() }));`);
  assert.equal(made.length, 2);
  for (const d of made) assert.ok(!fs.existsSync(d), d);
});

// On Windows an open database can't be deleted; on a Mac a locked file can't.
const canHold = process.platform === 'win32' || process.platform === 'darwin';
test('many temp folders that cannot go share one short wait at exit', { skip: canHold ? false : 'nothing here holds a file from its owner' }, () => {
  const hold = process.platform === 'win32' ? "open.push(new DatabaseSync(f)); open.at(-1)!.exec('create table t (a)');" : "fs.writeFileSync(f, 'x'); execFileSync('/usr/bin/chflags', ['uchg', f]);";
  const { made, ms } = run(`const open: DatabaseSync[] = [];
const made: string[] = [];
for (let i = 0; i < 12; i++) { const d = tmpDir(); made.push(d); const f = d + '/held'; ${hold} }
process.on('exit', () => { if (open.length > 99) console.log(open); });
console.log(JSON.stringify({ made, at: Date.now() }));
process.exit(0);`);
  if (process.platform === 'darwin') {
    for (const d of made) {
      assert.ok(fs.existsSync(path.join(d, 'held')), 'it was held');
      execFileSync('/usr/bin/chflags', ['nouchg', path.join(d, 'held')]);
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
  assert.ok(ms < 12_000, `12 held folders took ${ms} ms to give up on`);
});
