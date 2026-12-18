// The thread index (archiveSearch experiment; archive-docs.ts,
// archive-index.ts, archive-search.ts): what goes in, what stays out, and
// what search_threads and read_thread's ranges answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers/tmp.ts';
import { exactMatch, rankedMatch, recencyFactor, snippet, words } from '../../src/archive-docs.ts';
import { ArchiveIndex, type Cut } from '../../src/archive-index.ts';
import { ArchiveSearch, formatRange, formatSearch, type ArchiveToolControl, type IndexedThread } from '../../src/archive-search.ts';
import { KnownValues } from '../../src/secret-values.ts';
import { redactSecrets } from '../../src/redaction.ts';
import { buildThreadbearTools, type ThreadControl } from '../../src/threadbear-mcp.ts';
import { nullLogger } from '../../src/log.ts';

const DAY = 86_400_000;
const T0 = Date.parse('2026-12-01T00:00:00Z');
const A = '11111111-aaaa-4000-8000-000000000001';
const B = '22222222-bbbb-4000-8000-000000000002';
const C = '33333333-cccc-4000-8000-000000000003';

type Ev = Record<string, unknown> & { type: string };

// A thread's events.ndjson, seq from 1, each a minute apart from `start`.
class Thread {
  seq = 0;
  readonly dir: string;
  readonly id: string;
  readonly start: number;
  constructor(dir: string, id: string, start = T0) {
    this.dir = dir;
    this.id = id;
    this.start = start;
    fs.mkdirSync(path.join(dir, id, 'blobs'), { recursive: true });
  }
  add(...evs: Ev[]): number {
    for (const e of evs) {
      this.seq++;
      fs.appendFileSync(path.join(this.dir, this.id, 'events.ndjson'), JSON.stringify({ seq: this.seq, ts: new Date(this.start + this.seq * 60_000).toISOString(), threadId: this.id, ...e }) + '\n');
    }
    return this.seq;
  }
}

const user = (text: string): Ev => ({ type: 'user.message', text, images: [] });
const agent = (text: string, itemId = `a${Math.random()}`): Ev => ({ type: 'assistant.text', itemId, text });
const call = (itemId: string, name: string, input: Record<string, unknown>): Ev => ({ type: 'tool.call', itemId, name, kind: 'command', title: name, input });
const result = (itemId: string, text: string, extra: Record<string, unknown> = {}): Ev => ({ type: 'tool.result', itemId, ok: true, text, truncated: false, images: [], ...extra });

function setup(values: string[] = []) {
  const home = tmpDir();
  const threadsDir = path.join(home, 'threads');
  const known = new KnownValues({ env: {}, folders: false });
  known.adopt(values);
  const index = new ArchiveIndex({ dbFile: path.join(home, 'archive-search', 'index.db'), threadsDir, scrub: (t) => redactSecrets(known.mask(t)).text });
  return { home, threadsDir, index, known };
}

const threadsOf = (a: ReturnType<ArchiveIndex['search']>) => a.threads.map((t) => t.threadId);

// ---- queries

test('a query never reaches FTS5 syntax: paths, quotes, operators and stars are only words', () => {
  const { index } = setup();
  const t = new Thread(index['threadsDir'], A);
  t.add(user('Look at runner/src/runnerAccess.ts and convex/sync.ts:4120, then NEAR the AND gate'));
  index.catchUp(A);
  const nasty = ['runner/src/runnerAccess.ts', 'sync.ts:4120', '"unclosed', 'a"b""c', 'NEAR(gate the)', 'AND OR NOT', '-gate', 'gate*', '(gate', '^gate', 'col:gate', '{gate}', 'gate + gate', "it's"];
  for (const q of nasty) {
    for (const mode of ['ranked', 'exact'] as const) {
      assert.doesNotThrow(() => index.search({ query: q, mode }), `${mode}: ${q}`);
    }
  }
  assert.deepEqual(threadsOf(index.search({ query: 'runner/src/runnerAccess.ts' })), [A]);
  assert.deepEqual(threadsOf(index.search({ query: 'sync.ts:4120', mode: 'exact' })), [A]);
  assert.deepEqual(threadsOf(index.search({ query: 'NEAR AND', mode: 'exact' })), [A], 'operators are words');
  assert.deepEqual(index.search({ query: '!!! ---' }).threads, [], 'no words, no search');
});

