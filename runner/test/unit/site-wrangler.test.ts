// The site's check, deploy and media upload run Wrangler with Mike's
// Cloudflare login. Daybreak finding 225 (3 Dec 2026): they ran
// `npx wrangler@4`, whatever npm resolved that day. Now only the copy
// site/package-lock.json pins, and nothing when it isn't installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers/fakes.ts';
// @ts-expect-error: plain JS with no types
import { wranglerBin } from '../../../site/scripts/wrangler.mjs';

const SITE = path.resolve(import.meta.dirname, '../../../site');
const read = (f: string) => fs.readFileSync(path.join(SITE, f), 'utf8');

test('finding 225: no site script fetches Wrangler with npx', () => {
  const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
  for (const [name, cmd] of Object.entries(pkg.scripts)) assert.doesNotMatch(cmd, /\bnpx\b|wrangler@/, `npm run ${name}`);
  for (const f of fs.readdirSync(path.join(SITE, 'scripts')).filter((x) => x.endsWith('.mjs'))) {
    assert.doesNotMatch(read(`scripts/${f}`).replace(/^\s*\/\/.*$/gm, ''), /["']npx["']|wrangler@\d/, `site/scripts/${f}`);
  }
  assert.match(read('scripts/media.mjs'), /from "\.\/wrangler\.mjs"/, 'the media upload goes through the locked one');
});

test('finding 225: Wrangler is an exact dev dependency the lock pins with an integrity hash', () => {
  const pkg = JSON.parse(read('package.json')) as { devDependencies?: Record<string, string> };
  const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, { version?: string; integrity?: string; devDependencies?: Record<string, string> }> };
  const want = pkg.devDependencies?.wrangler;
  assert.match(want ?? '', /^\d+\.\d+\.\d+$/, 'an exact version, not a range');
  assert.equal(lock.packages['']?.devDependencies?.wrangler, want, 'the lock was made from this package.json');
  assert.equal(lock.packages['node_modules/wrangler']?.version, want);
  assert.match(lock.packages['node_modules/wrangler']?.integrity ?? '', /^sha512-/);
});

test('finding 225: the wrapper refuses a missing or different install and runs only the locked one', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ packages: { 'node_modules/wrangler': { version: '4.170.0' } } }));
  assert.throws(() => wranglerBin(dir), /npm ci/);
  const installed = path.join(dir, 'node_modules', 'wrangler');
  fs.mkdirSync(installed, { recursive: true });
  fs.writeFileSync(path.join(installed, 'package.json'), JSON.stringify({ version: '4.999.0' }));
  assert.throws(() => wranglerBin(dir), /found 4\.999\.0.*npm ci/);
  fs.writeFileSync(path.join(installed, 'package.json'), JSON.stringify({ version: '4.170.0' }));
  assert.equal(wranglerBin(dir), path.join(installed, 'bin', 'wrangler.js'));
  fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ packages: {} }));
  assert.throws(() => wranglerBin(dir), /no Wrangler/);
});
