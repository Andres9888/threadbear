// The ready-made desktop app for Windows and Linux, for setup (step 8):
// which release's app suits this checkout, and fetching and checking it.
// .github/workflows/desktop-release.yml makes them. Node built-ins only.
//
// Nothing downloaded is unpacked, let alone run, until GitHub's CLI has
// checked its attestation: that this exact file was built on GitHub's own
// machines by that workflow on Mike's main. Then its manifest has to name the
// same release this checkout has. If any of that can't be done, or fails, the
// download isn't used, and setup builds the app here instead.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { onPath } from '../runner/src/platform.ts';

const REPO = 'mikecann/threadbear';
const MIKES_REPO = `https://github.com/${REPO}.git`;
const WORKFLOW = `${REPO}/.github/workflows/desktop-release.yml`;
const ARCHIVES = { 'win32-x64': 'threadbear-windows-x64.zip', 'linux-x64': 'threadbear-linux-x64.tar.gz' };
// What the app is built from: an edit of someone's own here means building it.
const APP_PATHS = ['desktop', 'shared', 'rust-toolchain.toml'];

export const archiveFor = (platform = process.platform, arch = process.arch) => ARCHIVES[`${platform}-${arch}`];

// This environment with these in it, and none of the same names in another case
// (Windows would take whichever came first).
export function envWith(set, from = process.env) {
  const names = Object.keys(set);
  return { ...Object.fromEntries(Object.entries(from).filter(([k]) => !names.includes(k.toUpperCase()))), ...set };
}

// Never a git.exe lying in this folder, a program the clone's config names, or a
// question nobody sees.
const gitIn = (repo) => (...args) => {
  const git = onPath('git', process.env.PATH ?? '');
  if (!git) return { ok: false, out: '' };
  const r = spawnSync(git, ['-C', repo, '-c', 'core.fsmonitor=false', ...args], { encoding: 'utf8', windowsHide: true, timeout: 180_000, stdio: ['ignore', 'pipe', 'ignore'], env: envWith({ GIT_TERMINAL_PROMPT: '0' }) });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim() };
};

// `git ls-remote --tags`' releases, newest first. A line ending ^{} is the
// commit its tag names.
export function releasesIn(lsRemote) {
  const found = new Map();
  for (const line of lsRemote.split('\n')) {
    const m = line.match(/^([0-9a-f]{40})\s+refs\/tags\/(release\/\d{4}-\d{2}-\d{2})(\^\{\})?$/);
    if (m) found.set(m[2], { ...found.get(m[2]), tag: m[2], [m[3] ? 'commit' : 'tagOid']: m[1] });
  }
  return [...found.values()].filter((r) => r.commit && r.tagOid).sort((x, y) => (x.tag < y.tag ? 1 : -1));
}

// The releases this checkout has all of, newest first, or why a ready-made
// app won't do: { releases } or { why }. Asks Mike's repo itself, by address,
// so neither a fork's remotes nor how lately they were fetched matters, and
// writes no branch or tag here. `look` (a dry run) doesn't fetch either.
export function releasesFor(repo, { git = gitIn(repo), look = false } = {}) {
  if (git('rev-parse', '--is-shallow-repository').out === 'true') return { why: "this copy has only part of its history (git fetch --unshallow gets the rest)" };
  const listed = git('ls-remote', MIKES_REPO, 'refs/heads/main', 'refs/tags/release/*');
  const main = listed.out.match(/^([0-9a-f]{40})\s+refs\/heads\/main$/m)?.[1];
  if (!listed.ok || !main) return { why: "GitHub's list of releases couldn't be read" };
  if (!git('cat-file', '-e', `${main}^{commit}`).ok) {
    if (look) return { why: "Mike's newest commits aren't here to compare with, and a dry run doesn't fetch them" };
    if (!git('fetch', '--quiet', '--no-tags', '--no-write-fetch-head', MIKES_REPO, 'refs/heads/main').ok) return { why: "Mike's newest commits couldn't be fetched to compare with" };
  }
  const base = git('merge-base', 'HEAD', main);
  if (!base.ok) return { why: "this copy can't be compared with Mike's" };
  const status = git('status', '--porcelain', '--', ...APP_PATHS);
  if (!status.ok || status.out || !git('diff', '--quiet', base.out, 'HEAD', '--', ...APP_PATHS).ok) return { why: 'this copy has its own changes to the app' };
  const releases = [];
  for (const r of releasesIn(listed.out)) {
    if (git('merge-base', '--is-ancestor', r.commit, 'HEAD').ok) releases.push(r);
    if (releases.length === 3) break;
  }
  return releases.length ? { releases } : { why: "this copy is older than Mike's releases" };
}

const CHECKS = ['--repo', REPO, '--signer-workflow', WORKFLOW, '--source-ref', 'refs/heads/main', '--deny-self-hosted-runners'];