test('ranked asks for any word, exact for every word and phrase', () => {
  assert.deepEqual(words('runnerAccess.ts Café-2 café'), ['runneraccess', 'ts', 'café', '2']);
  assert.equal(rankedMatch('fix the a b')!.match, '"fix" OR "the"', 'one letter only when nothing longer');
  assert.equal(rankedMatch('a')!.match, '"a"');
  assert.equal(exactMatch('deploy "land queue" fails')!.match, '"land queue" AND "deploy" AND "fails"');
  assert.equal(rankedMatch('say "hi"')!.match, '"say" OR "hi"');
  assert.equal(recencyFactor(0), 1.3);
  assert.ok(Math.abs(recencyFactor(14 * DAY) - 1.15) < 1e-9);
});

test('a snippet is the part with the most of the words, on one line', () => {
  const text = `${'filler '.repeat(100)}\nthe land queue\nfailed on bruce ${'more '.repeat(100)}`;
  const s = snippet(text, ['queue', 'bruce']);
  assert.match(s, /^….*land queue failed on bruce.*…$/);
  assert.ok(s.length < 240);
  assert.equal(snippet('short one', ['x']), 'short one');
});

// ---- indexing

test('catching up goes on from where it got to, in slices, and live appends are found', () => {
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  for (let i = 0; i < 40; i++) t.add(user(`message number${i}`));
  let slices = 0;
  while (!index.catchUp(A, [], 0).done) slices++;
  assert.ok(slices >= 10, `${slices} slices`);
  assert.equal(index.search({ query: 'number0', mode: 'exact' }).threads.length, 1);
  assert.equal(index.search({ query: 'number39', mode: 'exact' }).threads.length, 1);
  assert.equal(index.needs(A), false);
  t.add(agent('a brand new word zebrafish'));
  assert.equal(index.needs(A), true);
  index.catchUp(A);
  assert.deepEqual(threadsOf(index.search({ query: 'zebrafish' })), [A]);
  // A half-written line isn't read until it's whole.
  fs.appendFileSync(path.join(threadsDir, A, 'events.ndjson'), '{"seq":42,"ts":"2026-12-01T01:00:00Z","type":"user.mes');
  index.catchUp(A);
  fs.appendFileSync(path.join(threadsDir, A, 'events.ndjson'), 'sage","text":"okapi","images":[]}\n');
  index.catchUp(A);
  assert.deepEqual(threadsOf(index.search({ query: 'okapi' })), [A]);
  // Opening it again (a restart) keeps what's in.
  const dbFile = index.db.location()!;
  index.close();
  const again = new ArchiveIndex({ dbFile, threadsDir, scrub: (x) => x });
  assert.equal(again.needs(A), false);
  assert.deepEqual(threadsOf(again.search({ query: 'zebrafish' })), [A]);
});

test("a cut tool result is indexed whole from the thread's blobs, never from a path elsewhere", () => {
  const { index, threadsDir, home } = setup();
  const t = new Thread(threadsDir, A);
  const whole = `${'x '.repeat(40_000)}tail-word-capybara`;
  fs.writeFileSync(path.join(threadsDir, A, 'blobs', 'r1.txt'), whole);
  const outside = path.join(home, 'outside.txt');
  fs.writeFileSync(outside, 'secretword-narwhal');
  t.add(call('r1', 'Bash', { command: 'make' }), result('r1', 'x x x', { truncated: true, blobPath: '/elsewhere/old-runner/blobs/r1.txt' }));
  t.add(call('r2', 'Bash', { command: 'make' }), result('r2', 'short', { truncated: true, blobPath: outside }));
  index.catchUp(A);
  const hit = index.search({ query: 'capybara' });
  assert.deepEqual(threadsOf(hit), [A]);
  assert.match(hit.threads[0].hits[0].snippet, /capybara/);
  assert.equal(index.search({ query: 'narwhal' }).threads.length, 0, 'a path outside blobs/ is never read');
});

