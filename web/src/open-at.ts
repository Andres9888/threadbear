// Opening a thread at a message (/t/<id>#m=<seq>&q=<words>): what to do next
// while the older pages come in, and which words to mark once it's there. No
// React or DOM here, so a test can run it (open-at.test.ts). The scrolling and
// the mark are found-message.tsx.

/** One visit: a new object each time, so the same link clicked again goes there again. */
export type At = { seq: number; words?: string };

/** Pages read before it stops and asks. */
export const FIND_PAGES = 10;

export type FindState = 'finding' | 'found' | 'gone' | 'further';

/** What to do with what's held, after `pages` have been read for it. The rows held have no gap in them. */
export function findNext(rows: ReadonlyMap<number, unknown>, hasMore: boolean, seq: number, pages: number): 'page' | Exclude<FindState, 'finding'> {
  if (rows.has(seq)) return 'found';
  if (!hasMore || !rows.size || Math.min(...rows.keys()) < seq) return 'gone';
  return pages < FIND_PAGES ? 'page' : 'further';
}

const WORD = /[\p{L}\p{N}]+/gu;

/** The words of a search it looks for: 16 at most, as the search itself takes (runner/src/search-line.ts). */
export function searchWords(words: string): string[] {
  return (words.toLowerCase().match(WORD) ?? []).slice(0, 16);
}

/** Whether every word searched for is in a text, in any order, the last as the beginning of one. */
export function hasWords(text: string, words: string): boolean {
  const terms = searchWords(words);
  const start = terms.pop();
  const has = new Set(text.toLowerCase().match(WORD));
  return start !== undefined && terms.every((w) => has.has(w)) && [...has].some((w) => w.startsWith(start));
}

// The most of a line kept before its first marked word, which would otherwise be past two rows of a narrow sidebar.
const LEAD = 26;

/** A search's line (phone:search's `hit`) from a little before the first of its words, cut at a space. */
export function lineNear(line: string, words: string): string {
  const at = wordSpans(line, words)[0]?.[0] ?? 0;
  const cut = at > LEAD ? line.indexOf(' ', at - LEAD) + 1 : 0;
  return cut > 0 && cut <= at ? `…${line.slice(cut)}` : line;
}

/** Where the words searched for are in a stretch of text: whole words, the last a prefix, as the search matches them (runner/src/search-line.ts). */
export function wordSpans(text: string, words: string): [number, number][] {
  const terms = searchWords(words);
  const last = terms.pop();
  if (last === undefined) return [];
  return [...text.matchAll(WORD)].flatMap((m): [number, number][] => {
    const w = m[0].toLowerCase();
    if (terms.includes(w)) return [[m.index, m.index + m[0].length]];
    return w.startsWith(last) ? [[m.index, m.index + m[0].length]] : [];
  });
}
