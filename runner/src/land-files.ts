// Which files landing a branch could change on main, worked out from the two
// commits and nothing else. The card for a landing asked for below Full access
// lists them (land-card.ts). Once the branch is rebased, before anything of
// its own runs, the landing works the list out again and stops at a file that
// isn't on it (landPinned, worktrees.ts), so whatever git makes of the branch
// in between, only what was shown lands.
import fs from 'node:fs';
import path from 'node:path';
import { crossings, touchesFormatted, type FormatCommit } from './format-replay.ts';
import { untrustedGit } from './safe-git.ts';

export type LandingFiles = {
  // The commits that aren't on main, newest first.
  ahead: string[];
  // Every file landing the branch could change on main, and every one main
  // has changed since the branch left it.
  files: string[];
  mainFiles: string[];
  // The format commits on main it's carried across, each made again by its own
  // tool (format-replay.ts), which can change any file under its paths.
  crosses: FormatCommit[];
};

// A git that failed on a copy the runner made. The message can go to a thread;
// `detail`, git's own words, only to the runner's log.
export class CopyGitError extends Error {
  detail: string;
  constructor(message: string, detail = '') {
    super(message);
    this.detail = detail;
  }
}

type ReadCopy = (args: string[], input?: string) => Promise<string>;
export function readCopy(dir: string, signal?: AbortSignal): ReadCopy {
  return async (args, input) => {
    const r = await untrustedGit(dir, args, { signal, input });
    if (!r.ok) throw new CopyGitError(`git ${args[0]} failed on the copy it made`, r.stderr.trim());
    return r.stdout;
  };
}

// The files `args` (two trees, or --stdin and commits) differ in, each by the
// name it has on either side, a submodule that moved too.
async function changed(read: ReadCopy, args: string[], input?: string): Promise<string[]> {
  return (await read(['diff-tree', '-r', '-z', '--no-renames', '--name-only', '--ignore-submodules=none', ...args], input)).split('\0').filter(Boolean);
}
export const changedFiles = (dir: string, from: string, to: string): Promise<string[]> => changed(readCopy(dir), [from, to]);

// Checks the branch's .gitattributes out in the copy, and nothing else, as a
// merge goes by them (merge=union, say) and tb land's own look, in a worktree
// that has them, has to come to the same --allow-format id. (git can be told
// to read them from a commit, but only since 2.41.) Plain files only: git
// doesn't read one that's a link. By any name the disk opens as that one, as
// git reads it there: on a Mac's, any case, and a long s for an s.
export async function writeAttributes(dir: string, commit: string, signal?: AbortSignal): Promise<void> {
  const read = readCopy(dir, signal);
  const name = fs.existsSync(path.join(dir, '.GIT')) ? /(^|\/)\.gitattributes$/iu : /(^|\/)\.gitattributes$/;
  const wanted = (await read(['ls-tree', '-r', '-z', commit])).split('\0')
    .map((l) => ({ mode: l.slice(0, 6), file: l.slice(l.indexOf('\t') + 1) }))
    .filter((e) => (e.mode === '100644' || e.mode === '100755') && name.test(e.file));
  if (!wanted.length) return;
  await read(['read-tree', commit]);
  await read(['checkout-index', '-q', '-z', '--stdin'], wanted.map((e) => `${e.file}\0`).join(''));
}

// In `dir`, a copy (sealedCopy) with only the branch's .gitattributes checked
// out (writeAttributes): a merge goes by those.
export async function landingFiles(dir: string, base: string, commit: string, signal?: AbortSignal): Promise<LandingFiles> {
  const read = readCopy(dir, signal);
  const lines = async (args: string[]) => (await read(args)).split('\n').filter(Boolean);
  const [ahead, forks] = await allEnded([
    lines(['rev-list', `${base}..${commit}`]),
    lines(['merge-base', '--all', base, commit]),
  ]);
  // A branch with no merge on it is rebased, so what it can change is what
  // each of its commits does, not only what they come to: a fix picked from
  // main and then reverted comes to nothing, but the rebase drops the pick,
  // which main has, and keeps the revert. One with a merge is merged, and
  // that leaves alone any file that's the same on it as at every commit the
  // two left each other at. There can be several, with merges both ways, and
  // a file put back to how it was at one shows as changed only from another.
  // A merge's own files are those that match neither side (-c): the rest of
  // what it brought in is main's, or in the commits it brought in.
  const files = new Set(await changed(read, ['--stdin', '--no-commit-id', '--root', '-c'], ahead.map((c) => `${c}\n`).join('')));
  const mainFiles = new Set<string>();
  // One at a time: a branch can be made to have any number of them.
  for (const fork of forks) {
    if (fork !== commit) for (const f of await changed(read, [fork, commit])) files.add(f);
    if (fork !== base) for (const f of await changed(read, [fork, base])) mainFiles.add(f);
  }
  let crosses: FormatCommit[] = [];
  if (!forks.includes(base)) {
    // A file main has moved is changed where it is now. Main's own renames say
    // where, and so does what the two merged change on main, which sees some
    // those don't (and there's none of when they clash merged whole, though
    // they may not commit by commit).
    for (const fork of forks) {
      const moved = (await read(['diff-tree', '-r', '-z', '-M', '--diff-filter=R', '--name-status', fork, base])).split('\0');
      for (let i = 0; i + 2 < moved.length; i += 3) if (files.has(moved[i + 1]!)) files.add(moved[i + 2]!);
    }
    const merged = await untrustedGit(dir, ['merge-tree', '--write-tree', base, commit], { signal });
    if (merged.ok) for (const f of await changed(read, [base, merged.stdout.split('\n')[0]!.trim()])) files.add(f);
    // As the landing decides it (prepare, worktrees.ts).
    const cross = await crossings(dir, commit, base, base, signal);
    if (cross.length && (await touchesFormatted(dir, `${forks[0]}..${commit}`, cross, signal))) crosses = cross;
  }
  return { ahead, files: [...files].sort(), mainFiles: [...mainFiles].sort(), crosses };
}

// Promise.all, but not over, even when one fails, until every one is.
export async function allEnded<T extends readonly unknown[]>(all: readonly [...{ [K in keyof T]: Promise<T[K]> }]): Promise<T> {
  try {
    return (await Promise.all(all)) as unknown as T;
  } finally {
    await Promise.allSettled(all);
  }
}
