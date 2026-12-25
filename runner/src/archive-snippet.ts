// A search's snippet: a short piece of an event's text around the words it was
// found by. Pure and shared, as archive-segment.ts is: the thread index makes
// them on this computer (archive-index.ts), Convex's search there.

// What unicode61 counts as part of a word: letters, numbers, marks and
// private-use characters; everything else separates. Lowercased, as it is.
export const WORD = /[\p{L}\p{N}\p{M}\p{Co}]+/gu;

// As unicode61 compares them: without accents (café is cafe).
export function fold(word: string): string {
  return /^[\x00-\x7f]*$/.test(word) ? word.toLowerCase() : word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** A short piece of `text` around the most of `want` in one place, on one line. */
export function snippet(text: string, want: string[], width = 220): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= width) return flat;
  const hits: { at: number; w: number }[] = [];
  const folded = want.map(fold);
  // A common word's first few hundred only, so a rare one further on is still seen.
  const per = new Array<number>(want.length).fill(0);
  for (const m of flat.matchAll(WORD)) {
    const w = folded.indexOf(fold(m[0]));
    if (w >= 0 && per[w]++ < 300) hits.push({ at: m.index, w });
  }
  let start = 0;
  if (hits.length) {
    // The window holding the most different words, a rare one counting a
    // little more than a common one; the first such.
    const weight = per.map((n) => 1 + 1 / Math.max(1, n));
    let best = -1;
    let j = 0;
    let score = 0;
    const seen = new Map<number, number>();
    for (let i = 0; i < hits.length; i++) {
      const n = seen.get(hits[i].w) ?? 0;
      if (!n) score += weight[hits[i].w];
      seen.set(hits[i].w, n + 1);
      while (hits[i].at - hits[j].at > width - 40) {
        const left = seen.get(hits[j].w)! - 1;
        if (left) seen.set(hits[j].w, left);
        else {
          seen.delete(hits[j].w);
          score -= weight[hits[j].w];
        }
        j++;
      }
      if (score > best + 1e-9) {
        best = score;
        start = Math.max(0, hits[j].at - 40);
      }
    }
  }
  start = Math.min(start, flat.length - width);
  // On a word's edge, and never inside a surrogate pair.
  if (start > 0) {
    const sp = flat.lastIndexOf(' ', start);
    start = sp >= 0 && start - sp < 20 ? sp + 1 : start;
    if (/[\uDC00-\uDFFF]/.test(flat[start] ?? '')) start++;
  }
  let end = Math.min(flat.length, start + width);
  if (/[\uD800-\uDBFF]/.test(flat[end - 1] ?? '')) end--;
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
}
