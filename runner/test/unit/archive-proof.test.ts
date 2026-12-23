// What a search may miss, and that it's said: of the archive in Convex
// (archive-proof.ts, tb status), and of this computer's own index
// (search_threads' answer). A test for each way text can be missing, on the
// index alone; every one of them at random, with the runner, its worker and
// Convex, is archive-schedule.test.ts's day at random.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { tmpDir } from '../helpers/tmp.ts';
import { ArchiveIndex, type Cut } from '../../src/archive-index.ts';
import { UNDATED_END, type Period } from '../../src/archive-periods.ts';
import { formatIndex, type IndexStatus } from '../../src/archive-progress.ts';
import { ArchiveSearch, formatSearch, type IndexedThread } from '../../src/archive-search.ts';
import { nullLogger } from '../../src/log.ts';
import { KnownValues } from '../../src/secret-values.ts';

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
  // It makes a run of k one k, and fails on some.
  const scrub = (t: string) => (t.includes('checkfails') ? assert.fail('the check') : t.replace(/k{2,}/g, 'k'));
  const open = () => {
    const i = new ArchiveIndex({ dbFile: path.join(home, 'index.db'), threadsDir, scrub, holdMs: 0, clock: () => NOW });
    i.noteValues([]);
    return i;
  };
  let index = open();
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
  const proof = (ids = [...seqs.keys()]) => index.proof(ids.map((id) => ({ id, cuts: cuts.get(id) ?? [] })), live)!;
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
  // Started again, with `sql` done to it before and after by something else.
  const reopen = (sql = '', after = '') => {
    index.db.exec(sql);
    index.close();
    o.index = index = open();
    index.db.exec(after);
  };
  const o = { index, reopen, file, add, read, send, put, proof, said, cuts, seqs, threadsDir, live: () => live, drop: (gone: (p: Period) => boolean) => void (live = live.filter((s) => !gone(s))) };
  return o;
}
type SetUp = ReturnType<typeof setUp>;
const WELL = [[], [], 0];

