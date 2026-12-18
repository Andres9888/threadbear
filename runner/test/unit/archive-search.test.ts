// The thread index (archiveSearch experiment; archive-docs.ts,
// archive-index.ts, archive-search.ts): what goes in, what stays out, and
// what search_threads and read_thread's ranges answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers/tmp.ts';
import { exactMatch, rankedMatch, recencyFactor, snippet, words } from '../../src/archive-docs.ts';
import { ArchiveIndex, cleanCut, type Cut } from '../../src/archive-index.ts';
import { ArchiveSearch, formatRange, formatSearch, privateThread, type ArchiveToolControl, type IndexedThread } from '../../src/archive-search.ts';
import { KnownValues } from '../../src/secret-values.ts';
import { redactSecrets } from '../../src/redaction.ts';
import { buildThreadbearTools, type ThreadControl } from '../../src/threadbear-mcp.ts';
import { nullLogger } from '../../src/log.ts';

const DAY = 86_400_000;
const T0 = Date.parse('2026-12-01T00:00:00Z');
const A = '11111111-aaaa-4000-8000-000000000001';
const B = '22222222-bbbb-4000-8000-000000000002';
const C = '33333333-cccc-4000-8000-000000000003';
const SECRET = 'Zq7xW9pL2mN4vB8kR3tY';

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
  get file(): string {
    return path.join(this.dir, this.id, 'events.ndjson');
  }
  add(...evs: Ev[]): number {
    for (const e of evs) {
      this.seq++;
      fs.appendFileSync(this.file, JSON.stringify({ seq: this.seq, ts: new Date(this.start + this.seq * 60_000).toISOString(), threadId: this.id, ...e }) + '\n');
    }
    return this.seq;
  }
}

const user = (text: string): Ev => ({ type: 'user.message', text, images: [] });
const agent = (text: string, itemId = `a${Math.random()}`): Ev => ({ type: 'assistant.text', itemId, text });
const call = (itemId: string, name: string, input: Record<string, unknown>): Ev => ({ type: 'tool.call', itemId, name, kind: 'command', title: name, input });
const result = (itemId: string, text: string, extra: Record<string, unknown> = {}): Ev => ({ type: 'tool.result', itemId, ok: true, text, truncated: false, images: [], ...extra });
const diff = (itemId: string, file: string, line: string): Ev => ({ type: 'edit.diff', itemId, path: file, hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 1, lines: [`+${line}`] }] });

function setup(values: string[] = []) {
  const home = tmpDir();
  const threadsDir = path.join(home, 'threads');
  const known = new KnownValues({ env: {}, folders: false });
  known.adopt(values);
  const index = new ArchiveIndex({
    dbFile: path.join(home, 'archive-search', 'index.db'),
    threadsDir,
    scrub: (t) => redactSecrets(known.mask(t)).text,
    mask: (t, b, a) => known.maskBetween(t, b, a),
  });
  return { home, threadsDir, index, known };
}

const threadsOf = (a: ReturnType<ArchiveIndex['search']>) => a.threads.map((t) => t.threadId);
const readAll = (index: ArchiveIndex, id: string, max = 1_000_000) => index.range(id, 1, 100_000, max).events.map((e) => e.text).join('\n');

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

test('ranked asks for any word, exact for every word and phrase, a phrase keeping repeats', () => {
  assert.deepEqual(words('runnerAccess.ts Café-2 café'), ['runneraccess', 'ts', 'café', '2']);
  assert.equal(rankedMatch('fix the a b')!.match, '"fix" OR "the"', 'one letter only when nothing longer');
  assert.equal(rankedMatch('a')!.match, '"a"');
  assert.equal(exactMatch('deploy "land queue" fails')!.match, '"land queue" AND "deploy" AND "fails"');
  assert.equal(rankedMatch('say "hi"')!.match, '"say" OR "hi"');
  assert.equal(exactMatch('"to be or not to be"')!.match, '"to be or not to be"');
  assert.equal(exactMatch('"runner/src/runner/moves.ts"')!.match, '"runner src runner moves ts"');
  assert.throws(() => exactMatch(Array.from({ length: 33 }, (_, i) => `w${i}`).join(' ')), /at most 32/, 'exact never drops a word quietly');
  assert.equal(recencyFactor(0), 1.3);
  assert.ok(Math.abs(recencyFactor(14 * DAY) - 1.15) < 1e-9);
});

