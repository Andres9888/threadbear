import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteFileSync } from '../../src/fsutil.ts';
import type { PersistedEvent } from '../../src/protocol.ts';
import { SpareRoom, useSpareRoom, withSpareRoom, type SpareRoomOptions } from '../../src/spare-room.ts';
import { acquireLock } from '../../src/lock.ts';
import { EventLog, ThreadStore, type ThreadRecord } from '../../src/store.ts';
import { makeHarness, tick } from '../helpers/fakes.ts';
import { fullDisk } from '../helpers/full-disk.ts';
import { tmpDir } from '../helpers/tmp.ts';

const GB = 1024 ** 3;
const ev = (seq: number, text = 'hi') => ({ seq, ts: '2026-12-28T00:00:00.000Z', threadId: 't', type: 'system.note', text }) as unknown as PersistedEvent;
const enospc = () => Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });

async function room(home: string, o: Partial<SpareRoomOptions> = {}) {
  const dir = path.join(home, 'spare-room');
  let told = 0;
  const r = new SpareRoom({ dir, onUsed: () => { told++; }, files: 6, bytes: 64 * 1024, freeBytes: async () => 5 * GB, ...o });
  await r.topUp();
  useSpareRoom(r);
  return { r, dir, left: () => fs.readdirSync(dir).length, told: () => told };
}

test.afterEach(() => useSpareRoom(undefined));

test('on a full disk the log and the record are saved in the spare room, and he is told once', async () => {
  const home = tmpDir();
  const s = await room(home);
  s.r.start();
  await s.r.topUp();
  assert.equal(s.left(), 6);
  const file = path.join(home, 'events.ndjson');
  const record = path.join(home, 'thread.json');
  const log = new EventLog(file);
  log.append(ev(1));
  const disk = fullDisk(home, s.dir);
  try {
    for (let i = 2; i <= 30; i++) {
      log.append(ev(i, 'x'.repeat(3000)));
      atomicWriteFileSync(record, JSON.stringify({ i }));
    }
  } finally {
    disk.restore();
  }
  assert.deepEqual(new EventLog(file).read(1, 99).map((e) => e.seq), Array.from({ length: 30 }, (_, i) => i + 1));
  assert.equal(fs.readFileSync(record, 'utf8'), '{"i":30}');
  assert.equal(s.left(), 4);
  await tick(2);
  assert.equal(s.told(), 1);
  // Room again: it's set aside again, and the next time is news.
  await s.r.topUp();
  assert.equal(s.left(), 6);
  let first = true;
  withSpareRoom(home, 10, () => { if (first) { first = false; throw enospc(); } });
  await tick(2);
  assert.equal(s.told(), 2);
  s.r.stop();
});

test('with the spare room used up, a save fails as it did before', async () => {
  const home = tmpDir();
  const s = await room(home, { files: 1 });
  const file = path.join(home, 'events.ndjson');
  const log = new EventLog(file);
  const disk = fullDisk(home, s.dir);
  let saved = 0;
  try {
    assert.throws(() => { for (;;) { log.append(ev(saved + 1, 'x'.repeat(3000))); saved++; } }, /ENOSPC/);
  } finally {
    disk.restore();
  }
  assert.ok(saved > 10);
  assert.equal(log.lastSeq, saved);
  assert.equal(new EventLog(file).lastSeq, saved);
});

test('a delete that frees nothing costs a few files, not all of them', async () => {
  const home = tmpDir();
  const s = await room(home);
  assert.throws(() => withSpareRoom(home, 10, () => { throw enospc(); }), /ENOSPC/);
  assert.equal(s.left(), 2);
});

