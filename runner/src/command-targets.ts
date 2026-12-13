// Whether a command a saved "Always allow" rule covers still names the files
// it did when Mike allowed it. A rule is text (a Codex or ACP command's argv
// in its folder, a Claude Bash rule), and a repo can change what that text
// reaches without changing the text: pull in a link where a file or folder
// was, and `rm docs/sub/x` or `touch docs/sub/x` acts on a file outside the
// folder through `docs`, or `cat docs/x` reads one (Daybreak 252). So every
// time a rule would answer a command, each word of it is walked on the disk
// as a path, part by part, and the rule only answers when the command is
// `bound`: no word goes through a link that leaves the thread's folder
// (other than one the system made) or ends at a file with a second name (a
// hard link), which is `link`, and nothing about what it names is beyond
// the words (a variable, a glob, a program running a script of its own, a
// link followed inside a folder), which is `unknown`. Either way it asks
// again on a card, as a command no rule covers does; after `link` the card
// is Mike's alone, since Auto's reviewer would see only the same words.
//
// The files themselves aren't pinned: a file the agent rewrites, or a folder
// deleted and made again, is a new inode but the same place in the folder,
// and a rule that stopped at every rewrite would be no rule at all. What a
// repo can't do through a pull is reach outside by a real path: only a link
// does that, and git never makes hard links.
import fs from 'node:fs';
import path from 'node:path';
import { IS_WINDOWS, isLocalPath } from './platform.ts';

export type Bound = 'bound' | 'unknown' | 'link';
const RANK: Record<Bound, number> = { bound: 0, unknown: 1, link: 2 };
const worse = (a: Bound, b: Bound): Bound => (RANK[b] > RANK[a] ? b : a);

const SEP = IS_WINDOWS ? /[\\/]/ : /\//;

const inside = (p: string, root: string): boolean => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

// A link or a second name only the system could have made: owned by root,
// in a folder root owns that nobody else can write to (a repo's folders are
// never that, even with root-owned files a container left in them).
function systemMade(file: string, st: fs.Stats): boolean {
  if (IS_WINDOWS || st.uid !== 0) return false;
  try {
    const dir = fs.statSync(path.dirname(file));
    return dir.uid === 0 && (dir.mode & 0o002) === 0;
  } catch {
    return false;
  }
}

// One path, as a program would open it from `cwd`, walked part by part as
// the disk has it. A link the system made is followed; one anyone else made
// is followed only while everything after it stays in `root` (the thread's
// folder: `CLAUDE.md -> AGENTS.md`, pnpm's node_modules), else it's `link`.
// A file with a second name is `link` unless the system made it. `..` is
// taken as the disk does, from where the parts before it really are. A part
// that isn't there is walked on as a folder the command might make (`mkdir
// -p a/../link/x` makes `a`, then goes through `link`). A path to another
// machine (a share, macOS's /net) is `unknown` without being looked up.
export function pathBound(word: string, cwd: string, root?: string): Bound {
  if (!word) return 'bound';
  if (!isLocalPath(word) || /^\/(?:net|Network)(?:\/|$)/.test(word)) return 'unknown';
  // Git Bash's `/c/...` is a drive on Windows.
  if (IS_WINDOWS && /^\/[A-Za-z](?:\/|$)/.test(word)) return 'unknown';
  const top = path.parse(path.resolve(cwd)).root;
  let cur = path.isAbsolute(word) ? path.parse(word).root || top : cwd;
  const parts = (path.isAbsolute(word) ? word.slice(path.parse(word).root.length) : word).split(SEP);
  let last: { file: string; st: fs.Stats } | undefined;
  let hops = 0;
  let confined = false;
  while (parts.length) {
    const part = parts.shift()!;
    if (part === '' || part === '.') continue;
    if (part === '..') cur = path.dirname(cur);
    else {
      const next = path.join(cur, part);
      let st: fs.Stats | undefined;
      try {
        st = fs.lstatSync(next);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT' && code !== 'ENOTDIR' && code !== 'ENAMETOOLONG') return 'unknown';
      }
      if (st?.isSymbolicLink()) {
        if (++hops > 40) return 'unknown';
        const system = systemMade(next, st) && st.nlink === 1;
        if (!system) {
          if (!root) return 'link';
          confined = true;
        }
        let to: string;
        try {
          to = fs.readlinkSync(next);
        } catch {
          return 'unknown';
        }
        if (path.isAbsolute(to)) cur = path.parse(to).root || top;
        parts.unshift(...(path.isAbsolute(to) ? to.slice(path.parse(to).root.length) : to).split(SEP));
        last = undefined;
        if (confined && !inside(cur, root!)) return 'link';
        continue;
      }
      cur = next;
      last = st ? { file: next, st } : undefined;
    }
    if (confined && !inside(cur, root!)) return 'link';
  }
  if (last && !last.st.isDirectory() && last.st.nlink > 1 && !systemMade(last.file, last.st)) return 'link';
  return 'bound';
}

