// What a search may miss, and that it's said: of the archive in Convex
// (archive-proof.ts, tb status), and of this computer's own index
// (search_threads' answer). A test for each way text can be missing, on the
// index alone; every one of them at random, with the runner, its worker and
// Convex, is archive-schedule.test.ts's day at random.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers/tmp.ts';
import { ArchiveIndex, type Cut } from '../../src/archive-index.ts';
import { UNDATED_END, type Period } from '../../src/archive-periods.ts';
import { formatIndex, type IndexStatus } from '../../src/archive-progress.ts';
import { formatSearch, type IndexedThread } from '../../src/archive-search.ts';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 22, 12, 30);
const A = '11111111-aaaa-4000-8000-000000000001';
const B = '22222222-bbbb-4000-8000-000000000002';
const user = (text: string) => ({ type: 'user.message', text, images: [] });
const call = (itemId: string, command = 'make') => ({ type: 'tool.call', itemId, turnId: 't', name: 'Bash', input: { command } });
const result = (itemId: string, text: string, more: object = {}) => ({ type: 'tool.result', itemId, turnId: 't', text, truncated: false, isError: false, ...more });
const diff = (itemId: string) => ({ type: 'edit.diff', itemId, turnId: 't', path: '/tmp/x/a.ts', hunks: [{ lines: ['+one'] }] });
const others = Array.from({ length: 201 }, (_, k) => call(`r${k + 1}`));
const ago = (h: number) => NOW - h * HOUR;

// An index, two threads in it with text from 10, 6 and 5 hours ago, and all of it in Convex and its segments.
function setUp(events: Record<string, unknown>[] = []) {
  const home = tmpDir();
  const threadsDir = path.join(home, 'threads');
  const index = new ArchiveIndex({ dbFile: path.join(home, 'index.db'), threadsDir, scrub: (t) => t.replace(/k{2,}/g, 'k'), holdMs: 0, clock: () => NOW });
  index.noteValues([]);
  const seqs = new Map<string, number>();
  const file = (id: string) => path.join(threadsDir, id, 'events.ndjson');
  const add = (id: string, ts: number, ...evs: Record<string, unknown>[]) => {
    fs.mkdirSync(path.join(threadsDir, id, 'blobs'), { recursive: true });
    for (const e of evs) {
      seqs.set(id, (seqs.get(id) ?? 0) + 1);
      fs.appendFileSync(file(id), `${JSON.stringify({ seq: seqs.get(id), ts: new Date(ts).toISOString(), threadId: id, ...e })}\n`);
    }
  };
  const cuts = new Map<string, Cut[]>();
  const read = (id: string) => {
    while (!index.catchUp(id, cuts.get(id) ?? [], 1000).done);
  };
  let rev = 0;
  const sent = new Map<string, number>();
  const send = (id: string, through = seqs.get(id)!, holes: Cut[] = []) => {
    index.noteSent(id, through);
    index.confirm([{ id, through, rev: ++rev, holes }], { stretch: { id, from: (sent.get(id) ?? -1) + 1, to: through } });
    sent.set(id, through);
  };
  let live: (Period & { id: string; buildSeq: number })[] = [];
  let built = 0;
  const put = (at = NOW) => {
    built++;
    live = index.periods().map((p) => ({ ...p, id: `s${built}.${p.t0}`, buildSeq: built }));
    index.buildDone(index.periods().map((p) => ({ ...p, bytes: 1 })), index.lastTouch(), { buildSeq: built, at }, { live });
  };
  const proof = (ids = [...seqs.keys()]) => index.proof(ids.map((id) => ({ id, cuts: cuts.get(id) ?? [] })), live);
  // What may be missing: each thread's first letter, why and how many hours back from, the spans, and how far it says all is there.
  const said = (ids?: string[]) => {
    const p = proof(ids);
    const h = (t: number) => (t === 0 ? 'all' : (NOW - t) / HOUR);
    return [p.threads.map((t) => `${t.id[0]} ${t.why} ${h(t.from)}`), p.gaps.map((g) => [h(g.from), h(g.to)]), h(p.to)];
  };
  for (const id of [A, B]) {
    add(id, ago(10), user('old'));
    add(id, ago(6), user('mid'));
    add(id, ago(5), user('last'));
    if (id === A && events.length) add(id, ago(4), ...events);
    read(id);
    send(id);
  }
  index.noteNums([{ threadId: A, num: 1 }, { threadId: B, num: 2 }]);
  put();
  return { index, file, add, read, send, put, proof, said, cuts, seqs, threadsDir, live: () => live, drop: (gone: (p: Period) => boolean) => void (live = live.filter((s) => !gone(s))) };
}
type Set = ReturnType<typeof setUp>;
const WELL = [[], [], 0];

