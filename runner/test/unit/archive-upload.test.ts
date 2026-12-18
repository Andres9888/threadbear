// The archive's text to Convex (archive-upload.ts, archive-index.ts's
// upload state and chunks; docs/archive-search-plan.md stage 2): only what
// the thread index holds, once it can't change, uploaded and recorded
// before the mark moves; what changes after is dropped and sent again; and
// nothing at all with the experiment off, sync off or an old backend.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers/tmp.ts';
import { ArchiveIndex } from '../../src/archive-index.ts';
import { blockText, inflateRaw, packFiles, readHeader } from '../../src/archive-format.ts';
import { ArchiveSearch, type IndexedThread } from '../../src/archive-search.ts';
import { ArchiveUploader, formatArchiveUpload, type AddText, type AddTextAnswer, type ArchiveTextBackend, type BuiltChunk, type DropAnswer, type TextMark, type TextSource } from '../../src/archive-upload.ts';
import { KnownValues } from '../../src/secret-values.ts';
import { redactSecrets, SCRUB_RULES_VERSION } from '../../src/redaction.ts';
import { nullLogger } from '../../src/log.ts';

const T0 = Date.parse('2026-12-01T00:00:00Z');
const A = '11111111-aaaa-4000-8000-000000000001';
const B = '22222222-bbbb-4000-8000-000000000002';
const SECRET = 'Zq7xW9pL2mN4vB8kR3tY';
const LATER = 'Wp4kD7nQ2xV9sL3mT8zC';

type Ev = Record<string, unknown> & { type: string };
class Thread {
  seq = 0;
  readonly dir: string;
  readonly id: string;
  constructor(dir: string, id: string) {
    this.dir = dir;
    this.id = id;
    fs.mkdirSync(path.join(dir, id, 'blobs'), { recursive: true });
  }
  get file(): string {
    return path.join(this.dir, this.id, 'events.ndjson');
  }
  add(...evs: Ev[]): number {
    for (const e of evs) {
      this.seq++;
      fs.appendFileSync(this.file, JSON.stringify({ seq: this.seq, ts: new Date(T0 + this.seq * 60_000).toISOString(), threadId: this.id, ...e }) + '\n');
    }
    return this.seq;
  }
}
const user = (text: string): Ev => ({ type: 'user.message', text, images: [] });
const agent = (text: string): Ev => ({ type: 'assistant.text', itemId: `a${Math.random()}`, text });
const call = (itemId: string, name: string, input: Record<string, unknown>): Ev => ({ type: 'tool.call', itemId, name, kind: 'command', title: name, input });
const result = (itemId: string, text: string, extra: Record<string, unknown> = {}): Ev => ({ type: 'tool.result', itemId, ok: true, text, truncated: false, images: [], ...extra });
const diff = (itemId: string, file: string, line: string): Ev => ({ type: 'edit.diff', itemId, path: file, hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 1, lines: [`+${line}`] }] });
const turnEnd: Ev = { type: 'turn.completed', turnId: 't' };

function setup(values: string[] = []) {
  const home = tmpDir();
  const threadsDir = path.join(home, 'threads');
  const known = new KnownValues({ env: {}, folders: false });
  known.adopt(values);
  const index = new ArchiveIndex({ dbFile: path.join(home, 'archive-search', 'index.db'), threadsDir, scrub: (t) => redactSecrets(known.mask(t)).text, mask: (t, b, a) => known.maskBetween(t, b, a) });
  return { home, threadsDir, index, known };
}
const stateOf = (index: ArchiveIndex, id: string) => index.uploadState().find((s) => s.id === id);

// Every block of a stretch's files, as Convex would read them back.
function blocksOf(files: Uint8Array[]) {
  return files.flatMap((f) => {
    const h = readHeader(f);
    assert.ok('header' in h);
    return h.blocks.map((b) => ({ seq: b.seq, piece: b.piece, kind: b.kind, tool: b.tool, text: blockText(f.subarray(b.start, b.end)) }));
  });
}
// An event's text in the files, its pieces joined, by seq.
const textsOf = (files: Uint8Array[]) => {
  const out = new Map<number, string>();
  for (const b of blocksOf(files)) out.set(b.seq, (out.get(b.seq) ?? '') + b.text);
  return out;
};

// ---- what the index says can go

test('a stretch is settled up to the oldest tool still running; a turn\'s end lets a stuck one go', () => {
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  t.add(user('hello'), agent('working'), call('c1', 'Bash', { command: 'make' }), agent('meanwhile'));
  index.catchUp(A);
  assert.equal(stateOf(index, A)!.settled, 2, 'up to the call');
  t.add(result('c1', 'built'));
  index.catchUp(A);
  assert.equal(stateOf(index, A)!.settled, 5);
  // A background job that never answers: its turn's end gives it out as known.
  t.add(call('c2', 'Bash', { command: 'sleep 999', run_in_background: true }));
  index.catchUp(A);
  assert.equal(stateOf(index, A)!.settled, 5);
  t.add(turnEnd);
  index.catchUp(A);
  assert.equal(stateOf(index, A)!.settled, 7);
});

