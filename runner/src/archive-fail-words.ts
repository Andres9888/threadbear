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
 * `paths`: the ones the caller knows it may name (the index's file, the
 * thread's folder and events file, the data folder, home), said as <path>
 * wherever they are, spaces, colons and all.
 */
export function failWords(e: unknown, paths: readonly string[] = []): string {
  const err = e as { code?: unknown; errstr?: unknown } | null | undefined;
  const message = e instanceof Error ? e.message : String(e);
  const code = err?.code;
  // Without SQLite's words (one node:sqlite throws itself), the code alone.
  if (code === 'ERR_SQLITE_ERROR') return typeof err?.errstr === 'string' && err.errstr ? `${code}: ${err.errstr}` : code;
  return typeof code === 'string' ? code : stripPaths(message, paths);
}

/**
 * `text` with every path in it said as `<path>`: first each of `paths`
 * exactly, longest first, with whatever follows it up to a space, quote,
 * comma or bracket (a file in a folder it names); then a quoted one whole
 * (one of those at its start included),
 * spaces and all (the other quote mark in it too: "Bob's folder"); then any
 * other from its slash to the next space, quote, comma or bracket. A path
 * none of `paths` is the start of, with a space in it, can leave the words
 * after its space ("Foo: Bar/x.db" leaves "Bar/x.db"): the caller passes
 * the paths it works with, so only one it didn't know of can.
 */
function stripPaths(text: string, paths: readonly string[] = []): string {
  let out = text;
  // A colon just past a path is the sentence's ("couldn't read <path>: why"), kept.
  const said = (m: string) => (m.endsWith(':') ? '<path>:' : '<path>');
  for (const p of [...new Set(paths)].filter((x) => x.length > 1).sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(`${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^\\s'",)\\]]*`, 'g'), said);
  }
  // Quoted: whole, one that starts with a path of `paths` too.
  out = out.replace(/"(?:<path>|(?:[A-Za-z]:)?[\\/])[^"\n]*"/g, '"<path>"').replace(/'(?:<path>|(?:[A-Za-z]:)?[\\/])[^'\n]*'/g, "'<path>'");
  return out.replace(/(?<=^|[\s'"([])(?:[A-Za-z]:)?[\\/][^\s'",)\]]+/g, said);
}