const CASES: [string, unknown[], (o: Set) => void][] = [
  ['a thread not in the index yet: all of it', [['3 new all'], [], 0], (o) => o.add('3', ago(4), user('x'))],
  ['new events in its file: from the first of them', [['1 unread 4'], [], 0], (o) => (o.add(A, ago(4), user('x')), o.add(A, ago(3.5), user('y')))],
  ['a file read only part way', [['1 unread 4'], [], 0], (o) => {
    o.add(A, ago(4), ...Array.from({ length: 3000 }, () => user('word '.repeat(300))));
    assert.equal(o.index.catchUp(A, [], 0).done, false);
  }],
  ['its file rewritten to the same length, its time changed: all of it', [['1 unread all'], [], 0], (o) => {
    const was = fs.readFileSync(o.file(A), 'utf8');
    fs.writeFileSync(o.file(A), was.replace('mid', 'dim'));
    fs.utimesSync(o.file(A), 1, 1);
  }],
  ['another file in its place, of the same length and time: all of it', [['1 unread all'], [], 0], (o) => {
    const st = fs.statSync(o.file(A));
    fs.copyFileSync(o.file(A), `${o.file(A)}.x`);
    fs.utimesSync(`${o.file(A)}.x`, st.atime, st.mtime);
    fs.renameSync(`${o.file(A)}.x`, o.file(A));
  }],
  ['another file in its place, with more in it: all of it', [['1 unread all'], [], 0], (o) => {
    fs.copyFileSync(o.file(A), `${o.file(A)}.x`);
    fs.renameSync(`${o.file(A)}.x`, o.file(A));
    o.add(A, ago(4), user('x'));
  }],
  ['its file cut short: all of it', [['1 unread all'], [], 0], (o) => fs.truncateSync(o.file(A), 10)],
  ['a file that can no longer be opened: what came after it was', [['1 unread 5'], [], 0], (o) => (fs.rmSync(o.file(A)), fs.symlinkSync('events.ndjson', o.file(A)))],
  ['a new thread with nothing in its file', WELL, (o) => (o.add('3', ago(4)), fs.writeFileSync(o.file('3'), ''), o.seqs.set('3', 0))],
  ['a file that can no longer be read: what came after it was', [['1 unread 5'], [], 0], (o) => (fs.rmSync(o.file(A)), fs.mkdirSync(o.file(A)))],
  ['a file gone: nothing more to read', WELL, (o) => fs.rmSync(o.file(A))],
  ['a cut taken back, not read again yet: from before it', [['1 unread 10'], [], 0], (o) => {
    o.cuts.set(A, [{ from: 2, to: 2 }]);
    o.read(A);
    o.index.clearRedo(A, 2);
    o.send(A);
    o.put();
    assert.deepEqual(o.said(), WELL);
    o.cuts.set(A, []);
  }],
  ['a tool still running: from before its call, and all after it', [['1 tool 5'], [], 0], (o) => (o.add(A, ago(4), call('r'), user('during')), o.read(A), o.send(A, 3))],
  ['read, not sent', [['1 sending 4'], [], 0], (o) => (o.add(A, ago(4), user('x')), o.read(A))],
  ['taken out of Convex by a cut, its file since unreadable: from where the stretch began', [['1 unread 6'], [], 0], (o) => {
    o.cuts.set(A, [{ from: 3, to: 3 }]);
    o.index.applyCuts(A, o.cuts.get(A)!);
    o.index.confirm([{ id: A, through: 1, rev: 9, holes: [] }]);
    o.put();
    fs.rmSync(o.file(A));
    fs.mkdirSync(o.file(A));
  }],
  ['refused by Convex', [['1 refused 4'], [], 0], (o) => (o.add(A, ago(4), user('x')), o.read(A), o.index.noteRefusal(A, { seq: 4, tries: 2, at: NOW, until: NOW + HOUR }))],
  ['a hole Convex never got', [['1 sending 6'], [], 0], (o) => (o.send(A, 3, [{ from: 2, to: 2 }]), o.put())],
  ['set to be sent again from a seq on', [['1 sending 6'], [], 0], (o) => o.index.db.exec(`UPDATE threads SET redo = 2 WHERE id = '${A}'`)],
  ['read again from its start, all to be sent again', [['1 sending 10'], [], 0], (o) => o.index.db.exec(`UPDATE threads SET again = 1 WHERE id = '${A}'`)],
  ['sent less of than Convex is known to hold', [['1 sending 5'], [], 0], (o) => o.index.db.exec(`UPDATE threads SET sent = 2 WHERE id = '${A}'`)],
  ['with no number', [['1 number 10'], [], 0], (o) => o.index.db.exec(`DELETE FROM nums WHERE id = '${A}'`)],
  ['left out of a segment: its text in that one', [['1 left 6'], [], 0], (o) => o.index.db.prepare('INSERT INTO left_out VALUES (?, ?, ?, 2)').run(A, ago(6.5), ago(5.5))],
  ['moved here, none of its own sent: from its first after the move, not what came before', [['1 sending 6'], [], 0], (o) => o.index.db.exec(`UPDATE threads SET moved_in = 2, sent = -1 WHERE id = '${A}'`)],
  ['a segment gone from Convex: its time', [[], [[12.5, 6.5]], 0], (o) => o.drop((s) => s.t1 === ago(6.5))],
  ['Convex holding none', [[], [[12.5, 0.5]], 0], (o) => o.drop(() => true)],
];
for (const [name, want, change] of CASES)
  test(`what a search in Convex may miss: ${name}`, () => {
    const o = setUp();
    assert.deepEqual(o.said(), WELL);
    change(o);
    assert.deepEqual(o.said(), want);
    o.index.close();
  });

