import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FIND_PAGES, findNext, lineNear, searchWords, wordSpans } from './open-at.ts';
import { mergeOlder, mergeTail, type Held } from './transcript-merge.ts';

type Row = { seq: number };
const rows = (from: number, to: number): Row[] => Array.from({ length: to - from + 1 }, (_, i) => ({ seq: from + i }));
// phone:messages over a thread whose messages are these.
const page = (all: Row[], limit: number, before = Infinity) => {
  const older = all.filter((r) => r.seq < before);
  return { messages: older.slice(-limit), hasMore: older.length > limit };
};

function find(all: Row[], seq: number, arriving = 0) {
  let held: Held<Row> = mergeTail<Row>(undefined, page(all, 30)).held;
  for (let pages = 0; ; pages++) {
    const next = findNext(held.rows, held.hasMore, seq, pages);
    if (next !== 'page') return { next, pages, held };
    held = mergeOlder(held, page(all, 200, Math.min(...held.rows.keys())));
    // New ones come in while it pages.
    for (let i = 0; i < arriving; i++) all.push({ seq: all.at(-1)!.seq + 1 });
    if (arriving) held = mergeTail(held, page(all, 30)).held;
  }
}

test('pages back until the message is there, with no gap and nothing twice', () => {
  const { next, pages, held } = find(rows(1, 900), 400, 3);
  assert.deepEqual([next, pages], ['found', 3]);
  const seqs = [...held.rows.keys()].sort((a, b) => a - b);
  assert.deepEqual(seqs, rows(seqs[0]!, 909).map((r) => r.seq));
  assert.equal(find(rows(1, 900), 880).pages, 0, 'one already here is asked nothing');
});

test('stops after ten pages, and goes on when asked', () => {
  const { next, pages, held } = find(rows(1, 5000), 10);
  assert.deepEqual([next, pages], ['further', FIND_PAGES]);
  assert.equal(findNext(held.rows, held.hasMore, 10, 0), 'page');
});

test("one that isn't there any more is said to be gone, without reading past where it was", () => {
  const all = rows(1, 900).filter((r) => r.seq !== 700);
  assert.deepEqual([find(all, 700).next, find(all, 700).pages], ['gone', 1]);
  assert.equal(find(rows(50, 900), 10).next, 'gone', 'older than the thread keeps');
  assert.equal(find(rows(1, 20), 99).next, 'gone');
  assert.equal(find([], 1).next, 'gone');
});

test('the words marked are the ones the search matches', () => {
  const words = (text: string, q: string) => wordSpans(text, searchWords(q)).map(([a, b]) => text.slice(a, b));
  assert.deepEqual(words('The Walnut, walnuts and chestnut', 'walnut'), ['Walnut', 'walnuts']);
  assert.deepEqual(words('Settings set settings', 'set settin'), ['Settings', 'set', 'settings']);
  assert.deepEqual(words('Café cafe', 'cafe'), ['cafe']);
  assert.deepEqual(words('the cafe\u0301 menu', 'cafe'), ['cafe\u0301'], 'an accent goes with its letter');
  assert.deepEqual(words('anything', ' ,. '), []);
  assert.deepEqual(words('and walnuts, zebra', `${'and '.repeat(15)}wal zebra`), ['and', 'walnuts'], 'sixteen, the sixteenth the prefix');
});

test("a search's line starts near its first marked word, so a narrow sidebar shows it", () => {
  assert.equal(lineNear('…to the timber yard and back before noon, with the walnuts', ['walnut']), '…before noon, with the walnuts');
  assert.equal(lineNear('Will the walnut offcuts do?', ['walnut']), 'Will the walnut offcuts do?');
  const path = 'orders/2026/timber-yard-and-everything-else/walnut.md';
  assert.equal(lineNear(path, ['walnut']), path, 'never inside a word');
  assert.equal(lineNear('No such word in it, though it is a long line', ['walnut']), 'No such word in it, though it is a long line');
});
