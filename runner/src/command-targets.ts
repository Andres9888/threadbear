// Whether a command a saved "Always allow" rule covers still names the files
// it did when Mike allowed it. A rule is text (a Codex or ACP command's argv
// in its folder, a Claude Bash rule), and a repo can change what that text
// reaches without changing the text: pull in a link where a file or folder
// was, and `rm docs/sub/x` or `touch docs/sub/x` acts on a file outside the
// folder through `docs`, or `cat docs/x` reads one (Daybreak 252). So every
// time a rule would answer a command, each word of it is walked on the disk
// as a path, part by part, and the rule only answers when none of them goes
// through a link anyone but the system made, ends at a file with another
// name (a hard link), or can't be read for certain. Otherwise the command
// asks again on a card, as a command no rule covers does.
//
// The files themselves aren't pinned: a file the agent rewrites, or a folder
// deleted and made again, is a new inode but the same place in the folder,
// and a rule that stopped at every rewrite would be no rule at all. What a
// repo can't do through a pull is reach outside by a real path: only a link
// does that, and git never makes hard links.
import fs from 'node:fs';
import path from 'node:path';
import { IS_WINDOWS } from './platform.ts';

// Whether one path, as a program would open it from `cwd`, gets there only
// through real folders: every part of it that exists is no link, or a link
// the system made (owned by root, as /tmp, /var and /etc are on a Mac, and
// with no second name: a repo can't make one, nor hard-link one into itself
// through git), and where it ends, if it's there, is a folder or a file
// with no other name. `..` is taken as the disk does, from where the parts
// before it really are. A part that isn't there ends the walk: the command
// would make it (mkdir, touch) or fail.
export function pathBound(word: string, cwd: string): boolean {
  if (!word) return true;
  const parsed = path.parse(word);
  let cur = path.isAbsolute(word) ? parsed.root : cwd;
  const parts = (path.isAbsolute(word) ? word.slice(parsed.root.length) : word).split(IS_WINDOWS ? /[\\/]/ : '/');
  let last: fs.Stats | undefined;
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      cur = path.dirname(cur);
      last = undefined;
      continue;
    }
    const next = path.join(cur, part);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(next);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      // Not there (or under a file): nothing to follow.
      return code === 'ENOENT' || code === 'ENOTDIR';
    }
    if (st.isSymbolicLink()) {
      // On Windows every file says root owns it: no link is the system's.
      if (IS_WINDOWS || st.uid !== 0 || st.nlink !== 1) return false;
      try {
        cur = fs.realpathSync.native(next);
        last = fs.statSync(cur);
      } catch {
        return false;
      }
      continue;
    }
    cur = next;
    last = st;
  }
  return !(last && !last.isDirectory() && last.nlink > 1);
}

// Each place a word could name a file: itself, what follows an `=`
// (`--file=x`, `A=x`), and what follows a one-letter option (`-fx`).
function candidates(word: string): string[] {
  const out = [word];
  const eq = word.indexOf('=');
  if (eq >= 0) out.push(word.slice(eq + 1));
  if (/^-[A-Za-z]./.test(word)) out.push(word.slice(2));
  return out;
}

// Whether a folder is where it says: there, and its own real path.
function realCwd(cwd: string): boolean {
  try {
    return fs.realpathSync.native(cwd) === cwd;
  } catch {
    return false;
  }
}

// Whether every word of a plain argv (the program's arguments, quotes
// already taken off) is bound as pathBound says, from `cwd`, which must be
// a real folder's own path (the folder a Codex or ACP rule was saved for, as
// the disk has it).
export function targetsBound(args: readonly string[], cwd: string): boolean {
  if (!realCwd(cwd)) return false;
  return args.every((w) => candidates(w).every((c) => pathBound(c, cwd)));
}

// ---- Claude's Bash commands, which can be any shell

// A shell command's words, split into the simple commands between `;`, `&`,
// `|`, `(`, `)`, newlines and redirections (each redirection's file is a word
// too), quotes taken off. Null when a word isn't certain from the text:
// anything the shell would expand ($, backticks, a glob, `~`, braces, a
// word starting with `=`), or a quote left open. Stricter than any shell
// needs, as null only means "ask".
export function shellSegments(command: string): string[][] | null {
  const segments: string[][] = [];
  let words: string[] = [];
  let cur = '';
  let inWord = false;
  const endWord = () => {
    if (inWord) words.push(cur);
    cur = '';
    inWord = false;
  };
  const endSegment = () => {
    endWord();
    if (words.length) segments.push(words);
    words = [];
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === "'") {
      const end = command.indexOf("'", i + 1);
      if (end < 0) return null;
      cur += command.slice(i + 1, end);
      inWord = true;
      i = end;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      for (; j < command.length && command[j] !== '"'; j++) {
        const d = command[j];
        if (d === '$' || d === '`') return null;
        if (d === '\\' && j + 1 < command.length) {
          j++;
          cur += command[j] === '\n' ? '' : '"\\$`'.includes(command[j]) ? command[j] : `\\${command[j]}`;
          continue;
        }
        cur += d;
      }
      if (j >= command.length) return null;
      inWord = true;
      i = j;
      continue;
    }
    if (c === '\\') {
      if (i + 1 >= command.length) return null;
      i++;
      if (command[i] !== '\n') {
        cur += command[i];
        inWord = true;
      }
      continue;
    }
    if ('$`*?[]{}~'.includes(c) || (c === '=' && !inWord)) return null;
    if (c === ' ' || c === '\t') {
      endWord();
      continue;
    }
    if (';&|()\n\r'.includes(c)) {
      endSegment();
      continue;
    }
    if (c === '<' || c === '>') {
      // A redirection's file stays in the segment, as a word of its own.
      endWord();
      continue;
    }
    cur += c;
    inWord = true;
  }
  endSegment();
  return segments;
}

// Whether every word of a shell command is bound as pathBound says, from
// `cwd` and from every folder a `cd` or `pushd` in it could move to (any
// word could be read from any of them). Unparseable (see shellSegments), a
// `cd` with no folder or to `-`, a `popd`, or a `cwd` that isn't its own
// real path: not bound. A program's own option for another folder (`git
// -C`, `make -C`) isn't followed: such a program runs the repo's code, which
// a rule for it already trusts.
export function shellTargetsBound(command: string, cwd: string): boolean {
  if (!realCwd(cwd)) return false;
  const segments = shellSegments(command);
  if (!segments) return false;
  const bases = [cwd];
  for (const words of segments) {
    const program = words[0];
    if (program === 'cd' || program === 'pushd' || program === 'popd') {
      const args = words.slice(1).filter((w) => w !== '-P' && w !== '-L' && w !== '--');
      if (program === 'popd' || args.length !== 1 || args[0] === '-') return false;
      const dir = args[0];
      if (!bases.every((b) => pathBound(dir, b))) return false;
      for (const b of [...bases]) {
        try {
          const to = fs.realpathSync.native(path.resolve(b, dir));
          if (!bases.includes(to)) bases.push(to);
        } catch {
          // Not there: the cd fails, and what follows `&&` doesn't run.
        }
      }
      continue;
    }
    for (const w of words) for (const c of candidates(w)) if (!bases.every((b) => pathBound(c, b))) return false;
  }
  return true;
}