test("what a search in Convex may miss: nothing of a part just closed that the segment from when it was open still holds, if it's known when that was built", () => {
  const o = setUp();
  const at = o.live().findIndex((s) => s.t0 === ago(6.5));
  assert.equal(o.live()[at]!.t1, ago(0.5));
  o.live()[at] = { id: 'open', t0: ago(6.5), t1: null, buildSeq: 1 };
  assert.deepEqual(o.said(), [[], [[6.5, 0.5]], 0]);
  const { value } = o.index.db.prepare("SELECT value FROM meta WHERE key = 'builtAt'").get() as { value: string };
  o.index.db.prepare("UPDATE meta SET value = ? WHERE key = 'builtAt'").run(JSON.stringify({ ...JSON.parse(value), open: ago(0.6) }));
  assert.deepEqual(o.said(), WELL);
  o.index.close();
});

test('what a search in Convex may miss: text sent since a part was put, from the earliest of it to the end of its hour, until it is put again', () => {
  const o = setUp();
  o.add(A, ago(5.75), user('x'));
  o.add(A, ago(5.9), user('y'));
  o.read(A);
  o.send(A);
  assert.deepEqual(o.said(), [[], [[5.9, 5.5]], 0]);
  // An older runner touched the hour since, and doesn't say from when: all of it.
  o.index.db.exec('UPDATE gap_hour SET dseq = dseq - 1');
  assert.deepEqual(o.said(), [[], [[6.5, 5.5]], 0]);
  // Still, once this one has touched it again too.
  o.add(A, ago(5.6), user('z'));
  o.read(A);
  o.send(A);
  assert.deepEqual(o.said(), [[], [[6.5, 5.5]], 0]);
  o.put();
  assert.deepEqual(o.said(), WELL);
  assert.deepEqual(o.index.db.prepare('SELECT * FROM gap_hour').all(), []);
  // With no time of its own.
  o.add(A, 0, user('undated'));
  o.read(A);
  o.send(A);
  assert.deepEqual(o.proof().gaps, [{ from: 0, to: UNDATED_END }]);
  o.put();
  // Inside a longer time that no segment has.
  o.drop((s) => s.t1 === ago(0.5));
  o.add(A, ago(5.75), user('w'));
  o.read(A);
  o.send(A);
  assert.deepEqual(o.said(), [[], [[6.5, 0.5]], 0]);
  o.put();
  // Something only taken out leaves nothing missing.
  o.index.catchUp(B, [{ from: 1, to: 1 }]);
  o.cuts.set(B, [{ from: 1, to: 1 }]);
  o.index.clearRedo(B, 1);
  const { gaps } = o.proof();
  assert.ok(gaps.every((g) => g.from > ago(10)), JSON.stringify(gaps));
  o.index.close();
});

