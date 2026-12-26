// phone:search (convex/phone.ts): what the phones and the website find past
// what they have loaded, by name and by a word said in a message.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, load, memoryBackend, THREAD_BASICS } from '../helpers/convex-memory.ts';
import { searchLine } from '../../src/search-line.ts';

const TOKEN = 'phone-token';
const { sha256 } = load('lib') as { sha256: (s: string) => Promise<string> };
const phone = load('phone');

type View = 'inbox' | 'hibernating' | 'den';
type Said = { text: string; role?: 'user' | 'assistant' | 'tool' | 'note'; origin?: string };

async function setup() {
  const b = memoryBackend();
  await b.ctx.db.insert('tokens', { hash: await sha256(TOKEN), name: 'browser', kind: 'phone', expiresAt: Date.now() + 1e9, createdAt: Date.now() });
  const thread = async (threadId: string, over: { title?: string; keywords?: string; preview?: string; view?: View } = {}, said: Said[] = []) => {
    await b.ctx.db.insert('threads', { ...THREAD_BASICS, threadId, runnerId: 'mac', title: threadId, view: 'den', status: 'idle', needsYou: false, unread: false, ...over });
    for (const [i, m] of said.entries()) await b.ctx.db.insert('messages', { threadId, seq: i + 1, role: 'assistant', at: '2026-12-01T00:00:00.000Z', ...m });
  };
  const search = async (text: string, everywhere = true) =>
    ((await call(b.ctx, phone.search, { token: TOKEN, text, ...(everywhere ? { everywhere } : {}) })) as { threadId: string; view: string }[]).map((t) => t.threadId);
  type Hit = { seq: number; line: string; who?: string; at: string };
  const why = async (text: string) => (await call(b.ctx, phone.search, { token: TOKEN, text, everywhere: true, why: true })) as { threadId: string; hit?: Hit }[];
  return { b, thread, search, why };
}
const filler = 'and then some more was said about something else entirely';

test('a word said only in an old message is found, however many threads match by name and say it too', async () => {
  const { thread, search } = await setup();
  for (let i = 0; i < 40; i++) await thread(`named${i}`, { title: `Dentist ${i}` }, [{ text: 'dentist dentist' }]);
  await thread('said', { title: 'Friday', view: 'inbox' }, [{ text: `ring the dentist, ${filler}` }, { text: filler }]);
  const found = await search('dentist');
  assert.equal(found[30], 'said', 'after the thirty by name, before any more of those');
  assert.deepEqual([found.length, new Set(found).size], [40, 40], 'and the places left over go to the rest by name');
});

test('messages take nothing from the thirty by name: ten more at most, or up to thirty in all', async () => {
  for (const [names, all] of [[40, 40], [28, 38], [12, 30]] as const) {
    const { thread, search } = await setup();
    for (let i = 0; i < names; i++) await thread(`named${i}`, { title: `Dentist ${i}` });
    const byName = await search('dentist');
    assert.equal(byName.length, Math.min(names, 30));
    for (let i = 0; i < 25; i++) await thread(`said${i}`, {}, [{ text: `the dentist, ${filler}` }]);
    const found = await search('dentist');
    assert.equal(found.length, all, `${names} by name`);
    assert.deepEqual(found.slice(0, byName.length), byName);
  }
});

test('few by name: the rest of the thirty are threads found by a message, each thread once', async () => {
  const { thread, search } = await setup();
  await thread('both', { title: 'Dentist' }, [{ text: 'the dentist rang' }, { text: 'the dentist rang again' }]);
  for (let i = 0; i < 40; i++) await thread(`said${i}`, {}, [{ text: `the dentist, ${filler}` }]);
  const found = await search('dentist');
  assert.deepEqual([found.length, new Set(found).size, found[0]], [30, 30, 'both']);
});

test("one long thread full of the word doesn't keep the others out, and what's read has an end", async () => {
  const { b, thread, search } = await setup();
  await thread('long', {}, Array.from({ length: 150 }, () => ({ text: 'dentist dentist dentist' })));
  for (let i = 0; i < 5; i++) await thread(`other${i}`, {}, [{ text: `the dentist, ${filler}` }]);
  assert.deepEqual((await search('dentist')).sort(), ['long', 'other0', 'other1', 'other2', 'other3', 'other4']);
  await thread('longer', {}, Array.from({ length: 900 }, () => ({ text: 'plumber plumber plumber' })));
  b.resetReads();
  assert.deepEqual(await search('plumber'), ['longer']);
  assert.ok(b.reads() < 210, `${b.reads()} rows`);
  // Long messages end it sooner.
  await thread('longest', {}, Array.from({ length: 150 }, () => ({ text: `roofer ${'x'.repeat(11_000)}` })));
  b.resetReads();
  assert.deepEqual(await search('roofer'), ['longest']);
  assert.ok(b.reads() < 60 && b.bytesRead() < 700_000, `${b.reads()} rows, ${b.bytesRead()} bytes`);
});

test('places no message takes go to the names past the thirty', async () => {
  const { thread, search } = await setup();
  for (let i = 0; i < 25; i++) await thread(`title${i}`, { title: `Dentist ${i}` });
  for (let i = 0; i < 25; i++) await thread(`preview${i}`, { preview: 'the dentist rang' }, i < 3 ? [{ text: 'dentist' }] : []);
  await thread('said', {}, [{ text: `the dentist, ${filler}` }]);
  const found = await search('dentist');
  assert.deepEqual([found.length, new Set(found).size, found[30]], [40, 40, 'said']);
});

