// The line of a message a search shows under the thread it found: for the
// website and the phones in Convex (phone:search with `why`), for the desktop
// here (threads.said, archive-index.ts). Pure, so a test can run it.

// Two rows of a phone or the website's sidebar hold about this much, with the
// matched word near the start, so an app with room for one can cut the rest.
const LINE = 200;
const BEFORE = 36;
// Cut at a space when there's one this near, rather than inside a word.
const TO_SPACE = 16;
// How far on from a matched word others count as beside it.
const TOGETHER = 100;

const WORD = /[\p{L}\p{N}]+/gu;
// What goes with the character before it: accents, skin tones, a joiner, and
// the letters spelt out after a flag (Scotland's).
const JOINS = /^[\p{M}\u200d\u{1f3fb}-\u{1f3ff}\u{e0020}-\u{e007f}]/u;
// Other flags are two of these.
const FLAG_HALF = /^[\u{1f1e6}-\u{1f1ff}]/u;

/**
 * What a search matched, so the line is found by the same: these words whole,
 * and `start` as the beginning of one. `word` and `fold`: what it takes for a
 * word, and how it compares two (the thread index's: archive-snippet.ts).
 */
export type Matched = { whole: string[]; start?: string; word: RegExp; fold: (word: string) => string };

// Words as Convex's search has them: whole, lowercase, the last one a prefix.
function asConvex(words: string): Matched {
  const whole = (words.toLowerCase().match(WORD) ?? []).slice(0, 16);
  const start = whole.pop();
  return { whole, ...(start === undefined ? {} : { start }), word: WORD, fold: (word) => word.toLowerCase() };
}

function wordTest({ whole, start, fold }: Matched): (word: string) => string | undefined {
  const terms = new Set(whole.map(fold));
  const last = start === undefined ? undefined : fold(start);
  return (word) => {
    const w = fold(word);
    return terms.has(w) ? w : last !== undefined && w.startsWith(last) ? last : undefined;
  };
}

// Whether text can be cut at `i` with no character split in two.
function whole(text: string, i: number): boolean {
  const before = text.charCodeAt(i - 1);
  const next = text.slice(i, i + 2);
  if ((before >= 0xd800 && before < 0xdc00) || before === 0x200d || JOINS.test(next)) return false;
  if (!FLAG_HALF.test(next)) return true;
  let halves = 0;
  while (FLAG_HALF.test(text.slice(Math.max(0, i - 2 * (halves + 1)), i - 2 * halves))) halves++;
  return halves % 2 === 0;
}

// The nearest place to cut from `i` on, going `step` ways, at a space if one's near.
function cutAt(text: string, i: number, step: 1 | -1): number {
  for (let n = 0; n <= TO_SPACE; n++) if (text[i + n * step] === ' ') return i + n * step;
  let at = i;
  while (at > 0 && at < text.length && !whole(text, at)) at += step;
  return at;
}

// Markdown as one line, near enough: a link is its words. No pattern here may
// look over the same text again from each place it could start (`^\s*` over
// blank lines, a `[` with no end): a search does this for up to thirty messages
// within a query's time limit.
function plain(md: string): string {
  return md
    .replace(/^\[Sent by the agent [^\n]*\]\n/, '')
    .replace(/^\[Scheduled: [^\n]*\]\n/, '')
    .replace(/^[^\S\r\n\u2028\u2029]*```.*$/gm, '')
    .replace(/!?\[([^[\]]*)\]\([^()]*(?:\([^()]*\)[^()]*)?\)/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .replace(/^[^\S\r\n\u2028\u2029]*(?:#{1,6}\s+|>\s*|[-*+]\s+)/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Where the line should be: the first matched word, or with more than one
// asked for, the first with the most of them beside it ("the walnut", not the
// first "the").
function matchAt(text: string, matched: Matched): number | undefined {
  const test = wordTest(matched);
  const hits: { at: number; term: string }[] = [];
  for (const m of text.matchAll(matched.word)) {
    const term = test(m[0]);
    if (term !== undefined) hits.push({ at: m.index, term });
  }
  let best: number | undefined;
  let most = 0;
  for (const [i, h] of hits.entries()) {
    const near = new Set<string>();
    for (let j = i; j < hits.length && hits[j]!.at - h.at <= TOGETHER; j++) near.add(hits[j]!.term);
    if (near.size > most) [most, best] = [near.size, h.at];
  }
  return best;
}

export function searchLine(message: string, words: string | Matched): string {
  const matched = typeof words === 'string' ? asConvex(words) : words;
  let text = plain(message);
  let at = matchAt(text, matched);
  // Only in what's left out, a link's address say.
  if (at === undefined) {
    const raw = message.replace(/\s+/g, ' ').trim();
    at = matchAt(raw, matched);
    if (at !== undefined) text = raw;
  }
  const from = at === undefined || at <= BEFORE + TO_SPACE ? 0 : cutAt(text, at - BEFORE, 1);
  const to = text.length - from <= LINE ? text.length : cutAt(text, from + LINE, -1);
  return `${from > 0 ? '…' : ''}${text.slice(from, to).trim()}${to < text.length ? '…' : ''}`;
}

// Who said it, for the word in front of the line. Nothing for Threadbear's own
// messages and a schedule's, which are nobody's words.
export function whoSaid(m: { role: string; origin?: string; text: string }): 'you' | 'agent' | 'tool' | undefined {
  if (m.role === 'tool') return 'tool';
  if (m.role === 'assistant') return 'agent';
  if (m.role !== 'user' || m.origin === 'runner' || m.origin === 'schedule') return undefined;
  return !m.origin && m.text.startsWith('[Sent by the agent ') ? 'agent' : 'you';
}
