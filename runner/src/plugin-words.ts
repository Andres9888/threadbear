// One word of a command as a POSIX shell reads it back: as it is when it's
// plain, else in single quotes. What a plugin's approval shows and what a
// pressed button hands the shell are this same text (plugin-ui.ts).
export function shellWord(word: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

/** Whether a file name matches a glob of `*` and `?`. A hidden name only matches one that starts with a dot. */
export function globMatch(glob: string, name: string): boolean {
  if (name.startsWith('.') && !glob.startsWith('.')) return false;
  // By hand, two pointers: a pattern from a stranger made into a regular
  // expression could take for ever.
  let g = 0, n = 0, star = -1, from = 0;
  while (n < name.length) {
    if (g < glob.length && (glob[g] === '?' || glob[g] === name[n]) && glob[g] !== '*') g++, n++;
    else if (glob[g] === '*') star = g++, from = n;
    else if (star >= 0) g = star + 1, n = ++from;
    else return false;
  }
  while (glob[g] === '*') g++;
  return g === glob.length;
}