test("accents count, as in Convex's search: one said without is found by the message", async () => {
  const { thread, search } = await setup();
  for (let i = 0; i < 40; i++) await thread(`named${i}`, { title: `Cafe ${i}` }, [{ text: 'cafe cafe' }]);
  await thread('accent', { title: 'Café' }, [{ text: `the cafe, ${filler}` }]);
  assert.equal((await search('cafe'))[30], 'accent');
});

test("a login's note finds no thread", async () => {
  const { thread, search } = await setup();
  await thread('noted', {}, [{ text: 'moved to the dentist login', role: 'note' }, { text: filler }]);
  assert.deepEqual(await search('dentist'), []);
});

test('an older app, which sends no `everywhere`: archived threads by name, and no message read', async () => {
  const { b, thread, search } = await setup();
  for (let i = 0; i < 40; i++) await thread(`named${i}`, { title: `Dentist ${i}` });
  await thread('live', { title: 'Dentist', view: 'inbox' });
  await thread('said', {}, [{ text: 'the dentist rang' }]);
  b.resetReads();
  const found = await search('dentist', false);
  assert.equal(found.length, 30);
  assert.ok(found.every((id) => id.startsWith('named')));
  assert.deepEqual(await search('rang', false), []);
});

test('`why`: which message, a line of it, who said it and when, for no more reads', async () => {
  const { b, thread, search, why } = await setup();
  await thread('you', {}, [{ text: filler }, { text: 'Ring the **dentist** about [Friday](https://example.com/x)', role: 'user' }]);
  await thread('agent', {}, [{ text: `The dentist, ${filler}` }]);
  await thread('tool', {}, [{ text: 'Search "dentist"', role: 'tool' }]);
  await thread('other', {}, [{ text: '[Sent by the agent in the thread "Teeth" (abc)]\n\nThe dentist rang', role: 'user' }]);
  await thread('scheduled', {}, [{ text: '[Scheduled: Teeth]\n\nCheck the dentist rang', role: 'user', origin: 'schedule' }]);
  await thread('named', { title: 'Dentist' }, [{ text: 'dentist at nine', role: 'user', origin: 'phone' }]);
  await thread('nameOnly', { title: 'Dentist bill' });
  b.resetReads();
  const plain = await search('dentist');
  const reads = b.reads();
  b.resetReads();
  const rows = await why('dentist');
  assert.equal(b.reads(), reads);
  assert.deepEqual(rows.map((r) => r.threadId), plain);
  const at = '2026-12-01T00:00:00.000Z';
  const hits = Object.fromEntries(rows.map((r) => [r.threadId, r.hit]));
  assert.deepEqual(hits, {
    you: { seq: 2, line: 'Ring the dentist about Friday', who: 'you', at },
    agent: { seq: 1, line: `The dentist, ${filler}`, who: 'agent', at },
    tool: { seq: 1, line: 'Search "dentist"', who: 'tool', at },
    other: { seq: 1, line: 'The dentist rang', who: 'agent', at },
    scheduled: { seq: 1, line: 'Check the dentist rang', at },
    named: { seq: 1, line: 'dentist at nine', who: 'you', at },
    nameOnly: undefined,
  });
  const before = (await call(b.ctx, phone.search, { token: TOKEN, text: 'dentist', everywhere: true })) as object[];
  assert.ok(before.every((r) => !('hit' in r)), 'an app that does not ask gets what it did');
});

test("a search's line: about two rows, the word near its start, cut between words and never in a character", () => {
  const long = 'lorem ipsum dolor sit amet '.repeat(20);
  const line = searchLine(`${long}the walnut boards ${long}`, 'walnut');
  assert.match(line, /^….{20,60}the walnut boards .*[a-z]…$/);
  assert.ok(line.length <= 202 && line.length > 170, `${line.length}`);
  assert.equal(searchLine('- one\n- two *walnut*\n```sh\nrun it\n```', 'walnut'), 'one two *walnut* run it');
  // The last word is a prefix, the others whole.
  assert.match(searchLine(`${long}dentistry ${long}dentist rang`, 'dentist ran'), /[^y] dentist rang$/);
  assert.match(searchLine(`the ${long}the walnut`, 'the walnut'), /the walnut$/, 'where the most of the words are');
  // Only in a link's address.
  assert.equal(searchLine('see [it](https://example.com/walnut)', 'walnut'), 'see [it](https://example.com/walnut)');
  // An address with brackets in it.
  assert.equal(searchLine('see [walnut](https://example.com/Walnut_(tree)#uses) and (oak)', 'walnut'), 'see walnut and (oak)');
  // No spaces to cut at.
  for (const c of ['😀', '👩‍👩‍👧', '👍🏽', '🇬🇧', '🏴\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}', 'e\u0301', '木']) {
    for (let pad = 0; pad < 12; pad++) {
      const cut = searchLine(`${'x'.repeat(pad)}${c.repeat(150)} walnut ${c.repeat(300)}`, 'walnut').replaceAll('…', '').replace(' walnut ', '').replace(/^x+/, '');
      assert.equal(cut.replaceAll(c, ''), '', `${c} after ${pad}`);
    }
  }
});

test("a search's line takes no longer for a message of nothing but blank lines or brackets", () => {
  for (const c of ['\n', '\r', '\u2028', ' ', ' \n', '[', '[a](', '[a](b(', '[a](b(c)', '[a](b)(', '![', '```\n', '#', '- ', '**', '🇬🇧', 'a ']) {
    const message = `${c.repeat(Math.ceil(12_000 / c.length))} walnut`;
    const from = performance.now();
    assert.match(searchLine(message, 'walnut'), /walnut/);
    const ms = performance.now() - from;
    // It took 360 ms for blank lines.
    assert.ok(ms < 60, `${JSON.stringify(c)}: ${Math.round(ms)} ms`);
  }
});
