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

const SEP = IS_WINDOWS ? /[\\/]/ : /\//;

// Whether one path, as a program would open it from `cwd`, gets there only
// through real folders: every part of it that exists is no link, or a link
// the system made (owned by root, as /tmp, /var and /etc are on a Mac, with
// no second name: a repo can't make one, nor hard-link one into itself
// through git; what it points to is walked the same way), and where it
// ends, if it's there, is a folder or a file with no other name. `..` is
// taken as the disk does, from where the parts before it really are. A part
// that isn't there is walked on as a folder the command might make (`mkdir
// -p a/../link/x` makes `a`, then goes through `link`).
export function pathBound(word: string, cwd: string): boolean {
  if (!word) return true;
  // A drive-relative path (`C:x`) or a stream (`x:y`) on Windows: unknown.
  if (IS_WINDOWS && /:/.test(word.replace(/^[A-Za-z]:(?=[\\/])/, ''))) return false;
  const root = path.parse(path.resolve(cwd)).root;
  let cur = path.isAbsolute(word) ? path.parse(word).root || root : cwd;
  const parts = (path.isAbsolute(word) ? word.slice(path.parse(word).root.length) : word).split(SEP);
  let last: fs.Stats | undefined;
  let hops = 0;
  while (parts.length) {
    const part = parts.shift()!;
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
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return false;
      cur = next;
      last = undefined;
      continue;
    }
    if (st.isSymbolicLink()) {
      // On Windows every file says root owns it: no link is the system's.
      if (IS_WINDOWS || st.uid !== 0 || st.nlink !== 1 || ++hops > 40) return false;
      let to: string;
      try {
        to = fs.readlinkSync(next);
      } catch {
        return false;
      }
      if (path.isAbsolute(to)) cur = path.parse(to).root || root;
      parts.unshift(...(path.isAbsolute(to) ? to.slice(path.parse(to).root.length) : to).split(SEP));
      last = undefined;
      continue;
    }
    cur = next;
    last = st;
  }
  return !(last && !last.isDirectory() && last.nlink > 1);
}

// Each place a word could name a file: itself, what follows any `=`, `@`,
// `:` or `,` in it (`--file=x`, `-F f=@x`, `a:b`), and for a short option,
// what follows each of its letters (`-fx`, `-Dox`: options cluster).
function candidates(word: string): string[] {
  const out = new Set([word]);
  for (let i = 0; i < word.length; i++) if ('=@:,'.includes(word[i]!)) out.add(word.slice(i + 1));
  if (/^-[^-]/.test(word)) for (let i = 2; i < word.length; i++) out.add(word.slice(i));
  return [...out];
}

// Programs that, told to, follow links they find inside a folder they're
// given (or `.`), with the options that tell them: only the words on the
// command line are walked, so with one of these no rule answers. Short
// options are letters in any cluster; `tar` and `zip` take theirs without a
// dash too. `zip` follows links unless told not to (`-y`).
const FOLLOWS_INSIDE: Record<string, { short: string; long: RegExp; always?: true; noDash?: true }> = {
  grep: { short: 'RSO', long: /^--dereference-recursive/ },
  egrep: { short: 'RSO', long: /^--dereference-recursive/ },
  fgrep: { short: 'RSO', long: /^--dereference-recursive/ },
  du: { short: 'L', long: /^--dereference/ },
  ls: { short: 'L', long: /^--dereference/ },
  tree: { short: 'l', long: /^--follow/ },
  find: { short: '', long: /^-(?:L|H|follow)$/ },
  cp: { short: 'LH', long: /^--dereference/ },
  chmod: { short: 'LH', long: /^--dereference/ },
  chown: { short: 'LH', long: /^--dereference/ },
  chgrp: { short: 'LH', long: /^--dereference/ },
  rsync: { short: 'LkK', long: /^--copy-(?:unsafe-)?(?:dir)?links/ },
  tar: { short: 'hL', long: /^--dereference/, noDash: true },
  zip: { short: '', long: /^$/, always: true },
};

function followsInside(argv: readonly string[]): boolean {
  const name = (argv[0] ?? '').split(/[\\/]/).pop()!.toLowerCase();
  const f = FOLLOWS_INSIDE[name];
  if (!f) return false;
  if (f.always) return !argv.some((w) => /^-[^-]*y/.test(w));
  return argv.slice(1).some((w, i) => {
    if (f.long.test(w)) return true;
    const short = /^-[^-]/.test(w) ? w.slice(1) : f.noDash && i === 0 && !w.startsWith('-') ? w : '';
    return [...f.short].some((c) => short.includes(c));
  });
}

