#!/usr/bin/env node
// cargo from exactly the Rust main pins, on the Windows and Linux machines
// that build the app people download (.github/workflows/desktop-release.yml).
// pinned-cargo.sh is the Mac's; this is the same idea without its Mac tools.
//
//   node desktop/scripts/pinned-cargo.mjs <cargo arguments...>
//
// rust-toolchain.toml names the version, and rust-toolchain.pins the SHA-256
// and address of rustc, cargo and rust-std for this kind of computer. Each is
// checked before it's unpacked, and the three are put together as rustup
// would. Nothing of rustup's runs, and nothing from the network does until its
// hash has matched. Node built-ins only.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const TARGETS = { 'win32-x64': 'x86_64-pc-windows-msvc', 'linux-x64': 'x86_64-unknown-linux-gnu' };
const PARTS = ['rustc', 'cargo', 'rust-std'];

// The three pins for `target`, or throws saying which is wrong.
export function pinsFor(root, target) {
  const toolchain = fs.readFileSync(path.join(root, 'rust-toolchain.toml'), 'utf8');
  const version = toolchain.match(/^\s*channel\s*=\s*"(\d+\.\d+\.\d+)"\s*$/m)?.[1];
  if (!version) throw new Error("rust-toolchain.toml doesn't pin an exact Rust.");
  const lines = fs.readFileSync(path.join(root, 'desktop', 'scripts', 'rust-toolchain.pins'), 'utf8')
    .split(/\r?\n/).filter((l) => l && !l.startsWith('#')).map((l) => l.trim().split(/\s+/));
  const pins = PARTS.map((part) => {
    const found = lines.filter((l) => l.length === 5 && l[0] === version && l[1] === target && l[2] === part);
    const [, , , sha256, url] = found[0] ?? [];
    if (found.length !== 1 || !/^[0-9a-f]{64}$/.test(sha256) || !/^https:\/\/static\.rust-lang\.org\/dist\/[0-9-]+\/[A-Za-z0-9._-]+\.tar\.xz$/.test(url)) {
      throw new Error(`rust-toolchain.pins has no single good pin for Rust ${version}'s ${part} on ${target}.`);
    }
    return { part, sha256, url };
  });
  return { version, pins };
}

// Checked against its pin: these are the bytes main reviewed, or it throws.
export function checked(bytes, { part, sha256 }) {
  const got = createHash('sha256').update(bytes).digest('hex');
  if (got !== sha256) throw new Error(`Rust's ${part} isn't the one main pins (SHA-256 ${got}, not ${sha256}), so nothing was built.`);
  return bytes;
}

async function toolchain(root, target) {
  const { version, pins } = pinsFor(root, target);
  const key = createHash('sha256').update(JSON.stringify(pins)).digest('hex').slice(0, 12);
  const cache = process.env.THREADBEAR_RUST_CACHE || path.join(os.homedir(), '.cache', 'threadbear-rust');
  const prefix = path.join(cache, `${version}-${target}-${key}`);
  if (fs.existsSync(prefix)) return prefix;
  console.error(`Getting Rust ${version} for ${target}, checked against main's pins.`);
  fs.mkdirSync(cache, { recursive: true });
  const work = fs.mkdtempSync(path.join(cache, '.making-'));
  // Windows' own tar: Git Bash's reads C:\ as another computer's name.
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  for (const pin of pins) {
    const r = await fetch(pin.url);
    if (!r.ok) throw new Error(`Couldn't download ${pin.url} (HTTP ${r.status}).`);
    const name = path.basename(new URL(pin.url).pathname);
    const file = path.join(work, name);
    fs.writeFileSync(file, checked(Buffer.from(await r.arrayBuffer()), pin));
    if (spawnSync(tar, ['-xJf', file, '-C', work], { stdio: 'inherit' }).status !== 0) throw new Error(`Couldn't unpack ${name}.`);
    const top = path.join(work, name.replace(/\.tar\.xz$/, ''));
    for (const component of fs.readFileSync(path.join(top, 'components'), 'utf8').split(/\r?\n/).filter(Boolean)) {
      if (!/^[A-Za-z0-9._-]+$/.test(component)) throw new Error(`${name} lists a part with an odd name.`);
      fs.cpSync(path.join(top, component), path.join(work, 'prefix'), { recursive: true, verbatimSymlinks: true });
    }
  }
  fs.renameSync(path.join(work, 'prefix'), prefix);
  fs.rmSync(work, { recursive: true, force: true });
  return prefix;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const target = TARGETS[`${process.platform}-${process.arch}`];
  if (!target) throw new Error(`No pinned Rust for ${process.platform} on ${process.arch}.`);
  const prefix = await toolchain(path.resolve(import.meta.dirname, '..', '..'), target);
  const exe = process.platform === 'win32' ? '.exe' : '';
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(RUSTUP_TOOLCHAIN|RUSTDOC|RUSTC(_.*)?|CARGO_BUILD_RUSTC.*)$/i.test(k)) delete env[k];
  Object.assign(env, { RUSTC: path.join(prefix, 'bin', `rustc${exe}`), RUSTC_WRAPPER: '', RUSTC_WORKSPACE_WRAPPER: '' });
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  env[pathKey] = path.join(prefix, 'bin') + path.delimiter + (env[pathKey] ?? '');
  const r = spawnSync(path.join(prefix, 'bin', `cargo${exe}`), process.argv.slice(2), { stdio: 'inherit', env });
  if (r.error) throw r.error;
  process.exitCode = r.status ?? 1;
}