// Each place a word could name a file: itself, each piece of it between
// spaces (a quoted script or message), and in each piece what comes before
// and after any of `= @ : , ; < >` (`--file=x`, `f=@x;type=y`, `data:/x`),
// and for a short option what follows each of its letters (options cluster:
// `-Dox`).
function candidates(word: string): string[] {
  const out = new Set<string>([word]);
  for (const piece of word.split(/\s+/)) {
    out.add(piece);
    for (let i = 0; i < piece.length; i++) {
      if (!'=@:,;<>'.includes(piece[i]!)) continue;
      out.add(piece.slice(0, i));
      out.add(piece.slice(i + 1));
    }
    for (const bit of piece.split(/[=@:,;<>]/)) out.add(bit);
    if (/^-[^-]/.test(piece)) for (let i = 2; i < piece.length; i++) out.add(piece.slice(i));
  }
  // On Windows a `:` past a drive is a stream or a drive-relative path: its
  // pieces are walked instead.
  return [...out].filter((c) => !IS_WINDOWS || !/:/.test(c.replace(/^[A-Za-z]:(?=[\\/])/, '')));
}

function walk(words: readonly string[], bases: readonly string[], root?: string): Bound {
  let b: Bound = 'bound';
  for (const w of words) for (const c of candidates(w)) for (const base of bases) if ((b = worse(b, pathBound(c, base, root))) === 'link') return b;
  return b;
}

const name = (w: string): string => (w.split(/[\\/]/).pop() ?? '').toLowerCase();
const shortHas = (w: string, letters: string): boolean => /^-[^-]/.test(w) && [...letters].some((c) => w.slice(1).includes(c));
// A long option or any prefix of it GNU's getopt would take (`--deref`).
const longIs = (w: string, names: readonly string[]): boolean => {
  if (!w.startsWith('--')) return false;
  const given = w.split('=')[0]!;
  return names.some((n) => n === given || (given.length >= 5 && n.startsWith(given)));
};

// Programs that, told to, follow links they find inside a folder they're
// given (or `.`): only the words are walked, so with these options a rule
// can't vouch for the command. `tar` takes its letters without a dash too;
// `zip` follows links unless told not to, and `diff -r` always does.
const FOLLOWS_INSIDE: Record<string, { short: string; long: string[]; noDash?: true }> = {
  grep: { short: 'RSO', long: ['--dereference-recursive'] },
  egrep: { short: 'RSO', long: ['--dereference-recursive'] },
  fgrep: { short: 'RSO', long: ['--dereference-recursive'] },
  rg: { short: 'L', long: ['--follow'] },
  fd: { short: 'L', long: ['--follow'] },
  du: { short: 'L', long: ['--dereference'] },
  ls: { short: 'L', long: ['--dereference'] },
  tree: { short: 'l', long: [] },
  cp: { short: 'LHr', long: ['--dereference'] },
  chmod: { short: 'LH', long: ['--dereference'] },
  chown: { short: 'LH', long: ['--dereference'] },
  chgrp: { short: 'LH', long: ['--dereference'] },
  rsync: { short: 'LkK', long: ['--copy-links', '--copy-dirlinks', '--copy-unsafe-links', '--keep-dirlinks'] },
  tar: { short: 'hL', long: ['--dereference'], noDash: true },
  diff: { short: 'r', long: ['--recursive'] },
};