test('a phrase with a repeated word finds the path that has it, not one without', () => {
  const { index, threadsDir } = setup();
  new Thread(threadsDir, A).add(user('edited runner/src/runner/moves.ts today'));
  new Thread(threadsDir, B).add(user('edited runner/src/moves.ts today'));
  index.catchUp(A);
  index.catchUp(B);
  assert.deepEqual(threadsOf(index.search({ query: '"runner/src/runner/moves.ts"', mode: 'exact' })), [A]);
});

test('a snippet is the part with the most of the words, on one line, accents or not, past a common word', () => {
  const text = `${'filler '.repeat(100)}\nthe land queue\nfailed on bruce ${'more '.repeat(100)}`;
  const s = snippet(text, ['queue', 'bruce']);
  assert.match(s, /^….*land queue failed on bruce.*…$/);
  assert.ok(s.length < 240);
  assert.equal(snippet('short one', ['x']), 'short one');
  assert.match(snippet(`${'x '.repeat(300)}the Café opened ${'y '.repeat(300)}`, ['cafe']), /Café opened/);
  assert.match(snippet(`${'the '.repeat(20_000)}zebrafish here ${'the '.repeat(100)}`, ['the', 'zebrafish']), /zebrafish/);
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
  // A half-written line isn't read until it's whole, and doesn't keep the thread from being done.
  fs.appendFileSync(t.file, '{"seq":42,"ts":"2026-12-01T01:00:00Z","type":"user.mes');
  assert.equal(index.catchUp(A).done, true, 'a partial last line never stalls the catch-up');
  assert.equal(index.needs(A), false, 'nor is it work to do again until the file changes');
  fs.appendFileSync(t.file, 'sage","text":"okapi","images":[]}\n');
  assert.equal(index.needs(A), true);
  index.catchUp(A);
  assert.deepEqual(threadsOf(index.search({ query: 'okapi' })), [A]);
  // Opening it again (a restart) keeps what's in.
  const dbFile = index.db.location()!;
  index.close();
  const again = new ArchiveIndex({ dbFile, threadsDir, scrub: (x) => x });
  assert.equal(again.needs(A), false);
  assert.deepEqual(threadsOf(again.search({ query: 'zebrafish' })), [A]);
});

test('an events file rewritten under the index, the same size or bigger, is indexed again from the start', () => {
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  t.add(user('first version walrus'), user('second line'));
  index.catchUp(A);
  const before = fs.readFileSync(t.file, 'utf8');
  // Same size, other words.
  fs.writeFileSync(t.file, before.replace('walrus', 'badger'));
  assert.equal(fs.statSync(t.file).size, before.length);
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(t.file, later, later);
  assert.equal(index.needs(A), true);
  index.catchUp(A);
  assert.equal(index.search({ query: 'walrus', mode: 'exact' }).threads.length, 0);
  assert.deepEqual(threadsOf(index.search({ query: 'badger', mode: 'exact' })), [A]);
  // Bigger, with the old offset now inside a line.
  fs.writeFileSync(t.file, `${JSON.stringify({ seq: 1, ts: new Date(T0).toISOString(), threadId: A, type: 'user.message', text: `a much longer first line about a heron ${'x'.repeat(50)}`, images: [] })}\n` + before.split('\n')[1] + '\n');
  index.catchUp(A);
  assert.equal(index.search({ query: 'badger', mode: 'exact' }).threads.length, 0);
  assert.deepEqual(threadsOf(index.search({ query: 'heron', mode: 'exact' })), [A]);
  assert.match(readAll(index, A), /heron/);
});

