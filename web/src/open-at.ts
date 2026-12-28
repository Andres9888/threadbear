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

/** Whether every one of these words (searchWords) is in a text, in any order, the last as the beginning of one. */
export function hasWords(text: string, words: string[]): boolean {
  const start = words.at(-1);
  if (start === undefined) return false;
  const has = new Set(text.toLowerCase().match(WORD));
  return words.slice(0, -1).every((w) => has.has(w)) && [...has].some((w) => w.startsWith(start));
}

// The most of a line kept before its first marked word, which would otherwise be past two rows of a narrow sidebar.
const LEAD = 26;

/** A search's line (phone:search's `hit`) from a little before the first of its words, cut at a space. */
export function lineNear(line: string, words: string[]): string {
  const at = wordSpans(line, words)[0]?.[0] ?? 0;
  const cut = at > LEAD ? line.indexOf(' ', at - LEAD) + 1 : 0;
  return cut > 0 && cut <= at ? `…${line.slice(cut)}` : line;
}

// A word, and an accent after it that's a character of its own: not part of the word the search compares, but marked with it.
const WORD_DRAWN = /([\p{L}\p{N}]+)\p{M}*/gu;

/** Where these words (searchWords) are in a stretch of text: whole words, the last a prefix, as the search matches them (runner/src/search-line.ts). */
export function wordSpans(text: string, words: string[]): [number, number][] {
  const start = words.at(-1);
  if (start === undefined) return [];
  const whole = words.slice(0, -1);
  return [...text.matchAll(WORD_DRAWN)].flatMap((m): [number, number][] => {
    const w = m[1]!.toLowerCase();
    return whole.includes(w) || w.startsWith(start) ? [[m.index, m.index + m[0].length]] : [];
  });
}
