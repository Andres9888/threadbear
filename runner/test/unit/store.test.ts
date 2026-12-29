import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventLog, HELD_MAX_BYTES, ThreadStore, type ThreadRecord } from '../../src/store.ts';
import { ensureHome, readToken, paths } from '../../src/config.ts';
import type { PersistedEvent } from '../../src/protocol.ts';
import { fullDisk } from '../helpers/full-disk.ts';
import { tmpDir } from '../helpers/tmp.ts';
// NTFS has no modes: a file in the user's profile is already private to them (chmodSafe in src/platform.ts).
import { IS_WINDOWS } from '../helpers/platform.ts';

function ev(seq: number, text = `m${seq}`): PersistedEvent {
  return { seq, ts: '2026-10-26T00:00:00.000Z', threadId: 't1', type: 'system.note', text };
}

test('event log appends with gapless seq and reads any range', () => {
  const file = path.join(tmpDir(), 'events.ndjson');
  const log = new EventLog(file);
  assert.equal(log.lastSeq, 0);
  for (let i = 1; i <= 50; i++) log.append(ev(i, `note ${i} ünïcødé`));
  assert.equal(log.lastSeq, 50);
  assert.deepEqual(
    log.read(10, 12).map((e) => e.seq),
    [10, 11, 12],
  );
  assert.equal(log.read(50, 999).length, 1);
  assert.equal(log.read(51, 60).length, 0);
  assert.equal((log.read(7, 7)[0] as { text: string }).text, 'note 7 ünïcødé');
  assert.throws(() => log.append(ev(52)), /out of order/);
  // A fresh instance rebuilds the index from the file.
  const again = new EventLog(file);
  assert.equal(again.lastSeq, 50);
  assert.deepEqual(again.read(1, 50).map((e) => e.seq), Array.from({ length: 50 }, (_, i) => i + 1));
});

test('a half-written last line from a crash is dropped on load', () => {
  const file = path.join(tmpDir(), 'events.ndjson');
  const log = new EventLog(file);
  log.append(ev(1));
  log.append(ev(2));
  fs.appendFileSync(file, '{"seq":3,"ts":"2026-10-2');
  const again = new EventLog(file);
  assert.equal(again.lastSeq, 2);
  again.append(ev(3));
  assert.deepEqual(new EventLog(file).read(1, 3).map((e) => e.seq), [1, 2, 3]);
});

// Opening a log reads only its end (the index waits for the first read),
// since reading every log in full held each restart back 1.5 to 2 s.
test('a log opened from its tail appends and reads as one read in full would', () => {
  const file = path.join(tmpDir(), 'events.ndjson');
  const first = new EventLog(file);
  for (let i = 1; i <= 5; i++) first.append(ev(i));
  const again = new EventLog(file);
  assert.equal(again.lastSeq, 5);
  // Appends before the index is built, then a read that builds it.
  again.append(ev(6));
  assert.throws(() => again.append(ev(8)), /out of order/);
  assert.deepEqual(again.read(4, 99).map((e) => e.seq), [4, 5, 6]);
  // Appends after it is built land in it too.
  again.append(ev(7));
  assert.deepEqual(again.read(6, 7).map((e) => e.seq), [6, 7]);
  assert.equal(new EventLog(file).lastSeq, 7);
});

test('a log whose last line is longer than the tail, or not an event, is read in full', () => {
  const file = path.join(tmpDir(), 'events.ndjson');
  const log = new EventLog(file);
  log.append(ev(1));
  log.append(ev(2, 'x'.repeat(200_000)));
  const again = new EventLog(file);
  assert.equal(again.lastSeq, 2);
  assert.equal((again.read(2, 2)[0] as { text: string }).text.length, 200_000);
  // A corrupt last line still counts as a line, as before.
  fs.appendFileSync(file, 'not json\n');
  assert.equal(new EventLog(file).lastSeq, 3);
  // A half line after a long one is still cut off.
  fs.appendFileSync(file, '{"seq":4,"ts":"2026-10-2');
  const cut = new EventLog(file);
  assert.equal(cut.lastSeq, 3);
  assert.ok(fs.readFileSync(file, 'utf8').endsWith('not json\n'));
  // A damaged log whose last seq isn't its line count reads what's there.
  fs.writeFileSync(file, [ev(1), ev(2), ev(10)].map((e) => JSON.stringify(e)).join('\n') + '\n');
  const odd = new EventLog(file);
  assert.equal(odd.lastSeq, 10);
  assert.deepEqual(odd.read(1, 10).map((e) => e.seq), [1, 2, 10]);
  assert.equal(odd.lastSeq, 3);
  // An empty file and a missing one are empty logs.
  fs.writeFileSync(file, '');
  assert.equal(new EventLog(file).lastSeq, 0);
  assert.equal(new EventLog(path.join(tmpDir(), 'none.ndjson')).lastSeq, 0);
});