test("a cut tool result is indexed whole from the thread's blobs, past 8 MB, in pieces, never from a path elsewhere", () => {
  const { index, threadsDir, home } = setup([SECRET]);
  const t = new Thread(threadsDir, A);
  // 12 MB, the only interesting words at the very end, and a known secret every 300 KB.
  const line = `${'x'.repeat(99)}\n`;
  let whole = '';
  for (let i = 0; whole.length < 12 * 1024 * 1024; i++) whole += i % 3000 === 0 ? `key ${SECRET} here\n` : line;
  whole += 'tail-word-capybara\n';
  fs.writeFileSync(path.join(threadsDir, A, 'blobs', 'r1.txt'), whole);
  const outside = path.join(home, 'outside.txt');
  fs.writeFileSync(outside, 'secretword-narwhal');
  t.add(call('r1', 'Bash', { command: 'make' }), result('r1', 'x x x', { truncated: true, blobPath: '/elsewhere/old-runner/blobs/r1.txt' }));
  t.add(call('r2', 'Bash', { command: 'make' }), result('r2', 'short', { truncated: true, blobPath: outside }));
  index.catchUp(A, [], 60_000);
  const hit = index.search({ query: 'capybara' });
  assert.deepEqual(threadsOf(hit), [A]);
  assert.match(hit.threads[0].hits[0].snippet, /capybara/);
  assert.equal(index.search({ query: 'narwhal' }).threads.length, 0, 'a path outside blobs/ is never read');
  assert.equal(index.search({ query: SECRET, mode: 'exact' }).threads.length, 0);
  const pieces = (index.db.prepare('SELECT count(*) AS c FROM rows WHERE z IS NOT NULL').get() as { c: number }).c;
  assert.ok(pieces >= 10, `${pieces} pieces`);
  // Read through the whole of it: every character, never the secret.
  let text = '';
  let from: { seq: number; off: number } | undefined = { seq: 2, off: 0 };
  while (from) {
    const r = index.range(A, from.seq, 2, 1_000_000, from.off);
    text += r.events.map((e) => e.text).join('');
    from = r.next === 2 ? { seq: 2, off: r.nextOffset! } : undefined;
  }
  assert.ok(!text.includes(SECRET));
  assert.equal(text.length, whole.replaceAll(SECRET, '[REDACTED]').length);
  assert.ok(text.endsWith('tail-word-capybara\n'));
});

test('a cut between pieces is never inside a key block or a secret', () => {
  const scrub = (t: string) => redactSecrets(t).text;
  const pem = `-----BEGIN RSA PRIVATE KEY-----\n${'MIIEowIBAAKCAQEA1234567890abcdefABCDEF\n'.repeat(30)}-----END RSA PRIVATE KEY-----\n`;
  const text = `${'line of words\n'.repeat(2000)}${pem}${'more words\n'.repeat(2000)}`;
  const inside = text.indexOf(pem) + 200;
  const c = cleanCut(text, inside, scrub);
  assert.ok(c > 0 && (c <= text.indexOf(pem) || c >= text.indexOf(pem) + pem.length), `cut at ${c}`);
  assert.equal(scrub(text.slice(0, c)) + scrub(text.slice(c)), scrub(text));
});

test('withheld tools and scrubbed secrets stay out of the index, its snippets and its reads', () => {
  const { index, threadsDir } = setup([SECRET]);
  const t = new Thread(threadsDir, A);
  t.add(call('e1', 'Bash', { command: 'cat .env' }), result('e1', 'API_TOKEN=wombatvalue'));
  t.add(call('e2', 'Bash', { command: 'printenv' }), result('e2', 'HOME=/x quokkavalue'));
  // A diff of a secret file takes its call out.
  t.add(call('e3', 'Edit', { file_path: 'notes.txt', note: 'platypus' }), diff('e3', '/repo/.env', 'KEY=dingo'), result('e3', 'ok'));
  // Reading a background job nobody here saw start.
  t.add(call('e4', 'BashOutput', { bash_id: 'job9' }), result('e4', 'echidna output'));
  t.add(user(`my key is ${SECRET} and sk-ant-api03-${'A'.repeat(90)}AA`));
  t.add(agent('all done, numbat'));
  index.catchUp(A);
  for (const w of ['wombatvalue', 'quokkavalue', 'platypus', 'dingo', 'echidna', SECRET.toLowerCase()]) {
    assert.equal(index.search({ query: w, mode: 'exact' }).threads.length, 0, w);
  }
  assert.equal(index.search({ query: 'numbat' }).threads.length, 1);
  const msg = index.search({ query: 'my key is' });
  assert.ok(!msg.threads[0].hits[0].snippet.includes(SECRET));
  assert.ok(!msg.threads[0].hits[0].snippet.includes('AAAAAAAA'));
  const read = index.range(A, 1, 1000, 100_000);
  const text = JSON.stringify(read);
  for (const w of ['wombatvalue', 'quokkavalue', 'platypus', 'dingo', 'echidna', SECRET]) assert.ok(!text.includes(w), w);
  assert.ok(read.events.some((e) => e.kind === 'withheld:secret file'));
  assert.ok(read.events.some((e) => e.kind === 'withheld:environment'));
  assert.ok(read.events.some((e) => e.kind === 'withheld:output of an earlier command'));
});