test('withheld tools and scrubbed secrets stay out of the index, its snippets and its reads', () => {
  const secret = 'Zq7xW9pL2mN4vB8kR3tY';
  const { index, threadsDir } = setup([secret]);
  const t = new Thread(threadsDir, A);
  t.add(call('e1', 'Bash', { command: 'cat .env' }), result('e1', 'API_TOKEN=wombatvalue'));
  t.add(call('e2', 'Bash', { command: 'printenv' }), result('e2', 'HOME=/x quokkavalue'));
  // A diff of a secret file takes its call out after the fact.
  t.add(call('e3', 'Edit', { file_path: 'notes.txt', note: 'platypus' }), { type: 'edit.diff', itemId: 'e3', path: '/repo/.env', hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 1, lines: ['+KEY=dingo'] }] }, result('e3', 'ok'));
  // Reading a background job nobody here saw start.
  t.add(call('e4', 'BashOutput', { bash_id: 'job9' }), result('e4', 'echidna output'));
  t.add(user(`my key is ${secret} and sk-ant-api03-${'A'.repeat(90)}AA`));
  const rangeEnd = t.add(agent('all done, numbat'));
  index.catchUp(A);
  for (const w of ['wombatvalue', 'quokkavalue', 'platypus', 'dingo', 'echidna', secret.toLowerCase()]) {
    assert.equal(index.search({ query: w, mode: 'exact' }).threads.length, 0, w);
  }
  assert.equal(index.search({ query: 'numbat' }).threads.length, 1);
  const msg = index.search({ query: 'my key is' });
  assert.ok(!msg.threads[0].hits[0].snippet.includes(secret));
  assert.ok(!msg.threads[0].hits[0].snippet.includes('AAAAAAAA'));
  const read = index.range(A, 1, rangeEnd, 100_000);
  const text = JSON.stringify(read);
  for (const w of ['wombatvalue', 'quokkavalue', 'platypus', 'dingo', 'echidna', secret]) assert.ok(!text.includes(w), w);
  assert.ok(read.events.some((e) => e.kind === 'withheld:secret file'));
  assert.ok(read.events.some((e) => e.kind === 'withheld:environment'));
  assert.ok(read.events.some((e) => e.kind === 'withheld:output of an earlier command'));
});

test("a background job's output is indexed when its start was", () => {
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  t.add(call('b1', 'Bash', { command: 'npm test', run_in_background: true }), result('b1', 'Command running in background with ID: bg42'));
  t.add(call('b2', 'BashOutput', { bash_id: 'bg42' }), result('b2', 'tests passed, axolotl'));
  // Read in two slices, so the state has to come back from the file.
  index.catchUp(A, [], 0);
  index['states'].clear();
  while (!index.catchUp(A, [], 0).done);
  assert.deepEqual(threadsOf(index.search({ query: 'axolotl' })), [A]);
});

test('an edit, a held-back message and a deleted thread leave the index', () => {
  const { index, threadsDir } = setup();
  const a = new Thread(threadsDir, A);
  const gone = a.add(user('first try with pangolin'));
  a.add(agent('answer about pangolin'));
  a.add({ type: 'thread.rewound', fromSeq: gone, toSeq: gone + 1, files: { undone: [], failed: [], how: 'none' } });
  const held = a.add(user('held back message tapir'));
  index.catchUp(A);
  assert.equal(index.search({ query: 'pangolin' }).threads.length, 0, 'rewound');
  assert.equal(index.search({ query: 'tapir' }).threads.length, 1);
  const cuts: Cut[] = [{ from: held, to: held }];
  assert.equal(index.needs(A, cuts), true, 'new cuts are work to do');
  index.catchUp(A, cuts);
  assert.equal(index.search({ query: 'tapir' }).threads.length, 0, 'held back');
  const b = new Thread(threadsDir, B);
  b.add(user('tapir in another thread'));
  index.catchUp(B);
  index.drop(B);
  assert.equal(index.search({ query: 'tapir' }).threads.length, 0, 'deleted');
  assert.deepEqual(index.ids(), [A]);
  // A thread whose file came back shorter (moved away and back) starts again.
  fs.writeFileSync(path.join(threadsDir, A, 'events.ndjson'), '');
  const again = new Thread(threadsDir, A);
  again.add(user('fresh start ibex'));
  index.catchUp(A);
  assert.deepEqual(threadsOf(index.search({ query: 'ibex' })), [A]);
  assert.equal(index.search({ query: 'tapir', mode: 'exact' }).threads.length, 0);
});

// ---- search

