// What setup (scripts/setup.mjs) says and looks up differently on Windows and
// Linux, apart from doing it so a unit test can check it
// (runner/test/unit/setup-platform.test.ts). Node built-ins only, like setup.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { onPath } from '../runner/src/platform.ts';

// Whether a command is there to run. On a Mac, as a login shell finds it, as
// an app's or an agent's own PATH can be short. On Linux on this PATH too, as
// a login bash can miss what nvm added to it.
// On Windows `where` finds .exe and .cmd alike (npm's codex is a .cmd).
export function hasCommand(cmd, { platform = process.platform, spawn = spawnSync, env = process.env } = {}) {
  if (!/^[a-z][a-z0-9-]*$/.test(cmd)) throw new Error(`Not a command name: ${cmd}`);
  // $PATH: not the folder setup is run in, which `where` looks in first.
  if (platform === 'win32') return spawn(path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'where.exe'), [`$PATH:${cmd}`], { stdio: 'ignore', windowsHide: true }).status === 0;
  if (platform === 'linux' && onPath(cmd, env.PATH ?? '', platform)) return true;
  const shell = platform === 'darwin' ? '/bin/zsh' : '/bin/bash';
  return spawn(shell, ['-lc', `command -v ${cmd}`], { stdio: 'ignore' }).status === 0;
}

// Setup's lines name the Mac they were written for. Off one, they name this
// computer instead, and on Windows the command that runs there. Mac names
// that are right anywhere ("your other Macs") are left.
export function wordsFor(platform) {
  if (platform === 'darwin') return (s) => s;
  const swaps = [
    [/\b(this|your first|[Tt]he first|another) Mac\b/g, '$1 computer'],
    [/\bThis Mac\b/g, 'This computer'],
    [/\b(a|the) Mac app\b/g, '$1 desktop app'],
    [/\bMac app\b/g, 'desktop app'],
    [/\ba second Mac\b/g, 'a second computer'],
    [/\bno second Mac\b/g, 'no second computer'],
    ...(platform === 'win32' ? [[/\.\/threadbear setup\b/g, 'node scripts\\setup.mjs']] : []),
  ];
  return (s) => swaps.reduce((text, [from, to]) => text.replace(from, to), s);
}

// The last step on a Windows or Linux computer joining a Threadbear that's
// already set up somewhere else (a Mac's is joinSteps, runner-key-plan.mjs).
// `tb runner add --ssh` reads the other machine's data folder over ssh, by the
// name it has on a Mac and Linux, so a Windows one takes its key in a file.
export function joinStepsElsewhere({ platform, hostname, user, name, home }) {
  const called = JSON.stringify(name ?? hostname.split('.')[0]);
  if (platform === 'win32') {
    const P = path.win32;
    return [
      `This computer's runner needs a key of its own. Its id is sync.runnerId in ${P.join(home, 'runner.json')}, once the runner has started.`,
      `On the computer you set up first, in your home folder, run: tb runner add ${called} --out runner-key --id <that id>`,
      `Copy that file here as ${P.join(home, 'secrets', 'convex-key')} without opening or pasting it anywhere, delete the copy there, and set sync.url in runner.json here to the same address as in the first computer's (and sync.site too, if it has one).`,
      'Then restart this runner (tb restart), and its threads show on your phone and your first computer.',
    ];
  }
  return [
    `On the computer you set up first, run: tb runner add ${called} --ssh ${user}@${hostname}`,
    "It gives this computer's runner a key of its own and the deployment's address, over ssh. Then restart the runner here (tb restart), and its threads show on your phone and your first computer.",
    `That needs an ssh server here, and ssh from the first computer has to work without a password or a question. Run ssh -o ForwardAgent=no -o ClearAllForwardings=yes -o ForwardX11=no ${user}@${hostname} there once by hand: answer yes to the host key only if its fingerprint matches this computer's (ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub here), and if it asks for a password, run ssh-copy-id -o ClearAllForwardings=yes ${user}@${hostname}. tb runner add says which it hit if it fails.`,
  ];
}

// What a Linux runner uses that a small image leaves out (INSTALL.md,
// "Linux"), by the command to look for and Ubuntu's package.
const LINUX_TOOLS = { convert: 'imagemagick', 'rsvg-convert': 'librsvg2-bin', bwrap: 'bubblewrap', jq: 'jq', lsof: 'lsof', rsync: 'rsync' };
export function missingLinuxPackages(has = (cmd) => hasCommand(cmd)) {
  return Object.entries(LINUX_TOOLS).filter(([cmd]) => !has(cmd)).map(([, name]) => name);
}