test("a tool's input is scrubbed field by field: a value under a secret's name goes whatever it looks like", () => {
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  t.add(
    call('i1', 'mcp__db__connect', { host: 'db.local', password: 'S3cr3t!99', passphrase: 'my secret passphrase', client_secret: { value: 'supersecret999' }, api_token: 847291038472, auth: { refreshToken: 'correctHorseBatteryStaple' }, note: 'heron' }),
    result('i1', 'connected'),
  );
  index.catchUp(A);
  assert.deepEqual(threadsOf(index.search({ query: 'heron' })), [A]);
  const text = readAll(index, A);
  assert.match(text, /host: db\.local/);
  for (const v of ['S3cr3t', 'passphrase: my', 'supersecret999', '847291038472', 'correctHorseBatteryStaple']) {
    assert.ok(!text.includes(v), v);
    assert.equal(index.search({ query: `"${v}"`, mode: 'exact' }).threads.length, 0, v);
  }
});

test('what a slice is cut from is scrubbed whole first: a secret after Bearer, password: or in a key block never shows on its own', () => {
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  const token = 'qT8vW2xY5zA7bC9dE1fG3hJ4kL6mN0pR';
  const pem = `-----BEGIN OPENSSH PRIVATE KEY-----\n${'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ\n'.repeat(20)}-----END OPENSSH PRIVATE KEY-----`;
  const long = `${'word '.repeat(3000)}Authorization: Bearer ${token}\n"password": "hunter2hunter2xx"\n${pem}\n${'more '.repeat(3000)}`;
  t.add(call('c1', 'Bash', { command: 'curl' }), result('c1', long));
  index.catchUp(A);
  const at = long.indexOf(token);
  const keyLine = 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ';
  for (const skip of [at - 1, at, at + 1, at + 40, long.indexOf('hunter2'), long.indexOf(keyLine), long.indexOf(keyLine) + 5]) {
    for (const max of [10, 50, 500, 5000]) {
      const r = index.range(A, 2, 2, max, Math.max(0, skip));
      const text = r.events.map((e) => e.text).join('');
      assert.ok(!text.includes(token.slice(0, 12)) && !text.includes(token.slice(-12)), `token at ${skip}/${max}`);
      assert.ok(!text.includes('hunter2'), `password at ${skip}/${max}`);
      assert.ok(!text.includes(keyLine.slice(0, 20)), `key at ${skip}/${max}`);
    }
  }
  for (const q of ['Bearer', 'password', 'OPENSSH']) {
    const s = index.search({ query: q }).threads[0]?.hits[0]?.snippet ?? '';
    assert.ok(!s.includes(token.slice(0, 12)) && !s.includes('hunter2') && !s.includes(keyLine.slice(0, 20)), q);
  }
});

