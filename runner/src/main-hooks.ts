// After tb land moves main, the repo's shared git hooks follow it
// (scripts/git-hooks/install.sh), so a landed change to a hook is in place
// at once rather than at the next thread's setup.
//
// Only in a repo whose main has that installer (its second line is the
// marker below): any other repo's scripts/git-hooks/install.sh is its own
// business, never run by a landing. And never the main checkout's working
// tree, which a thread may write: main's committed installer and hooks are
// read through their commit's hashes (verifiedGitBlob), copied to a fresh
// folder in the runner's data dir, and run from there with
// THREADBEAR_HOOKS_FROM naming it. An approval-pinned landing runs as the
// runner, so this must not run anything a thread could have planted.
//
// Never a reason to fail the landing: every failure is a line in its output.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { untrustedGit, verifiedGitBlob } from './safe-git.ts';

const DIR = 'scripts/git-hooks';
const MARK = '# threadbear-git-hooks-install';
// The installer and the hooks it installs (install.sh names them too).
const FILES = ['install.sh', 'pre-push', 'reference-transaction', 'pre-rebase'];

export async function refreshMainHooks(mainCheckout: string, opts: { home: string; log: (line: string) => void }): Promise<void> {
  if (process.platform === 'win32') return;
  const at = await untrustedGit(mainCheckout, ['rev-parse', '--verify', '--end-of-options', 'refs/heads/main^{commit}']);
  const commit = at.ok ? at.stdout.trim() : '';
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) return;
  const installer = await verifiedGitBlob(mainCheckout, `${commit}:${DIR}/install.sh`);
  if (!installer || installer.toString('utf8').split('\n')[1] !== MARK) return;

  const parent = path.join(opts.home, 'runner');
  fs.mkdirSync(parent, { recursive: true });
  const dir = fs.mkdtempSync(path.join(parent, 'git-hooks-'));
  try {
    for (const f of FILES) {
      const bytes = f === 'install.sh' ? installer : await verifiedGitBlob(mainCheckout, `${commit}:${DIR}/${f}`);
      if (bytes) fs.writeFileSync(path.join(dir, f), bytes, { mode: 0o700 });
    }
    const r = await run('/bin/bash', [path.join(dir, 'install.sh'), mainCheckout], { ...process.env, THREADBEAR_HOOKS_FROM: dir });
    for (const line of r.out.split('\n')) if (line.trim()) opts.log(line);
    if (r.code !== 0) opts.log(`Landed, but the repo's git hooks couldn't be brought up to main's (scripts/git-hooks/install.sh exited ${r.code ?? 'on a signal'}).`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    let out = '';
    const child = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 });
    child.stdout.on('data', (d: Buffer) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d: Buffer) => { out += d.toString('utf8'); });
    child.on('error', (e) => resolve({ code: 1, out: `${out}${e.message}\n` }));
    child.on('close', (code) => resolve({ code, out }));
  });
}