test("a stretch's blocks are exactly the index's text: withheld tools empty and named, secrets scrubbed, a blob whole, nothing unfinished", () => {
  const { index, threadsDir } = setup([SECRET]);
  const t = new Thread(threadsDir, A);
  const blob = Array.from({ length: 30_000 }, (_, i) => `line ${i} of the build log`).join('\n');
  fs.writeFileSync(path.join(threadsDir, A, 'blobs', 'r1.txt'), blob);
  t.add(user(`my key is ${SECRET} café ☕`), call('e', 'Bash', { command: 'env' }), result('e', `HOME=/x\nTOKEN=${SECRET}`), call('r', 'Bash', { command: 'cat log' }), result('r', blob.slice(0, 100), { truncated: true, blobPath: '/elsewhere/r1.txt' }));
  t.add(call('open', 'Bash', { command: 'still going' }));
  index.catchUp(A);
  const s = stateOf(index, A)!;
  assert.equal(s.settled, 5);
  const c = index.chunk(A, 0, s.settled, { maxChars: 1 << 30, maxBlock: 9 << 20 })!;
  assert.equal(c.toSeq, 5);
  const files = packFiles({ rules: SCRUB_RULES_VERSION, threadId: A, fromSeq: 0, toSeq: 5 }, c.blocks, 9 << 20);
  const texts = textsOf(files);
  // Each event as the index's own read gives it.
  for (const e of index.range(A, 0, 5, 1 << 30).events) assert.equal(texts.get(e.seq), e.text, `seq ${e.seq}`);
  const all = [...texts.values()].join('\n');
  assert.ok(!all.includes(SECRET));
  assert.ok(all.includes('café ☕'));
  assert.ok(all.includes('line 29999 of the build log'), 'the blob whole');
  assert.ok(!all.includes('still going'), 'not finished, not in');
  const kinds = blocksOf(files).map((b) => b.kind);
  assert.ok(kinds.includes('withheld:environment dump') || kinds.some((k) => k.startsWith('withheld:')), kinds.join());
  assert.ok(blocksOf(files).filter((b) => b.kind.startsWith('withheld')).every((b) => b.text === ''));
});

test('a stretch closes between events at about the size asked, every piece of one event together', () => {
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  for (let i = 0; i < 20; i++) t.add(agent(`event ${i} `.padEnd(1000, 'x')));
  index.catchUp(A);
  const first = index.chunk(A, 0, 20, { maxChars: 5000, maxBlock: 9 << 20 })!;
  assert.equal(first.full, true);
  assert.deepEqual([first.fromSeq, first.toSeq], [0, 5]);
  const rest = index.chunk(A, 6, 20, { maxChars: 1 << 30, maxBlock: 9 << 20 })!;
  assert.deepEqual([rest.toSeq, rest.full, rest.blocks.length], [20, false, 15]);
  // A piece too big for a file goes as a note saying so, not cut silently.
  const tiny = index.chunk(A, 1, 1, { maxChars: 1 << 30, maxBlock: 10 })!;
  assert.match(new TextDecoder().decode(inflateRaw(tiny.blocks[0]!.z!)), /too big for one archive file/);
});

test('what changes after it was in is marked to redo: a tool withheld at last, a rewind, the file rewritten; a move-in note is seen', () => {
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  t.add(user('start'), call('p', 'apply_patch', { patch: 'x' }), turnEnd);
  index.catchUp(A);
  assert.equal(stateOf(index, A)!.redo, undefined);
  // The patch, given out at its turn's end, turns out to write a secret file.
  t.add(diff('p', '/repo/.env', 'K=v'));
  index.catchUp(A);
  assert.equal(stateOf(index, A)!.redo, 2);
  index.clearRedo(A, 2);
  assert.equal(stateOf(index, A)!.redo, undefined);
  t.add({ type: 'thread.rewound', fromSeq: 1, toSeq: 3 });
  index.catchUp(A);
  assert.equal(stateOf(index, A)!.redo, 1);
  index.clearRedo(A, 1);
  // Rewritten under it: everything again.
  fs.writeFileSync(t.file, '');
  t.seq = 0;
  t.add(user('Moved from the laptop'), { type: 'system.note', text: 'Moved from Laptop to Mini, in /x.' }, user('after'));
  index.catchUp(A);
  assert.equal(stateOf(index, A)!.redo, 0);
  assert.equal(stateOf(index, A)!.movedIn, 2);
});

// ---- the uploader, against a backend that behaves as convex/archive.ts

// As convex/archive.ts has it: a page of files a dropText, stretches whole.
const DROP_ROWS = 200;

type Row = { threadId: string; fromSeq: number; toSeq: number; part: number; storageId: string; sha256: string };
type Mark = TextMark & { holes?: { from: number; to: number }[] };

