// What setup does differently on Windows and Linux (scripts/setup-platform.mjs,
// scripts/desktop-app.mjs, runner/scripts/node-tools.mjs), which setup itself
// can't be run to check: it needs a Convex login and installs a runner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpDir } from '../helpers/tmp.ts';

const root = path.join(import.meta.dirname, '..', '..', '..');
const load = (...parts: string[]) => import(pathToFileURL(path.join(root, ...parts)).href);
const { hasCommand, joinStepsElsewhere, missingLinuxPackages, wordsFor } = await load('scripts', 'setup-platform.mjs');
const { appPlaces, desktopEntry, hasDesktop, missingBuildTools, putInPlace } = await load('scripts', 'desktop-app.mjs');
const { npmCommand, toolCommand, withNodeFirst } = await load('runner', 'scripts', 'node-tools.mjs');

test('npm and the Convex CLI run on Node itself on Windows, and as npm and npx elsewhere', () => {
  const win = { platform: 'win32', node: 'C:\\Program Files\\nodejs\\node.exe' };
  const args = ['run', 'a:b', '{"x":"a|b & c"}'];
  assert.deepEqual(npmCommand(['ci'], win), [win.node, ['C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js', 'ci']]);
  assert.deepEqual(toolCommand('D:\\bear', 'convex', args, win), [win.node, ['D:\\bear\\node_modules\\convex\\bin\\main.js', ...args]]);
  const mac = { platform: 'darwin', node: '/opt/node/bin/node' };
  assert.deepEqual(npmCommand(['ci'], mac), ['/opt/node/bin/npm', ['ci']]);
  assert.deepEqual(toolCommand('/bear', 'convex', args, mac), ['/opt/node/bin/npx', ['convex', ...args]]);
  assert.throws(() => toolCommand('/bear', 'toString', []), /No tool called/);
});

test("this Node's folder goes first on PATH, whatever Windows calls it", () => {
  assert.deepEqual(withNodeFirst({ Path: 'C:\\a', X: '1' }, { platform: 'win32', node: 'C:\\n\\node.exe' }), { X: '1', PATH: 'C:\\n;C:\\a' });
  assert.deepEqual(withNodeFirst({ PATH: '/a', Path: 'mine' }, { platform: 'linux', node: '/n/node' }), { Path: 'mine', PATH: '/n:/a' });
  assert.equal(withNodeFirst({}, { platform: 'linux', node: '/n/node' }).PATH, '/n:');
});

test('the scripts Windows runs in place of npx are where the packages put them', (t) => {
  if (!fs.existsSync(path.join(root, 'node_modules', 'convex'))) return t.skip("the root's packages aren't installed");
  for (const tool of ['convex', 'static-hosting']) {
    const file = toolCommand('X:', tool, [], { platform: 'win32', node: 'C:\\node.exe' })[1][0].slice(2).replaceAll('\\', '/');
    assert.ok(fs.existsSync(path.join(root, file)), file);
  }
});

test('setup finds a command the way each system does', () => {
  const calls: [string, string[]][] = [];
  const spawn = (cmd: string, args: string[]) => {
    calls.push([cmd, args]);
    return { status: 0 };
  };
  assert.equal(hasCommand('codex', { platform: 'win32', spawn, env: { SystemRoot: 'C:\\Windows' } }), true);
  hasCommand('codex', { platform: 'darwin', spawn });
  hasCommand('codex', { platform: 'linux', spawn, env: { PATH: '/nowhere' } });
  assert.deepEqual(calls, [
    ['C:\\Windows\\System32\\where.exe', ['$PATH:codex']],
    ['/bin/zsh', ['-lc', 'command -v codex']],
    ['/bin/bash', ['-lc', 'command -v codex']],
  ]);
  assert.throws(() => hasCommand('codex; rm', { platform: 'linux', spawn }), /Not a command name/);
  // For real, here.
  assert.equal(hasCommand('git'), true);
  assert.equal(hasCommand('no-such-command-here'), false);
});

