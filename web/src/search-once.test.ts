import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SearchOnce, searchArgs, unlisted, type Found, type Hit } from './search-once.ts';

type Row = { threadId: string; view?: string; hit?: Hit };
function setup(t: import('node:test').TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const asked: { text: string; answer: (...rows: (string | Row)[]) => Promise<void>; fail: () => Promise<void> }[] = [];
  let found: Found<Row> | undefined;
  let listed: string[] = [];
  const settle = () => new Promise<void>((r) => setImmediate(r));
  const search = new SearchOnce<Row>(
    (text) =>
      new Promise((answer, reject) =>
        asked.push({
          text,
          answer: (...rows) => (answer(rows.map((r) => (typeof r === 'string' ? { threadId: r } : r))), settle()),
          fail: () => (reject(new Error('no')), settle()),
        }),
      ),
    (f) => (found = f),
  );
  const lists = (...ids: string[]) => search.lists((listed = ids));
  // The rows drawn from the answer itself, or undefined while there's been none.
  const drawn = () => found?.rows && unlisted(found, new Set(listed)).map((r) => r.threadId);
  return { search, asked, lists, drawn, found: () => found!, pause: (ms = 250) => t.mock.timers.tick(ms) };
}

test('one question for each search, once typing pauses', (t) => {
  const { search, asked, found, pause } = setup(t);
  for (const text of ['d', 'de', 'den']) {
    search.want(text);
    pause(100);
  }
  assert.equal(asked.length, 0);
  pause();
  // Drawn again with the same words, as each message coming in does.
  search.want('den');
  pause(5_000);
  assert.deepEqual(asked.map((a) => a.text), ['den']);
  assert.deepEqual([found().asking, found().trouble], [true, undefined]);
});

test('a late answer to an older search is dropped', async (t) => {
  const { search, asked, drawn, found, pause } = setup(t);
  search.want('dent');
  pause();
  search.want('dentist');
  await asked[0]!.answer('old');
  assert.equal(drawn(), undefined);
  pause();
  await asked[1]!.answer('new');
  assert.deepEqual([found().text, drawn(), found().asking], ['dentist', ['new'], false]);
  search.want('dentists');
  assert.equal(drawn(), undefined, "nor does an answer stay for words it wasn't to");
});

test('the same words typed again while they are being asked: only the second answer counts', async (t) => {
  const { search, asked, drawn, pause } = setup(t);
  search.want('dent');
  pause();
  search.want('denti');
  search.want('dent');
  await asked[0]!.answer('old');
  assert.equal(drawn(), undefined);
  pause();
  await asked[1]!.answer('new');
  assert.deepEqual(drawn(), ['new']);
});

test('cleared or gone: nothing is asked, and an answer on its way is dropped', async (t) => {
  const { search, asked, drawn, pause } = setup(t);
  search.want('dentist');
  search.want('');
  pause();
  assert.equal(asked.length, 0);
  search.want('dentist');
  pause();
  search.stop();
  await asked[0]!.answer('late');
  assert.equal(drawn(), undefined);
});

test('a found thread that leaves its list waits for a fresh answer, which says where it is now', async (t) => {
  const { search, asked, lists, drawn, found, pause } = setup(t);
  lists('gone', 'deleted', 'other');
  search.want('dentist');
  pause();
  await asked[0]!.answer({ threadId: 'gone', view: 'inbox' }, 'deleted', 'said');
  assert.deepEqual(drawn(), ['said'], 'the lists have the other two');
  // Archived and deleted together: one question, and the rest stay on screen.
  lists('deleted', 'other');
  assert.deepEqual(drawn(), ['said']);
  lists('other');
  pause(1_000);
  assert.equal(asked.length, 1, 'not within two seconds of the last');
  pause(1_000);
  assert.equal(asked.length, 2);
  assert.deepEqual([drawn(), found().asking], [['said'], true]);
  await asked[1]!.answer({ threadId: 'gone', view: 'den' }, 'said');
  assert.deepEqual(drawn(), ['gone', 'said']);
  assert.equal(found().rows![0]!.view, 'den');
  pause(60_000);
  assert.equal(asked.length, 2, 'and no more');
  lists();
  pause(60_000);
  assert.equal(asked.length, 2, 'nor for a thread that was never found');
});

test('a list kept from an earlier search costs one more question at most, never the thread', async (t) => {
  const { search, asked, lists, drawn, pause } = setup(t);
  // It still has a thread that has since gone past the newest hundred, and is only brought up to date after the answer.
  lists('old', 'new');
  search.want('dentist');
  pause();
  await asked[0]!.answer('old');
  lists('new');
  pause(2_000);
  await asked[1]!.answer('old');
  assert.deepEqual(drawn(), ['old']);
  // Or while the question is out, when the answer may be from before.
  lists('old', 'new');
  search.want('dentists');
  pause();
  lists('new');
  await asked[2]!.answer('old');
  assert.deepEqual(drawn(), []);
  pause(2_000);
  await asked[3]!.answer('old');
  assert.deepEqual(drawn(), ['old']);
  // Or before it's asked: no more than the one.
  lists('old', 'new');
  search.want('dentist');
  lists('new');
  pause();
  await asked[4]!.answer('old');
  assert.deepEqual(drawn(), ['old']);
  pause(60_000);
  assert.equal(asked.length, 5);
});