test('the spare room is only for a full disk, its own disk, and saves that fit', async () => {
  const home = tmpDir();
  const s = await room(home);
  const fails = (e: Error, bytes = 10, dir = home) => assert.throws(() => withSpareRoom(dir, bytes, () => { throw e; }), e);
  fails(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
  fails(enospc(), 65 * 1024);
  if (fs.existsSync('/dev')) fails(enospc(), 10, '/dev');
  assert.equal(s.left(), 6);
});

test('an append never runs on from half a line it could not cut off', async () => {
  const home = tmpDir();
  const s = await room(home);
  const file = path.join(home, 'events.ndjson');
  const log = new EventLog(file);
  log.append(ev(1));
  const truncate = fs.truncateSync;
  const disk = fullDisk(home, s.dir);
  fs.truncateSync = (() => { throw Object.assign(new Error('EIO'), { code: 'EIO' }); }) as typeof fs.truncateSync;
  try {
    assert.throws(() => log.append(ev(2)), /EIO/);
  } finally {
    fs.truncateSync = truncate;
    disk.restore();
  }
  // The same log, once there's room: the half line goes first.
  log.append(ev(2));
  log.append(ev(3));
  for (const l of [log, new EventLog(file)]) assert.deepEqual(l.read(1, 99).map((e) => e.seq), [1, 2, 3]);
});

test('a record alone is saved in the spare room, in a folder still to be made too', async () => {
  const home = tmpDir();
  const s = await room(home);
  const file = path.join(home, 'threads', 'new', 'thread.json');
  const disk = fullDisk(home, s.dir);
  const mkdir = fs.mkdirSync;
  fs.mkdirSync = ((p: string, o: fs.MakeDirectoryOptions) => {
    if (disk.room === 0) throw enospc();
    return mkdir(p, o);
  }) as typeof fs.mkdirSync;
  try {
    atomicWriteFileSync(file, '{"v":1}');
  } finally {
    fs.mkdirSync = mkdir;
    disk.restore();
  }
  assert.equal(fs.readFileSync(file, 'utf8'), '{"v":1}');
  assert.equal(s.left(), 5);
});

test('used before it starts, it tells him then; a save that fails anyway says nothing of it', async () => {
  const home = tmpDir();
  let told = 0;
  const s = await room(home, { onUsed: () => { told++; } });
  assert.throws(() => withSpareRoom(home, 10, () => { throw enospc(); }), /ENOSPC/);
  assert.equal(s.r.warning, undefined);
  let first = true;
  withSpareRoom(home, 10, () => { if (first) { first = false; throw enospc(); } });
  await tick(2);
  assert.equal(told, 0);
  assert.match(s.r.warning!, /keeps aside, which will run out/);
  while (s.r.giveUpOne());
  assert.match(s.r.warning!, /used up/);
  s.r.start();
  s.r.stop();
  assert.equal(told, 1);
});

test('a runner starts and makes a thread on a full disk', async () => {
  const home = tmpDir();
  const s = await room(home);
  const run = path.join(home, 'run');
  fs.mkdirSync(run);
  const real = { write: fs.writeFileSync, mkdir: fs.mkdirSync };
  // Refused the first time each.
  let refuse = true;
  const once = () => {
    if (!refuse) return;
    refuse = false;
    throw enospc();
  };
  fs.writeFileSync = ((...a: Parameters<typeof real.write>) => { once(); real.write(...a); }) as typeof fs.writeFileSync;
  fs.mkdirSync = ((...a: Parameters<typeof real.mkdir>) => { if (!fs.existsSync(a[0])) once(); return real.mkdir(...a); }) as typeof fs.mkdirSync;
  try {
    const lock = acquireLock(run);
    assert.ok(!('heldBy' in lock));
    lock.release();
    refuse = true;
    const store = new ThreadStore(home);
    store.create({ id: 't1', cwd: home } as ThreadRecord);
    assert.ok(store.load('t1'));
  } finally {
    fs.writeFileSync = real.write;
    fs.mkdirSync = real.mkdir;
  }
  assert.equal(s.left(), 4);
});

test('a log with half a line that a full disk will not let go still opens and reads', () => {
  const file = path.join(tmpDir(), 'events.ndjson');
  const whole = JSON.stringify(ev(1)) + '\n';
  const truncate = fs.truncateSync;
  // The second is longer than the bit of the end it reads first.
  for (const half of ['{"seq":2,"te', `{"seq":2,"text":"${'x'.repeat(2 << 20)}`]) {
    fs.writeFileSync(file, whole + half);
    fs.truncateSync = (() => { throw enospc(); }) as typeof fs.truncateSync;
    let log: EventLog;
    try {
      log = new EventLog(file);
      assert.deepEqual(log.read(1, 9).map((e) => e.seq), [1]);
    } finally {
      fs.truncateSync = truncate;
    }
    log.append(ev(2));
    for (const l of [log, new EventLog(file)]) assert.deepEqual(l.read(1, 9).map((e) => e.seq), [1, 2]);
  }
});

test('setting it aside stops when the runner does, when a save needs it, and gives back what a quota refuses', async () => {
  // Part way through: the runner stops, or a save takes one.
  for (const cut of [(r: SpareRoom) => r.stop(), (r: SpareRoom) => { r.giveUpOne(); }]) {
    let asked = 0;
    const r: SpareRoom = new SpareRoom({
      dir: path.join(tmpDir(), 'spare-room'), onUsed: () => {}, files: 6, bytes: 1024,
      freeBytes: async () => { if (++asked === 3) cut(r); return 5 * GB; },
    });
    await r.topUp();
    assert.equal(asked, 3);
  }
  const real = fsp.writeFile;
  let wrote = 0;
  fsp.writeFile = (async (...a: Parameters<typeof real>) => {
    // Node has no name for a quota's error on a Mac or Linux; Windows has no such number, so there it's a full disk's.
    if (++wrote === 4) throw process.platform === 'win32' ? enospc() : Object.assign(new Error('Unknown system error -69'), { code: 'Unknown system error -69', errno: process.platform === 'linux' ? -122 : -69 });
    return real(...a);
  }) as typeof real;
  try {
    const s = await room(tmpDir());
    assert.equal(s.left(), 0);
    await s.r.topUp();
    assert.equal(wrote, 4, 'not tried again');
  } finally {
    fsp.writeFile = real;
  }
});

test('the spare room is only set aside while there is plenty free, and by the runner that keeps it', async () => {
  const low = await room(tmpDir(), { freeBytes: async () => GB });
  assert.equal(low.left(), 0);
  let keeps = true;
  const s = await room(tmpDir(), { keeps: () => keeps });
  keeps = false;
  s.r.giveUpOne();
  await s.r.topUp();
  assert.equal(s.left(), 5);
  // One cut short by a crash is written again.
  keeps = true;
  fs.writeFileSync(path.join(s.dir, 'spare-0'), 'short');
  await s.r.topUp();
  assert.equal(s.left(), 6);
  assert.equal(fs.statSync(path.join(s.dir, 'spare-0')).size, 64 * 1024);
});

// What an agent said and did while the disk was full was gone for good, and a
// turn that ended then left its thread looking busy (Andres Gutierrez's fork,
// 24 Dec 2026).
test('what an agent says while the disk is full is saved, and its turn ends', async () => {
  const h = makeHarness();
  const { thread } = h.runner.create({ text: 'Measure', accountId: 'claude-3' });
  const s = h.adapter.last;
  s.init();
  await tick(4);
  const spare = await room(h.home);
  const disk = fullDisk(h.home, spare.dir);
  try {
    s.text('m1', 'Reading the code.');
    s.text('m2', 'Done.');
    s.result();
    await tick(8);
    h.runner.flush();
  } finally {
    disk.restore();
  }
  assert.equal(h.runner.get(thread.id).status, 'idle');
  assert.equal(h.store.load(thread.id)!.status, 'idle');
  const saved = new EventLog(path.join(h.store.threadDir(thread.id), 'events.ndjson')).read(1, 999);
  assert.ok(saved.some((e) => e.type === 'assistant.text' && e.text === 'Done.'));
  assert.ok(saved.some((e) => e.type === 'turn.completed'));
  assert.deepEqual(h.notes.filter((n) => n.method === 'runner.notice'), []);
});