class FakeBackend {
  files = new Map<string, Uint8Array>();
  rows: Row[] = [];
  stored = new Map<string, Mark>();
  urls: string[] = [];
  calls: string[] = [];
  fail?: string;
  // Threads no longer this runner's (dropText refuses them), and whether the owner allows it at all.
  notMine = new Set<string>();
  allowed = true;
  // An upload the route turns away for good (413), by the bytes.
  refuseUpload?: (bytes: Uint8Array) => boolean;
  private n = 0;
  async uploadUrl(): Promise<string> {
    this.calls.push('uploadUrl');
    if (!this.allowed) throw Object.assign(new Error('not allowed'), { data: { kind: 'forbidden' } });
    if (this.fail === 'later') throw Object.assign(new Error('at the cap'), { data: { kind: 'retryLater' } });
    const url = `https://site.example/archive/upload?ticket=${++this.n}`;
    this.urls.push(url);
    return url;
  }
  async upload(url: string, bytes: Uint8Array): Promise<string> {
    this.calls.push('upload');
    if (this.fail === 'network') throw new Error('fetch failed');
    if (this.refuseUpload?.(bytes)) throw Object.assign(new Error('upload refused: HTTP 413'), { data: { kind: 'tooMany' } });
    const id = `s${url.split('=')[1]}`;
    this.files.set(id, bytes);
    return id;
  }
  async addText(a: AddText): Promise<AddTextAnswer> {
    this.calls.push(`addText ${a.fromSeq}${a.gap ? ' gap' : ''}`);
    const discard = () => a.files.forEach((f) => this.files.delete(f.storageId));
    if (!this.allowed) return (discard(), { notAllowed: true });
    if (this.notMine.has(a.threadId)) return (discard(), { refused: "not this runner's thread" });
    const m = this.stored.get(a.threadId);
    const expected = (m?.throughSeq ?? -1) + 1;
    const overlaps = this.rows.some((r) => r.threadId === a.threadId && r.toSeq >= a.fromSeq);
    if ((m && a.fromSeq < expected) || (a.fromSeq > expected && !a.gap) || overlaps) return (discard(), { stale: true, throughSeq: m?.throughSeq ?? -1 });
    for (const [part, f] of a.files.entries()) this.rows.push({ threadId: a.threadId, fromSeq: a.fromSeq, toSeq: a.toSeq, part, storageId: f.storageId, sha256: f.sha256 });
    const holes = a.fromSeq > expected ? [...(m?.holes ?? []), { from: expected, to: a.fromSeq - 1 }] : m?.holes;
    this.stored.set(a.threadId, { threadId: a.threadId, throughSeq: a.toSeq, rules: a.rules, ...(holes ? { holes } : {}) });
    return { ok: true, throughSeq: a.toSeq, usage: { bytes: 0, files: this.rows.length, total: 0, cap: 700, allowance: 700 } };
  }
  async dropText(threadId: string, fromSeq: number): Promise<DropAnswer> {
    this.calls.push(`dropText ${fromSeq}`);
    if (this.notMine.has(threadId)) return { refused: "not this runner's thread" };
    const mine = this.rows.filter((r) => r.threadId === threadId && r.toSeq >= fromSeq).sort((x, y) => y.fromSeq - x.fromSeq || y.part - x.part);
    let low = Infinity;
    let more = false;
    let last: number | undefined;
    const gone = new Set<Row>();
    for (const r of mine) {
      if (gone.size >= DROP_ROWS && r.fromSeq !== last) {
        more = true;
        break;
      }
      gone.add(r);
      this.files.delete(r.storageId);
      low = Math.min(low, r.fromSeq);
      last = r.fromSeq;
    }
    this.rows = this.rows.filter((r) => !gone.has(r));
    const m = this.stored.get(threadId);
    if (!m) return { throughSeq: -1, more };
    const through = Math.min(m.throughSeq, low - 1, more ? Infinity : fromSeq - 1);
    if (through < 0) this.stored.delete(threadId);
    else this.stored.set(threadId, { ...m, throughSeq: through });
    return { throughSeq: through, more };
  }
  marksCalls = 0;
  async marksPage(): Promise<{ marks: TextMark[]; usage: { bytes: number; files: number; cap: number; allowance: number } }> {
    this.marksCalls++;
    return { marks: [...this.stored.values()].map((m) => ({ threadId: m.threadId, throughSeq: m.throughSeq, ...(m.rules !== undefined ? { rules: m.rules } : {}) })), usage: { bytes: 0, files: 0, cap: 700, allowance: this.allowed ? 700 : 0 } };
  }
  get api(): ArchiveTextBackend {
    return { uploadUrl: () => this.uploadUrl(), upload: (u, b) => this.upload(u, b), addText: (a) => this.addText(a), dropText: (t, f) => this.dropText(t, f), marks: () => this.marksPage() };
  }
  // The text Convex holds of a thread, by seq.
  texts(threadId: string): Map<number, string> {
    return textsOf(this.rows.filter((r) => r.threadId === threadId).sort((a, b) => a.fromSeq - b.fromSeq || a.part - b.part).map((r) => this.files.get(r.storageId)!));
  }
}