test('a thread coming and going all the time is asked about every two seconds at most', async (t) => {
  const { search, asked, lists, pause } = setup(t);
  search.want('dentist');
  pause();
  await asked[0]!.answer('t');
  for (let ms = 0; ms < 10_000; ms += 100) {
    lists(...(ms % 200 ? [] : ['t']));
    pause(100);
    if (asked.length > 1) await asked.at(-1)!.answer('t');
  }
  assert.ok(asked.length >= 4 && asked.length <= 6, `${asked.length} questions`);
});

test("its open page's row takes the place of the answer's, with no question", async (t) => {
  const { search, asked, drawn, found, pause } = setup(t);
  search.want('dentist');
  pause();
  await asked[0]!.answer({ threadId: 't', view: 'inbox' }, 'said');
  const row = { threadId: 't', view: 'den' };
  search.fresher(row);
  const now = found();
  assert.equal(now.rows![0], row);
  assert.deepEqual(drawn(), ['t', 'said']);
  search.fresher(row);
  search.fresher({ threadId: 'elsewhere' });
  assert.equal(found(), now);
  pause(60_000);
  assert.equal(asked.length, 1);
});

test('where the words are stays with the thread when its row is swapped, and goes with the words', async (t) => {
  const { search, asked, found, pause } = setup(t);
  const hit: Hit = { seq: 7, line: 'the dentist', who: 'you', at: '2026-12-01T00:00:00Z' };
  search.want('dentist');
  pause();
  await asked[0]!.answer({ threadId: 't', hit }, 'named');
  search.fresher({ threadId: 't', view: 'den' });
  assert.deepEqual([...found().hits], [['t', hit]]);
  search.want('dentists');
  assert.equal(found().hits.size, 0);
});

test('only a backend that knows how is asked where the words are', () => {
  assert.deepEqual(searchArgs('k', 'dentist', 185), { token: 'k', text: 'dentist', everywhere: true, why: true });
  for (const old of [184, undefined]) assert.deepEqual(searchArgs('k', 'dentist', old), { token: 'k', text: 'dentist', everywhere: true });
});

test('offline: it says so rather than searching for ever, and asks once the connection is back', async (t) => {
  const { search, asked, drawn, found, pause } = setup(t);
  search.connected(false);
  search.want('dentist');
  pause(1_999);
  assert.deepEqual([found().trouble, found().asking], [undefined, true], 'it may only be connecting');
  pause(1);
  assert.equal(found().trouble, 'offline');
  pause(60_000);
  assert.equal(asked.length, 0);
  search.connected(true);
  assert.deepEqual([found().trouble, found().asking], [undefined, true]);
  pause();
  // Lost again with the question out: its answer may never come.
  search.connected(false);
  pause(1_000);
  search.connected(true);
  pause(2_000);
  assert.equal(found().trouble, undefined, 'a blip is not offline');
  assert.equal(asked.length, 2);
  await asked[1]!.answer('said');
  assert.deepEqual([drawn(), found().trouble, found().asking], [['said'], undefined, false]);
  // An answer already here is still the answer.
  search.connected(false);
  assert.deepEqual([drawn(), found().trouble], [['said'], undefined]);
  search.connected(true);
  pause(60_000);
  assert.equal(asked.length, 2);
});

test('no answer in ten seconds, or an error: it says it could not, and a late answer still counts', async (t) => {
  const { search, asked, drawn, found, pause } = setup(t);
  search.want('dentist');
  pause();
  pause(9_999);
  assert.equal(found().trouble, undefined);
  pause(1);
  assert.equal(found().trouble, 'failed');
  await asked[0]!.answer('said');
  assert.deepEqual([drawn(), found().trouble], [['said'], undefined]);
  search.want('dentists');
  pause();
  await asked[1]!.fail();
  assert.equal(found().trouble, 'failed');
  pause(60_000);
  assert.equal(asked.length, 2);
  search.connected(false);
  search.connected(true);
  pause();
  await asked[2]!.answer('said');
  assert.deepEqual([drawn(), found().trouble], [['said'], undefined]);
});

test('a late answer that settles it cancels the retry, and a retry takes the error line away', async (t) => {
  const { search, asked, lists, found, pause } = setup(t);
  lists('a', 'b');
  search.want('dentist');
  pause();
  await asked[0]!.answer('a', 'b');
  lists('b');
  pause(2_000);
  pause(10_000);
  assert.equal(found().trouble, 'failed');
  lists();
  await asked[1]!.answer('said');
  pause(60_000);
  assert.deepEqual([asked.length, found().asking], [2, false]);
  lists('a', 'b');
  search.want('dentists');
  pause();
  await asked[2]!.answer('a', 'b');
  lists('b');
  pause(2_000);
  await asked[3]!.fail();
  assert.equal(found().trouble, 'failed');
  lists();
  pause(2_000);
  assert.deepEqual([asked.length, found().trouble], [5, undefined]);
});