// Programs that run text of their own (another shell's script, an
// interpreter's, names read from input, a command as another user), whose
// files no word shows.
const RUNS_TEXT = new Set(['eval', 'source', '.', 'sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh', 'xargs', 'parallel', 'pwsh', 'powershell', 'sudo', 'doas', 'su', 'alias', 'awk', 'gawk', 'mawk', 'nawk', 'sqlite3', 'vi', 'vim', 'nvim', 'ex', 'emacs', 'watch', 'script']);
// Interpreters: running a file (the repo's code, which a rule for it already
// trusts) is fine; code given inline or on their input isn't.
const INLINE_CODE: Record<string, RegExp> = {
  node: /^-(?:[a-z]*[ep][a-z]*)$|^--(?:eval|print)/,
  nodejs: /^-(?:[a-z]*[ep][a-z]*)$|^--(?:eval|print)/,
  bun: /^-[ep]$|^--(?:eval|print)/,
  deno: /^(?:eval|repl)$/,
  python: /^-[A-Za-z]*c/,
  pypy: /^-[A-Za-z]*c/,
  perl: /^-[A-Za-z]*[eE]/,
  ruby: /^-[A-Za-z]*e/,
  php: /^-[A-Za-z]*[rBRFE]/,
  lua: /^-[A-Za-z]*e/,
  luajit: /^-[A-Za-z]*e/,
  rscript: /^-e$/,
  osascript: /^-[A-Za-z]*e/,
  julia: /^-[eE]$|^--(?:eval|print)/,
  swift: /^-e$/,
  tclsh: /^$/,
  wish: /^$/,
  jshell: /^$/,
};

// A sed script that only prints, deletes or substitutes (no file named in
// it, nothing run).
function plainSed(script: string): boolean {
  return script.split(/[;\n]/).every((cmd) => {
    const m = /^\s*(?:(?:\d+|\$)(?:,(?:\d+|\$))?)?\s*(.*)$/s.exec(cmd)!;
    const rest = m[1]!.trim();
    if (/^[pdq=]?$/.test(rest)) return true;
    if (rest[0] !== 's' || rest.length < 2) return false;
    const d = rest[1]!;
    if (/[\s\\\n]/.test(d)) return false;
    let n = 0;
    let i = 2;
    for (; i < rest.length && n < 2; i++) {
      if (rest[i] === '\\') i++;
      else if (rest[i] === d) n++;
    }
    return n === 2 && /^[gpiI0-9]*$/.test(rest.slice(i));
  });
}

function sedUnknown(args: readonly string[]): boolean {
  const scripts: string[] = [];
  let files = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '-e' || a === '--expression') scripts.push(args[++i] ?? '');
    else if (a.startsWith('--expression=')) scripts.push(a.slice(13));
    else if (/^-[^-]*e/.test(a)) scripts.push(a.slice(a.indexOf('e') + 1) || args[++i] || '');
    else if (a === '-f' || a.startsWith('--file') || /^-[^-]*f/.test(a)) files = true;
    else if (a === '') continue; // BSD sed -i's suffix
    else if (!a.startsWith('-') && !scripts.length && !files) {
      scripts.push(a);
      files = true;
    }
  }
  return !scripts.length || !scripts.every(plainSed);
}