// An index of its own as the uploader's source, as the worker answers.
function source(index: ArchiveIndex, excluded: () => string[] = () => []): TextSource {
  return {
    state: async () => ({ threads: index.uploadState(), excluded: excluded() }),
    chunk: async (a) => {
      const c = index.chunk(a.threadId, a.from, a.to, { maxChars: a.maxChars, maxBlock: a.maxBlock, maxBytes: a.maxFile, maxEvent: a.maxEvent });
      if (!c) return undefined;
      const files = c.blocks.length ? packFiles({ rules: SCRUB_RULES_VERSION, threadId: a.threadId, fromSeq: c.fromSeq, toSeq: c.toSeq, ...(c.cut ? { cut: c.cut } : {}) }, c.blocks, a.maxFile) : [];
      return { fromSeq: c.fromSeq, toSeq: c.toSeq, files, events: new Set(c.blocks.map((b) => b.seq)).size, chars: c.chars, full: c.full, rules: SCRUB_RULES_VERSION } satisfies BuiltChunk;
    },
    clearRedo: async (id, redo) => index.clearRedo(id, redo),
    sent: async (marks) => {
      for (const [id, through] of marks) index.noteSent(id, through);
    },
  };
}

type Limits = { chunkChars?: number; maxFile?: number; maxEvent?: number };
function uploader(o: { index: ArchiveIndex; backend: () => ArchiveTextBackend | 'tooOld' | undefined; on?: () => boolean; clock?: { t: number }; excluded?: () => string[]; limits?: Limits; isPrivate?: (id: string) => boolean; mine?: () => Set<string>; source?: TextSource }) {
  const clock = o.clock ?? { t: T0 };
  return new ArchiveUploader({
    on: o.on ?? (() => true),
    backend: o.backend,
    source: o.source ?? source(o.index, o.excluded),
    sha256: (b) => crypto.createHash('sha256').update(b).digest('hex'),
    log: nullLogger,
    now: () => clock.t,
    ...(o.limits ? { limits: o.limits } : {}),
    ...(o.isPrivate ? { isPrivate: o.isPrivate } : {}),
    ...(o.mine ? { mine: o.mine } : {}),
  });
}

test('what has settled goes up, the mark moving only once it is recorded; a second look sends nothing', async () => {
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  t.add(user('upload me'), agent('sure'), call('c', 'Bash', { command: 'ls' }));
  index.catchUp(A);
  const be = new FakeBackend();
  const u = uploader({ index, backend: () => be.api });
  await u.run();
  assert.equal(be.stored.get(A)!.throughSeq, 2);
  assert.deepEqual([...be.texts(A).values()], ['upload me', 'sure']);
  const before = be.calls.length;
  await u.run();
  assert.equal(be.calls.length, before, 'nothing new');
  t.add(result('c', 'a.txt'), turnEnd);
  index.catchUp(A);
  await u.run();
  assert.equal(be.stored.get(A)!.throughSeq, 5);
  assert.match(be.texts(A).get(3)!, /^Bash/);
  assert.equal(u.status().state, 'up');
  assert.match(formatArchiveUpload(u.status()), /archive upload: 2 files/);
});

