// The desktop app on Windows and Linux, for setup (scripts/setup.mjs, step
// 8): getting it and installing it. A Mac has its own way
// (desktop/scripts/switch-from-swift.sh). Node built-ins only, like setup.
//
// The ready-made one from a release when there's one that suits this checkout
// (app-download.mjs), else built here, if this computer can. Either way it's
// put in a folder of this user's, with no admin rights:
//
//   Windows  %LOCALAPPDATA%\Programs\Threadbear, and a Start menu shortcut
//   Linux    ~/.local/share/threadbear, and an entry in the apps menu
//            (~/.local/share/applications/threadbear.desktop)
//
// Unlike the Mac's, this app doesn't rebuild itself when main moves: running
// setup again (or only this part, --app-only) gets the newest.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { onPath } from '../runner/src/platform.ts';
import { downloadApp, missingLibraries } from './app-download.mjs';

const PROGRAMS = ['threadbear-gpui', 'threadbear-web-helper'];
// Ubuntu's and Debian's names, as desktop/README.md and desktop.yml have them.
export const APP_LIBRARIES = 'libasound2-dev libfontconfig-dev libwayland-dev libx11-xcb-dev libxkbcommon-x11-dev libzstd-dev libvulkan-dev';
const LINUX_PACKAGES = `build-essential pkg-config ${APP_LIBRARIES}`;
const LINUX_LIBRARIES = ['alsa', 'fontconfig', 'wayland-client', 'x11-xcb', 'xkbcommon-x11', 'libzstd', 'vulkan'];

const quiet = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });

function realProbe() {
  const cargoHome = process.env.CARGO_HOME || path.join(os.homedir(), '.cargo');
  return {
    platform: process.platform,
    cargo: () => {
      const beside = path.join(cargoHome, 'bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo');
      return onPath('cargo', process.env.PATH ?? '') ?? (fs.existsSync(beside) ? beside : undefined);
    },
    // Visual Studio's own finder: where it is with the C++ tools, or nothing.
    msvc: () => {
      const vswhere = path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
      return Boolean(quiet(vswhere, ['-latest', '-products', '*', '-requires', `Microsoft.VisualStudio.Component.VC.Tools.${process.arch === 'arm64' ? 'ARM64' : 'x86.x64'}`, '-property', 'installationPath']).stdout?.trim());
    },
    compiler: () => Boolean(onPath('cc', process.env.PATH ?? '')),
    library: (name) => quiet('pkg-config', ['--exists', name]).status === 0,
  };
}

// What's missing for a build here, each with how to get it.
export function missingBuildTools(probe = realProbe()) {
  const missing = [];
  if (probe.platform === 'win32') {
    if (!probe.msvc()) missing.push({ what: "Visual Studio's C++ build tools", how: 'winget install Microsoft.VisualStudio.2022.BuildTools --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"' });
    if (!probe.cargo()) missing.push({ what: 'Rust', how: 'winget install Rustlang.Rustup' });
    return missing;
  }
  const libraries = LINUX_LIBRARIES.filter((name) => !probe.library(name));
  if (!probe.compiler() || libraries.length) missing.push({ what: `a C compiler and the app's libraries${libraries.length ? ` (${libraries.join(', ')})` : ''}`, how: `on Ubuntu or Debian, sudo apt-get install -y ${LINUX_PACKAGES}` });
  if (!probe.cargo()) missing.push({ what: 'Rust', how: 'install rustup from https://rustup.rs' });
  return missing;
}

// Where it goes. `env` and `home` are for the tests.
export function appPlaces({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  if (platform === 'win32') {
    const P = path.win32;
    const dir = P.join(env.LOCALAPPDATA || P.join(home, 'AppData', 'Local'), 'Programs', 'Threadbear');
    return { dir, exe: P.join(dir, 'threadbear-gpui.exe'), menu: P.join(env.APPDATA || P.join(home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Threadbear.lnk') };
  }
  const P = path.posix;
  // The XDG spec: a relative path there counts as unset.
  const data = P.isAbsolute(env.XDG_DATA_HOME ?? '') ? env.XDG_DATA_HOME : P.join(home, '.local', 'share');
  const dir = P.join(data, 'threadbear');
  return { dir, exe: P.join(dir, 'threadbear-gpui'), icon: P.join(dir, 'threadbear.png'), menu: P.join(data, 'applications', 'threadbear.desktop') };
}

// The apps menu's entry. Exec has quoting of its own: inside double quotes,
// " ` $ and \ take a backslash, which the file's own strings then double,
// and % is a field code unless it's doubled.
export function desktopEntry({ exe, icon }) {
  const quoted = `"${exe.replace(/["`$\\]/g, '\\$&').replace(/\\/g, '\\\\').replace(/%/g, '%%')}"`;
  return ['[Desktop Entry]', 'Type=Application', 'Name=Threadbear', 'Comment=Run your coding agents in threads', `Exec=${quoted}`, `Icon=${icon}`, 'Terminal=false', 'Categories=Development;', 'StartupWMClass=threadbear', ''].join('\n');
}

// Puts a program in place. One that's running can't be written over (Windows
// refuses, and Linux says it's busy), but it can be renamed, so the old one
// is moved aside, and goes at a later install once nothing runs it.
export function putInPlace(from, to) {
  const clearOld = () => {
    for (const name of fs.readdirSync(path.dirname(to)).filter((n) => n.startsWith(`${path.basename(to)}.old-`))) {
      try {
        fs.rmSync(path.join(path.dirname(to), name), { force: true });
      } catch {
        // still running
      }
    }
  };
  clearOld();
  const aside = `${to}.old-${Date.now()}`;
  const next = `${to}.new-${process.pid}`;
  fs.copyFileSync(from, next);
  if (process.platform !== 'win32') fs.chmodSync(next, 0o755);
  const had = fs.existsSync(to);
  if (had) fs.renameSync(to, aside);
  try {
    fs.renameSync(next, to);
  } catch (e) {
    if (had) fs.renameSync(aside, to);
    throw e;
  }
  clearOld();
}

function startMenuShortcut({ exe, dir, menu }) {
  // The paths go in as variables, so nothing in one can be read as script.
  const script = '$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:TB_MENU); $s.TargetPath = $env:TB_EXE; $s.WorkingDirectory = $env:TB_DIR; $s.Save()';
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  fs.mkdirSync(path.dirname(menu), { recursive: true });
  return spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env, TB_MENU: menu, TB_EXE: exe, TB_DIR: dir }, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] }).status === 0;
}