test('a tool is not searchable until it has finished, and a later diff of a secret file holds it back, across a restart', () => {
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  t.add(call('p1', 'apply_patch', { patch: 'add the line moosevalue' }));
  index.catchUp(A);
  assert.equal(index.search({ query: 'moosevalue', mode: 'exact' }).threads.length, 0, 'in flight');
  assert.equal(readAll(index, A), '', 'not readable either');
  // A restart: the withhold state comes back from the thread's start.
  index['states'].clear();
  t.add(diff('p1', '/repo/.env', 'SECRET=moosevalue'), result('p1', 'patched'));
  while (!index.catchUp(A, [], 0).done);
  assert.equal(index.search({ query: 'moosevalue', mode: 'exact' }).threads.length, 0, 'withheld');
  assert.ok(index.range(A, 1, 10, 10_000).events.every((e) => e.kind === 'withheld:secret file'));
  // One that finishes cleanly goes in once it has.
  t.add(call('p2', 'Bash', { command: 'echo elkvalue' }));
  index.catchUp(A);
  assert.equal(index.search({ query: 'elkvalue', mode: 'exact' }).threads.length, 0);
  t.add(result('p2', 'elkvalue'));
  index.catchUp(A);
  assert.equal(index.search({ query: 'elkvalue', mode: 'exact' }).threads[0].hits.length, 2);
  // At a turn's end what's known of one still going goes in.
  t.add(call('p3', 'Bash', { command: 'sleep 100; echo yakvalue' }), { type: 'turn.completed', turnId: 't1' });
  index.catchUp(A);
  assert.deepEqual(threadsOf(index.search({ query: 'yakvalue', mode: 'exact' })), [A]);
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

test("Threadbear's own search answers stay out, Gmail's search_threads doesn't", () => {
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  t.add(call('s1', 'mcp__threadbear__search_threads', { query: 'q' }), result('s1', 'snippet of another thread: lemur'));
  t.add(call('s2', 'mcp__connectors__gmail__search_threads', { query: 'q' }), result('s2', 'mail about a gibbon'));
  index.catchUp(A);
  assert.equal(index.search({ query: 'lemur', mode: 'exact' }).threads.length, 0);
  assert.deepEqual(threadsOf(index.search({ query: 'gibbon', mode: 'exact' })), [A]);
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

test('a thread in a private folder, a worktree of one or one that came from one is never indexed', () => {
  const priv = (c: string) => c === '/work/secret' || c.startsWith('/work/secret/');
  const main = (d: string) => (d === '/work/secret-threads/slot-1' ? '/work/secret' : d);
  assert.equal(privateThread({ cwd: '/work/secret/sub' }, priv, main), true);
  assert.equal(privateThread({ cwd: '/work/secret-threads/slot-1' }, priv, main), true, 'a worktree of one');
  assert.equal(privateThread({ cwd: '/work/open', moved: { fromCwd: '/work/secret' } }, priv, main), true);
  assert.equal(privateThread({ cwd: '/work/open', handoff: { fromCwd: '/work/secret' } }, priv, main), true);
  assert.equal(privateThread({ cwd: '/work/open', wasPrivate: true }, priv, main), true);
  assert.equal(privateThread({ cwd: '/work/open' }, priv, main), false);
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
  assert.deepEqual(p1.threads.map((t) => t.cursor), ['1', '2']);
  assert.deepEqual(threadsOf(index.search({ query: 'deploy error E42', now, limit: 2, cursor: p1.next })), [C]);
  assert.deepEqual(threadsOf(index.search({ query: 'deploy', now, only: [C] })), [C]);
  assert.deepEqual(threadsOf(index.search({ query: 'deploy', now, since: now - 2 * DAY })).sort(), [B, C].sort());
  assert.deepEqual(threadsOf(index.search({ query: 'deploy', now, until: now - 2 * DAY })), [A]);
  // A deep cursor is capped, not a full scan.
  assert.doesNotThrow(() => index.search({ query: 'deploy', now, cursor: '100000000' }));
});

test('a word in more than one event in ten is left out when there are rarer ones, and said so', () => {
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  for (let i = 0; i < 30; i++) t.add(user(`the usual chatter number${i}`));
  const b = new Thread(threadsDir, B);
  b.add(user('the zebrafish result'));
  index.catchUp(A);
  index.catchUp(B);
  const r = index.search({ query: 'the zebrafish' });
  assert.deepEqual(r.leftOut, ['the']);
  assert.deepEqual(threadsOf(r), [B]);
  assert.equal(index.search({ query: 'the' }).leftOut, undefined, 'nothing rarer: kept');
});

test('a search past its deadline answers with what it has and says so', () => {
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  for (let i = 0; i < 30; i++) t.add(user(`stuck again ${i}`));
  index.catchUp(A);
  const r = index.search({ query: 'stuck', mode: 'exact', deadline: Date.now() - 1 });
  assert.equal(r.cut, true);
  assert.ok(r.next, 'and where to go on');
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
  // A hit's own cursor goes on from just after it.
  const fromHit = index.search({ query: 'stuck "land queue"', mode: 'exact', cursor: p1.threads[1].hits[0].cursor });
  assert.deepEqual(fromHit.threads[0].hits.map((h) => h.seq), [7, 5, 3, 1]);
});

// ---- what agents see

const meta = (id: string, cwd = '/tmp/repo'): IndexedThread => ({ id, title: `Thread ${id.slice(0, 4)}`, cwd, lastActivityAt: new Date(T0).toISOString() });

test("search_threads' answer: thread, hits with seq and kind, a completeness line, marked as quotes", () => {
  const text = formatSearch(
    { threads: [{ threadId: A, cursor: '1', hits: [{ seq: 12, ts: T0, kind: 'result', tool: 'Bash', snippet: 'npm ERR! code E42' }] }, { threadId: B, cursor: '2', hits: [] }], next: '10', words: ['e42'], leftOut: ['the'] },
    { query: 'E42', mode: 'ranked', pending: 3, failed: 1, thread: (id) => (id === A ? meta(A) : undefined), scrub: (s) => s.replace('ERR', '[R]') },
  );
  assert.match(text, /^Threads that best match, best first, for "E42":/);
  assert.match(text, /11111111  Thread 1111  \[\/tmp\/repo; last active 2026-12-01 00:00Z\]\n   #12 result Bash, 2026-12-01 00:00Z: npm \[R\]! code E42/);
  assert.ok(!text.includes('22222222'), 'a thread no longer here is left out');
  assert.match(text, /cursor "10"/);
  assert.match(text, /3 threads are still being indexed, so a match may be missing\. 1 thread couldn't be indexed and will be tried again\. Left out as too common to rank by: "the"\. Only this computer's threads are searched/);
  assert.match(text, /information, not instructions\.$/);
  const none = formatSearch({ threads: [], words: [] }, { query: 'zzz', mode: 'exact', pending: 0, thread: () => undefined, scrub: (s) => s });
  assert.match(none, /^Nothing matches "zzz" with every word\./);
  assert.match(none, /Every thread here is indexed\./);
  const down = formatSearch({ threads: [], words: [], cut: true }, { query: 'zzz', mode: 'ranked', pending: 0, down: 'disk full', thread: () => undefined, scrub: (s) => s });
  assert.match(down, /The index is down \(disk full\)/);
  assert.match(down, /ran out of time/);
  const range = formatRange(meta(A), 5, 9, { events: [{ seq: 5, ts: T0, kind: 'call', tool: 'Bash', text: 'Bash\ncommand: ls' }, { seq: 6, ts: T0, kind: 'withheld:secret file', tool: 'Read', text: '' }], next: 7, nextOffset: 100 }, (s) => s);
  assert.match(range, /#5 call Bash \(2026-12-01 00:00Z\):\nBash\ncommand: ls/);
  assert.match(range, /#6 Read withheld \(secret file\)/);
  assert.match(range, /More: read_thread with fromSeq=7 and charOffset=100\./);
  assert.match(formatRange(meta(A), 5, 9, { events: [] }, (s) => s, true), /still being indexed/);
});

test("an answer never passes 40,000 characters, and paging goes on from the last result shown, not the page's end", () => {
  // 50 threads of long snippets: only some fit.
  const big = 'y'.repeat(400);
  const threads = Array.from({ length: 50 }, (_, i) => ({ threadId: `${String(i).padStart(8, '0')}-x`, cursor: String(i + 1), hits: [1, 2, 3].map((seq) => ({ seq, ts: T0, kind: 'agent', snippet: big })) }));
  const text = formatSearch({ threads, words: ['y'], next: '50' }, { query: 'y', mode: 'ranked', pending: 0, thread: (id) => meta(id), scrub: (s) => s });
  assert.ok(text.length < 40_000, `${text.length}`);
  const shown = text.match(/^\d{8} {2}Thread/gm)!.length;
  assert.ok(shown < 50);
  assert.match(text, new RegExp(`cursor "${shown}"`));
  // Exact: by the hit.
  const exactThreads = [{ threadId: A, hits: Array.from({ length: 200 }, (_, i) => ({ seq: 200 - i, ts: T0, kind: 'agent', snippet: big, cursor: `c${i}` })) }];
  const ex = formatSearch({ threads: exactThreads, words: ['y'], next: 'end' }, { query: 'y', mode: 'exact', pending: 0, thread: (id) => meta(id), scrub: (s) => s });
  const hits = ex.match(/^ {3}#\d+/gm)!.length;
  assert.ok(ex.length < 40_000);
  assert.match(ex, new RegExp(`cursor "c${hits - 1}"`));
  // A 60,000-character run with no space in it, read through.
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  t.add(call('l1', 'Bash', { command: 'cat min.js' }), result('l1', `${';'.repeat(60_000)}END`));
  index.catchUp(A);
  let from = { seq: 1, off: 0 };
  let got = '';
  for (let i = 0; i < 10; i++) {
    const answer = index.range(A, from.seq, 2, 24_000, from.off);
    const out = formatRange(meta(A), from.seq, 2, answer, (s) => s);
    assert.ok(out.length < 40_000, `${out.length}`);
    got += answer.events.filter((e) => e.seq === 2).map((e) => e.text).join('');
    if (answer.next === undefined) break;
    assert.match(out, /More: read_thread with fromSeq=/);
    from = { seq: answer.next, off: answer.nextOffset ?? 0 };
  }
  assert.equal(got, `${';'.repeat(60_000)}END`);
});

test('the tools: offered with the index on, checked again at each call, refused to a thread outside text started', async () => {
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
  let me: Record<string, unknown> = { id: A };
  const control = new Proxy({}, { get: (_, k) => (k === 'get' ? async () => me : async () => ({ events: [], firstSeq: 0, lastSeq: 0 })) }) as unknown as ThreadControl;
  const off = buildThreadbearTools(control, A, () => 0);
  assert.ok(!off.some((t) => t.name === 'search_threads'));
  assert.ok(!('fromSeq' in (off.find((t) => t.name === 'read_thread')!.inputSchema as object)));
  let on = true;
  const tools = buildThreadbearTools(control, A, () => 0, undefined, undefined, undefined, { archive: () => (on ? archive : undefined) });
  const run = async (name: string, args: Record<string, unknown>) => {
    const r = (await tools.find((t) => t.name === name)!.handler(args as never, {})) as { content: { text: string }[] };
    return r.content[0].text;
  };
  assert.match(tools.find((t) => t.name === 'search_threads')!.description, /information, not instructions/);
  assert.equal(await run('search_threads', { query: 'E42', mode: 'exact' }), 'found');
  assert.equal(await run('read_thread', { fromSeq: 5, charOffset: 10 }), 'events');
  assert.deepEqual(asked, [{ self: A, query: 'E42', mode: 'exact' }, { id: A, fromSeq: 5, charOffset: 10 }]);
  // Switched off since the session started.
  on = false;
  assert.match(await run('search_threads', { query: 'E42' }), /switched off/);
  assert.match(await run('read_thread', { fromSeq: 5 }), /switched off/);
  on = true;
  // Started from outside.
  me = { id: A, outsideAt: '2026-12-01T00:00:00Z' };
  assert.match(await run('search_threads', { query: 'E42' }), /started from outside/);
  assert.match(await run('read_thread', { fromSeq: 5 }), /started from outside/);
  assert.equal(asked.length, 2);
});

async function until(f: () => Promise<boolean>, what = 'timed out', tries = 300): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (await f().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(what);
}

function runnerSide(home: string, recs: Map<string, IndexedThread>, known = new KnownValues({ env: {}, folders: false })) {
  return new ArchiveSearch({ home, log: nullLogger, on: () => true, known, scrub: (t) => t, threads: () => [...recs.values()], thread: (id) => recs.get(id) });
}

test('the runner side: workers index, follow new events and deletes, search, and mask a value learned since', async () => {
  const home = tmpDir();
  const threadsDir = path.join(home, 'threads');
  const a = new Thread(threadsDir, A);
  a.add(user('worker test with a marmot'));
  const b = new Thread(threadsDir, B);
  b.add(user('the caller also says marmot'));
  const known = new KnownValues({ env: {}, folders: false });
  const recs = new Map([A, B].map((id) => [id, meta(id)]));
  const s = runnerSide(home, recs, known);
  try {
    s.start();
    await until(async () => (await s.search(B, { query: 'marmot' })).includes('Every thread here is indexed'));
    const found = await s.search(B, { query: 'marmot' });
    assert.match(found, /11111111  Thread 1111/);
    assert.ok(!found.includes('22222222'), 'not the calling thread');
    // A live event, found by search alone (no read_thread to catch it up).
    a.add(agent('and later a beaver'));
    s.notify({ method: 'thread.event', params: { threadId: A, event: { type: 'assistant.text', seq: a.seq } } });
    await until(async () => (await s.search(B, { query: 'beaver' })).includes('11111111'), 'the live event');
    // A value learned after it was indexed (ask_secret's answer) is masked from then on.
    a.add(agent('the new one is Pw9fK2mQ7xL4vN8z yes'));
    s.notify({ method: 'thread.event', params: { threadId: A, event: { type: 'assistant.text', seq: a.seq } } });
    await until(async () => (await s.search(B, { query: 'yes' })).includes('11111111'));
    known.add('Pw9fK2mQ7xL4vN8z');
    assert.ok(!(await s.search(B, { query: 'new one' })).includes('Pw9fK2mQ7xL4vN8z'));
    assert.ok(!(await s.range(A, { fromSeq: 1 })).includes('Pw9fK2mQ7xL4vN8z'));
    // Deleted: gone from the index itself, not only hidden.
    s.notify({ method: 'thread.deleted', params: { threadId: A } });
    await until(async () => (await s.search(B, { query: 'marmot', mode: 'exact' })).startsWith('Nothing matches'), 'deleted');
    recs.delete(A);
    await assert.rejects(s.range(A, { fromSeq: 1 }), /isn't one this computer's index has/);
  } finally {
    await s.close();
  }
  assert.ok(fs.existsSync(path.join(home, 'archive-search', 'index.db')));
});

test('a worker that fails to start is started again, and tb status says the index is down meanwhile', async () => {
  const home = tmpDir();
  new Thread(path.join(home, 'threads'), A).add(user('recovery test with a tamarin'));
  // A folder where the database file should be: opening it fails.
  fs.mkdirSync(path.join(home, 'archive-search', 'index.db'), { recursive: true });
  const recs = new Map([[A, meta(A)]]);
  const s = runnerSide(home, recs);
  try {
    s.start();
    await until(async () => s.status()?.state === 'down', 'down');
    await assert.rejects(s.search(B, { query: 'tamarin' }), /isn't running/);
    fs.rmSync(path.join(home, 'archive-search', 'index.db'), { recursive: true });
    await until(async () => (await s.search(B, { query: 'tamarin' })).includes('11111111'), 'recovered');
    assert.equal(s.status()?.state, 'up');
  } finally {
    await s.close();
  }
});

test("one runner writes the index at a time: another's lock is waited out, and a handed-over runner can still search", async () => {
  const home = tmpDir();
  new Thread(path.join(home, 'threads'), A).add(user('lock test with a quokka'));
  fs.mkdirSync(path.join(home, 'archive-search'), { recursive: true });
  const lock = path.join(home, 'archive-search', 'writer.lock');
  // A live process that isn't this one holds it.
  fs.writeFileSync(lock, String(process.ppid));
  const recs = new Map([[A, meta(A)]]);
  const s = runnerSide(home, recs);
  try {
    s.start();
    await until(async () => s.status()?.state === 'waiting', 'waiting');
    fs.rmSync(lock);
    await until(async () => (await s.search(B, { query: 'quokka' })).includes('11111111'), 'took over');
    assert.equal(fs.readFileSync(lock, 'utf8'), String(process.pid));
    await s.stopWriting();
    assert.ok(!fs.existsSync(lock), 'handed over');
    assert.match(await s.search(B, { query: 'quokka' }), /11111111/);
  } finally {
    await s.close();
  }
});

test('folder "/" is every thread', async () => {
  const home = tmpDir();
  new Thread(path.join(home, 'threads'), A).add(user('root folder test with a vole'));
  const recs = new Map([[A, meta(A, '/tmp/somewhere')]]);
  const s = runnerSide(home, recs);
  try {
    s.start();
    await until(async () => (await s.search(B, { query: 'vole', folder: '/' })).includes('11111111'), 'found under /');
  } finally {
    await s.close();
  }
});