const CASES: [string, unknown[], (o: SetUp) => void][] = [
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
  ['its file changed in the middle, its length the same: all of it', [['1 unread all'], [], 0], (o) => {
    o.add(A, ago(4), user('x'.repeat(50_000)), user('middle'), user('x'.repeat(50_000)));
    o.read(A);
    o.send(A);
    o.put();
    assert.deepEqual(o.said(), WELL);
    fs.writeFileSync(o.file(A), fs.readFileSync(o.file(A), 'utf8').replace('middle', 'riddle'));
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
  ['a tool still running, and the clock set back since: from what that left dated before it', [['1 tool 8'], [], 0], (o) => (o.add(A, ago(4), call('r')), o.add(A, ago(8), user('during')), o.read(A), o.send(A, 3))],
  ['a tool still running, begun with the clock set back: from then', [['1 tool 8'], [], 0], (o) => (o.add(A, ago(8), call('r')), o.read(A), o.send(A, 3))],
  ['written over in place, and longer: all of it', [['1 unread all'], [], 0], (o) => fs.writeFileSync(o.file(A), `${fs.readFileSync(o.file(A), 'utf8').replace('mid', 'dim')}x`)],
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
  // Its hours made again from their day (takeDays): the same.
  o.put();
  o.add(A, ago(5.6), user('v'));
  o.read(A);
  o.send(A);
  assert.deepEqual(o.said(), [[], [[5.6, 5.5]], 0]);
  o.reopen('DELETE FROM dirt_hour');
  assert.ok(o.proof().gaps.some((g) => g.from <= ago(6.5) && g.to >= ago(5.5)));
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

test("what a search in Convex may miss: what an hour's segment lacks stays not known, once an older runner has touched it, when something later is taken out of that segment", () => {
  for (const [older, from] of [['', 6.2], ['DELETE FROM gap_hour', 6.5], ['UPDATE gap_hour SET dseq = dseq - 1, lo = 9e15', 6.5]] as const) {
    const o = setUp();
    o.add(B, ago(0.3), user('out soon'));
    o.read(B);
    o.send(B);
    o.put();
    // Convex still has only the segment from when 6.5 hours ago was the last part, and nothing after it.
    const live = o.live();
    const open = { id: 'open', t0: ago(6.5), t1: null, buildSeq: 2 };
    live.splice(0, live.length, ...live.filter((s) => s.t0 < ago(6.5)), open);
    const { value } = o.index.db.prepare("SELECT value FROM meta WHERE key = 'builtAt'").get() as { value: string };
    o.index.db.prepare("UPDATE meta SET value = ? WHERE key = 'builtAt'").run(JSON.stringify({ ...JSON.parse(value), open: ago(0.1) }));
    o.add(A, ago(6.2), user('since'));
    o.read(A);
    o.send(A);
    o.index.db.exec(older);
    const gap = () => o.proof().gaps.find((g) => g.from >= ago(6.5) && g.from < ago(5.5));
    assert.deepEqual(gap(), { from: ago(from), to: ago(5.5) }, older);
    o.index.catchUp(B, [{ from: 4, to: 4 }]);
    o.index.dropsReach(live);
    assert.equal((o.index.db.prepare('SELECT kind FROM dirt_hour WHERE hour = ?').get(ago(6.5) / HOUR) as { kind: string }).kind, 'drop', 'noted there');
    assert.deepEqual(gap(), { from: ago(from), to: ago(5.5) }, `${older}, then a drop`);
    o.index.close();
  }
});

test('what a search in Convex may miss: worked out a part at a time when it takes long, and as if from the start each time', () => {
  const o = setUp();
  o.index.db.exec('UPDATE threads SET sent = 1');
  const known = [A, B].map((id) => ({ id, cuts: [] }));
  const whole = o.proof();
  assert.deepEqual(whole.threads.map((t) => t.why), ['sending', 'sending']);
  (o.index as unknown as { firsts: Map<string, unknown> }).firsts.clear();
  // Two threads to look at, and no time for more than one.
  assert.equal(o.index.proof(known, o.live(), 0), undefined);
  assert.deepEqual(o.index.proof(known, o.live(), 0), whole);
  // Nothing read again when nothing has changed, and only what's new when that's all that has.
  assert.deepEqual(o.index.proof(known, o.live(), -1), whole);
  o.add(A, ago(11), user('earlier'));
  o.read(A);
  assert.equal(o.index.proof(known, o.live(), -1), undefined);
  assert.deepEqual(o.said()[0], ['1 sending 11', '2 sending 6']);
  o.add(A, ago(3.5), user('later'));
  o.read(A);
  assert.deepEqual(o.said()[0], ['1 sending 11', '2 sending 6']);
  // Taken out again.
  o.cuts.set(A, [{ from: 4, to: 4 }]);
  o.read(A);
  assert.deepEqual(o.said()[0], ['1 sending 6', '2 sending 6']);
  // With none of a thread sent, its rows aren't read at all: the earliest is kept, unless an older runner has read on in it.
  o.index.db.exec('UPDATE threads SET sent = -1');
  assert.deepEqual(o.index.proof(known, o.live(), -1)!.threads.map((t) => (NOW - t.from) / HOUR), [11, 10]);
  o.reopen(`UPDATE threads SET low_at = 1 WHERE id = '${A}'`);
  assert.deepEqual(o.said()[0], ['1 sending all', '2 sending 10']);
  o.add('3', ago(4), { type: 'turn.completed', turnId: 't' });
  o.read('3');
  assert.deepEqual(o.said(['3'])[0], []);
  o.add('3', ago(4), user('x'));
  o.read('3');
  assert.deepEqual(o.said(['3'])[0], ['3 sending 4']);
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
  assert.deepEqual(lines({ lost: 2 }), [`all text to ${at(NOW)} is in it (2 events only in part)`]);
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
      const a = o.index.search({ query, mode: 'exact', all: [{ id: A, cuts: [] }, { id: B, cuts: [] }], ...more });
      return formatSearch(a, { query, mode: 'exact', scoped: 'only' in more || 'since' in more || 'until' in more, thread: (id) => (id === A || id === B ? meta(id) : undefined), scrub: (s) => s });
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
    assert.doesNotMatch(formatSearch(o.index.search({ query: 'nowhere' }), { query: 'nowhere', mode: 'ranked', thread: (id) => (id === B ? meta(B) : undefined), scrub: (s) => s }), /A match may be missing/);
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

// What an answer over A and B says at its end, of a search for a word in every thread they have, or only some or some dates.
function ends(o: SetUp, query: string, more: object = {}): string {
  const all = [...o.seqs.keys()].map((id) => ({ id, cuts: o.cuts.get(id) ?? [] }));
  const a = o.index.search({ query, mode: 'exact', all, ...more });
  const said = formatSearch(a, { query, mode: 'exact', scoped: 'only' in more || 'since' in more || 'until' in more, thread: (id) => (o.seqs.has(id) ? meta(id) : undefined), scrub: (s) => s });
  return said.split('\n').at(-1)!.replace(/ Only this computer's.*/, '');
}

test("search_threads says only that there are some of the events not indexed whole, when other threads answer it", () => {
  const o = setUp([call('r'), result('r', 'start', { truncated: true, blobPath: 'r.txt' })]);
  o.add(B, ago(4), user('here'));
  o.read(B);
  assert.equal(ends(o, 'here'), 'Every thread here is indexed, but some have text indexed only in part.');
  assert.match(ends(o, 'nowhere'), /^A match may be missing from 1 long output/);
  // With a tool still running too, and one not all indexed.
  o.add(A, ago(3), call('s'));
  o.read(A);
  assert.equal(ends(o, 'here'), 'Every thread here is indexed, but some have tools still running or text indexed only in part.');
  o.add(B, ago(3), user('more'));
  assert.equal(ends(o, 'here'), '1 thread is still being indexed (22222222), so a match may be missing. Some threads have tools still running or text indexed only in part.');
  o.read(B);
  // Of a thread shown, that it's one; of others, still that there are some.
  o.add(B, ago(3), call('q'), result('q', 'x', { truncated: true }));
  o.read(B);
  assert.equal(ends(o, 'here'), 'A match may be missing from 1 event cut short as it was written (in 22222222). Some threads have tools still running or text indexed only in part.');
  o.index.close();
});

test("an output that can't be cut into pieces is said, on search_threads and in tb status's count", () => {
  const o = setUp();
  // The scrub makes a run of k one k, so no place in one can be cut.
  fs.writeFileSync(path.join(o.threadsDir, A, 'blobs', 'r.txt'), 'k'.repeat(6 * 1024 * 1024));
  o.add(A, ago(4), call('r'), result('r', 'x', { truncated: true, blobPath: 'r.txt' }));
  o.read(A);
  const lost = () => o.index.search({ query: 'nowhere' }).lost;
  assert.deepEqual(lost(), [{ threadId: A, why: 'cut', n: 1 }]);
  assert.equal(o.proof().lost, 1);
  // Kept by a rebuild from before there were notes: its text says so.
  o.reopen("DELETE FROM lost; UPDATE rows SET vm = 1; UPDATE meta SET value = 'old' WHERE key = 'format'");
  fs.rmSync(path.join(o.threadsDir, A, 'blobs', 'r.txt'));
  o.read(A);
  assert.deepEqual(lost(), [{ threadId: A, why: 'cut', n: 1 }]);
  o.index.close();
});

const big = 'z'.repeat(16 * 1024);
const SHORT: [string, Record<string, unknown>[], number][] = [
  ["a tool's result", [call('r'), result('r', 'start', { truncated: true })], 1],
  ['what a command run from the app printed', [{ type: 'action.run', command: 'make', output: 'start', truncated: true, exitCode: 0 }], 1],
  ["a call's input", [{ ...call('r'), name: 'Write', input: { content: `${big}\n[truncated]` } }, result('r', 'done')], 1],
  ['one deep in it', [{ ...call('r'), input: { edits: [{ text: 'x' }, { text: `${big}\n[truncated]` }] } }, result('r', 'done')], 1],
  ["nothing: text that only says so, or is as long", [{ ...call('r'), input: { content: 'echo\n[truncated]', other: `${big}x` } }, result('r', 'done')], 0],
];
for (const [what, events, n] of SHORT)
  test(`search_threads says what was cut short as it was written: ${what}`, () => {
    const o = setUp(events);
    assert.equal(ends(o, 'nowhere'), n ? 'A match may be missing from 1 event cut short as it was written (in 11111111).' : 'Every thread here is indexed.');
    assert.equal(o.proof().lost, n);
    o.index.close();
  });

test("search_threads says a long command and what it printed are left out, as neither can be checked", () => {
  const o = setUp([call('r', `${big}\n[truncated]`), result('r', 'printed')]);
  assert.equal(ends(o, 'printed'), 'A match may be missing from 2 commands or outputs left out as the command was too long to check for secrets (in 11111111).');
  // Not one that's withheld as it may show a secret: it's never to be found.
  o.add(B, ago(3), call('s', 'cat .env'), result('s', 'printed'));
  o.read(B);
  assert.equal(o.proof().lost, 2);
  o.index.close();
});

test("an event the check for secrets fails on is left out, and that's said", () => {
  const o = setUp([user('checkfails'), user('fine')]);
  assert.equal(ends(o, 'checkfails'), 'A match may be missing from 1 event left out as the check for secrets failed (in 11111111).');
  assert.match(ends(o, 'fine'), /in 11111111/);
  assert.equal(o.index.search({ query: 'fine' }).threads.length, 1);
  // One put in twice: noted once, as it was the second time.
  assert.equal(o.proof().lost, 1);
  o.index.close();
});

test('the index built again: what it kept of an event is still noted as not whole, and one it could not put back is too', () => {
  const o = setUp([call('r'), result('r', 'start', { truncated: true, blobPath: 'r.txt' }), user('kept')]);
  const lost = () => o.index.search({ query: 'nowhere' }).lost;
  const was = [{ threadId: A, why: 'blob', n: 1 }];
  assert.deepEqual(lost(), was);
  // The rows of A kept as they were, but one of 'mid' that won't inflate; its file there now, which isn't read.
  const again = (more = '') => o.reopen(`UPDATE rows SET vm = 1; UPDATE meta SET value = 'old' WHERE key = 'format';`, more);
  fs.writeFileSync(path.join(o.threadsDir, A, 'blobs', 'r.txt'), 'start and end');
  again();
  // And again before A is read.
  again(`UPDATE kept_text SET bad = 1 WHERE id = '${A}' AND seq = 2`);
  assert.equal(lost(), undefined);
  o.read(A);
  assert.deepEqual(lost(), [{ threadId: A, why: 'check', n: 1 }, ...was]);
  o.read(B);
  o.reopen();
  assert.equal((o.index.db.prepare('SELECT count(*) AS n FROM kept_lost').get() as { n: number }).n, 0);
  assert.equal(lost()?.length, 2);
  o.index.close();
});

test("what an older runner's index takes out goes from the notes of what isn't whole at the next start, and only this runner's threads are counted", () => {
  const lossy = (r: string) => [call(r), result(r, 'start', { truncated: true, blobPath: 'r.txt' })];
  const o = setUp([...lossy('r'), ...lossy('s'), ...Array.from({ length: 201 }, (_, k) => call(`q${k}`)), result('q0', 'late'), { type: 'turn.completed', turnId: 't' }]);
  o.add(B, ago(4), ...lossy('t'));
  o.read(B);
  assert.deepEqual([o.proof().lost, o.proof([A]).lost, o.proof([B]).lost], [5, 4, 1]);
  // It cuts one of A's results and the calls that had no row, and drops B: its notes stay, as it knows nothing of them.
  const notes = o.index.db.prepare('SELECT id, ts FROM lost').all() as { id: number; ts: number }[];
  o.cuts.set(A, [{ from: 7, to: 300 }]);
  o.read(A);
  o.index.drop(B);
  o.seqs.delete(B);
  assert.equal(o.proof().lost, 1);
  for (const { id, ts } of notes) o.index.db.prepare('INSERT OR REPLACE INTO lost VALUES (?, ?)').run(id, ts);
  assert.equal(o.proof().lost, 4);
  o.reopen();
  assert.equal(o.proof().lost, 1);
  assert.deepEqual(o.index.search({ query: 'nowhere' }).lost, [{ threadId: A, why: 'blob', n: 1 }]);
  o.index.close();
});

test('search_threads says a tool call is still running, when nothing was found or only some threads were asked for, until its turn ends', () => {
  const o = setUp();
  o.add(A, ago(4), user('here'), call('r', 'zebra'));
  o.read(A);
  const open = 'A match may be missing from tool calls still running in 1 thread (in 11111111).';
  for (const more of [{}, { only: [A] }, { since: ago(3) }, { since: ago(4.5), until: ago(3.5) }]) assert.equal(ends(o, 'zebra', more), open);
  assert.equal(ends(o, 'here', { only: [A] }), open);
  assert.equal(ends(o, 'here'), 'Every thread here is indexed, but some have tools still running.');
  // None of the dates asked for are since it began.
  for (const more of [{ only: [B] }, { exclude: [A] }, { until: ago(4) }, { since: ago(7), until: ago(5.5) }]) assert.equal(ends(o, 'zebra', more), 'Every thread here is indexed.');
  // The clock set back as it ran: it may have begun with that.
  o.add(A, ago(8), user('back'));
  o.read(A);
  assert.equal(ends(o, 'zebra', { until: ago(7) }), open);
  assert.equal(ends(o, 'zebra', { until: ago(8.5) }), 'Every thread here is indexed.');
  // Or begun so.
  o.add(A, ago(9), call('s'));
  o.read(A);
  assert.equal(ends(o, 'zebra', { until: ago(8.5) }), open);
  o.add(A, ago(4), { type: 'turn.completed', turnId: 't' });
  o.read(A);
  assert.equal(ends(o, 'nowhere'), 'Every thread here is indexed.');
  o.index.close();
});

test("a search says which of the threads it was to look in aren't indexed as they are on disk", () => {
  const o = setUp();
  const behind = (more: object = {}) => o.index.search({ query: 'mid', all: [{ id: A, cuts: [] }, { id: B, cuts: [] }, { id: '3' }], ...more }).behind;
  assert.equal(behind(), undefined);
  o.add('3', ago(4), user('x'));
  assert.deepEqual(behind(), ['3']);
  o.add(A, ago(4), user('x'));
  assert.deepEqual(behind(), [A, '3']);
  assert.deepEqual(behind({ exclude: [A] }), ['3']);
  o.read(A);
  o.read('3');
  // Something taken out, or put back, since; unless its record can't be read, and that isn't known.
  assert.deepEqual(behind({ all: [{ id: A, cuts: [{ from: 1, to: 1 }] }] }), [A]);
  o.index.catchUp(A, [{ from: 1, to: 1 }]);
  assert.deepEqual([behind({ all: [{ id: A, cuts: [] }] }), behind({ all: [{ id: A }] })], [[A], undefined]);
  // Gone: nothing of it's to be read. There and not to be looked at: not known.
  fs.rmSync(o.file(B));
  assert.equal(behind({ all: [{ id: B, cuts: [] }] }), undefined);
  fs.symlinkSync('events.ndjson', o.file(B));
  assert.deepEqual(behind({ all: [{ id: B, cuts: [] }] }), [B]);
  // No time left to look.
  const late = o.index.search({ query: 'mid', all: [{ id: A, cuts: [] }], deadline: Date.now() - 1000 });
  assert.equal(late.unlooked, true);
  assert.match(formatSearch({ threads: [], words: [], unlooked: true }, { query: 'x', mode: 'ranked', thread: () => undefined, scrub: (t) => t }), /There wasn't time to check that every thread is indexed, so a match may be missing\. Only this/);
  o.index.close();
});

test("whether a search found anything is what it may show: what's missing is said when all it found is hidden, and on a further page isn't said again", () => {
  const a = { threads: [{ threadId: A, cursor: '1', hits: [{ seq: 1, ts: NOW, kind: 'user', snippet: 'x', cursor: 'c' }] }], words: ['x'], lost: [{ threadId: B, why: 'blob' as const, n: 1 }] };
  for (const mode of ['ranked', 'exact'] as const) {
    const say = (more: object) => formatSearch(a, { query: 'x', mode, thread: (id) => meta(id), scrub: (t) => t, ...more });
    assert.match(say({}), /Every thread here is indexed, but some have text indexed only in part\./);
    assert.match(say({ thread: (id: string) => (id === B ? meta(B) : undefined) }), /A match may be missing from 1 long output of which only the start was kept \(in 22222222\)/);
    assert.match(say({ thread: (id: string) => (id === B ? meta(B) : undefined), further: true }), /but some have text/);
    // Nor any of a thread that isn't to be told of.
    assert.match(say({ thread: () => undefined }), /Every thread here is indexed\./);
  }
  const behind = (hidden: (id: string) => boolean) => formatSearch({ threads: [], words: [], behind: [A, B] }, { query: 'x', mode: 'exact', failing: new Set([B]), hidden, thread: (id) => (id === A ? meta(A) : undefined), scrub: (t) => t });
  assert.match(behind(() => false), /1 thread is still being indexed \(11111111\), so a match may be missing\. 1 thread couldn't be indexed and will be tried again\./);
  assert.match(behind((id) => id === B), /\(11111111\), so a match may be missing\. Only/);
  assert.match(behind(() => true), /Every thread here is indexed\./);
});

// ---- this computer's own search, as an agent has it: the runner's side, with its workers

const C = '33333333-cccc-4000-8000-000000000003';
const src = new URL('../../src/', import.meta.url).href;
const ended = { type: 'turn.completed', turnId: 't' };
// A runner's search over a data folder. Its threads are `recs`; `stuck`, those whose record can't be read; `secret`, private ones.
type Mine = { recs: Map<string, IndexedThread>; stuck: Set<string>; secret: Set<string>; asked: string[]; known: KnownValues };
function searchIn(home: string, m: Mine): ArchiveSearch {
  // Its workers' check for secrets fails on some text.
  const script = path.join(home, 'worker.mjs');
  if (!fs.existsSync(script)) fs.writeFileSync(script, `const { KnownValues } = await import('${src}secret-values.ts');\nconst mask = KnownValues.prototype.mask;\nKnownValues.prototype.mask = function (t) {\n  if (t.includes('checkfails')) throw new Error('the check');\n  return mask.call(this, t);\n};\nawait import('${src}archive-worker.ts');\n`);
  return new ArchiveSearch({
    home,
    log: nullLogger,
    on: () => true,
    known: m.known,
    scrub: (t) => t,
    threads: () => [...m.recs.values()],
    thread: (id) => m.recs.get(id),
    ids: () => [...m.recs.keys()],
    stuck: () => [...m.stuck],
    isPrivate: (id) => (m.asked.push(id), m.secret.has(id) ? true : m.stuck.has(id) ? undefined : false),
    script: new URL(`file://${script}`),
  });
}
const mineOf = (ids: string[]): Mine => ({ recs: new Map(ids.map((id) => [id, { ...meta(id), cwd: `/tmp/${id[0]}` }])), stuck: new Set(), secret: new Set(), asked: [], known: new KnownValues({ env: {}, folders: false }) });
const flush = (s: ArchiveSearch) => (s as unknown as { flush: () => Promise<void> }).flush();
// One held, as the runner's tick tries it again.
const tried = (s: ArchiveSearch, id: string) => ((s as unknown as { mark: (id: string) => void }).mark(id), flush(s));
const heard = (s: ArchiveSearch, id: string) => {
  s.notify({ method: 'thread.updated', params: { thread: { id } } });
  s.notify({ method: 'thread.event', params: { threadId: id, event: { type: 'user.message', seq: 1 } } });
};
// What its answer says at the end; none of it found.
async function endOf(s: ArchiveSearch, query: string, more: object = {}): Promise<string> {
  const said = await s.search('another', { query, mode: 'exact', ...more });
  assert.match(said, /^Nothing matches/);
  return said.split('\n').at(-1)!.replace(/ Only this computer's.*/, '');
}
async function until(f: () => Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (await f().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(what);
}
const indexed = async (s: ArchiveSearch) => {
  let said = '';
  await until(async () => /thread here is indexed/.test((said = await s.search('another', { query: 'nowhere' }))), 'all indexed').catch((e) => assert.fail(`${e} ${said}`));
};
const ALL = 'Every thread here is indexed.';
const one = (id: string) => `1 thread is still being indexed (${id.slice(0, 8)}), so a match may be missing.`;

test("search_threads says a thread that's in the index has newer text on disk, whyever it isn't read: not sent yet, its folder not to be read, its record not to be, or let go of by a runner that's draining", async () => {
  const o = setUp();
  o.index.close();
  const m = mineOf([A, B]);
  let shut = '';
  m.known.folderRead = (cwd) => cwd !== shut;
  const s = searchIn(path.dirname(o.threadsDir), m);
  try {
    s.start();
    await indexed(s);
    // Heard of by nobody yet, as in the seconds before it's sent.
    o.add(A, ago(1), user('unheard'));
    assert.equal(await endOf(s, 'unheard'), one(A));
    assert.equal(await endOf(s, 'unheard', { folder: '/tmp/1' }), one(A));
    assert.equal(await endOf(s, 'unheard', { folder: '/tmp/2' }), ALL);
    heard(s, A);
    await flush(s);
    await indexed(s);
    // Held.
    shut = '/tmp/1';
    o.add(A, ago(1), user('heldword'));
    heard(s, A);
    await flush(s);
    assert.equal(await endOf(s, 'heldword'), one(A));
    shut = '';
    await tried(s, A);
    await indexed(s);
    // Its record not to be read: it may be of any folder, and nothing says it isn't private, so it isn't named.
    m.recs.delete(B);
    m.stuck.add(B);
    // Indexed or not, what's in it can't be shown.
    for (const [w, more] of [['mid', { folder: '/tmp/1' }], ['nowhere', {}]] as const) assert.match(await s.search('another', { query: w, mode: 'exact', ...more }), /\n1 thread's record can't be read now, so nothing in it is shown\. Only this/);
    m.stuck.delete(B);
    m.recs.set(B, { ...meta(B), cwd: '/tmp/2' });
    heard(s, B);
    await flush(s);
    await indexed(s);
    // Handed over, and its threads let go of: the next runner may not have read it yet.
    await s.stopWriting();
    m.recs.clear();
    o.add(A, ago(1), user('drained'));
    m.asked.length = 0;
    assert.equal(await endOf(s, 'drained'), one(A));
    // One whose record can't be read is asked about when it's found.
    m.stuck.add(B);
    assert.match(await s.search('another', { query: 'mid', mode: 'exact' }), /\n1 thread is still being indexed \(11111111\), so a match may be missing\. 1 thread's record can't be read now, so nothing in it is shown\./);
    m.stuck.clear();
    m.asked.length = 0;
    assert.equal(await endOf(s, 'drained'), one(A));
    // None of them asked about but what's shown: each is a record read from disk.
    assert.ok(m.asked.every((id) => id === A) && m.asked.length <= 3, m.asked.join());
  } finally {
    await s.close();
  }
});

test("search_threads says what isn't whole on the first page that shows nothing, not on a further one", async () => {
  const o = setUp([call('r'), result('r', 'start', { truncated: true })]);
  o.index.close();
  const s = searchIn(path.dirname(o.threadsDir), mineOf([A, B]));
  try {
    s.start();
    await until(async () => (await endOf(s, 'nowhere')) === 'A match may be missing from 1 event cut short as it was written (in 11111111).', 'all indexed');
    const cursor = /with cursor "([^"]+)"/.exec(await s.search('another', { query: 'mid', mode: 'exact', limit: 1 }))![1]!;
    assert.equal(await endOf(s, 'nowhere', { cursor }), 'Every thread here is indexed, but some have text indexed only in part.');
  } finally {
    await s.close();
  }
});

test("search_threads says a thread couldn't be indexed when only some were asked for, and nothing of a private one", async () => {
  const o = setUp();
  o.index.close();
  fs.mkdirSync(o.file(C), { recursive: true });
  const m = mineOf([A, B, C]);
  const s = searchIn(path.dirname(o.threadsDir), m);
  try {
    s.start();
    const failed = "1 thread couldn't be indexed (33333333) and will be tried again.";
    await until(async () => (await endOf(s, 'nowhere')) === failed, 'failed');
    assert.equal(await endOf(s, 'nowhere', { folder: '/tmp/3' }), failed);
    assert.equal(await endOf(s, 'nowhere', { folder: '/tmp/1' }), ALL);
    // Its file gone since: the index still has it to try again.
    fs.rmdirSync(o.file(C));
    assert.equal(await endOf(s, 'nowhere', { folder: '/tmp/3' }), failed);
    m.secret.add(C);
    assert.equal(await endOf(s, 'nowhere'), ALL);
    assert.ok(!('failing' in s.status()!));
  } finally {
    await s.close();
  }
});

// Words said every way there is, in threads whose folder or record can't be
// read, or that a draining runner let go of, with the index built again, an
// older runner's in between, and things taken out: each is found,
// or the answer says why not, of that thread and of that kind of loss.
for (const seed of (process.env.LOCAL ?? '1,2,3,4').split(',').map(Number))
  test(`search_threads at random: every word said is found, or the answer says what it's missing from (${seed})`, async () => {
    let x = seed * 2654435761;
    const rnd = () => ((x = (Math.imul(x ^ (x >>> 15), 2246822519) + 0x9e3779b9) | 0), ((x ^ (x >>> 13)) >>> 0) / 2 ** 32);
    const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]!;
    const o = setUp();
    o.index.close();
    const home = path.dirname(o.threadsDir);
    fs.mkdirSync(path.join(home, 'archive-search'));
    const dbFile = path.join(home, 'archive-search', 'index.db');
    const ids = [A, B, C];
    o.add(C, ago(9), user('first'));
    // `why`: what the answer says of a word that's indexed as far as it will be; `from`: the seqs it was said with.
    type Word = { id: string; ts: number; why?: RegExp; from: number; to: number };
    const words = new Map<string, Word>();
    const cuts: { id: string; from: number; to: number }[] = [];
    const log: string[] = [];
    let [found, covered, n] = [0, 0, 0];
    const kinds = new Set<string>();
    const say = (id: string) => {
      const ts = ago(12 * rnd());
      const from = o.seqs.get(id)! + 1;
      const w = (why?: RegExp) => (words.set(`w${n}x`, { id, ts, from, to: Infinity, ...(why ? { why } : {}) }), `w${n++}x`);
      const r = `r${n++}`;
      const long = (after: string) => `${'z '.repeat(8192)}${after}`;
      const how = pick(['words', 'words', 'words', 'tool', 'blob', 'gone', 'solid', 'cut', 'action', 'input', 'heredoc', 'fails', 'open', 'ended', 'many']);
      const blob = (text: string) => fs.writeFileSync(path.join(o.threadsDir, id, 'blobs', `${r}.txt`), text);
      // What it was cut to leaves no word of the rest on disk at all.
      const evs: Record<string, () => object[]> = {
        words: () => [user(w())],
        tool: () => [call(r, w()), result(r, w())],
        blob: () => {
          const [start, rest] = [w(), w()];
          blob(`${start} and ${rest}`);
          return [call(r), result(r, start, { truncated: true, blobPath: `${r}.txt` })];
        },
        gone: () => (w(/long outputs? of which only the start/), [call(r), result(r, w(), { truncated: true, blobPath: `${r}.txt` })]),
        solid: () => {
          blob(`${'k'.repeat(5 * 1024 * 1024)} ${w(/too long to index whole/)}`);
          return [call(r), result(r, 'start', { truncated: true, blobPath: `${r}.txt` })];
        },
        cut: () => (w(/cut short/), [call(r), result(r, w(), { truncated: true })]),
        action: () => (w(/cut short/), [{ type: 'action.run', command: w(), output: 'some', truncated: true, exitCode: 0 }]),
        input: () => (w(/cut short/), [{ ...call(r), name: 'Write', input: { content: `${long('').slice(0, 16_384)}\n[truncated]` } }, result(r, w())]),
        heredoc: () => [call(r, long(w(/too long to check/))), result(r, w(/too long to check/))],
        fails: () => [user(`checkfails ${w(/check for secrets failed/)}`)],
        open: () => [call(r, w(/tool calls still running|over 200 were open/))],
        ended: () => [ended],
        many: () => {
          const c = w(/over 200 were open/);
          return [call(r, c), ...Array.from({ length: 200 }, (_, k) => call(`${r}.${k}`)), result(r, w(/over 200 were open/)), ended];
        },
      };
      o.add(id, ts, ...(evs[how]!() as Record<string, unknown>[]));
      // A call open till now has ended with its turn.
      if (how === 'ended' || how === 'many') for (const t of words.values()) if (t.id === id && t.to === Infinity && String(t.why).includes('still running')) (t.why = /over 200 were open/), kinds.add('ended');
      for (const t of words.values()) if (t.id === id && t.to === Infinity) t.to = o.seqs.get(id)!;
      log.push(`${how} in ${id[0]} ${from}-${o.seqs.get(id)}`);
    };
    const m = mineOf(ids);
    let shut = '';
    m.known.folderRead = (cwd) => cwd !== shut;
    let s = searchIn(home, m);
    // One that's draining, whose threads the other now has.
    let old: ArchiveSearch | undefined;
    const rec = (id: string): IndexedThread => ({ ...meta(id), cwd: `/tmp/${id[0]}`, rewinds: cuts.filter((c) => c.id === id) });
    const update = async (id: string) => (m.recs.has(id) && m.recs.set(id, rec(id)), heard(s, id), rnd() < 0.7 && (await flush(s)));
    const look = async (side: ArchiveSearch, w: string, t: Word) => {
      const at = pick([{}, { folder: `/tmp/${t.id[0]}` }, { since: new Date(t.ts - 1000).toISOString(), until: new Date(t.ts + 1000).toISOString() }]);
      const said = await side.search('another', { query: w, mode: 'exact', ...at });
      if (cuts.some((c) => c.id === t.id && c.from <= t.from && t.to <= c.to)) return;
      if (said.startsWith('Events holding')) return void found++;
      const end = said.split('\n').at(-1)!;
      const id = t.id.slice(0, 8);
      // Behind, by its name; or its record can't be read.
      const behind = m.stuck.has(t.id) ? /thread(?:'s record|s' records) can't be read now/.test(end) : new RegExp(`indexed \\([^)]*${id}`).test(end);
      const partly = /A match may be missing from (.*?) \(in ([^)]*)\)/.exec(end);
      const lost = Boolean(t.why && partly && t.why.test(partly[1]!) && partly[2]!.includes(id));
      assert.ok(behind || lost, `${w} of ${id} (${t.from}, ${t.why}) not found, and not said (${JSON.stringify(at)}): ${end}\n${log.join('\n')}`);
      kinds.add(behind ? 'behind' : /[a-z]+ [a-z]+/.exec(String(t.why))![0]);
      covered++;
    };
    try {
      s.start();
      await until(async () => s.status()?.state === 'up', 'up');
      for (let i = 0; i < 45; i++) {
        for (let k = 0; k < 1 + 3 * rnd(); k++) say(pick(ids));
        if (rnd() < 0.8) await update(pick(ids));
        if (rnd() < 0.15) (shut = shut ? '' : `/tmp/${pick(ids)[0]}`), log.push(`shut ${shut}`);
        if (rnd() < 0.15) {
          const id = pick(ids);
          if (m.stuck.delete(id)) m.recs.set(id, rec(id));
          else (m.recs.delete(id), m.stuck.add(id));
          log.push(`stuck ${[...m.stuck].map((y) => y[0])}`);
        }
        if (rnd() < 0.12 && words.size) {
          const t = pick([...words.values()]);
          cuts.push({ id: t.id, from: t.from, to: t.to });
          log.push(`out ${t.id[0]} ${t.from}-${t.to}`);
          await update(t.id);
        }
        const how = rnd();
        if (how < 0.08 && !old) {
          old = s;
          await old.stopWriting();
          s = searchIn(home, m);
          s.start();
          log.push('handed over');
        } else if (how < 0.2) {
          await old?.close();
          old = undefined;
          if (how > 0.12) {
            await s.close();
            if (how < 0.16) {
              const db = new DatabaseSync(dbFile);
              db.exec("UPDATE rows SET vm = 1 WHERE id % 3 = 0; UPDATE meta SET value = 'old' WHERE key = 'format'");
              db.close();
              log.push('built again');
            } else {
              // An older runner reads one, and takes out what's cut in it, knowing nothing of the notes.
              const index = new ArchiveIndex({ dbFile, threadsDir: o.threadsDir, scrub: (t) => (t.includes('checkfails') ? assert.fail('the check') : t), holdMs: 0 });
              index.noteValues([]);
              const notes = index.db.prepare('SELECT id, ts FROM lost').all() as { id: number; ts: number }[];
              const id = pick(ids);
              while (!index.catchUp(id, rec(id).rewinds as Cut[], 1000).done);
              for (const y of notes) index.db.prepare('INSERT OR REPLACE INTO lost VALUES (?, ?)').run(y.id, y.ts);
              index.close();
              log.push(`an older runner read ${id[0]}`);
            }
            s = searchIn(home, m);
            s.start();
          }
          await until(async () => s.status()?.state === 'up', 'up again');
        }
        const all = [...words];
        for (const [w, t] of [...all.slice(-3), ...Array.from({ length: 4 }, () => pick(all))]) for (const side of old ? [s, old] : [s]) await look(side, w, t);
      }
      // In the end, all of them read: said of nothing but what isn't whole.
      await old?.close();
      old = undefined;
      shut = '';
      m.stuck.clear();
      for (const id of ids) {
        m.recs.set(id, rec(id));
        await tried(s, id);
      }
      await until(async () => !/being indexed/.test(await s.search('another', { query: 'nowhere', mode: 'exact' })), 'all read');
      for (const [w, t] of words) await look(s, w, t);
      for (const id of ids) {
        const left = [...words.values()].filter((t) => t.id === id && t.why && !cuts.some((c) => c.id === id && c.from <= t.from && t.to <= c.to));
        if (!left.length) assert.doesNotMatch(await endOf(s, 'nowhere', { folder: `/tmp/${id[0]}` }), /A match may be missing from (?!tool calls still)/, log.join('\n'));
      }
      assert.ok(found > 50 && covered > 50 && kinds.size > 4, `${found} found, ${covered} covered: ${[...kinds].join(', ')}`);
    } finally {
      await old?.close();
      await s.close();
    }
  });
