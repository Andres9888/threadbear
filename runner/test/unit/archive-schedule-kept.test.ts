// The archive's index segments put by themselves: threads an older runner
// still has (S7b), and what's done as others are on their way.
// How they run it: archive-schedule-rig.ts. In several files as they take minutes
// between them, and a file has 20 at most, however busy the machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { tmpDir } from '../helpers/tmp.ts';
import { Peers, writeDrainInfo, type PeerClient } from '../../src/handover.ts';
import { keptThreadIds } from '../../src/archive-search.ts';
import type { Period } from '../../src/archive-periods.ts';
import { KnownValues } from '../../src/secret-values.ts';
import { nullLogger } from '../../src/log.ts';
import { MIN, HOUR, DAY, A, B, span, NOW, TODAY, BLOCK, NOV, OCT, user, Thread, openIndex, meta, until, folded, once, record, type Runner, using, spanOf, cutFirst, SMALL, fifty, cutTo, heard, flushed, worker } from '../helpers/archive-schedule-rig.ts';

for (const what of ['the experiment', 'its own switch', 'sync', 'an older backend (the archive)', 'an older backend (its segments)', 'a runner key', 'a handover'] as const) {
  test(`S7: off by ${what}: no build and no call; on again, it goes on; switched off mid-put, it stops there`, async () => {
    let handing: string | undefined;
    await using({ handingOver: () => handing }, async (c) => {
      const flip = (off: boolean) => {
        if (what === 'the experiment') c.sw.on = !off;
        if (what === 'its own switch') c.sw.share = !off;
        if (what === 'sync') c.sw.sync = !off;
        if (what === 'an older backend (the archive)') c.sw.tooOld = off;
        if (what === 'an older backend (its segments)') c.sw.segments = !off;
        if (what === 'a runner key') c.sw.owner = !off;
        if (what === 'a handover') handing = off ? 'handing over' : undefined;
      };
      c.threads[A]!.add(Date.UTC(2026, 10, 5), user('november'));
      await c.say(A, 'today');
      c.advance(20 * MIN);
      flip(true);
      const asked = c.kinds.length;
      await c.pass(2 * HOUR);
      assert.deepEqual(c.cs.calls, []);
      assert.deepEqual(c.kinds.slice(asked), [], 'nor the index asked');
      assert.deepEqual(c.said, []);
      flip(false);
      // Off again as today's part goes up: no putSegment, no other period.
      c.cs.hooks.upload = () => (flip(true), undefined);
      await c.pass();
      assert.deepEqual(c.puts, []);
      assert.deepEqual(c.cs.calls, ['liveSegments', 'usage', 'indexUploadUrl', 'upload']);
      flip(false);
      c.cs.hooks.upload = undefined;
      await c.pass(15 * MIN);
      assert.deepEqual(spanOf(c.puts).sort(), [NOV, TODAY], 'being stopped is no failure');
      assert.deepEqual(c.said, []);
    });
  });
}
// With ticks of its own: whatever pass one began is over and nothing more is
// due. scheduleNow alone returns at once while a tick's pass is on, and the
// clock moved during that one (a slow computer's) makes more hours due.
const rested = async (c: Runner) => {
  const s = c.s as unknown as { scheduled?: Promise<unknown> };
  for (;;) {
    while (s.scheduled) await s.scheduled;
    const built = c.builds();
    await c.s.scheduleNow();
    if (!s.scheduled && c.builds() === built) return;
  }
};

test('S7b: a thread an older runner keeps for hours holds nothing up: the others go up, and its own text as it is sent; the drain ending mid-put changes nothing', async () => {
  let kept = [B];
  await using({ kept: () => kept }, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('november'));
    await c.say(B, 'longrun');
    await c.say(A, 'today');
    assert.deepEqual(spanOf(await c.pass(15 * MIN)).sort(), [NOV, TODAY]);
    assert.equal(c.builds(), 2, 'none asked twice for having it to read, its cuts as they were');
    for (let i = 0; i < 4; i++) {
      await c.say(A, `other${i}`);
      if (i === 2) await c.say(B, 'longmore');
      assert.deepEqual(spanOf(await c.pass(20 * MIN)), [TODAY], `other${i}`);
      for (const w of [`other${i}`, 'longrun', ...(i >= 2 ? ['longmore'] : [])]) assert.deepEqual(await c.find(w), [TODAY], w);
    }
    // `tb archive build --upload` too, and taken in while its put goes up.
    await c.say(A, 'last');
    c.cs.hooks.upload = () => ((kept = []), undefined);
    const r = await c.s.build({ upload: true });
    assert.ok('periods' in r && r.periods.length === 1 && !r.gaveUp, JSON.stringify(r));
    c.cs.hooks.upload = undefined;
    for (const w of ['last', 'longrun', 'longmore']) assert.deepEqual(await c.find(w), [TODAY], w);
    // The hours of it over.
    await c.pass(80 * MIN);
    const built = c.builds();
    assert.deepEqual(await c.pass(2 * HOUR), []);
    assert.equal(c.builds(), built);
    assert.deepEqual(c.said, []);
  });
});