test('thread store saves atomically and loads every thread', () => {
  const home = tmpDir();
  ensureHome(home);
  const store = new ThreadStore(home);
  const rec = {
    id: 'abc',
    title: 't',
    cwd: '/tmp',
    accountId: 'claude-main',
    provider: 'claude',
    permissionMode: 'full',
    status: 'idle',
    createdAt: 'x',
    updatedAt: 'x',
    lastActivityAt: 'x',
    preview: '',
    lastSeq: 0,
    lastSeenSeq: 0,
    lastTurnCompletedSeq: 0,
    queue: [],
    pendingApprovals: [],
  } as ThreadRecord;
  store.create(rec);
  assert.ok(fs.existsSync(path.join(home, 'threads', 'abc', 'media')));
  assert.ok(fs.existsSync(path.join(home, 'threads', 'abc', 'blobs')));
  rec.title = 'renamed';
  store.save(rec);
  const leftovers = fs.readdirSync(path.join(home, 'threads', 'abc')).filter((f) => f.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
  const { records: loaded, broken } = new ThreadStore(home).loadAll();
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].title, 'renamed');
  assert.deepEqual(broken, []);
});

// A box makes its thread again under the id it had when it has none loaded.
test('create never writes over a record that is on disk, readable or not; one that is no record is kept aside', () => {
  const home = tmpDir();
  ensureHome(home);
  const store = new ThreadStore(home);
  const rec = { id: 'abc', title: 'kept', cwd: '/tmp', queue: [], pendingApprovals: [] } as unknown as ThreadRecord;
  store.create(rec);
  const dir = path.join(home, 'threads', 'abc');
  const file = path.join(dir, 'thread.json');
  const text = fs.readFileSync(file, 'utf8');
  assert.throws(() => store.create({ ...rec, title: 'fresh' }), /nothing was written over it/);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
  // Can't be read: a folder in its place, whoever runs this.
  fs.renameSync(file, `${file}.was`);
  fs.mkdirSync(file);
  assert.throws(() => store.create({ ...rec, title: 'fresh' }), /nothing was written over it/);
  assert.ok(fs.statSync(file).isDirectory());
  fs.rmdirSync(file);
  fs.writeFileSync(file, '{"id":');
  store.create({ ...rec, title: 'fresh' });
  assert.equal(store.load('abc')!.title, 'fresh');
  const aside = fs.readdirSync(dir).filter((f) => f.includes('unreadable'));
  assert.deepEqual(aside.map((f) => fs.readFileSync(path.join(dir, f), 'utf8')), ['{"id":']);
});

// A handover lets go of every idle thread at once; rewriting and fsyncing
// each unchanged thread.json held a restart back 5.5 s (12 Nov).
test('saveIfChanged leaves an unchanged thread.json alone and writes a changed or missing one', () => {
  const home = tmpDir();
  ensureHome(home);
  const store = new ThreadStore(home);
  const rec = { id: 'abc', title: 't', cwd: '/tmp', accountId: 'claude-main', provider: 'claude', permissionMode: 'full', status: 'idle', createdAt: 'x', updatedAt: 'x', lastActivityAt: 'x', preview: '', lastSeq: 0, lastSeenSeq: 0, lastTurnCompletedSeq: 0, queue: [], pendingApprovals: [] } as ThreadRecord;
  store.create(rec);
  const file = path.join(home, 'threads', 'abc', 'thread.json');
  const ino = fs.statSync(file).ino;
  assert.equal(store.saveIfChanged(rec), false);
  // Not even renamed over: the same file.
  assert.equal(fs.statSync(file).ino, ino);
  rec.title = 'renamed';
  assert.equal(store.saveIfChanged(rec), true);
  assert.equal(new ThreadStore(home).load('abc')?.title, 'renamed');
  fs.rmSync(file);
  assert.equal(store.saveIfChanged(rec), true);
  assert.equal(new ThreadStore(home).load('abc')?.title, 'renamed');
});