// A gh that can check a download (older ones lack some of the checks), or how to get one.
export function checkingGh(run = spawnSync, gh = onPath('gh', process.env.PATH ?? '')) {
  const help = gh ? run(gh, ['attestation', 'verify', '--help'], { encoding: 'utf8', windowsHide: true }) : undefined;
  if (help?.status === 0 && ['--bundle', ...CHECKS].filter((f) => f.startsWith('--')).every((f) => help.stdout.includes(f))) return { gh };
  const how = process.platform === 'win32' ? 'winget install GitHub.cli' : 'https://github.com/cli/cli/blob/trunk/docs/install_linux.md';
  return { why: `${gh ? 'the GitHub CLI here is too old to check a download' : 'checking a download needs the GitHub CLI'} (${how})` };
}

// Whether the manifest is for this file and this release. gh has already
// checked who wrote it.
export function manifestMatches(manifest, { file, sha256, tag, tagOid, commit }) {
  return manifest?.file === file && manifest.sha256 === sha256 && manifest.tag === tag && manifest.tagOid === tagOid && manifest.commit === commit;
}

function parsed(bytes) {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    return undefined;
  }
}

async function get(tag, name) {
  const r = await fetch(`https://github.com/${REPO}/releases/download/${tag}/${name}`, { signal: AbortSignal.timeout(10 * 60_000) });
  if (r.status === 404) return undefined;
  if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

// Fetches, checks and unpacks the newest app there is for this checkout, in a
// new folder inside `into` (one only this person can write to; the system's
// temporary folder can be shared). { dir, tag, done } (done() clears it up), or
// { why } there isn't one: a download that fails its check is never unpacked.
// With `newestOnly` (an app is already in), an older release's isn't taken
// while the newest one's is still being made.
export async function downloadApp(repo, { into, programs, newestOnly = false, note = () => {}, fetchFile = get, run = spawnSync, ...given }) {
  const file = archiveFor();
  if (!file) return { why: `there's none for ${process.arch} yet` };
  const gh = given.gh ?? checkingGh();
  if (gh.why) return gh;
  const suits = given.suits ?? releasesFor(repo);
  if (suits.why) return suits;
  fs.mkdirSync(into, { recursive: true });
  const work = fs.mkdtempSync(path.join(into, '.threadbear-app-'));
  const done = () => fs.rmSync(work, { recursive: true, force: true });
  let ready = false;
  try {
    for (const release of newestOnly ? suits.releases.slice(0, 1) : suits.releases) {
      let files;
      try {
        // A release still being made has none, or only some, of the three.
        const bundle = await fetchFile(release.tag, `${file}.sigstore.jsonl`);
        if (!bundle) continue;
        note(`Downloading the app from ${release.tag}.`);
        files = { bundle, manifest: await fetchFile(release.tag, `${file}.provenance.json`), archive: await fetchFile(release.tag, file) };
      } catch (e) {
        return { why: `the download failed (${e.cause?.code ?? e.message})` };
      }
      if (!files.manifest || !files.archive) continue;
      const at = { archive: path.join(work, file), manifest: path.join(work, 'manifest.json'), bundle: path.join(work, 'bundle.jsonl') };
      for (const k of Object.keys(at)) fs.writeFileSync(at[k], files[k]);
      const env = envWith({ GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1' });
      for (const subject of [at.archive, at.manifest]) {
        const checked = run(gh.gh, ['attestation', 'verify', subject, '--bundle', at.bundle, ...CHECKS], { encoding: 'utf8', windowsHide: true, env, timeout: 180_000 });
        if (checked.status !== 0) return { why: `the one from ${release.tag} couldn't be checked as Mike's, so it wasn't used: ${(checked.stderr || checked.error?.message || 'gh gave no reason').trim().slice(0, 300)}` };
      }
      const sha256 = createHash('sha256').update(files.archive).digest('hex');
      if (!manifestMatches(parsed(files.manifest), { ...release, file, sha256 })) return { why: `the one from ${release.tag} is for another release, so it wasn't used` };
      const dir = path.join(work, 'app');
      fs.mkdirSync(dir);
      // Windows' own tar reads a .zip; Git Bash's doesn't.
      const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
      const unpacked = spawnSync(tar, ['-xf', at.archive, '-C', dir], { encoding: 'utf8', windowsHide: true });
      if (unpacked.status !== 0) return { why: `it couldn't be unpacked (${(unpacked.stderr || unpacked.error?.message || '').trim().slice(0, 200)})` };
      const inside = fs.readdirSync(dir, { withFileTypes: true });
      if (inside.map((f) => f.name).sort().join() !== [...programs].sort().join() || !inside.every((f) => f.isFile())) return { why: `the one from ${release.tag} doesn't hold just the app` };
      ready = true;
      return { dir, tag: release.tag, done };
    }
    return newestOnly ? { why: `${suits.releases[0].tag}'s isn't up yet, so try again in an hour`, later: true } : { why: 'no release this copy has comes with one yet' };
  } finally {
    if (!ready) done();
  }
}

// What a Linux program can't find here, from ldd: libraries to install, or a
// system too old for it.
export function missingLibraries(lddOutput) {
  return {
    libraries: [...new Set([...lddOutput.matchAll(/^\s*(\S+) => not found/gm)].map((m) => m[1]))],
    // No GNU libc at all (Alpine) counts too.
    tooOld: /version [`']GLIBC\S*' not found|^\s*libc\.so\.6 => not found/m.test(lddOutput),
  };
}