test('S7b: idle, a kept thread is looked at each minute and nothing is built again', async () => {
  let looks = 0;
  await using({ kept: () => (looks++, [B]), tickMs: 20 }, async (c) => {
    await c.say(B, 'longrun');
    await until(() => c.puts.length === 1, 'put');
    await rested(c);
    const built = c.builds();
    for (let i = 0; i < 6; i++) {
      c.advance(HOUR / 2);
      const from = looks;
      await until(() => looks >= from + 5, 'five ticks');
      await flushed(c);
      await rested(c);
    }
    // Its hour over, once, after the one begun, which has nothing.
    assert.equal(c.builds(), built + 2);
    assert.deepEqual(c.puts.length, 2);
    assert.deepEqual(await c.find('longrun'), [TODAY]);
  });
});

test("S7b: what's taken out of a kept thread: not in a segment built after it, though its runner never said so; taken out as one is put, or as it's taken in, the period is built again without it", async () => {
  let kept = [B];
  await using({ kept: () => kept }, async (c) => {
    await c.say(A, 'today');
    await c.say(B, 'goneone');
    const one = c.threads[B]!.seq;
    await c.say(B, 'gonetwo');
    const two = c.threads[B]!.seq;
    await c.say(B, 'gonethree');
    const three = c.threads[B]!.seq;
    await c.say(B, 'stays');
    // On disk only, nothing heard.
    cutTo(c, B, 1, one);
    assert.deepEqual(spanOf(await c.pass()), [TODAY]);
    assert.deepEqual(await c.find('today'), [TODAY]);
    assert.deepEqual(await c.find('goneone'), []);
    await c.uploaded(B);
    // While the next goes up: that one has it, the one after doesn't.
    c.cs.hooks.upload = () => {
      if (c.recs.get(B)!.rewinds!.length === 1) cutTo(c, B, one + 1, two);
      return undefined;
    };
    assert.deepEqual(spanOf(await c.pass(15 * MIN)), [TODAY]);
    assert.deepEqual([await c.find('gonetwo'), await c.find('stays')], [[TODAY], [TODAY]]);
    c.cs.hooks.upload = undefined;
    heard(c, B);
    await flushed(c);
    await c.uploaded(B);
    assert.deepEqual(spanOf(await c.pass(20 * MIN)), [TODAY]);
    assert.deepEqual([await c.find('gonetwo'), await c.find('gonethree'), await c.find('stays')], [[], [TODAY], [TODAY]]);
    // Its runner's last cut, heard of only as this one takes it in.
    cutTo(c, B, two + 1, three);
    kept = [];
    heard(c, B);
    await flushed(c);
    await c.uploaded(B);
    assert.deepEqual(spanOf(await c.pass(20 * MIN)), [TODAY]);
    assert.deepEqual([await c.find('gonethree'), await c.find('stays')], [[], [TODAY]]);
    // The hours of it over.
    await c.pass(80 * MIN);
    const built = c.builds();
    assert.deepEqual(await c.pass(2 * HOUR), []);
    assert.equal(c.builds(), built);
  });
});