// The ready-made app, installed: { places, tag, libraries } (what this Linux
// still has to install for it), or { why } not.
export async function installReadyMade(repo, { note = () => {}, download = downloadApp } = {}) {
  const { dir, exe } = appPlaces();
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const programs = PROGRAMS.map((name) => name + suffix);
  const app = await download(repo, { into: path.dirname(dir), programs, newestOnly: fs.existsSync(exe), note });
  if (app.why) return app;
  try {
    let libraries = [];
    if (process.platform === 'linux') {
      const said = programs.map((name) => spawnSync('ldd', [path.join(app.dir, name)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } })).map((r) => `${r.stdout ?? ''}${r.stderr ?? ''}`).join('\n');
      const missing = missingLibraries(said);
      if (missing.tooOld) return { why: 'it needs a newer Linux than this one' };
      libraries = missing.libraries;
    }
    return { places: install(repo, app.dir, note), tag: app.tag, libraries };
  } finally {
    app.done();
  }
}

// Windows 11's Smart App Control, when it's on, stops any program that isn't
// signed, with no way to allow just one. This app isn't, built here or not.
export function smartAppControl(run = quiet) {
  if (process.platform !== 'win32') return false;
  const reg = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
  return /VerifiedAndReputablePolicyState\s+REG_DWORD\s+0x1\b/.test(run(reg, ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy', '/v', 'VerifiedAndReputablePolicyState']).stdout ?? '');
}

// Builds the app from `repo` and installs it. Returns where it went, or
// throws with what failed.
export function installDesktopApp(repo, { note = () => {} } = {}) {
  const desktop = path.join(repo, 'desktop');
  const cargo = realProbe().cargo();
  // Run in desktop/, so rustup takes the version rust-toolchain.toml pins.
  // Fewer connections at once, and more tries, for a flaky one (desktop/README.md).
  const built = spawnSync(cargo, ['build', '--release', '--locked', '-p', 'threadbear-gpui'], { cwd: desktop, stdio: 'inherit', env: { ...process.env, CARGO_TARGET_DIR: path.join(desktop, 'target'), CARGO_HTTP_MULTIPLEXING: 'false', CARGO_NET_RETRY: '10' } });
  if (built.status !== 0) throw new Error(`Building the desktop app failed (${built.error?.message ?? 'cargo build, above'}).`);
  return install(repo, path.join(desktop, 'target', 'release'), note);
}

// Puts the programs in `built` where they go, with a menu entry.
function install(repo, built, note) {
  const places = appPlaces();
  const suffix = process.platform === 'win32' ? '.exe' : '';
  fs.mkdirSync(places.dir, { recursive: true });
  // The app itself last, so a helper that can't be copied leaves the old app whole.
  for (const name of [...PROGRAMS].reverse()) {
    const from = path.join(built, name + suffix);
    if (fs.existsSync(from)) putInPlace(from, path.join(places.dir, name + suffix));
    else if (name === PROGRAMS[0]) throw new Error(`There's no ${name + suffix} in ${built}.`);
  }
  if (process.platform === 'win32') {
    if (!startMenuShortcut(places)) note(`Couldn't add it to the Start menu. It's at ${places.exe}.`);
  } else {
    fs.copyFileSync(path.join(repo, 'ios', 'Threadbear', 'Assets.xcassets', 'AppIcon.appiconset', 'icon-1024.png'), places.icon);
    fs.mkdirSync(path.dirname(places.menu), { recursive: true });
    fs.writeFileSync(places.menu, desktopEntry(places));
  }
  return places;
}

// Whether there's a screen to show it on. Windows always counts.
export function hasDesktop({ platform = process.platform, env = process.env } = {}) {
  return platform !== 'linux' || Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

export function openDesktopApp(exe) {
  const child = spawn(exe, [], { detached: true, stdio: 'ignore', cwd: path.dirname(exe) });
  child.on('error', () => {});
  child.unref();
}