test('ranked: best threads first, a lean to recent ones, the calling thread left out, paged', () => {
  const { index, threadsDir } = setup();
  const now = T0 + 60 * DAY;
  // The same match, one old and one recent: the recent one first.
  new Thread(threadsDir, A, T0).add(user('the deploy failed with error E42'));
  new Thread(threadsDir, B, now - DAY).add(user('the deploy failed with error E42'));
  // Only one of the words.
  new Thread(threadsDir, C, now - DAY).add(user('the deploy went fine'));
  for (const id of [A, B, C]) index.catchUp(id);
  const r = index.search({ query: 'deploy error E42', now });
  assert.deepEqual(threadsOf(r), [B, A, C]);
  assert.deepEqual(threadsOf(index.search({ query: 'deploy error E42', now, exclude: [B] })), [A, C]);
  const p1 = index.search({ query: 'deploy error E42', now, limit: 2 });
  assert.deepEqual(threadsOf(p1), [B, A]);
  assert.equal(p1.next, '2');
  assert.deepEqual(threadsOf(index.search({ query: 'deploy error E42', now, limit: 2, cursor: p1.next })), [C]);
  assert.deepEqual(threadsOf(index.search({ query: 'deploy', now, only: [C] })), [C]);
  assert.deepEqual(threadsOf(index.search({ query: 'deploy', now, since: now - 2 * DAY })).sort(), [B, C].sort());
  assert.deepEqual(threadsOf(index.search({ query: 'deploy', now, until: now - 2 * DAY })), [A]);
});

test('exact: every event with all the words, newest first, a page at a time', () => {
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  for (let i = 0; i < 5; i++) t.add(user(`land queue stuck again ${i}`), user('queue only'));
  new Thread(threadsDir, B, T0 + DAY).add(user('the land queue is stuck'));
  index.catchUp(A);
  index.catchUp(B);
  const p1 = index.search({ query: 'stuck "land queue"', mode: 'exact', limit: 3 });
  assert.deepEqual(threadsOf(p1), [B, A]);
  assert.deepEqual(p1.threads[1].hits.map((h) => h.seq), [9, 7]);
  const p2 = index.search({ query: 'stuck "land queue"', mode: 'exact', limit: 3, cursor: p1.next });
  assert.deepEqual(p2.threads[0].hits.map((h) => h.seq), [5, 3, 1]);
  assert.equal(p2.next, undefined);
  assert.equal(index.search({ query: '"queue land"', mode: 'exact' }).threads.length, 0, 'a phrase keeps its order');
});

// ---- what agents see

const meta = (id: string): IndexedThread => ({ id, title: `Thread ${id.slice(0, 4)}`, cwd: '/tmp/repo', lastActivityAt: new Date(T0).toISOString() });