test('S7b: the older runner itself puts nothing from the moment it gives the index up, a put under way included', async () =>
  using({ kept: () => [] }, async (c) => {
    await c.say(A, 'today');
    let gave: Promise<void> | undefined;
    let settle!: () => void;
    const settled = new Promise<void>((res) => (settle = res));
    c.cs.hooks.upload = () => {
      // Its worker still up, with something posted to it before.
      const call = c.inner.index.call;
      c.inner.index.call = async (ask, ms) => ((ask as { kind: string }).kind === 'status' && (await settled), call(ask, ms));
      gave ??= c.s.stopWriting();
      return undefined;
    };
    await c.pass();
    assert.equal(c.inner.index.ready, true);
    settle();
    await gave;
    assert.deepEqual(c.puts, []);
    assert.deepEqual(c.cs.calls, ['liveSegments', 'usage', 'indexUploadUrl', 'upload']);
    assert.deepEqual(await c.pass(2 * HOUR), []);
    await assert.rejects(c.s.build({ upload: true }), /isn't running here/);
    assert.deepEqual(c.said, []);
  }));

// The real Peers between the older runner (a made-up connection) and the index, as main.ts wires them.
test('S7b: a withhold, new text and a delete on the older runner reach the index as it says them, no look at every thread needed', async () => {
  let peers: Peers | undefined;
  await using({ kept: () => (peers ? keptThreadIds(peers, () => false) : []) }, async (c) => {
    writeDrainInfo(c.home, { pid: 424301, port: 1, version: 'old', since: new Date().toISOString(), threads: [B] });
    let says: (method: string, params: unknown) => void = () => {};
    const row = { id: B, title: 'kept', status: 'running', lastActivityAt: '' };
    const client = {
      call: async (method: string) => (method === 'drain.hello' ? { threads: [B] } : method === 'threads.list' ? { threads: [row] } : {}),
      onNotification: (fn: typeof says) => ((says = fn), () => {}),
      waitClosed: () => new Promise<never>(() => {}),
      close: () => {},
    };
    peers = new Peers({ home: c.home, token: 't', log: nullLogger, alive: () => true, identified: () => true, runner: { adopt: () => undefined, publish: (n) => c.s.notify(n), waitedOnDeleted: () => {} }, sweep: async () => {}, connect: async () => client as unknown as PeerClient });
    try {
      await peers.connectAll();
      peers.startAdopting();
      const text = async () => JSON.stringify(await c.inner.index.call({ kind: 'range', threadId: B, fromSeq: 1, toSeq: c.threads[B]!.seq, maxChars: 10_000 }, 10_000));
      const dirty = async () => (await c.inner.index.call<Period[]>({ kind: 'buildPlan' }, 10_000)).map(span);
      await c.say(B, 'heldword');
      await c.say(B, 'stays');
      assert.deepEqual(spanOf(await c.pass()), [TODAY]);
      assert.deepEqual([await dirty(), (await text()).includes('heldword')], [[], true]);
      // Its record saved, then said (Runner.flush).
      c.recs.set(B, { ...c.recs.get(B)!, withheldSeqs: [1] });
      says('thread.updated', { thread: row });
      await until(async () => !(await text()).includes('heldword'), 'the withhold');
      assert.deepEqual([await dirty(), (await text()).includes('stays')], [[TODAY], true]);
      c.threads[B]!.add(c.now(), user('laterword'));
      says('thread.event', { threadId: B, event: { seq: c.threads[B]!.seq, type: 'user.message' } });
      await until(async () => (await text()).includes('laterword'), 'the new text');
      c.recs.delete(B);
      says('thread.deleted', { threadId: B });
      await until(async () => !(await text()).includes('stays'), 'the delete');
      assert.equal(c.builds(), 1, 'nor a build, which looks too');
    } finally {
      peers.close();
    }
  });
});

test("S7b: a kept thread deleted on its runner, unheard of as that runner went: not in the segment built next, nor in the one it was in", () =>
  using({ kept: () => [B] }, async (c) => {
    c.threads[B]!.add(Date.UTC(2026, 10, 5), user('november'));
    await c.say(B, 'longrun');
    await c.say(A, 'today');
    assert.deepEqual(spanOf(await c.pass()), [TODAY]);
    c.recs.delete(B);
    fs.rmSync(path.join(c.home, 'threads', B), { recursive: true });
    c.advance(20 * MIN);
    // November is the first built since; today, dirty by it, next.
    await c.pass(30 * MIN);
    assert.deepEqual([await c.find('november'), await c.find('longrun'), await c.find('today')], [[], [], [TODAY]]);
  }));

const readSeq = (c: Runner, id: string) => c.inner.index.call<object>({ kind: 'range', threadId: id, fromSeq: 1, toSeq: 1_000, maxChars: 10_000 }, 10_000).then((r) => JSON.stringify(r));
const reconcile = (c: Runner) => (c.s as unknown as { reconcile: () => Promise<void> }).reconcile();
const FIRST = Date.UTC(2026, 10, 5);

for (const how of ['a build', 'a look at every thread'] as const)
  test(`S7b: a kept thread whose record can't be read for a moment, as ${how} comes: held, not taken for deleted, and all of it findable after`, () =>
    using({ kept: () => [B], disk: true }, async (c) => {
      c.threads[B]!.add(FIRST, user('november'), user('gonenov'));
      record(c.home, B, { rewinds: [{ from: 2, to: 2 }] });
      await c.say(B, 'longrun');
      await c.pass(15 * MIN);
      assert.deepEqual([await c.find('november'), await c.find('gonenov'), await c.find('longrun')], [[NOV], [], [TODAY]]);
      // Something else to build: today, with it left out for now.
      await c.say(A, 'other');
      c.advance(20 * MIN);
      fs.writeFileSync(path.join(c.home, 'threads', B, 'thread.json'), '{"id":');
      if (how === 'a build') {
        assert.deepEqual(spanOf(await c.pass()), [TODAY]);
        // What's been taken out of it can't be known.
        assert.deepEqual([await c.find('longrun'), await c.find('other')], [[], [TODAY]]);
      } else await reconcile(c);
      // Still in the index, with the cut it had.
      const text = await readSeq(c, B);
      assert.deepEqual([text.includes('november'), text.includes('gonenov'), text.includes('longrun')], [true, false, true]);
      record(c.home, B, { rewinds: [{ from: 2, to: 2 }] });
      // The minute's look (the tick, an hour here).
      (c.s as unknown as { keptMarked: () => void }).keptMarked();
      await flushed(c);
      await c.s.uploadNow();
      await c.pass(3 * HOUR);
      assert.deepEqual([await c.find('november'), await c.find('gonenov'), await c.find('longrun'), await c.find('other')], [[NOV], [], [TODAY], [TODAY]]);
      assert.equal((await readSeq(c, B)).includes('gonenov'), false);
      const built = c.builds();
      assert.deepEqual(await c.pass(8 * HOUR, 15 * MIN), []);
      assert.equal(c.builds(), built, 'all settled');
    }));

// What happens in the last wait before a build is told what's held.
for (const during of ['a tick', 'a tick, then its record readable again with more cut', 'its record becoming unreadable'] as const)
  test(`S7b: a kept thread whose record can't be read as a build starts, ${during} in one of its waits: left out of the segment`, () =>
    using({ kept: () => [B], disk: true, ...(during.startsWith('a tick') ? { tickMs: 20 } : {}) }, async (c) => {
      c.sw.segments = false;
      await c.say(B, 'longrun');
      await c.say(A, 'other');
      const s = c.s as unknown as { sweepForBuild: () => Promise<void>; keptMarked: () => void };
      const file = path.join(c.home, 'threads', B, 'thread.json');
      if (during.startsWith('a tick')) fs.writeFileSync(file, '{"id":');
      const [sweep, marked] = [s.sweepForBuild.bind(c.s), s.keptMarked.bind(c.s)];
      let looks = 0;
      s.keptMarked = () => (looks++, marked());
      s.sweepForBuild = async () => {
        await sweep();
        if (during.startsWith('a tick')) {
          const from = looks;
          await until(() => looks > from, 'a tick');
          if (during !== 'a tick') record(c.home, B, { rewinds: [{ from: 1, to: 2 }] });
        } else fs.writeFileSync(file, '{"id":');
      };
      c.sw.segments = true;
      await until(async () => (await c.s.scheduleNow(), c.puts.length > 0), 'put');
      assert.deepEqual([await c.find('longrun'), await c.find('other')], [[], [TODAY]]);
    }));

test("S7b: a kept thread made private while its record can't be read: taken out for good once it can, Convex's text with it, never only dropped", () =>
  using({ kept: () => [B], disk: true }, async (c) => {
    await c.say(B, 'secretish');
    fs.writeFileSync(path.join(c.home, 'threads', B, 'thread.json'), '');
    heard(c, B);
    await flushed(c);
    record(c.home, B, { wasPrivate: true });
    await c.pass();
    const s = await c.inner.index.call<{ excluded: string[]; uncleared: string[] }>({ kind: 'uploadState' }, 10_000);
    assert.deepEqual([s.excluded, s.uncleared], [[B], [B]], 'known to have been sent');
    fs.writeFileSync(path.join(c.home, 'threads', B, 'thread.json'), '');
    assert.deepEqual((c.s as unknown as { heldNow: () => string[] }).heldNow(), [], 'out for good, so not held');
    await until(async () => (await c.s.uploadNow(), (be(c).get(B)?.throughSeq ?? -1) < 0), "out of Convex's text");
  }));
const be = (c: Runner) => c.be.stored;

test('S7b: whatever took a thread out of the index and put it back: the periods built without it meanwhile are built again once the index knows what Convex holds of it', () =>
  using({}, async (c) => {
    c.threads[B]!.add(FIRST, user('november'));
    c.threads[A]!.add(FIRST, user('beside'));
    await c.say(B, 'longrun');
    await c.say(A, 'today');
    await c.pass(15 * MIN);
    assert.deepEqual(await c.find('november'), [NOV]);
    await c.inner.index.call({ kind: 'drop', threadId: B }, 10_000);
    heard(c, B);
    (c.s as unknown as { mark: (id: string) => void }).mark(B);
    await flushed(c);
    // Built before Convex's marks are read again (hourly): without it.
    for (let i = 0; i < 40 && (await c.find('november')).length; i++) await c.pass(HOUR, HOUR);
    assert.deepEqual([await c.find('november'), await c.find('beside')], [[], [NOV]]);
    await c.s.uploadNow();
    await c.pass(8 * HOUR, 30 * MIN);
    assert.deepEqual([await c.find('november'), await c.find('longrun')], [[NOV], [TODAY]]);
  }));

test('S7b: `sent` rising touches days only up to what Convex was known to hold already: never for text going up the first time', () => {
  const o = openIndex();
  const t = new Thread(o.threadsDir, A);
  t.add(NOW, user('one'), user('two'), user('three'), user('four'));
  o.catchUp(A);
  const dirty = () => Boolean(o.state(TODAY).dirt);
  const clean = () => o.index.buildDone([{ ...o.state(TODAY), bytes: 1 }], o.index.lastTouch());
  const chunk = (from: number, to: number) => o.index.chunk(A, from, to, { maxChars: 1e6, maxBlock: 1e6 });
  const confirm = (through: number, rev: number) => o.index.confirm([{ id: A, through, rev, holes: [] }]);
  chunk(1, 2);
  assert.equal(dirty(), false);
  confirm(2, 1);
  assert.equal(dirty(), true);
  clean();
  chunk(3, 4);
  o.index.noteSent(A, 3);
  assert.equal(dirty(), false, 'ordinary uploads');
  // Dropped and read in again: Convex has 2 of it, and `sent` knows of none.
  for (const back of [() => chunk(1, 2), () => o.index.noteSent(A, 4)]) {
    o.index.drop(A);
    o.catchUp(A);
    clean();
    back();
    assert.equal(dirty(), true, String(back));
    clean();
    back();
    assert.equal(dirty(), false, 'once');
  }
});

test("S7b: `sent` rising touches nothing from before the thread was moved here: that text is another runner's", () => {
  const o = openIndex();
  const t = new Thread(o.threadsDir, A);
  t.add(Date.UTC(2026, 10, 5), user('theirs'));
  t.add(NOW, { type: 'system.note', text: 'Moved from the laptop' }, user('mine'));
  o.catchUp(A);
  o.index.confirm([{ id: A, through: 3, rev: 1, holes: [] }]);
  o.index.db.prepare('UPDATE threads SET sent = -1').run();
  o.index.db.exec('DELETE FROM dirt; DELETE FROM dirt_hour');
  o.index.noteSent(A, 3);
  assert.deepEqual([Boolean(o.state(NOV).dirt), Boolean(o.state(TODAY).dirt)], [false, true]);
});

test('S7b: a thread that has just left the older runner, a cut or its delete not heard of here, is looked at once more before the next build', async () => {
  for (const seen of [false, true])
    for (const gone of ['', 'deleted', 'let go'] as const) {
      let kept = [B];
      await using({ kept: () => kept }, async (c) => {
        await c.say(B, 'goneone');
        const one = c.threads[B]!.seq;
        await c.say(B, 'stays');
        await c.say(A, 'today');
        if (seen) {
          assert.deepEqual(spanOf(await c.pass()), [TODAY]);
          await c.say(A, 'more');
          c.advance(20 * MIN);
        }
        kept = [];
        if (gone) c.recs.delete(B);
        else cutTo(c, B, 1, one);
        if (gone === 'deleted') fs.rmSync(path.join(c.home, 'threads', B), { recursive: true });
        assert.deepEqual(spanOf(await c.pass()), [TODAY]);
        assert.deepEqual([await c.find('goneone'), await c.find('today')], [[], [TODAY]], `${seen} ${gone}`);
        assert.equal((await readSeq(c, B)).includes('stays'), !gone, 'gone from the index too');
        // Only once: this runner's own from here on.
        await flushed(c);
        const s = c.s as unknown as { keptMarked: () => void; dirty: Set<string> };
        s.keptMarked();
        assert.equal(s.dirty.size, 0);
      });
    }
});

test('S7b: a build waits for the cuts the worker has been sent, however much else is ahead of them', () =>
  using({}, async (c) => {
    const ids = [1, 2, 3, 4, 5].map((n) => `33333333-cccc-4000-8000-00000000000${n}`);
    for (const id of ids) {
      c.recs.set(id, meta(id));
      c.threads[id] = new Thread(path.join(c.home, 'threads'), id);
      await c.say(id, 'goneword');
    }
    await c.say(A, 'today');
    // Never read, and big: a backfill that lasts.
    const big = '44444444-dddd-4000-8000-000000000001';
    c.recs.set(big, meta(big));
    const words = Array.from({ length: 4000 }, (_, i) => user(`filler ${i} ${'x y z '.repeat(200)}`));
    new Thread(path.join(c.home, 'threads'), big).add(Date.UTC(2026, 9, 5), ...words);
    await reconcile(c);
    for (const id of ids) {
      cutTo(c, id, 1, 2);
      heard(c, id);
    }
    const r = await c.s.build({ upload: true });
    assert.ok('periods' in r && !r.gaveUp, JSON.stringify(r));
    assert.ok((await c.inner.index.call<{ pending: number }>({ kind: 'status' }, 10_000)).pending > 0, 'the backfill still going');
    assert.deepEqual([await c.find('today'), await c.find('goneword')], [[TODAY], []]);
    assert.ok(c.kinds.filter((k) => k === 'buildRun').length === c.puts.length, 'none begun and thrown away');
  }));

test("S7b: a cut in a thread whose file can't be read holds nothing up", () =>
  using({}, async (c) => {
    await c.say(B, 'longrun');
    await c.say(B, 'stays');
    await c.say(A, 'today');
    fs.renameSync(c.threads[B]!.file, `${c.threads[B]!.file}.was`);
    fs.mkdirSync(c.threads[B]!.file);
    cutTo(c, B, 1, 1);
    heard(c, B);
    (c.s as unknown as { mark: (id: string) => void }).mark(B);
    await flushed(c);
    await until(async () => (await c.inner.index.call<{ failed: number }>({ kind: 'status' }, 10_000)).failed === 1, 'tried and failed');
    assert.deepEqual(spanOf(await c.pass()), [TODAY]);
    assert.deepEqual([c.builds(), await c.find('today')], [1, [TODAY]]);
    const left = await readSeq(c, B);
    assert.deepEqual([left.includes('longrun'), left.includes('stays')], [false, true], 'only what was cut is out of the index');
  }));

test("S7b: an ask_secret answered on a kept thread is masked in what's indexed next, and one on this runner's own starts no look", async () => {
  const answers = path.join(tmpDir(), '.asked');
  fs.mkdirSync(answers, { mode: 0o700 });
  await using({ kept: () => [B], answers }, async (c) => {
    await c.say(B, 'before');
    await flushed(c);
    fs.writeFileSync(path.join(answers, '0'.repeat(32)), 'zebra-quartz-lantern', { mode: 0o600 });
    const answered = (threadId: string, decision = 'answered') => c.s.notify({ method: 'thread.event', params: { threadId, event: { seq: 99, type: 'approval.resolved', approvalId: 'x', decision } } });
    answered(A);
    answered(B, 'deny');
    await c.known.now.settled();
    assert.equal(c.known.now.values().length, 0);
    answered(B);
    c.threads[B]!.add(c.now(), user('it is zebra-quartz-lantern ok'));
    await flushed(c);
    assert.deepEqual(c.known.now.values(), ['zebra-quartz-lantern']);
    await until(async () => (await readSeq(c, B)).includes('it is'), 'indexed');
    assert.equal((await readSeq(c, B)).includes('zebra-quartz-lantern'), false, 'masked in the rows');
  });
});

test("S7b: an ask_secret answered on a kept thread as its runner went, never heard of, is masked in what's built next", async () => {
  const answers = path.join(tmpDir(), '.asked');
  fs.mkdirSync(answers, { mode: 0o700 });
  let kept = [B];
  await using({ kept: () => kept, answers }, async (c) => {
    await c.say(B, 'before');
    await flushed(c);
    await c.known.now.settled();
    fs.writeFileSync(path.join(answers, '0'.repeat(32)), 'zebra-quartz-lantern', { mode: 0o600 });
    const look = () => (c.s as unknown as { keptMarked: () => void }).keptMarked();
    look();
    await c.known.now.settled();
    assert.deepEqual(c.known.now.values(), [], 'no look while it is kept');
    kept = [];
    c.threads[B]!.add(c.now(), user('it is zebra-quartz-lantern ok'));
    look();
    await flushed(c);
    assert.deepEqual(c.known.now.values(), ['zebra-quartz-lantern']);
    await until(async () => (await readSeq(c, B)).includes('it is'), 'indexed');
    assert.equal((await readSeq(c, B)).includes('zebra-quartz-lantern'), false, 'masked in the rows');
  });
});

test("S7b: a cut in a kept thread nobody told of is found by the minute's look, and the period built again without it", async () => {
  await using({ kept: () => [B], tickMs: 20 }, async (c) => {
    await c.say(B, 'goneone');
    const one = c.threads[B]!.seq;
    await c.say(B, 'stays');
    // The clock moves between passes only: run on during a slow put, its
    // ticket would be out of date, or the next build due already.
    const step = async () => (await rested(c), c.advance(MIN), await rested(c));
    await until(async () => (await step(), (await c.find('stays')).length === 1), 'put');
    assert.deepEqual(await c.find('goneone'), [TODAY]);
    cutTo(c, B, 1, one);
    // The clock stands, so nothing is built (which would look too) till the index has it out.
    const built = c.builds();
    const indexed = () => c.inner.index.call<object>({ kind: 'range', threadId: B, fromSeq: 1, toSeq: one, maxChars: 10_000 }, 10_000);
    assert.ok(JSON.stringify(await indexed()).includes('goneone'));
    await until(async () => !JSON.stringify(await indexed()).includes('goneone'), 'out of the index');
    assert.equal(c.builds(), built);
    await c.uploaded(B);
    await until(async () => (await step(), (await c.find('goneone')).length === 0 && (await c.find('stays')).length === 1), 'built again without it');
  });
});

test('S7: a build asked for and the schedule never run together: it goes after the period the schedule is on, before the next', () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('november'));
    await c.say(A, 'today');
    c.advance(20 * MIN);
    let during: Promise<void> | undefined;
    c.cs.hooks.upload = async () => {
      during ??= c.s.scheduleNow();
      await during;
      return undefined;
    };
    const r = await c.s.build({ upload: true });
    assert.ok('periods' in r && !r.gaveUp, JSON.stringify(r));
    assert.equal(c.kinds.filter((k) => k === 'buildDue').length, 0);
    assert.deepEqual(await c.pass(20 * MIN), [], 'nothing left for it');
    await c.say(A, 'more');
    await c.say(B, 'more', Date.UTC(2026, 10, 6));
    c.advance(HOUR);
    let asked: ReturnType<typeof c.s.build> | undefined;
    const order: string[] = [];
    c.cs.hooks.upload = () => {
      asked ??= c.s.build({ at: Date.UTC(2026, 11, 1) }).finally(() => order.push('asked'));
      order.push('put');
      return undefined;
    };
    const from = c.kinds.length;
    await c.pass();
    assert.ok('periods' in (await asked!));
    const kinds = c.kinds.slice(from);
    assert.ok(kinds.indexOf('buildPlan') > kinds.indexOf('buildDone') && kinds.includes('buildDone'), kinds.join());
    await c.pass();
    assert.deepEqual(order, ['put', 'asked', 'put']);
  }));