test('off a Mac, setup says this computer, and on Windows the command that runs there', () => {
  assert.equal(wordsFor('darwin')('1. This Mac, ./threadbear setup'), '1. This Mac, ./threadbear setup');
  const linux = wordsFor('linux');
  assert.equal(linux('1. This Mac'), '1. This computer');
  assert.equal(linux("8. Runner and Mac app, on this Mac's disk"), "8. Runner and desktop app, on this computer's disk");
  assert.equal(linux('4. Convex: skipped (this Mac joins a Threadbear another Mac set up)'), '4. Convex: skipped (this computer joins a Threadbear another computer set up)');
  assert.equal(linux('./threadbear setup --yes'), './threadbear setup --yes');
  assert.equal(wordsFor('win32')('run ./threadbear setup --yes'), 'run node scripts\\setup.mjs --yes');
});

test('joining from Windows goes by a key file, and from Linux over ssh', () => {
  const win = joinStepsElsewhere({ platform: 'win32', hostname: 'DESK.local', user: 'Sam', home: 'C:\\Data' }).join('\n');
  assert.match(win, /tb runner add "DESK" --out runner-key --id/);
  assert.match(win, /Copy that file here as C:\\Data\\/);
  assert.doesNotMatch(win, /--ssh/);
  const linux = joinStepsElsewhere({ platform: 'linux', hostname: 'box', user: 'sam', name: 'My box', home: '/x' }).join('\n');
  assert.match(linux, /tb runner add "My box" --ssh sam@box/);
});

test("setup says what the app's build is missing, and how to get it", () => {
  const all = { cargo: () => 'cargo', msvc: () => true, compiler: () => true, library: () => true };
  assert.deepEqual(missingBuildTools({ ...all, platform: 'win32' }), []);
  assert.deepEqual(missingBuildTools({ ...all, platform: 'linux' }), []);
  const win = missingBuildTools({ ...all, platform: 'win32', cargo: () => undefined, msvc: () => false });
  assert.deepEqual(win.map((m: { what: string }) => m.what), ["Visual Studio's C++ build tools", 'Rust']);
  const linux = missingBuildTools({ ...all, platform: 'linux', library: (n: string) => n !== 'alsa' });
  assert.equal(linux.length, 1);
  assert.match(linux[0].what, /\(alsa\)/);
  assert.match(linux[0].how, /libasound2-dev/);
});

test('the app goes in a folder of this user, and the menu entry copes with odd paths', () => {
  const win = appPlaces({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\L', APPDATA: 'C:\\R' }, home: 'C:\\H' });
  assert.equal(win.exe, 'C:\\L\\Programs\\Threadbear\\threadbear-gpui.exe');
  assert.equal(win.menu, 'C:\\R\\Microsoft\\Windows\\Start Menu\\Programs\\Threadbear.lnk');
  const linux = appPlaces({ platform: 'linux', env: { XDG_DATA_HOME: 'relative' }, home: '/home/sam' });
  assert.equal(linux.exe, '/home/sam/.local/share/threadbear/threadbear-gpui');
  assert.equal(linux.menu, '/home/sam/.local/share/applications/threadbear.desktop');
  assert.match(desktopEntry(linux), /^Exec="\/home\/sam\/\.local\/share\/threadbear\/threadbear-gpui"$/m);
  assert.match(desktopEntry({ exe: '/a $b/100%/x', icon: '/i.png' }), /^Exec="\/a \\\\\$b\/100%%\/x"$/m);
  assert.equal(hasDesktop({ platform: 'linux', env: {} }), false);
  assert.equal(hasDesktop({ platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0' } }), true);
  assert.equal(hasDesktop({ platform: 'win32', env: {} }), true);
});

test('a program is replaced whole, with nothing left behind', () => {
  const dir = tmpDir();
  const [from, to] = [path.join(dir, 'built'), path.join(dir, 'app')];
  fs.writeFileSync(from, 'one');
  putInPlace(from, to);
  // One left by an install over a running app.
  fs.writeFileSync(`${to}.old-1`, 'zero');
  fs.writeFileSync(from, 'two');
  putInPlace(from, to);
  assert.equal(fs.readFileSync(to, 'utf8'), 'two');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['app', 'built']);
});

test('setup names the Linux packages the runner is missing', () => {
  assert.deepEqual(missingLinuxPackages(() => true), []);
  assert.deepEqual(missingLinuxPackages((cmd: string) => cmd !== 'bwrap' && cmd !== 'convert'), ['imagemagick', 'bubblewrap']);
});
