// The ready-made Windows and Linux app: which release setup takes, that
// nothing unchecked is ever installed (scripts/app-download.mjs), and the
// pinned Rust it's built with (desktop/scripts/pinned-cargo.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpDir } from '../helpers/tmp.ts';

const root = path.join(import.meta.dirname, '..', '..', '..');
const load = (...parts: string[]) => import(pathToFileURL(path.join(root, ...parts)).href);
const { archiveFor, checkingGh, downloadApp, envWith, manifestMatches, missingLibraries, releasesFor, releasesIn } = await load('scripts', 'app-download.mjs');
const { checked, pinsFor } = await load('desktop', 'scripts', 'pinned-cargo.mjs');
const { smartAppControl } = await load('scripts', 'desktop-app.mjs');
const id = (c: string) => c.repeat(40);

test('releases are read newest first, and only signed-style tags by their day', () => {
  const list = [`${id('a')}\trefs/tags/release/2026-12-22`, `${id('b')}\trefs/tags/release/2026-12-22^{}`, `${id('c')}\trefs/tags/release/2026-12-24`, `${id('d')}\trefs/tags/release/2026-12-24^{}`, `${id('e')}\trefs/tags/release/2026-12-25`, `${id('f')}\trefs/tags/release/next^{}`].join('\n');
  assert.deepEqual(releasesIn(list), [
    { tag: 'release/2026-12-24', tagOid: id('c'), commit: id('d') },
    { tag: 'release/2026-12-22', tagOid: id('a'), commit: id('b') },
  ]);
});

test("a copy with its own changes to the app, committed or not, doesn't take Mike's", () => {
  const fetched: string[] = [];
  const git = (own: { dirty?: boolean; committed?: boolean; newer?: boolean; shallow?: boolean; behind?: boolean }) => (...args: string[]) => {
    const said = (ok: boolean, out = '') => ({ ok, out });
    if (args.includes('--is-shallow-repository')) return said(true, String(Boolean(own.shallow)));
    if (args[0] === 'status') return said(true, own.dirty ? ' M desktop/gpui/src/app.rs' : '');
    if (args[0] === 'diff') return said(!own.committed);
    if (args[0] === 'ls-remote') return said(true, `${id('9')}\trefs/heads/main\n${id('a')}\trefs/tags/release/2026-12-24\n${id('b')}\trefs/tags/release/2026-12-24^{}`);
    if (args[0] === 'cat-file') return said(!own.behind);
    if (args[0] === 'fetch') return fetched.push(args.join(' ')), said(true);
    if (args.includes('--is-ancestor')) return said(!own.newer);
    return said(true, id('9'));
  };
  const suits = { releases: [{ tag: 'release/2026-12-24', tagOid: id('a'), commit: id('b') }] };
  assert.deepEqual(releasesFor('/x', { git: git({}) }), suits);
  assert.match(releasesFor('/x', { git: git({ dirty: true }) }).why, /its own changes/);
  assert.match(releasesFor('/x', { git: git({ committed: true }) }).why, /its own changes/);
  assert.match(releasesFor('/x', { git: git({ newer: true }) }).why, /older than/);
  assert.match(releasesFor('/x', { git: git({ shallow: true }) }).why, /only part of its history/);
  assert.match(releasesFor('/x', { git: git({ behind: true }), look: true }).why, /dry run/);
  assert.deepEqual(fetched, [], 'nothing fetched so far');
  assert.deepEqual(releasesFor('/x', { git: git({ behind: true }) }), suits);
  assert.deepEqual(fetched, ['fetch --quiet --no-tags --no-write-fetch-head https://github.com/mikecann/threadbear.git refs/heads/main'], 'no branch or tag written');
});

const file = archiveFor() ?? '';
const here = { skip: !file && 'no ready-made app for this computer' };
const release = { tag: 'release/2026-12-24', tagOid: id('a'), commit: id('b') };

function world(o: { manifest?: object; text?: string; ghSays?: number; extra?: string } = {}) {
  const dir = tmpDir();
  const exe = process.platform === 'win32' ? '.exe' : '';
  const programs = [`threadbear-gpui${exe}`, `threadbear-web-helper${exe}`];
  const inside = [...programs, ...(o.extra ? [o.extra] : [])];
  for (const f of inside) fs.writeFileSync(path.join(dir, f), 'the app');
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot!, 'System32', 'tar.exe') : 'tar';
  assert.equal(spawnSync(tar, [...(process.platform === 'win32' ? ['-a', '-c', '-f'] : ['-czf']), path.join(dir, file), '-C', dir, ...inside]).status, 0);
  const archive = fs.readFileSync(path.join(dir, file));
  const sha256 = createHash('sha256').update(archive).digest('hex');
  const files: Record<string, Buffer> = { [file]: archive, [`${file}.provenance.json`]: Buffer.from(o.text ?? JSON.stringify({ file, sha256, ...release, ...o.manifest })), [`${file}.sigstore.jsonl`]: Buffer.from('{}') };
  const asked: string[][] = [];
  return {
    into: path.join(dir, 'in'), name: programs[0], asked,
    opts: {
      into: path.join(dir, 'in'), programs,
      suits: { releases: [{ ...release, tag: 'release/2026-12-25' }, release] },
      gh: { gh: 'gh' },
      fetchFile: async (tag: string, f: string) => (tag === release.tag ? files[f] : undefined),
      run: (_: string, args: string[]) => (asked.push(args), { status: o.ghSays ?? 0, stderr: 'no attestation' }),
    },
  };
}

