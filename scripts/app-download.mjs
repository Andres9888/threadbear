// The ready-made desktop app for Windows and Linux, for setup (step 8):
// which release's app suits this checkout, and fetching and checking it.
// .github/workflows/desktop-release.yml makes them. Node built-ins only.
//
// Nothing downloaded is unpacked, let alone run, until GitHub's CLI has
// checked its attestation: that this exact file was built on GitHub's own
// machines by that workflow on Mike's main. Then its manifest has to name the
// same release this checkout has. Without a gh that can check, there's no
// download, and setup builds the app here instead.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { onPath } from '../runner/src/platform.ts';

const REPO = 'mikecann/threadbear';
const WORKFLOW = `${REPO}/.github/workflows/desktop-release.yml`;
const ARCHIVES = { 'win32-x64': 'threadbear-windows-x64.zip', 'linux-x64': 'threadbear-linux-x64.tar.gz' };
// What the app is built from: an edit of someone's own here means building it.
const APP_PATHS = ['desktop', 'shared', 'rust-toolchain.toml'];

export const archiveFor = (platform = process.platform, arch = process.arch) => ARCHIVES[`${platform}-${arch}`];

const gitIn = (repo) => (...args) => {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim() };
};

// Which remote here is Mike's repo, from `git remote -v`.
export function mikesRemote(remotes) {
  return remotes.split('\n').map((l) => l.split(/\s+/)).find(([, url]) => /^(https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)mikecann\/threadbear(\.git)?\/?$/i.test(url ?? ''))?.[0];
}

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
// app won't do: { releases } or { why }. Asks GitHub for the list, as a fork
// has only the tags it was made with, and writes no tags here.
export function releasesFor(repo, git = gitIn(repo)) {
  const remote = mikesRemote(git('remote', '-v').out);
  const main = `refs/remotes/${remote}/main`;
  if (!remote || (!git('rev-parse', '--verify', '--quiet', main).ok && !git('fetch', '--quiet', '--no-tags', remote, `+refs/heads/main:${main}`).ok)) return { why: "this copy can't be compared with Mike's" };
  const base = git('merge-base', 'HEAD', main);
  if (!base.ok) return { why: "this copy can't be compared with Mike's" };
  const status = git('status', '--porcelain', '--', ...APP_PATHS);
  if (!status.ok || status.out || !git('diff', '--quiet', base.out, 'HEAD', '--', ...APP_PATHS).ok) return { why: 'this copy has its own changes to the app' };
  const listed = git('ls-remote', '--tags', remote, 'refs/tags/release/*');
  if (!listed.ok) return { why: "GitHub's list of releases couldn't be read" };
  const releases = [];
  for (const r of releasesIn(listed.out)) {
    if (git('merge-base', '--is-ancestor', r.commit, 'HEAD').ok) releases.push(r);
    if (releases.length === 5) break;
  }
  return releases.length ? { releases } : { why: "this copy is older than Mike's releases" };
}

// A gh that can check a download (2.49 and later), or how to get one.
export function checkingGh(run = spawnSync, gh = onPath('gh', process.env.PATH ?? '')) {
  if (gh && run(gh, ['attestation', 'verify', '--help'], { stdio: 'ignore', windowsHide: true }).status === 0) return { gh };
  const how = process.platform === 'win32' ? 'winget install GitHub.cli' : 'https://github.com/cli/cli/blob/trunk/docs/install_linux.md';
  return { why: `${gh ? 'the GitHub CLI here is too old to check a download' : 'checking a download needs the GitHub CLI'} (${how})` };
}

// Whether the manifest is for this file and this release. gh has already
// checked who wrote it.
export function manifestMatches(manifest, { file, sha256, tag, tagOid, commit }) {
  return manifest?.file === file && manifest.sha256 === sha256 && manifest.tag === tag && manifest.tagOid === tagOid && manifest.commit === commit;
}

async function get(tag, name) {
  const r = await fetch(`https://github.com/${REPO}/releases/download/${tag}/${name}`, { signal: AbortSignal.timeout(10 * 60_000) });
  if (r.status === 404) return undefined;
  if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

// Fetches, checks and unpacks the newest app there is for this checkout.
// { dir, tag, done } (done() clears it up), or { why } there isn't one.
// Throws only when a download fails its check.
export async function downloadApp(repo, { note = () => {}, fetchFile = get, gh = checkingGh(), run = spawnSync, suits = releasesFor(repo) } = {}) {
  const file = archiveFor();
  if (!file) return { why: `there's none for ${process.arch} yet` };
  if (suits.why) return suits;
  if (gh.why) return gh;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'threadbear-app-'));
  const done = () => fs.rmSync(work, { recursive: true, force: true });
  let ready = false;
  try {
    for (const release of suits.releases) {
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
      for (const subject of [at.archive, at.manifest]) {
        const checked = run(gh.gh, ['attestation', 'verify', subject, '--bundle', at.bundle, '--repo', REPO, '--signer-workflow', WORKFLOW, '--source-ref', 'refs/heads/main', '--deny-self-hosted-runners'], { encoding: 'utf8', windowsHide: true });
        if (checked.status !== 0) throw new Error(`The app downloaded from ${release.tag} couldn't be checked as Mike's, so it wasn't installed: ${(checked.stderr || checked.error?.message || '').trim().slice(0, 300)}`);
      }
      const sha256 = createHash('sha256').update(files.archive).digest('hex');
      if (!manifestMatches(JSON.parse(files.manifest.toString('utf8')), { ...release, file, sha256 })) throw new Error(`The app downloaded from ${release.tag} is for another release, so it wasn't installed.`);
      const dir = path.join(work, 'app');
      fs.mkdirSync(dir);
      // Windows' own tar reads a .zip; Git Bash's doesn't.
      const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
      const unpacked = spawnSync(tar, ['-xf', at.archive, '-C', dir], { encoding: 'utf8', windowsHide: true });
      if (unpacked.status !== 0) return { why: `it couldn't be unpacked (${(unpacked.stderr || unpacked.error?.message || '').trim().slice(0, 200)})` };
      ready = true;
      return { dir, tag: release.tag, done };
    }
    return { why: 'no release this copy has comes with one yet' };
  } finally {
    if (!ready) done();
  }
}

// What a Linux program can't find here, from ldd: libraries to install, or a
// system too old for it.
export function missingLibraries(lddOutput) {
  return {
    libraries: [...lddOutput.matchAll(/^\s*(\S+) => not found/gm)].map((m) => m[1]),
    tooOld: /version [`']GLIBC\S*' not found/.test(lddOutput),
  };
}