test("what a search in Convex may miss: what's only just behind moves the time it says all is there to, and isn't listed", () => {
  const o = setUp();
  o.add(A, ago(1), user('x'));
  assert.deepEqual(o.said(), [[], [], 1]);
  o.read(A);
  assert.deepEqual(o.said(), [[], [], 1]);
  o.send(A);
  assert.deepEqual(o.said(), [[], [], 1]);
  o.put();
  assert.deepEqual(o.said(), WELL);
  o.index.close();
});

test('what a search in Convex may miss: nothing of a thread that is not asked about, or is out for good', () => {
  const o = setUp();
  o.add(A, ago(4), user('x'));
  assert.deepEqual(o.said([B]), WELL);
  o.index.exclude(A);
  assert.deepEqual(o.proof().threads, []);
  o.index.close();
});

test('tb status: one short line when all is in it, else what may not be', () => {
  const none = { n: 0, names: [] };
  const s: IndexStatus = { progress: { open: NOW, built: NOW, behind: [] }, leftOut: { held: none, part: none, again: none, refused: none, unread: none, stuck: none, noNum: 0 }, sent: { since: NOW, puts: 0, bytes: 0 }, proof: { to: NOW, gaps: [], threads: [], lost: 0 } };
  const lines = (x: Partial<NonNullable<IndexStatus['proof']>> = {}, y: Partial<IndexStatus> = {}) => formatIndex({ ...s, ...y, proof: { ...s.proof!, ...x } }, NOW).split('\n').slice(1).map((l) => l.trim());
  const at = (t: number) => `${String(new Date(t).getHours()).padStart(2, '0')}:${String(new Date(t).getMinutes()).padStart(2, '0')}`;
  assert.deepEqual(lines(), [`all text to ${at(NOW)} is in it`]);
  assert.deepEqual(lines({ lost: 2 }), [`all text to ${at(NOW)} is in it (2 long outputs only in part)`]);
  assert.deepEqual(lines({ gaps: [{ from: NOW - 60_000, to: NOW }], threads: [{ why: 'sending', n: 2, names: ['One'] }, { why: 'held', n: 1, names: [] }] }), [
    `all text to ${at(NOW)} is in it, but maybe not: text from ${at(NOW - 60_000)} to ${at(NOW)}; 2 threads not all uploaded yet ("One", and 1 more); 1 thread whose folder can't be read yet`,
  ]);
  // Being read in for the first time, or not all of what Convex holds known: said as that.
  for (const y of [{ wait: { reading: 4 } }, { text: { state: 'up', sent: 0, bytes: 0, behind: 0, tooManyMarks: 9 } }] as Partial<IndexStatus>[]) assert.ok(!lines({}, y).some((l) => l.includes('is in it')));
});

// ---- this computer's own search