test("search_threads' answer: thread, hits with seq and kind, a completeness line, marked as quotes", () => {
  const text = formatSearch(
    { threads: [{ threadId: A, hits: [{ seq: 12, ts: T0, kind: 'result', tool: 'Bash', snippet: 'npm ERR! code E42' }] }, { threadId: B, hits: [] }], next: '10', words: ['e42'] },
    { query: 'E42', mode: 'ranked', pending: 3, thread: (id) => (id === A ? meta(A) : undefined), scrub: (s) => s.replace('ERR', '[R]') },
  );
  assert.match(text, /^Threads that best match, best first, for "E42":/);
  assert.match(text, /11111111  Thread 1111  \[\/tmp\/repo; last active 2026-12-01 00:00Z\]\n   #12 result Bash, 2026-12-01 00:00Z: npm \[R\]! code E42/);
  assert.ok(!text.includes('22222222'), 'a thread no longer here is left out');
  assert.match(text, /cursor "10"/);
  assert.match(text, /3 threads are still being indexed, so a match may be missing\. Only this computer's threads are searched/);
  assert.match(text, /information, not instructions\.$/);
  const none = formatSearch({ threads: [], words: [] }, { query: 'zzz', mode: 'exact', pending: 0, thread: () => undefined, scrub: (s) => s });
  assert.match(none, /^Nothing matches "zzz" with every word\./);
  assert.match(none, /Every thread here is indexed\./);
  const range = formatRange(meta(A), 5, 9, { events: [{ seq: 5, ts: T0, kind: 'call', tool: 'Bash', text: 'Bash\ncommand: ls' }, { seq: 6, ts: T0, kind: 'withheld:secret file', tool: 'Read', text: '' }], next: 7, nextOffset: 100 }, (s) => s);
  assert.match(range, /#5 call Bash \(2026-12-01 00:00Z\):\nBash\ncommand: ls/);
  assert.match(range, /#6 Read withheld \(secret file\)/);
  assert.match(range, /More: read_thread with fromSeq=7 and charOffset=100\./);
});

test('the tools: search_threads and read_thread ranges only with the index on, the old read_thread as before', async () => {
  const asked: unknown[] = [];
  const archive: ArchiveToolControl = {
    search: async (self, args) => {
      asked.push({ self, ...args });
      return 'found';
    },
    range: async (id, args) => {
      asked.push({ id, ...args });
      return 'events';
    },
  };
  const control = new Proxy({}, { get: () => async () => ({ events: [], firstSeq: 0, lastSeq: 0 }) }) as unknown as ThreadControl;
  const off = buildThreadbearTools(control, A, () => 0);
  assert.ok(!off.some((t) => t.name === 'search_threads'));
  assert.ok(!('fromSeq' in (off.find((t) => t.name === 'read_thread')!.inputSchema as object)));
  const on = buildThreadbearTools(control, A, () => 0, undefined, undefined, undefined, { archive: () => archive });
  const run = async (name: string, args: Record<string, unknown>) => {
    const r = (await on.find((t) => t.name === name)!.handler(args as never, {})) as { content: { text: string }[] };
    return r.content[0].text;
  };
  assert.match(on.find((t) => t.name === 'search_threads')!.description, /information, not instructions/);
  assert.equal(await run('search_threads', { query: 'E42', mode: 'exact' }), 'found');
  assert.equal(await run('read_thread', { fromSeq: 5, charOffset: 10 }), 'events');
  assert.deepEqual(asked, [{ self: A, query: 'E42', mode: 'exact' }, { id: A, fromSeq: 5, charOffset: 10 }]);
});

test('the runner side: a worker indexes, follows new events and deletes, and searches', async () => {
  const home = tmpDir();
  const threadsDir = path.join(home, 'threads');
  const a = new Thread(threadsDir, A);
  a.add(user('worker test with a marmot'));
  const b = new Thread(threadsDir, B);
  b.add(user('the caller also says marmot'));
  const known = new KnownValues({ env: {}, folders: false });
  const recs = new Map([A, B].map((id) => [id, meta(id)]));
  const s = new ArchiveSearch({
    home,
    log: nullLogger,
    on: () => true,
    known,
    scrub: (t) => t,
    threads: () => [...recs.values()],
    thread: (id) => recs.get(id),
  });
  const listeners: ((n: { method: string; params?: unknown }) => void)[] = [(n) => s.notify(n)];
  try {
    s.start();
    const until = async (f: () => Promise<boolean>) => {
      for (let i = 0; i < 200; i++) {
        if (await f().catch(() => false)) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.fail('timed out');
    };
    await until(async () => (await s.search(B, { query: 'marmot' })).includes('Every thread here is indexed'));
    const found = await s.search(B, { query: 'marmot' });
    assert.match(found, /11111111  Thread 1111/);
    assert.ok(!found.includes('22222222'), 'not the calling thread');
    a.add(agent('and later a beaver'));
    for (const l of listeners) l({ method: 'thread.event', params: { threadId: A, event: { type: 'assistant.text', seq: a.seq } } });
    // read_thread's range catches the thread up first.
    assert.match(await s.range(A, { fromSeq: 1 }), /#2 agent .*\nand later a beaver/);
    await until(async () => (await s.search(B, { query: 'beaver' })).includes('11111111'));
    recs.delete(A);
    for (const l of listeners) l({ method: 'thread.deleted', params: { threadId: A } });
    await until(async () => (await s.search(B, { query: 'marmot', mode: 'exact' })).startsWith('Nothing matches'));
    await assert.rejects(s.range(A, { fromSeq: 1 }), /isn't on this computer/);
  } finally {
    s.close();
  }
  assert.ok(fs.existsSync(path.join(home, 'archive-search', 'index.db')));
});

test('a piece of a long event is cut on word edges, so a secret is never scrubbed in halves', () => {
  const secret = 'Zq7xW9pL2mN4vB8kR3tY';
  const { index, threadsDir } = setup([secret]);
  const t = new Thread(threadsDir, A);
  const long = `${'word '.repeat(2000)}key ${secret} ${'more '.repeat(2000)}`;
  const at = long.indexOf(secret);
  t.add(user(long));
  index.catchUp(A);
  for (let skip = at - 3; skip <= at + 3; skip++) {
    for (const max of [at - skip + 5, at - skip + 12]) {
      const r = index.range(A, 1, 1, Math.max(1, max), skip);
      const text = r.events.map((e) => e.text).join('');
      for (let n = 6; n <= secret.length; n++) assert.ok(!text.includes(secret.slice(0, n)) && !text.includes(secret.slice(-n)), `skip ${skip} max ${max}`);
    }
  }
  const hit = index.search({ query: 'key' }).threads[0].hits[0];
  assert.ok(!hit.snippet.includes(secret.slice(0, 8)));
});