const GIT_READS = new Set(['status', 'log', 'diff', 'show', 'ls-files', 'ls-tree', 'rev-parse', 'blame', 'grep', 'shortlog', 'describe', 'cat-file', 'rev-list', 'reflog', 'fetch', 'remote', 'branch', 'tag', 'config', 'worktree', 'merge-base', 'name-rev', 'for-each-ref', 'show-ref', 'count-objects', 'help', 'version']);
// Programs that can put links in the folder from data, not code (git
// bringing in a branch, an archive unpacked): a word checked before one of
// these runs may be a link by the time a later command reads it.
const TREE_CHANGERS = new Set(['tar', 'bsdtar', 'gtar', 'unzip', 'ditto', 'cpio', 'pax', 'ln', 'cp', 'mv', 'rsync', 'patch', 'svn', 'hg', 'jj', 'gh', '7z', '7za', 'unar', 'curl', 'wget', 'install']);
function changesTree(argv: readonly string[]): boolean {
  const n = name(argv[0] ?? '');
  if (n === 'git') {
    const sub = argv.slice(1).find((w) => !w.startsWith('-'));
    return argv.includes('-C') || argv.includes('-c') || !sub || !GIT_READS.has(sub);
  }
  return TREE_CHANGERS.has(n);
}

// Whether a program, given these words (its own first), does something its
// words don't show: see the tables above.
function beyondWords(argv: readonly string[]): boolean {
  const n = name(argv[0] ?? '');
  const args = argv.slice(1);
  if (RUNS_TEXT.has(n) || n === 'zip') return true;
  if (n === 'env' && args.some((w) => w.startsWith('-S') || longIs(w, ['--split-string']))) return true;
  if (n === 'find' && args.some((w) => /^-(?:L|H|follow|exec|execdir|ok|okdir)$/.test(w))) return true;
  if (n === 'sed' && sedUnknown(args)) return true;
  const interp = n.replace(/[\d.]+$/, '');
  const code = INLINE_CODE[interp];
  if (code) {
    if (args.some((w) => w === '-' || code.test(w))) return true;
    if (!args.some((w) => !w.startsWith('-'))) return true;
  }
  const f = FOLLOWS_INSIDE[n];
  if (f) return args.some((w, i) => longIs(w, f.long) || shortHas(w, f.short) || (f.noDash === true && i === 0 && !w.startsWith('-') && [...f.short].some((c) => w.includes(c))));
  return false;
}

// Whether a folder is where it says: there, and its own real path.
function realCwd(cwd: string): boolean {
  try {
    return fs.realpathSync.native(cwd) === cwd;
  } catch {
    return false;
  }
}

// A plain argv (quotes already taken off) run in `cwd`, which must be a real
// folder's own path (the folder a Codex or ACP rule was saved for, as the
// disk has it); `root` is the thread's folder, as the disk has it.
export function targetsBound(argv: readonly string[], cwd: string, root?: string): Bound {
  if (!realCwd(cwd)) return 'unknown';
  if (argv.some((_, k) => beyondWords(argv.slice(k)))) return 'unknown';
  return walk(argv, [cwd], root);
}

// ---- Claude's Bash commands, which can be any shell

type Segment = { words: string[]; targets: string[] };

// Claude's own way of passing a commit or PR message: a heredoc with a
// quoted delimiter (nothing in it expands) that `cat` prints into a quoted
// word. Its text is a word, not commands.
const MESSAGE = /"\$\(cat <<-?\s*'([A-Za-z_]+)'\n([\s\S]*?)\n\s*\1\n?\s*\)"/g;