const meta = (id: string): IndexedThread => ({ id, title: 'T', cwd: '/tmp/x', lastActivityAt: new Date(NOW).toISOString() });
const LOST: [string, RegExp, Record<string, unknown>[], number][] = [
  ['a long output whose file is gone', /A match may be missing from 1 long output of which only the start was kept \(in 11111111\)\./, [call('r'), result('r', 'start', { truncated: true, blobPath: 'r.txt' })], 1],
  ['a call with over 200 others open, and its result', /missing from 2 tool calls or results from when over 200 were open at once \(in 11111111\)/, [...Array.from({ length: 201 }, (_, k) => call(`r${k}`)), result('r0', 'late'), { type: 'turn.completed', turnId: 't' }], 2],
  ['one given out as its turn ended, before the others: only its result', /missing from 1 tool call or result from/, [call('r'), { type: 'turn.completed', turnId: 't' }, ...others.slice(1), result('r', 'late'), { type: 'turn.completed', turnId: 't' }], 1],
  ['the changes such a call made, before it was let go of and after', /missing from 3 tool calls or results from/, [call('r'), diff('r'), ...others.slice(1), diff('r'), { type: 'turn.completed', turnId: 't' }], 3],
  ['a line too long to read', /missing from 1 event too big to read \(in 11111111\)/, [user('x'.repeat(64 * 1024 * 1024 + 10)), user('after')], 1],
];
for (const [name, line, events, n] of LOST)
  test(`search_threads says what of a thread isn't indexed whole: ${name}`, () => {
    const o = setUp(events);
    const ask = (query: string, more: object = {}) => {
      const a = o.index.search({ query, mode: 'exact', all: [A, B], ...more });
      return formatSearch(a, { query, mode: 'exact', pending: a.unread ?? 0, thread: (id) => (id === A || id === B ? meta(id) : undefined), scrub: (s) => s });
    };
    assert.equal(o.proof().lost, n);
    // Nothing found: it may have been in that. Found in that thread, or only that thread or time asked for: too.
    assert.match(ask('nowhere'), line);
    assert.doesNotMatch(ask('nowhere'), /Every thread here is indexed/);
    assert.match(ask('nowhere', { exclude: [A] }), /Every thread here is indexed/);
    assert.match(ask('mid'), line);
    assert.match(ask('mid', { only: [A] }), line);
    assert.match(ask('mid', { since: ago(4.1), until: ago(3.9) }), line);
    // Not of another thread or time, or a thread that isn't to be shown.
    for (const more of [{ only: [B] }, { until: ago(5.5) }, { since: ago(3) }, { exclude: [A] }]) assert.doesNotMatch(ask('mid', more), /A match may be missing/);
    assert.doesNotMatch(formatSearch(o.index.search({ query: 'nowhere' }), { query: 'nowhere', mode: 'ranked', pending: 0, thread: (id) => (id === B ? meta(B) : undefined), scrub: (s) => s }), /A match may be missing/);
    // Taken out with the rest of it.
    o.index.catchUp(A, [{ from: 0, to: 1000 }]);
    assert.equal(o.proof().lost, 0);
    o.index.close();
  });

test("search_threads says nothing of a call whose output is never indexed, let go of with over 200 others open", () => {
  const o = setUp([call('r', 'cat .env'), ...others.slice(1), result('r', 'late'), { type: 'turn.completed', turnId: 't' }]);
  assert.equal(o.index.search({ query: 'nowhere' }).lost, undefined);
  o.index.close();
});

test("search_threads says nothing of events not indexed whole when other threads answer it", () => {
  const o = setUp([call('r'), result('r', 'start', { truncated: true, blobPath: 'r.txt' })]);
  o.add(B, ago(4), user('only here'));
  o.read(B);
  assert.equal(o.index.search({ query: 'here' }).lost, undefined);
  assert.equal(o.index.search({ query: 'nowhere' }).lost?.length, 1);
  o.index.close();
});

test("an output that can't be cut into pieces is said, on search_threads and in tb status's count", () => {
  const o = setUp();
  // The scrub makes a run of k one k, so no place in one can be cut.
  fs.writeFileSync(path.join(o.threadsDir, A, 'blobs', 'r.txt'), 'k'.repeat(6 * 1024 * 1024));
  o.add(A, ago(4), call('r'), result('r', 'x', { truncated: true, blobPath: 'r.txt' }));
  o.read(A);
  assert.deepEqual(o.index.search({ query: 'nowhere' }).lost, [{ threadId: A, why: 'cut', n: 1 }]);
  assert.equal(o.proof().lost, 1);
  o.index.close();
});

test('search_threads says a tool call is still running, when nothing was found or only some threads were asked for, until its turn ends', () => {
  const o = setUp();
  o.add(A, ago(4), user('here'), call('r', 'zebra'));
  o.read(A);
  const lost = (more: object = {}) => o.index.search({ query: 'zebra', ...more }).lost;
  const open = [{ threadId: A, why: 'open', n: 1 }];
  assert.deepEqual([lost(), lost({ only: [A] }), lost({ query: 'here', only: [A] })], [open, open, open]);
  assert.deepEqual([lost({ query: 'here' }), lost({ only: [B] }), lost({ exclude: [A] })], [undefined, undefined, undefined]);
  o.add(A, ago(4), { type: 'turn.completed', turnId: 't' });
  o.read(A);
  assert.deepEqual([lost(), lost({ query: 'nowhere' })], [undefined, undefined]);
  o.index.close();
});