test("S7: never in a start's hold: with a secret value known before not read yet, nothing is asked of Convex; it goes once it is", () =>
  using({}, async (c) => {
    const value = 'Vq5mK2wR8xP3tN7zL4bH';
    c.known.now.adopt([value]);
    await c.say(A, `today ${value}`);
    c.known.now = new KnownValues({ env: {}, folders: false });
    await c.restart();
    const asked = c.cs.calls.length;
    assert.deepEqual(await c.pass(HOUR), []);
    assert.equal(c.cs.calls.length, asked);
    c.known.now.adopt([value]);
    (c.s as unknown as { sendValues(): void }).sendValues();
    assert.deepEqual(spanOf(await c.pass()), [TODAY]);
    assert.deepEqual(await c.find(value.toLowerCase()), []);
  }));

test('S7: the first run after an update, its dirt from before S7: newest first all the same', () =>
  using({}, async (c) => {
    for (const m of [8, 9, 10]) c.threads[A]!.add(Date.UTC(2026, m, 5), user(`month${m}`));
    await c.say(A, 'today');
    await c.s.close();
    const db = new DatabaseSync(path.join(c.home, 'archive-search', 'index.db'), { timeout: 10_000 });
    db.exec('UPDATE dirt SET kind = NULL, dropped = NULL, since = NULL, at = NULL, drop_at = NULL; DROP TABLE dirt_hour');
    db.close();
    await c.restart();
    assert.deepEqual(spanOf(await c.pass()), [TODAY, NOV, OCT, '2026-09-01..2026-10-01']);
  }));