// A shell command's simple commands, split at `;`, `&`, `|`, `(`, `)`,
// `&&`, `||` and newlines, each with its words (quotes taken off) and the
// files its redirections name. Null when what it names isn't all in the
// text: anything the shell would expand ($, backticks, a glob, a `~` that
// means home, a brace list, a word starting with `=`, a `(` inside a word as
// extglob and zsh's qualifiers read it), a heredoc or `<(`, or a quote left
// open. A `#` starting a word starts a comment.
export function shellSegments(command: string): Segment[] | null {
  command = command.replace(MESSAGE, (_, _d: string, body: string) => `'${body.replace(/'/g, '')}'`);
  const segments: Segment[] = [];
  let seg: Segment = { words: [], targets: [] };
  let cur = '';
  let inWord = false;
  let target = false;
  const endWord = () => {
    if (inWord) (target ? seg.targets : seg.words).push(cur);
    if (inWord) target = false;
    cur = '';
    inWord = false;
  };
  const endSegment = () => {
    endWord();
    if (target) return false;
    if (seg.words.length || seg.targets.length) segments.push(seg);
    seg = { words: [], targets: [] };
    return true;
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
    if (c === '#' && !inWord) {
      while (i + 1 < command.length && command[i + 1] !== '\n') i++;
      continue;
    }
    if (c === '{') {
      // `stash@{0}` is a word; `{a,b}` and `{1..3}` are lists.
      const end = command.indexOf('}', i);
      if (end < 0 || /[,\s]|\.\./.test(command.slice(i + 1, end)) || !inWord) return null;
      cur += command.slice(i, end + 1);
      i = end;
      continue;
    }
    if ('$`*?['.includes(c) || (c === '=' && !inWord) || (c === '(' && inWord)) return null;
    if (c === '~' && (!inWord || /[=:]$/.test(cur))) return null;
    if (c === ' ' || c === '\t') {
      endWord();
      continue;
    }
    if ((c === '<' || c === '>') || (c === '&' && command[i + 1] === '>')) {
      endWord();
      let op = '';
      while (i < command.length && '<>&|'.includes(command[i]!)) op += command[i++];
      i--;
      if (op.startsWith('<<') && op !== '<<<') return null;
      if (command[i + 1] === '(') return null;
      target = true;
      continue;
    }
    if (';&|()\n\r'.includes(c)) {
      if (!endSegment()) return null;
      continue;
    }
    cur += c;
    inWord = true;
  }
  if (!endSegment()) return null;
  return segments;
}

const CHANGES_FOLDER = new Set(['cd', 'pushd', 'popd']);

// A shell command run from `cwd` (which must be its own real path), read
// from there and from every folder a `cd` or `pushd` in it could move to
// (any word could be read from any of them). `unknown` too: it can't be
// split into words (shellSegments), a program at any place in it does more
// than its words show (beyondWords: wrappers like `timeout 5 sh -c` are
// caught too), a `cd` that isn't the first word of its command, goes nowhere
// there yet, to `-`, or with CDPATH set, a `popd`, or a command after one
// that can bring links in from data (`git pull && rm x`). A program's own
// option for another folder (`git -C`, `make -C`, `tar -C`) isn't followed:
// for the ones above it's `unknown`, and the rest run the repo's code, which
// a rule for them already trusts.
export function shellTargetsBound(command: string, cwd: string, root?: string): Bound {
  if (!realCwd(cwd)) return 'unknown';
  const segments = shellSegments(command);
  if (!segments) return 'unknown';
  const cdpath = Boolean(process.env.CDPATH) || /CDPATH/.test(command);
  const bases = [cwd];
  let result: Bound = 'bound';
  let changed = false;
  for (const { words, targets } of segments) {
    if (changed) return worse(result, 'unknown');
    result = worse(result, walk(targets, bases, root));
    const at = words.findIndex((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
    const argv = at < 0 ? [] : words.slice(at);
    result = worse(result, walk(at < 0 ? words : words.slice(0, at), bases, root));
    if (!argv.length) continue;
    if (argv.slice(1).some((w) => CHANGES_FOLDER.has(w))) return worse(result, 'unknown');
    if (CHANGES_FOLDER.has(argv[0]!)) {
      const args = argv.slice(1).filter((w) => w !== '-P' && w !== '-L' && w !== '--');
      if (argv[0] === 'popd' || args.length !== 1 || args[0] === '-' || cdpath) return worse(result, 'unknown');
      const dir = args[0]!;
      result = worse(result, walk([dir], bases, root));
      if (result === 'link') return result;
      for (const b of [...bases]) {
        let to: string;
        try {
          to = fs.realpathSync.native(path.resolve(b, dir));
        } catch {
          // Not there yet (a `mkdir` before it could make it).
          return worse(result, 'unknown');
        }
        if (!bases.includes(to)) bases.push(to);
      }
      continue;
    }
    result = worse(result, walk(argv, bases, root));
    if (result === 'link') return result;
    if (argv.some((_, k) => beyondWords(argv.slice(k)))) result = worse(result, 'unknown');
    if (changesTree(argv)) changed = true;
  }
  return result;
}