test("a search says how many of the threads it was to look in aren't indexed, or not all of them", () => {
  const o = setUp();
  const unread = (more: object = {}) => o.index.search({ query: 'mid', all: [A, B, '3'], ...more }).unread;
  assert.equal(unread(), undefined);
  o.add('3', ago(4), user('x'));
  assert.equal(unread(), 1);
  // More to read of one that's in: only looked at when it's one of a few asked for.
  o.add(A, ago(4), user('x'));
  assert.equal(unread(), 1);
  assert.equal(unread({ only: [A, B], all: [A, B] }), 1);
  assert.equal(unread({ only: [B], all: [B] }), undefined);
  o.index.close();
});

for (const seed of (process.env.LOCAL ?? '1,2,3,4,5,6').split(',').map(Number))
  test(`search_threads at random: every word said is found, or the answer says what it may be missing from (${seed})`, () => {
    let x = seed * 2654435761;
    const rnd = () => ((x = (Math.imul(x ^ (x >>> 15), 2246822519) + 0x9e3779b9) | 0), ((x ^ (x >>> 13)) >>> 0) / 2 ** 32);
    const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]!;
    const o = setUp();
    const ids = [A, B, '33333333-cccc-4000-8000-000000000003'];
    const words = new Map<string, { id: string; ts: number }>();
    let [found, covered, n] = [0, 0, 0];
    const word = (id: string, ts: number) => {
      const w = `w${n++}x`;
      words.set(w, { id, ts });
      return w;
    };
    const say = (id: string) => {
      const ts = ago(12 * rnd());
      const r = `r${n++}`;
      const how = rnd();
      if (how < 0.5) return o.add(id, ts, user(word(id, ts)));
      if (how < 0.7) return o.add(id, ts, call(r, word(id, ts)), result(r, word(id, ts)));
      if (how < 0.85) {
        // Its whole output in a file, there or gone, or not to be cut.
        const kind = pick(['there', 'gone', 'solid']);
        const [start, rest] = [word(id, ts), word(id, ts)];
        o.add(id, ts, call(r));
        if (kind !== 'gone') fs.writeFileSync(path.join(o.threadsDir, id, 'blobs', `${r}.txt`), kind === 'there' ? `${start} and ${rest}` : `${start} ${'k'.repeat(6 * 1024 * 1024)} ${rest}`);
        return o.add(id, ts, result(r, start, { truncated: true, blobPath: `${r}.txt` }));
      }
      if (how < 0.95) return o.add(id, ts, { type: 'turn.completed', turnId: 't' });
      // Too many at once, the first of them answered late.
      const c = word(id, ts);
      o.add(id, ts, call(r, c), ...Array.from({ length: 200 }, (_, k) => call(`${r}.${k}`)));
      o.add(id, ts, result(r, word(id, ts)), { type: 'turn.completed', turnId: 't' });
    };
    for (let i = 0; i < 60; i++) {
      say(pick(ids));
      const id = pick(ids);
      if (rnd() < 0.7 && o.seqs.has(id)) {
        if (rnd() < 0.2) o.index.catchUp(id, [], 0);
        else o.read(id);
      }
      // As the runner counts them: those whose file has more than was read.
      const pending = [...o.seqs.keys()].filter((t) => o.index.needs(t)).length;
      for (const [w, t] of words) {
        const more = pick([{}, { only: [t.id] }, { since: t.ts - 1000, until: t.ts + 1000 }]);
        const a = o.index.search({ query: w, mode: 'exact', all: 'only' in more ? [t.id] : ids, ...more });
        if (a.threads.length) {
          found++;
          continue;
        }
        const said = formatSearch(a, { query: w, mode: 'exact', pending: 'only' in more ? (a.unread ?? 0) : Math.max(pending, a.unread ?? 0), thread: (at) => (ids.includes(at) ? meta(at) : undefined), scrub: (s) => s });
        assert.ok(/still being indexed|A match may be missing/.test(said), `${w} of ${t.id[0]} not found, and not said: ${JSON.stringify(a)}`);
        covered++;
      }
    }
    assert.ok(found > 500 && covered > 20, `${found} found, ${covered} covered`);
    o.index.close();
  });