test("S7: a period that keeps failing on Convex's own answers waits by itself, the others going on in the same pass", () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('november'));
    c.threads[A]!.add(Date.UTC(2026, 11, 16), user('block'));
    await c.say(A, 'today');
    const count = c.cs.hooks.put!;
    c.cs.hooks.put = (a, n) => (void count(a, n), span(a.span) === BLOCK ? { answer: { refused: 'stale', message: 'changed' } } : undefined);
    c.advance(20 * MIN);
    await c.pass();
    assert.deepEqual([...new Set(spanOf(c.puts))], [TODAY, BLOCK, NOV]);
    assert.deepEqual(await c.live(), [NOV, TODAY]);
  }));

test('S7: a newer period Convex refuses: the older one that needs it first is not built for nothing', () =>
  using({ start: Date.UTC(2026, 11, 21, 22, 16) }, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 11, 21, 22), user('secretword'), user('monday'));
    await c.uploaded(A);
    await c.pass(20 * MIN);
    assert.deepEqual(await c.live(), ['2026-12-21..now']);
    c.advance(2 * HOUR);
    await c.say(B, 'today');
    await cutFirst(c);
    c.advance(5 * MIN);
    const count = c.cs.hooks.put!;
    let refuse = true;
    c.cs.hooks.put = (a, n) => (void count(a, n), refuse ? { answer: { refused: 'front', message: 'no' } } : undefined);
    const built = c.builds();
    // The block's drop is the most pressing, today first for it.
    assert.deepEqual(spanOf(await c.pass()), [TODAY]);
    assert.equal(c.builds() - built, 1);
    const db = new DatabaseSync(path.join(c.home, 'archive-search', 'index.db'), { readOnly: true });
    assert.deepEqual((db.prepare('SELECT t0 FROM seg_tries WHERE fails > 0').all() as { t0: number }[]).map((w) => w.t0), [Date.UTC(2026, 11, 22)], 'only the one refused waits');
    db.close();
    refuse = false;
    assert.deepEqual(spanOf(await c.pass(25 * MIN)), [TODAY, BLOCK]);
    assert.deepEqual(await c.find('secretword'), []);
    assert.deepEqual(await c.find('monday'), [BLOCK]);
  }));