test('a failed upload leaves the mark, and after a sleep goes again with a fresh URL; over the cap it pauses and says so', async () => {
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  t.add(user('one'), user('two'));
  index.catchUp(A);
  const be = new FakeBackend();
  const clock = { t: T0 };
  const u = uploader({ index, backend: () => be.api, clock });
  be.fail = 'network';
  await u.run();
  assert.equal(be.stored.get(A), undefined);
  assert.equal(u.status().state, 'error');
  // Asleep for hours (a ticket lasts one): the next look is a new URL.
  be.fail = undefined;
  await u.run();
  assert.equal(be.urls.length, 1, 'waits out its backoff');
  clock.t += 3 * 3600_000;
  await u.run();
  assert.equal(be.urls.length, 2);
  assert.notEqual(be.urls[0], be.urls[1]);
  assert.equal(be.stored.get(A)!.throughSeq, 2);
  // Over the cap: paused a while, tb status says so, then tries again.
  t.add(user('three'));
  index.catchUp(A);
  be.fail = 'later';
  await u.run();
  assert.equal(u.status().state, 'over');
  assert.match(formatArchiveUpload(u.status()), /paused, over the archive's allowance or cap/);
  be.fail = undefined;
  clock.t += 60_000;
  await u.run();
  assert.equal(be.stored.get(A)!.throughSeq, 2, 'still paused');
  clock.t += 20 * 60_000;
  await u.run();
  assert.equal(be.stored.get(A)!.throughSeq, 3);
});

test('a restart goes on from the mark in Convex, not from the start', async () => {
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  t.add(user('one'), user('two'));
  index.catchUp(A);
  const be = new FakeBackend();
  await uploader({ index, backend: () => be.api }).run();
  t.add(user('three'));
  index.catchUp(A);
  const again = uploader({ index, backend: () => be.api });
  await again.run();
  assert.equal(be.marksCalls, 2, 'each read the marks first');
  assert.deepEqual(be.rows.map((r) => [r.fromSeq, r.toSeq]), [
    [0, 2],
    [3, 3],
  ]);
});

test("nothing is called with the experiment off, sync not connected, or a backend too old for it", async () => {
  const { index, threadsDir } = setup();
  new Thread(threadsDir, A).add(user('quiet'));
  index.catchUp(A);
  const be = new FakeBackend();
  const off = uploader({ index, backend: () => be.api, on: () => false });
  await off.run();
  assert.equal(off.status().state, 'off');
  const notYet = uploader({ index, backend: () => undefined });
  await notYet.run();
  const old = uploader({ index, backend: () => 'tooOld' });
  await old.run();
  assert.equal(old.status().state, 'tooOld');
  assert.match(formatArchiveUpload(old.status()), /backend is too old/);
  assert.deepEqual(be.calls, []);
  assert.equal(be.marksCalls, 0);
});

test('a change after upload is dropped from there and sent again; a private thread leaves Convex; older rules go again', async () => {
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  t.add(user('before'), call('p', 'apply_patch', { patch: 'the patch text' }), turnEnd, user('after'));
  index.catchUp(A);
  const be = new FakeBackend();
  let excluded: string[] = [];
  const u = uploader({ index, backend: () => be.api, excluded: () => excluded });
  await u.run();
  assert.match(be.texts(A).get(2)!, /the patch text/);
  // The patch writes a secret file after all: from its call again, withheld now.
  t.add(diff('p', '/repo/.env', 'K=v'));
  index.catchUp(A);
  await u.run();
  assert.ok(be.calls.includes('dropText 2'));
  assert.equal(be.texts(A).get(2), '');
  assert.ok(![...be.texts(A).values()].join().includes('the patch text'));
  assert.equal(stateOf(index, A)!.redo, undefined, 'seen to');
  assert.equal(be.texts(A).get(1), 'before');
  // Scrubbed under older rules: dropped and sent again.
  be.stored.set(A, { ...be.stored.get(A)!, rules: SCRUB_RULES_VERSION - 1 });
  const fresh = uploader({ index, backend: () => be.api, excluded: () => excluded });
  await fresh.run();
  assert.ok(be.calls.includes('dropText 0'));
  assert.equal(be.stored.get(A)!.rules, SCRUB_RULES_VERSION);
  assert.equal(be.texts(A).get(1), 'before');
  // Its folder made private: nothing of it stays.
  index.exclude(A);
  excluded = [A];
  await fresh.run();
  assert.equal(be.stored.get(A), undefined);
  assert.equal(be.rows.length, 0);
});

test('a thread moved here uploads only what came after its move: the other runner\'s stretch is its own', async () => {
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  t.add(user('on the other runner'), agent('its words'), { type: 'system.note', text: 'Moved from Laptop to Mini, in /x.' }, user('here now'));
  index.catchUp(A);
  const be = new FakeBackend();
  be.stored.set(A, { threadId: A, throughSeq: 1, rules: SCRUB_RULES_VERSION });
  await uploader({ index, backend: () => be.api }).run();
  assert.deepEqual(be.rows.map((r) => [r.fromSeq, r.toSeq]), [[3, 4]]);
  assert.deepEqual([...be.texts(A).keys()], [3, 4]);
  // Past the mark on purpose, so said: the backend records the gap as a hole.
  assert.ok(be.calls.includes('addText 3 gap'));
  assert.deepEqual(be.stored.get(A)!.holes, [{ from: 2, to: 2 }]);
  // With no mark at all (the other runner never uploaded), still only from the note.
  const be2 = new FakeBackend();
  await uploader({ index, backend: () => be2.api }).run();
  assert.deepEqual(be2.rows.map((r) => [r.fromSeq, r.toSeq]), [[3, 4]]);
});

test('a thread being worked on goes when its turn ends, after two minutes, or once a stretch is full; not every look', async () => {
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  const clock = { t: T0 };
  const be = new FakeBackend();
  const u = uploader({ index, backend: () => be.api, clock, limits: { chunkChars: 3000 } });
  t.add(user('go'));
  index.catchUp(A);
  u.noteEvent(A, 'user.message');
  await u.run();
  assert.equal(be.rows.length, 0, 'a turn going, under two minutes');
  clock.t += 2 * 60_000;
  await u.run();
  assert.equal(be.rows.length, 1, 'two minutes on');
  t.add(agent('x'.repeat(5000)), agent('y'));
  index.catchUp(A);
  u.noteEvent(A, 'assistant.text');
  await u.run();
  assert.equal(be.rows.length, 2, 'a full stretch goes at once');
  u.noteEvent(A, 'turn.completed');
  await u.run();
  assert.equal(be.rows.length, 3, 'the turn over');
  assert.equal(be.stored.get(A)!.throughSeq, 3);
  u.close();
});

// ---- the whole runner side: workers, index and uploader together

function meta(id: string): IndexedThread {
  return { id, title: id.slice(0, 4), cwd: '/tmp/repo', lastActivityAt: new Date(T0).toISOString() };
}
async function until(f: () => Promise<boolean> | boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (await f()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(what);
}

test('the runner side uploads what its index holds, read back the same: never a private thread, nor one whose folder\'s secrets are unread', async () => {
  const home = tmpDir();
  const threadsDir = path.join(home, 'threads');
  const a = new Thread(threadsDir, A);
  a.add(user(`plain words and a key ${SECRET}`), call('c', 'Bash', { command: 'echo hi' }), result('c', 'hi'), turnEnd, user(`a password not known yet ${LATER}`), turnEnd);
  const b = new Thread(threadsDir, B);
  b.add(user('private words'));
  const C = '33333333-cccc-4000-8000-000000000003';
  const c = new Thread(threadsDir, C);
  c.add(user('unread folder words'));
  const known = new KnownValues({ env: {}, folders: false });
  known.adopt([SECRET]);
  known.folderRead = (dir) => dir !== '/tmp/unread';
  const recs = new Map<string, IndexedThread>([
    [A, meta(A)],
    [C, { ...meta(C), cwd: '/tmp/unread' }],
  ]);
  const be = new FakeBackend();
  const s = new ArchiveSearch({
    home,
    log: nullLogger,
    on: () => true,
    known,
    scrub: (t) => t,
    threads: () => [...recs.values()],
    thread: (id) => recs.get(id),
    isPrivate: (id) => id === B,
    ids: () => [A, B, C],
    text: { backend: () => be.api, sha256: (x) => crypto.createHash('sha256').update(x).digest('hex') },
  });
  try {
    s.start();
    await until(async () => (await s.search(B, { query: 'plain' }).catch(() => '')).includes('11111111'), 'indexed');
    await until(async () => {
      await s.uploadNow();
      return (be.stored.get(A)?.throughSeq ?? -1) >= 6;
    }, 'uploaded');
    assert.ok(be.texts(A).get(5)!.includes(LATER), 'not known when it went up');
    // Learned now: the worker looks for it in what went up, and that thread goes again, masked.
    known.adopt([SECRET, LATER]);
    await until(async () => {
      await s.uploadNow();
      const t5 = be.texts(A).get(5);
      return t5 !== undefined && !t5.includes(LATER);
    }, 'sent again masked');
    const texts = be.texts(A);
    const read = await s.range(A, { fromSeq: 1 });
    assert.ok(!texts.get(1)!.includes(SECRET), 'scrubbed');
    assert.ok(read.includes(texts.get(1)!.slice(0, 20)), 'what the index holds');
    assert.ok(![...be.stored.keys()].includes(B), 'never the private one');
    assert.ok(![...be.stored.keys()].includes(C), 'nor one whose folder is unread');
    assert.match(String(s.status()?.upload?.state), /up/);
  } finally {
    await s.close();
  }
});

// ---- the stage 2 review's findings (docs/archive-search-plan.md, stage 2)

const LATE = 'Hq3vN8xT2pK7wZ5mR9bY';

test('a value learned after the text was indexed is masked on the way up, never sent as it was kept', async () => {
  const { index, threadsDir, known } = setup();
  new Thread(threadsDir, A).add(user(`the password is ${LATE} ok`), agent('noted'));
  index.catchUp(A);
  known.adopt([LATE]);
  const be = new FakeBackend();
  await uploader({ index, backend: () => be.api }).run();
  const text = be.texts(A).get(1)!;
  assert.ok(!text.includes(LATE), text);
  assert.match(text, /the password is \[REDACTED\] ok/);
});

test('a value learned after the text went up is looked for in what was sent, and that thread dropped and sent again masked', async () => {
  const { index, threadsDir, known } = setup();
  new Thread(threadsDir, A).add(user('nothing here'), user(`the password is ${LATE} ok`), agent('noted'));
  new Thread(threadsDir, B).add(user('another thread'));
  index.catchUp(A);
  index.catchUp(B);
  const be = new FakeBackend();
  const u = uploader({ index, backend: () => be.api });
  await u.run();
  assert.ok(be.texts(A).get(2)!.includes(LATE), 'went up before it was known');
  known.adopt([LATE]);
  const matcher = new KnownValues({ env: {}, folders: false });
  matcher.adopt([LATE]);
  assert.equal(index.scanSent((t, b, a) => matcher.maskBetween(t, b, a) !== t, undefined, 60_000), undefined);
  assert.equal(stateOf(index, A)!.redo, 2, 'from the event that has it');
  assert.equal(stateOf(index, B)!.redo, undefined);
  await u.run();
  assert.ok(be.calls.includes('dropText 2'));
  assert.ok(![...be.texts(A).values()].join().includes(LATE));
  assert.equal(be.texts(A).get(1), 'nothing here');
  // A slice at a time: where it stopped, it goes on.
  const NEXT = 'Xr5tB2nM8kQ4wP7zL3vJ';
  const t = new Thread(threadsDir, '44444444-dddd-4000-8000-000000000004');
  for (let i = 0; i < 50; i++) t.add(user(`event ${i}`));
  t.add(user(`and ${NEXT}`));
  index.catchUp(t.id);
  index.noteSent(t.id, 51);
  const next = new KnownValues({ env: {}, folders: false });
  next.adopt([NEXT]);
  let cursor: { n: number; id: number } | undefined = { n: 0, id: 0 };
  let slices = 0;
  while (cursor && slices < 10_000) {
    cursor = index.scanSent((x, b, a) => next.maskBetween(x, b, a) !== x, slices ? cursor : undefined, 0);
    slices++;
  }
  assert.ok(slices > 10, `${slices} slices`);
  assert.equal(stateOf(index, t.id)!.redo, 51);
});

test('a drop goes on until the backend says there is no more, a page at a time, before the redo is forgotten', async () => {
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  for (let i = 0; i < 260; i++) t.add(user(`event ${i}`));
  index.catchUp(A);
  const be = new FakeBackend();
  // 260 files already up, one an event (another look's doing).
  for (let seq = 0; seq <= 260; seq++) {
    be.rows.push({ threadId: A, fromSeq: seq, toSeq: seq, part: 0, storageId: `pre${seq}`, sha256: 'x' });
    be.files.set(`pre${seq}`, packFiles({ rules: SCRUB_RULES_VERSION, threadId: A, fromSeq: seq, toSeq: seq }, [], 1 << 20)[0]!);
  }
  be.stored.set(A, { threadId: A, throughSeq: 260, rules: SCRUB_RULES_VERSION });
  t.add({ type: 'thread.rewound', fromSeq: 5, toSeq: 6 });
  index.catchUp(A);
  assert.equal(stateOf(index, A)!.redo, 5);
  const u = uploader({ index, backend: () => be.api });
  await u.run();
  assert.equal(be.calls.filter((c) => c === 'dropText 5').length, 2, 'two pages');
  assert.equal(be.rows.filter((r) => r.storageId.startsWith('pre') && r.toSeq >= 5).length, 0, 'none of what was there from the rewind on');
  assert.equal(stateOf(index, A)!.redo, undefined);
  // And a private one: every page of it.
  index.exclude(A);
  await uploader({ index, backend: () => be.api, excluded: () => [A], mine: () => new Set([A]) }).run();
  assert.equal(be.rows.filter((r) => r.threadId === A).length, 0);
  assert.equal(be.stored.get(A), undefined);
});

test('the cached marks never skip a drop: a private thread, or a redo, whose files came after the marks were read', async () => {
  const { index, threadsDir } = setup();
  const ta = new Thread(threadsDir, A);
  ta.add(user('mine'), user('more'));
  index.catchUp(A);
  const be = new FakeBackend();
  let excluded: string[] = [];
  const u = uploader({ index, backend: () => be.api, excluded: () => excluded, mine: () => new Set([A, B]) });
  await u.run();
  // B moved here with its files (rehomeRows), its folder private here: the cached marks don't have it.
  be.rows.push({ threadId: B, fromSeq: 0, toSeq: 3, part: 0, storageId: 'b0', sha256: 'x' });
  be.stored.set(B, { threadId: B, throughSeq: 3 });
  excluded = [B];
  await u.run();
  assert.equal(be.rows.filter((r) => r.threadId === B).length, 0);
  assert.equal(be.stored.get(B), undefined);
  // A redo whose mark the cache lost (read again since): the drop is asked anyway.
  const v = uploader({ index, backend: () => be.api });
  await v.run();
  be.rows.push({ threadId: A, fromSeq: 3, toSeq: 9, part: 0, storageId: 'a9', sha256: 'x' });
  be.stored.set(A, { threadId: A, throughSeq: 9, rules: SCRUB_RULES_VERSION });
  ta.add({ type: 'thread.rewound', fromSeq: 1, toSeq: 1 });
  index.catchUp(A);
  await v.run();
  assert.equal(be.rows.some((r) => r.storageId === 'a9'), false);
});

test('a thread found private as it is about to go is never uploaded, whatever the sweep has done', async () => {
  const { index, threadsDir } = setup();
  new Thread(threadsDir, A).add(user('private words'));
  index.catchUp(A);
  const be = new FakeBackend();
  await uploader({ index, backend: () => be.api, isPrivate: () => true }).run();
  assert.deepEqual(be.calls, []);
  assert.equal(be.rows.length, 0);
});

test('a runner key not allowed yet waits, plainly, with nothing tried; refused at the URL, the same', async () => {
  const { index, threadsDir } = setup();
  new Thread(threadsDir, A).add(user('hello'));
  index.catchUp(A);
  const be = new FakeBackend();
  be.allowed = false;
  const clock = { t: T0 };
  const u = uploader({ index, backend: () => be.api, clock });
  await u.run();
  assert.equal(u.status().state, 'notAllowed');
  assert.equal(u.status().error, undefined);
  assert.equal(be.calls.filter((c) => c === 'uploadUrl').length, 0);
  assert.match(formatArchiveUpload(u.status()), /hasn't allowed this runner/);
  // Allowed: on after its pause.
  be.allowed = true;
  clock.t += 16 * 60_000;
  await u.run();
  assert.equal(be.stored.get(A)!.throughSeq, 1);
  // With no usage in the marks (an older answer), the URL's refusal pauses it the same way.
  const be2 = new FakeBackend();
  be2.allowed = false;
  const api = { ...be2.api, marks: async () => ({ marks: [] }) };
  const w = uploader({ index, backend: () => api });
  await w.run();
  assert.equal(w.status().state, 'notAllowed');
  assert.equal(be2.calls.filter((c) => c === 'uploadUrl').length, 1);
});

test("one very big event is cut to what one event may take, said in the header, every file under the size; one thread's refusal leaves the rest going", async () => {
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  // About 4 MB that won't compress much, in pieces of about a megabyte.
  const blob = Array.from({ length: 4 }, () => crypto.randomBytes(768 * 1024).toString('base64')).join('\n');
  fs.writeFileSync(path.join(threadsDir, A, 'blobs', 'big.txt'), blob);
  t.add(call('r', 'Bash', { command: 'cat big' }), result('r', blob.slice(0, 100), { truncated: true, blobPath: '/x/big.txt' }), turnEnd);
  index.catchUp(A);
  const limits = { maxFile: 1536 * 1024, maxEvent: 2 * 1024 * 1024 };
  const be = new FakeBackend();
  await uploader({ index, backend: () => be.api, limits }).run();
  const files = be.rows.filter((r) => r.threadId === A).map((r) => be.files.get(r.storageId)!);
  assert.ok(files.length >= 2, `${files.length} files`);
  for (const f of files) assert.ok(f.length <= limits.maxFile, `a file of ${f.length}`);
  const headers = files.map((f) => readHeader(f)).map((h) => ('header' in h ? h.header : undefined));
  assert.ok(headers.every((h) => h?.cut?.includes(2)), 'the header says seq 2 was cut');
  assert.match(be.texts(A).get(2)!, /more than the archive takes of one event/);
  // B's refused by the route for good; A, older, still goes.
  const { index: index2, threadsDir: dir2 } = setup();
  new Thread(dir2, A).add(user('older'));
  index2.catchUp(A);
  const b = new Thread(dir2, B);
  b.seq = 5;
  b.add(user('newer, refused'));
  index2.catchUp(B);
  const be2 = new FakeBackend();
  be2.refuseUpload = (bytes) => new TextDecoder().decode(bytes).includes(B);
  const u = uploader({ index: index2, backend: () => be2.api });
  await u.run();
  assert.equal(be2.stored.get(A)!.throughSeq, 1);
  assert.equal(u.status().state, 'up');
  assert.equal(u.status().skipped, 1);
  assert.match(formatArchiveUpload(u.status()), /1 left for an hour/);
});

test('a thread moved here says its gap on purpose, and a rewind across the move-in note leaves a hole said, not sealed', async () => {
  const { index, threadsDir } = setup();
  const t = new Thread(threadsDir, A);
  t.add(user('on the other runner'), agent('its words'), { type: 'system.note', text: 'Moved from Laptop to Mini, in /x.' }, user('here now'));
  index.catchUp(A);
  const be = new FakeBackend();
  // The other runner's file, 0 to 2, carried over by the move.
  be.rows.push({ threadId: A, fromSeq: 0, toSeq: 2, part: 0, storageId: 'theirs', sha256: 'x' });
  be.stored.set(A, { threadId: A, throughSeq: 2, rules: SCRUB_RULES_VERSION });
  const u = uploader({ index, backend: () => be.api });
  await u.run();
  assert.ok(be.calls.includes('addText 3'), be.calls.join());
  // Rewound across the note: the other runner's file goes (it holds the rewound text), and the hole is said.
  t.add({ type: 'thread.rewound', fromSeq: 1, toSeq: 1 }, user('after the rewind'));
  index.catchUp(A);
  await u.run();
  assert.equal(be.rows.some((r) => r.storageId === 'theirs'), false);
  assert.ok(be.calls.includes('addText 3 gap'), be.calls.join());
  assert.deepEqual(be.stored.get(A)!.holes, [{ from: 0, to: 2 }]);
  assert.deepEqual([...be.texts(A).keys()], [3, 4, 6]);
});