test('the newest release that has the app is checked, then unpacked, and cleared up', here, async () => {
  const w = world();
  const got = await downloadApp('/x', w.opts);
  assert.equal(got.tag, release.tag);
  assert.equal(fs.readFileSync(path.join(got.dir, w.name), 'utf8'), 'the app');
  assert.equal(w.asked.length, 2, 'the archive and its manifest');
  for (const args of w.asked) assert.match(args.join(' '), /^attestation verify .* --repo mikecann\/threadbear --signer-workflow mikecann\/threadbear\/\.github\/workflows\/desktop-release\.yml --source-ref refs\/heads\/main --deny-self-hosted-runners$/);
  got.done();
  assert.deepEqual(fs.readdirSync(w.into), []);
});

test('a download that fails its check is never unpacked or kept', here, async () => {
  for (const [bad, why] of [[{ ghSays: 1 }, /couldn't be checked as Mike's.*no attestation/], [{ manifest: { commit: id('c') } }, /for another release/], [{ manifest: { sha256: 'f'.repeat(64) } }, /for another release/], [{ text: 'PK not json' }, /for another release/], [{ extra: 'more.txt' }, /doesn't hold just the app/]] as const) {
    const w = world(bad);
    const got = await downloadApp('/x', w.opts);
    assert.match(got.why, why);
    assert.equal(got.dir, undefined);
    assert.deepEqual(fs.readdirSync(w.into), []);
  }
});

test("an app that's in isn't swapped for an older release's while the newest is being made", here, async () => {
  const got = await downloadApp('/x', { ...world().opts, newestOnly: true });
  assert.equal(got.later, true);
  assert.match(got.why, /2026-12-25's isn't up yet/);
});

test("with no gh, an old one, no release or no network, it says why instead", here, async () => {
  const { opts } = world();
  assert.match((await downloadApp('/x', { ...opts, gh: checkingGh(undefined, '') })).why, /needs the GitHub CLI/);
  assert.match(checkingGh(() => ({ status: 1 }), '/usr/bin/gh').why, /too old/);
  assert.match(checkingGh(() => ({ status: 0, stdout: '--bundle --repo --signer-workflow' }), '/usr/bin/gh').why, /too old/, 'one without every check');
  assert.match((await downloadApp('/x', { ...opts, fetchFile: async () => undefined })).why, /no release/);
  assert.match((await downloadApp('/x', { ...opts, fetchFile: async () => { throw new Error('offline'); } })).why, /failed \(offline\)/);
});

test('the manifest has to name this very file and release', () => {
  const at = { file: 'a.zip', sha256: 'x', ...release };
  assert.equal(manifestMatches(at, at), true);
  for (const k of Object.keys(at)) assert.equal(manifestMatches({ ...at, [k]: 'other' }, at), false, k);
  assert.equal(manifestMatches(null, at), false);
  assert.deepEqual(envWith({ GH_HOST: 'github.com' }, { gh_host: 'evil.dev', Path: 'x' }), { Path: 'x', GH_HOST: 'github.com' });
});

test('what a Linux program is missing is read from ldd', () => {
  assert.deepEqual(missingLibraries('\tlibasound.so.2 => not found\n\tlibc.so.6 => /lib/libc.so.6 (0x1)\n'), { libraries: ['libasound.so.2'], tooOld: false });
  assert.equal(missingLibraries('\tlibc.so.6 => not found\n').tooOld, true);
  assert.equal(missingLibraries("./app: /lib/libc.so.6: version `GLIBC_2.35' not found (required by ./app)").tooOld, true);
});

test('Smart App Control counts only when it is on', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const says = (n: number) => () => ({ stdout: `    VerifiedAndReputablePolicyState    REG_DWORD    0x${n}\r\n` });
  assert.equal(smartAppControl(says(1)), true);
  assert.equal(smartAppControl(says(0)), false);
  assert.equal(smartAppControl(says(2)), false);
});

test("the Rust for Windows and Linux is pinned at rust-toolchain.toml's version, and checked", () => {
  for (const target of ['x86_64-pc-windows-msvc', 'x86_64-unknown-linux-gnu']) {
    const { version, pins } = pinsFor(root, target);
    assert.deepEqual(pins.map((p: { part: string }) => p.part), ['rustc', 'cargo', 'rust-std']);
    for (const p of pins) assert.ok(p.url.endsWith(`/${p.part}-${version}-${target}.tar.xz`), p.url);
  }
  assert.throws(() => pinsFor(root, 'riscv64-unknown-linux-gnu'), /no single good pin/);
  const sha256 = createHash('sha256').update('good').digest('hex');
  assert.equal(checked(Buffer.from('good'), { part: 'cargo', sha256 }).toString(), 'good');
  assert.throws(() => checked(Buffer.from('bad'), { part: 'cargo', sha256 }), /isn't the one main pins/);
});