test('S7: a drop coming while a period is built that there turns out to be no room for ends its wait', () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('secretword'), user('november'));
    await c.say(A, 'today');
    await c.pass(20 * MIN);
    const period = { t0: Date.UTC(2026, 10, 1), t1: Date.UTC(2026, 11, 1) };
    await c.inner.index.call({ kind: 'buildNote', period, how: 'begun' }, 10_000);
    await cutFirst(c);
    await c.inner.index.call({ kind: 'buildNote', period, how: 'excused', needs: 1e12 }, 10_000);
    assert.ok(spanOf(await c.pass(15 * MIN)).includes(NOV));
    assert.deepEqual(await c.find('secretword'), []);
  }));

test('S7: a period cut smaller does not bring back a newer one that was refused before it', () =>
  using({ start: Date.UTC(2026, 11, 14, 12, 16), maxSegment: SMALL }, async (c) => {
    await c.say(B, 'monday');
    await c.pass();
    assert.deepEqual(await c.live(), ['2026-12-14..now']);
    c.advance(8.5 * DAY);
    fifty(c, 'x', 16);
    fifty(c, 'y', 18);
    await c.uploaded(A);
    await c.say(B, 'late', Date.UTC(2026, 11, 14, 13));
    await c.say(B, 'today');
    const count = c.cs.hooks.put!;
    c.cs.hooks.put = (a, n) => (void count(a, n), a.span.t1 === null ? { answer: { refused: 'front', message: 'no' } } : undefined);
    const from = c.puts.length;
    const r = await c.s.build({ upload: true });
    assert.ok('periods' in r, JSON.stringify(r));
    assert.deepEqual(spanOf(c.puts.slice(from)), ['2026-12-23..now', '2026-12-17..2026-12-19', '2026-12-15..2026-12-17']);
    assert.equal(r.gaveUp?.length, 2, JSON.stringify(r.gaveUp));
    // What needs today put first keeps its old segment.
    assert.equal((await c.live())[0], '2026-12-14T12:00..now');
  }));