// Whether a folder is where it says: there, and its own real path.
function realCwd(cwd: string): boolean {
  try {
    return fs.realpathSync.native(cwd) === cwd;
  } catch {
    return false;
  }
}

// The program itself (the first word that isn't a `NAME=value`) isn't a
// file it acts on: Codex's is checked to be the system's own, and Claude's
// rules for a program the repo can change already trust the repo. The
// system's own can have second names (/usr/bin/grep, egrep and fgrep are one
// file).
function wordsBound(argv: readonly string[], bases: readonly string[]): boolean {
  const at = argv.findIndex((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
  if (followsInside(argv.slice(Math.max(at, 0)))) return false;
  return argv.every((w, i) => i === at || candidates(w).every((c) => bases.every((b) => pathBound(c, b))));
}

// Whether every word of a plain argv (quotes already taken off) is bound as
// pathBound says, from `cwd`, which must be a real folder's own path (the
// folder a Codex or ACP rule was saved for, as the disk has it), and the
// program isn't told to follow links inside a folder (followsInside).
export function targetsBound(argv: readonly string[], cwd: string): boolean {
  return realCwd(cwd) && wordsBound(argv, [cwd]);
}

// ---- Claude's Bash commands, which can be any shell

// A shell command's words, split into the simple commands between `;`, `&`,
// `|`, `(`, `)`, newlines and redirections (each redirection's file is a word
// too), quotes taken off. Null when a word isn't certain from the text:
// anything the shell would expand ($, backticks, a glob, `~`, braces, a
// word starting with `=`, a `(` inside a word as extglob and zsh's glob
// qualifiers read it), a comment (`#`, which could hide a quote from this
// and not from the shell), or a quote left open. Stricter than any shell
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
    const c = command[i]!;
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
        const d = command[j]!;
        if (d === '$' || d === '`') return null;
        if (d === '\\' && j + 1 < command.length) {
          j++;
          cur += command[j] === '\n' ? '' : '"\\$`'.includes(command[j]!) ? command[j] : `\\${command[j]}`;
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
    if ('$`*?[]{}~#'.includes(c) || (c === '=' && !inWord) || (c === '(' && inWord)) return null;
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

// Programs that run words this can't see as words: another shell's script,
// a file of commands, or names read from their input.
const RUNS_TEXT = new Set(['eval', 'source', '.', 'sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh', 'xargs', 'parallel', 'pwsh', 'powershell']);
const CHANGES_FOLDER = new Set(['cd', 'pushd', 'popd']);

// Whether every word of a shell command is bound as pathBound says, from
// `cwd` and from every folder a `cd` or `pushd` in it could move to (any
// word could be read from any of them). Not bound: unparseable (see
// shellSegments), a program that runs text (RUNS_TEXT) or follows links
// inside a folder (followsInside), a `cd` that isn't the first word of its
// command (`FOO=1 cd`, `builtin cd`), goes nowhere there yet, to `-`, or
// with a CDPATH that could send it elsewhere, a `popd`, or a `cwd` that
// isn't its own real path. A program's own option for another folder (`git
// -C`, `make -C`) isn't followed: such a program runs the repo's code, which
// a rule for it already trusts.
export function shellTargetsBound(command: string, cwd: string): boolean {
  if (!realCwd(cwd)) return false;
  const segments = shellSegments(command);
  if (!segments) return false;
  const cdpath = Boolean(process.env.CDPATH) || /CDPATH/.test(command);
  const bases = [cwd];
  for (const words of segments) {
    const program = (words[0] ?? '').split(/[\\/]/).pop()!.toLowerCase();
    if (RUNS_TEXT.has(program) || words.slice(1).some((w) => CHANGES_FOLDER.has(w))) return false;
    if (CHANGES_FOLDER.has(program)) {
      const args = words.slice(1).filter((w) => w !== '-P' && w !== '-L' && w !== '--');
      if (program === 'popd' || args.length !== 1 || args[0] === '-' || cdpath) return false;
      const dir = args[0]!;
      if (!bases.every((b) => pathBound(dir, b))) return false;
      for (const b of [...bases]) {
        let to: string;
        try {
          to = fs.realpathSync.native(path.resolve(b, dir));
        } catch {
          // Not there yet (a `mkdir` before it could make it): where the
          // words after it would be read from isn't known.
          return false;
        }
        if (!bases.includes(to)) bases.push(to);
      }
      continue;
    }
    if (!wordsBound(words, bases)) return false;
  }
  return true;
}
