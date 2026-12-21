// How the index worker says a thread's read failed (archive-worker.ts fail()):
// in words that are the same for every thread failing the same way, so a
// burst (EMFILE across hundreds of threads) is one message to the log's and
// Sentry's like-message limits, while different failures stay different.
// The thread and the full error go alongside, never in these words.

/**
 * The words for a failure: its errno code; for a `node:sqlite` error, which
 * always has the one code ERR_SQLITE_ERROR, that code and SQLite's own name
 * for what went wrong (`errstr`: "database is locked", "disk I/O error"), so
 * one doesn't mask another; otherwise its message with paths taken out.
 */
export function failWords(e: unknown, roots: readonly string[] = []): string {
  const err = e as { code?: unknown; errstr?: unknown } | null | undefined;
  const message = e instanceof Error ? e.message : String(e);
  const code = err?.code;
  if (code === 'ERR_SQLITE_ERROR') return `${code}: ${typeof err?.errstr === 'string' ? err.errstr : stripPaths(message, roots)}`;
  return typeof code === 'string' ? code : stripPaths(message, roots);
}

/**
 * `text` with every path in it said as `<path>`: a quoted one whole, spaces
 * and all; one under a known folder (`roots`: the runner's data folder, the
 * threads folder, home) whole even where the folder's name has a space
 * ("Application Support"); and any other from its slash to the next space,
 * quote, comma or bracket.
 */
function stripPaths(text: string, roots: readonly string[] = []): string {
  let out = text.replace(/(['"])(?:[A-Za-z]:)?[\\/][^'"\n]*\1/g, '$1<path>$1');
  // A colon just past a path is the sentence's ("couldn't read <path>: why"), kept.
  const said = (m: string) => (m.endsWith(':') ? '<path>:' : '<path>');
  for (const root of [...new Set(roots)].filter((r) => r.length > 1).sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(`${root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^\\s'",)]*`, 'g'), said);
  }
  return out.replace(/(?<=^|[\s'"(])(?:[A-Za-z]:)?[\\/][^\s'",)]+/g, said);
}