test('S7: a trial build with an older period too big for a segment builds that one cut, and every newer one too, newest first', () =>
  using({ start: Date.UTC(2026, 11, 22, 12), maxSegment: SMALL }, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('november'));
    fifty(c, 'x', 9);
    fifty(c, 'y', 11);
    c.threads[A]!.add(Date.UTC(2026, 11, 16), user('block'));
    await c.say(A, 'today');
    const r = await c.s.build();
    assert.ok('periods' in r && !r.gaveUp, JSON.stringify(r));
    assert.deepEqual(once(r.periods.map((p) => folded(p, c.now()))), [TODAY, BLOCK, '2026-12-10..2026-12-12', '2026-12-08..2026-12-10', NOV]);
  }));

const forty = async (late: boolean) => {
  const home = tmpDir();
  const dir = path.join(home, 'threads');
  const ids = Array.from({ length: 41 }, (_, i) => `${String(i).padStart(8, '0')}-aaaa-4000-8000-000000000001`);
  const threads = ids.map((id) => new Thread(dir, id));
  const list = (some: string[]) => some.map((id) => ({ id, cuts: [] }));
  const w = worker(late);
  try {
    await w.call({ kind: 'values', values: [] });
    let up = await w.call({ kind: 'init', dbFile: path.join(home, 'archive-search', 'index.db'), threadsDir: dir });
    while ((up as { more?: true } | undefined)?.more) up = await w.call({ kind: 'initMore' });
    const busy = ids.slice(0, 40);
    for (const t of threads.slice(0, 40)) t.add(NOW, user('begun'));
    await w.call({ kind: 'confirm', marks: [], complete: true });
    await w.call({ kind: 'threads', threads: list(busy) });
    const due = async () => Boolean(((await w.call({ kind: 'buildDue' })) as { look?: true }).look);
    await until(due, 'read once');
    let long = 0;
    let read = 0;
    // No oftener: each round is 40 catch-ups, 2 to 6 ms each on GitHub's
    // Windows, where a round every 6 s took 87 s in all, past its limit of 60.
    for (let s = 20; s <= 3600; s += 20) {
      for (const t of threads.slice(0, 40)) t.add(NOW + s * 1000, user(`said ${s}`));
      void w.call({ kind: 'update', threads: list(busy) });
      // A thread it has never read, 20 minutes in.
      if (s === 1200) threads[40]!.add(NOW, ...Array.from({ length: late ? 500 : 5000 }, (_, i) => user(`${'long words here '.repeat(20)}n${i}`)));
      if (s % 600 === 0) void w.call({ kind: 'threads', threads: list(s < 1200 ? busy : ids) });
      const ok = await due();
      if (s < 1200) assert.ok(ok, `held up at ${s} s`);
      else if (!ok) long = s;
      else read ||= s;
    }
    // Read in its own time, which the seconds above aren't: not once held up again after.
    await until(due, 'the long one read');
    assert.ok(long >= 1200 && (!read || long < read), `held up from 1200 s to ${long} s, read by ${read} s`);
  } finally {
    await w.close();
  }
};
test('S7: 40 threads writing every 20 seconds for an hour, all listed again every ten minutes: the schedule is never held up by them, and a long thread new to the index is read beside them', () => forty(false));
test('S9: the same, their reads often stopped part way', () => forty(true));