test('data dir layout and a 0600 token', () => {
  const home = tmpDir();
  ensureHome(home);
  for (const d of ['threads', 'inbox', 'run', 'secrets']) assert.ok(fs.statSync(path.join(home, d)).isDirectory());
  const mode = fs.statSync(paths.token(home)).mode & 0o777;
  if (!IS_WINDOWS) assert.equal(mode, 0o600);
  if (!IS_WINDOWS) assert.equal(fs.statSync(paths.secrets(home)).mode & 0o777, 0o700);
  const token = readToken(home);
  assert.ok(token.length >= 40);
  ensureHome(home);
  assert.equal(readToken(home), token, 'token is kept across starts');
});

test('events held while the disk is full are read back in order, then saved in order', () => {
  const file = path.join(tmpDir(), 'events.ndjson');
  const log = new EventLog(file);
  log.append(ev(1));
  const disk = fullDisk(file);
  try {
    log.append(ev(2), { hold: true });
    log.append(ev(3), { hold: true });
    assert.equal(log.lastSeq, 3);
    assert.equal(log.holding, 2);
    assert.deepEqual(log.read(1, 3), [ev(1), ev(2), ev(3)]);
    assert.deepEqual(log.read(3, 3), [ev(3)]);
    assert.deepEqual(new EventLog(file).read(1, 9), [ev(1)], 'nothing half written');
    // What must be on disk before anything acts on it still says it isn't.
    assert.throws(() => log.append(ev(4)), /ENOSPC/);
    assert.throws(() => log.saveHeld(), /ENOSPC/);
    assert.equal(log.lastSeq, 3);
    disk.on = false;
    log.append(ev(4));
    assert.equal(log.holding, 0);
  } finally {
    disk.restore();
  }
  assert.deepEqual(log.read(1, 4), [1, 2, 3, 4].map((n) => ev(n)));
  assert.deepEqual(new EventLog(file).read(1, 4), [1, 2, 3, 4].map((n) => ev(n)));
});

test('only a full disk holds events, and only up to a limit', () => {
  const file = path.join(tmpDir(), 'events.ndjson');
  const log = new EventLog(file);
  let disk = fullDisk(file, 'EACCES');
  try {
    assert.throws(() => log.append(ev(1), { hold: true }), /EACCES/);
  } finally {
    disk.restore();
  }
  disk = fullDisk(file);
  try {
    log.append(ev(1, 'x'.repeat(HELD_MAX_BYTES - 1000)), { hold: true });
    assert.throws(() => log.append(ev(2, 'y'.repeat(2000)), { hold: true }), /ENOSPC/);
    assert.equal(log.lastSeq, 1);
  } finally {
    disk.restore();
  }
});

test('an append that fails leaves no half line behind for the next one', () => {
  const home = tmpDir();
  const file = path.join(home, 'events.ndjson');
  const log = new EventLog(file);
  log.append({ seq: 1, ts: '2026-10-26T00:00:00.000Z', threadId: 't', type: 'system.note', text: 'one' } as any);
  const size = fs.statSync(file).size;
  // A disk-full write that gets part way, then fails.
  const real = fs.appendFileSync;
  (fs as any).appendFileSync = (f: string, data: Buffer) => {
    real(f, data.subarray(0, 10));
    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
  };
  try {
    assert.throws(() => log.append({ seq: 2, ts: '2026-10-26T00:00:01.000Z', threadId: 't', type: 'system.note', text: 'two' } as any), /ENOSPC/);
  } finally {
    (fs as any).appendFileSync = real;
  }
  assert.equal(fs.statSync(file).size, size, 'cut back to the last whole line');
  log.append({ seq: 2, ts: '2026-10-26T00:00:01.000Z', threadId: 't', type: 'system.note', text: 'two' } as any);
  assert.deepEqual(new EventLog(file).read(1, 2).map((e: any) => e.text), ['one', 'two']);
});

// Quality review, 28 Dec 2026: a log that couldn't be read just then was taken
// as empty, and an append that then failed cut all of it away.
function failing<K extends 'openSync' | 'readdirSync' | 'readFileSync' | 'appendFileSync' | 'truncateSync'>(names: K[], code: string, run: () => void): void {
  const real = names.map((n) => fs[n]);
  const fail = () => {
    throw Object.assign(new Error(code), { code });
  };
  Object.assign(fs, Object.fromEntries(names.map((n) => [n, fail])));
  try {
    run();
  } finally {
    Object.assign(fs, Object.fromEntries(names.map((n, i) => [n, real[i]])));
  }
}

test('a log that is there but cannot be read is never taken as empty, or cut', () => {
  const home = tmpDir();
  const store = new ThreadStore(home);
  fs.mkdirSync(store.threadDir('t1'), { recursive: true });
  const file = path.join(store.threadDir('t1'), 'events.ndjson');
  for (let i = 1; i <= 3; i++) store.log('t1').append(ev(i));
  const whole = fs.readFileSync(file, 'utf8');
  store.forget('t1');
  for (const code of ['EMFILE', 'EIO', 'EACCES']) {
    failing(['openSync', 'readFileSync'], code, () => assert.throws(() => store.log('t1'), new RegExp(code)));
    // Read again, not kept as it was then.
    assert.equal(store.log('t1').lastSeq, 3);
    failing(['appendFileSync'], 'ENOSPC', () => assert.throws(() => store.log('t1').append(ev(4)), /ENOSPC/));
    assert.equal(fs.readFileSync(file, 'utf8'), whole);
    store.forget('t1');
  }
  // One opened from its tail, whose first read in full fails.
  const log = store.log('t1');
  failing(['openSync', 'readFileSync'], 'EMFILE', () => assert.throws(() => log.read(1, 3), /EMFILE/));
  failing(['appendFileSync'], 'ENOSPC', () => assert.throws(() => log.append(ev(4)), /ENOSPC/));
  assert.equal(fs.readFileSync(file, 'utf8'), whole);
  log.append(ev(4));
  assert.deepEqual(log.read(1, 9).map((e) => e.seq), [1, 2, 3, 4]);
});

test('a failed append never cuts whole lines written by someone else, nor writes onto half of one', () => {
  const file = path.join(tmpDir(), 'events.ndjson');
  const log = new EventLog(file);
  log.append(ev(1));
  new EventLog(file).append(ev(2));
  fs.appendFileSync(file, '{"seq":3,"ts');
  failing(['appendFileSync'], 'EIO', () => assert.throws(() => log.append(ev(2)), /EIO/));
  assert.equal(log.lastSeq, 2);
  log.append(ev(3));
  assert.deepEqual(new EventLog(file).read(1, 9).map((e) => e.seq), [1, 2, 3]);
  // Half a line that can't be cut off, then a whole one and another half.
  fs.appendFileSync(file, '{"seq":4');
  failing(['appendFileSync', 'truncateSync'], 'ENOSPC', () => assert.throws(() => log.append(ev(4)), /ENOSPC/));
  fs.appendFileSync(file, '}\n{"seq":5,"ts');
  const held = fs.readFileSync(file, 'utf8');
  failing(['truncateSync'], 'ENOSPC', () => assert.throws(() => log.append(ev(4)), /couldn't be cut off/));
  assert.equal(fs.readFileSync(file, 'utf8'), held);
  log.append(ev(5));
  assert.deepEqual(new EventLog(file).read(1, 9).map((e) => e.seq), [1, 2, 3, 4, 5]);
});

test('a threads folder that is there but cannot be listed stops the start, rather than loading none', () => {
  const store = new ThreadStore(tmpDir());
  assert.deepEqual(store.loadAll().records, [], 'none yet is none');
  fs.mkdirSync(paths.threads(store.home), { recursive: true });
  failing(['readdirSync'], 'EIO', () => assert.throws(() => store.loadAll(), /EIO/));
});
