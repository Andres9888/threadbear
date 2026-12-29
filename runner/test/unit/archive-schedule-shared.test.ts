// What the other computers are told of this one's index, and the switch for
// sharing it (archive-share.ts).
// How they run it: archive-schedule-rig.ts. In several files as they take minutes
// between them, and a file has 20 at most, however busy the machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { tmpDir } from '../helpers/tmp.ts';
import { formatArchiveSearch, type IndexState } from '../../src/archive-search.ts';
import type { IndexStatus } from '../../src/archive-progress.ts';
import type { ArchiveTextBackend, UploadStatus } from '../../src/archive-upload.ts';
import { KnownValues } from '../../src/secret-values.ts';
import { MIN, HOUR, A, B, NOW, user, turnEnd, Thread, meta, until, type Runner, using, clockAt, cutTo, heard, flushed, sql, status } from '../helpers/archive-schedule-rig.ts';

test("search_threads says a thread that isn't indexed as its folder can't be read, but not to a search of another folder", () =>
  using({}, async (c) => {
    await c.say(A, 'morning');
    c.known.now.folderRead = (cwd) => cwd !== '/tmp/away';
    const C = '33333333-cccc-4000-8000-000000000003';
    new Thread(path.join(c.home, 'threads'), C).add(c.now(), user('evening'));
    c.recs.set(C, { ...meta(C), cwd: '/tmp/away' });
    heard(c, C);
    await flushed(c);
    const ends = async (folder?: string) => (await c.s.search('another', { query: 'evening', mode: 'exact', ...(folder ? { folder } : {}) })).split('\n').filter((l) => /ndexed/.test(l)).join();
    const waits = /^1 thread is still being indexed \(33333333\), so a match may be missing\. Private folders/;
    assert.match(await ends(), waits);
    assert.match(await ends('/tmp/away'), waits);
    assert.match(await ends('/tmp/repo'), /^Every thread here is indexed\./);
    // Nor is one the worker couldn't read.
    const D = '44444444-dddd-4000-8000-000000000004';
    fs.mkdirSync(path.join(c.home, 'threads', D, 'events.ndjson'), { recursive: true });
    c.recs.set(D, { ...meta(D), cwd: '/tmp/broken' });
    heard(c, D);
    await flushed(c);
    await until(async () => (await ends()).includes("couldn't be indexed"), 'not to be read');
    assert.match(await ends('/tmp/broken'), /^1 thread couldn't be indexed \(44444444\) and will be tried again\. Private folders/);
    assert.match(await ends('/tmp/repo'), /^Every thread here is indexed\./);
    // One that's private now counts nowhere, though nothing has been told so.
    const missing = async () => ((await status(c)).proof?.threads ?? []).reduce((n, x) => n + x.n, 0);
    await c.pass(20 * MIN);
    assert.equal(await missing(), 2);
    assert.deepEqual((await status(c)).proof!.threads.map((x) => x.why).sort(), ['held', 'new']);
    c.secret.add(C);
    assert.match(await ends('/tmp/away'), /^Every thread here is indexed\./);
    assert.equal(await missing(), 1);
    // Before the index is asked again too.
    c.secret.add(D);
    const now = c.s.status()!.index as IndexStatus;
    assert.deepEqual(now.proof!.threads, []);
  }));

test('what the other computers are told: at the first look, every 10 minutes, and a minute on when it no longer holds; never of a private thread; that search is off, once', () =>
  using({}, async (c) => {
    const look = () => (c.s as unknown as { lookAtIndex: () => Promise<void> }).lookAtIndex();
    await c.say(A, 'morning');
    await c.pass(20 * MIN);
    await look();
    c.reports.splice(0, c.reports.length - 1);
    assert.deepEqual(c.reports.map((r) => [r.at - r.report!.to < MIN, r.report!.gaps, r.report!.threads]), [[true, [], []]]);
    for (let i = 0; i < 9; i++) {
      c.advance(MIN);
      await look();
    }
    assert.equal(c.reports.length, 1, 'nothing worse: not each minute');
    c.advance(MIN);
    await look();
    assert.equal(c.reports.length, 2);
    // A thread with text from hours ago that Convex hasn't got yet.
    const C = '33333333-cccc-4000-8000-000000000003';
    new Thread(path.join(c.home, 'threads'), C).add(c.now() - 5 * HOUR, user('evening'));
    c.recs.set(C, meta(C));
    c.advance(MIN);
    c.sw.reports = false;
    await look();
    assert.equal(c.reports.length, 2);
    c.sw.reports = true;
    await look();
    assert.deepEqual(c.reports[2]!.report!.threads.map((t) => [t.n, t.some.map((x) => x.id)]), [[1, [C]]], 'no answer: at the next look');
    // Private a moment later: out of it at once, and not counted.
    c.secret.add(C);
    c.advance(1000);
    await look();
    assert.deepEqual([c.reports.length, c.reports[3]!.report!.threads], [4, []]);
  }));

for (const when of ['at rest', 'its name on its way', 'with no proof to be had', 'no answer from Convex, and then no proof'] as const)
  test(`a thread never indexed that turns private: the others are told so at once, before any look (${when})`, () =>
    using({}, async (c) => {
      await c.say(A, 'morning');
      await c.say(B, 'evening');
      await c.pass(20 * MIN);
      const C = '33333333-cccc-4000-8000-000000000003';
      new Thread(path.join(c.home, 'threads'), C).add(c.now() - 5 * HOUR, user('secret plan'));
      c.recs.set(C, meta(C));
      const names = () => (c.cs.row()?.threads ?? []).flatMap((t) => t.some.map((x) => x.id));
      const sweep = () => (c.s as unknown as { exclude: (id: string) => void }).exclude(C);
      c.advance(MIN);
      const { deps } = c.s as unknown as { deps: { text: { backend: () => ArchiveTextBackend } } };
      const { backend } = deps.text;
      let held: (() => void) | undefined;
      if (when === 'its name on its way') {
        deps.text.backend = () => ({ ...backend(), report: async (r, taken, after) => {
          if (!held) await new Promise<void>((go) => (held = go));
          return backend().report!(r, taken, after);
        } });
        const looking = lookOf(c);
        await until(() => held !== undefined, 'on its way');
        c.secret.add(C);
        sweep();
        // Looked at while that word is still on its way.
        for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
        held!();
        await looking;
      } else {
        await lookOf(c);
        assert.deepEqual(names(), [C]);
        const { to } = c.cs.row()!;
        const { index } = c.inner;
        const call = index.call;
        if (when !== 'at rest') index.call = async (ask, ms) => ({ ...(await call<object>(ask, ms)), ...((ask as { kind: string }).kind === 'indexState' ? { proof: undefined } : {}) }) as never;
        let tried = 0;
        if (when.startsWith('no answer')) deps.text.backend = () => ({ ...backend(), report: async () => (tried++, Promise.reject(new Error('no answer'))) });
        c.secret.add(C);
        sweep();
        if (when.startsWith('no answer')) {
          await until(() => tried > 0, 'tried');
          assert.deepEqual(names(), [C]);
          deps.text.backend = backend;
          await lookOf(c);
          assert.equal(c.cs.row()!.cant, 'unsure');
        } else {
          await until(() => !names().length, 'said');
          assert.deepEqual([c.cs.row()!.to, c.cs.row()!.threads], [to, []], 'the rest of it stands');
        }
      }
      await until(() => !names().length, 'said');
      assert.ok(!JSON.stringify(c.cs.row()).includes(C));
    }));

test("a word of the runner's before this one's last, come late: said again after it, and a report that got no answer is said at the next look", () =>
  using({}, async (c) => {
    await c.say(A, 'morning');
    await c.pass(20 * MIN);
    await lookOf(c);
    // Another of this runner's (the one before it, handing over) was taken meanwhile.
    await c.cs.report(null);
    c.advance(10 * MIN);
    await lookOf(c);
    assert.ok(c.cs.row()!.to);
    // Taken, and its answer lost.
    const { deps } = c.s as unknown as { deps: { text: { backend: () => ArchiveTextBackend } } };
    const { backend } = deps.text;
    let lose = true;
    let n = 0;
    deps.text.backend = () => ({ ...backend(), report: async (r, taken, after) => {
      n++;
      const got = await backend().report!(r, taken, after);
      if (lose) throw new Error('its answer lost');
      return got;
    } });
    c.advance(10 * MIN);
    await lookOf(c);
    lose = false;
    const { at } = c.cs.row()!;
    await lookOf(c);
    assert.ok(c.cs.row()!.at > at);
    assert.equal(n, 3, 'once more after what it is after');
    await lookOf(c);
    assert.equal(n, 3);
    c.advance(10 * MIN);
    await lookOf(c);
    assert.equal(n, 4, 'it knows which was its last');
    // Taken with no answer, and by the next look all is as it was before that: said, for Convex has the other.
    const C = '33333333-cccc-4000-8000-000000000003';
    new Thread(path.join(c.home, 'threads'), C).add(c.now() - 5 * HOUR, user('evening'));
    c.recs.set(C, meta(C));
    c.advance(MIN);
    lose = true;
    await lookOf(c);
    lose = false;
    assert.equal(c.cs.row()!.threads!.length, 1);
    c.recs.delete(C);
    fs.rmSync(path.join(c.home, 'threads', C), { recursive: true });
    await lookOf(c);
    assert.deepEqual(c.cs.row()!.threads, []);
  }));

for (const alone of [false, true])
  test(`a held thread as the hour turns: what the newer hour is put without is said, before the older one that has it goes${alone ? ', though the newer has nothing else' : ''}`, () =>
    using({ start: clockAt(0, 50) }, async (c) => {
      await c.say(B, 'evening');
      const ts = clockAt(1, 5);
      await c.say(A, 'secretword', ts);
      c.advance(clockAt(1, 7) - c.now());
      if (!alone) await c.say(B, 'more');
      // A report made with the word in, before the hour before is laid out apart.
      for (let m = 0; m < 7 && !(c.cs.row()?.to! > ts); m++) {
        await c.pass();
        (c.s as unknown as { reported?: unknown }).reported = undefined;
        await lookOf(c);
        c.advance(MIN);
      }
      assert.equal((await c.find('secretword')).length, 1);
      assert.ok(c.cs.row()!.to! > ts, 'said to be found');
      const said = c.cs.taken();
      const real = c.known.now.folderRead.bind(c.known.now);
      c.recs.set(A, { ...c.recs.get(A)!, cwd: '/tmp/away' });
      c.known.now.folderRead = (cwd) => cwd !== '/tmp/away' && real(cwd);
      // From here on it says nothing: asleep just after its puts.
      c.sw.reports = false;
      if (!alone) await c.say(B, 'newer');
      for (let i = 0; i < 40 && (await c.find('secretword')).length; i++) await c.pass(3 * MIN, MIN);
      assert.deepEqual(await c.find('secretword'), []);
      const row = c.cs.row()!;
      assert.ok(row.again?.many !== undefined || row.again?.spans.some((s) => ts >= s.from && ts < s.to), JSON.stringify(row));
      // It knows of each itself, so its next report takes them all in.
      assert.ok(c.cs.taken() > said);
      assert.equal(taking(c).taken(), c.cs.taken());
    }));

test('a put without some text whose answers are all lost: Convex is asked what it took out', () =>
  using({}, async (c) => {
    await c.say(A, 'secretword');
    await c.say(B, 'evening');
    await c.pass(20 * MIN);
    const real = c.known.now.folderRead.bind(c.known.now);
    c.recs.set(A, { ...c.recs.get(A)!, cwd: '/tmp/away' });
    c.known.now.folderRead = (cwd) => cwd !== '/tmp/away' && real(cwd);
    await c.say(B, 'newer');
    let lost = 0;
    c.cs.hooks.put = (a) => (a.lacks ? (lost++, { throw: new Error('fetch failed') }) : undefined);
    assert.equal(taking(c).marksSoon, 0);
    for (let i = 0; i < 10 && !lost; i++) await c.pass(5 * MIN);
    assert.ok(lost);
    assert.ok(taking(c).marksSoon > 0);
  }));

test('switched off: said once, again after a restart, and what it holds once it is on again', () =>
  using({ tickMs: 20 }, async (c) => {
    await c.say(A, 'morning');
    await until(() => c.reports.some((r) => r.report), 'said');
    c.sw.on = false;
    await until(() => c.reports.at(-1)!.report === null, 'said to be off');
    const n = c.reports.length;
    await c.s.close();
    c.sw.on = true;
    await c.restart();
    await until(() => c.reports.length > n, 'said again');
    assert.ok(c.reports[n]!.report);
    // Looked at a few times since: not said each time.
    let looks = 0;
    Object.defineProperty(c.sw, 'on', { get: () => (looks++, false) });
    await until(() => c.reports.at(-1)!.report === null, 'off again');
    const said = looks;
    await until(() => looks > said + 10, 'looked at again');
    assert.equal(c.reports.filter((r) => r.report === null).length, 2);
  }));

// Any call to Convex of the archive's, but for the test's own.
const asks = (c: Runner) => [...c.cs.calls, ...c.be.calls, ...c.reports, ...c.cants];
const noteFile = (c: Runner) => path.join(c.home, 'archive-search', 'shared');
const noteThere = (c: Runner) => fs.existsSync(noteFile(c)) && !fs.readFileSync(noteFile(c), 'utf8').startsWith('off');
// The runner has looked at its switches many times over, on the clock's own ticks.
async function ticked(c: Runner): Promise<void> {
  let n = 0;
  Object.defineProperty(c.sw, 'on', { configurable: true, enumerable: true, get: () => (n++, true) });
  await until(() => n > 30, 'looked at');
  Object.defineProperty(c.sw, 'on', { configurable: true, enumerable: true, writable: true, value: true });
}

test('not shared, ever: search here works, and nothing of the archive is asked of Convex, sent or said, over a restart too', () =>
  using({ tickMs: 20, share: false }, async (c) => {
    c.threads[A]!.add(NOW, user('zebrafish'), turnEnd);
    const look = async () => {
      await c.s.range(A, { fromSeq: 1 });
      await until(async () => (await c.s.search(B, { query: 'zebrafish' })).includes(A.slice(0, 8)), 'found here');
      c.advance(2 * HOUR);
      await c.s.uploadNow();
      await c.s.scheduleNow();
      await ticked(c);
      assert.equal(await c.s.sendThread(A, 1000, 5), false);
      await assert.rejects(c.s.build({ upload: true }), /"Share this computer's threads for search" is off here/);
    };
    await look();
    await c.restart();
    await look();
    assert.deepEqual(asks(c), []);
    assert.equal(noteThere(c), false);
    const s = c.s.status()!;
    assert.deepEqual([s.unshared, s.upload, s.index], ['off', undefined, undefined]);
    assert.match(formatArchiveSearch(s), /sent for search from your other computers: no \("Share this computer's threads for search" is off in Settings > Advanced > Experiments\)$/);
  }));

test("sharing switched off: Convex is told till it answers, over a restart, so nothing of it is found; what's there stays; on again, what was missed goes", () =>
  using({ tickMs: 20 }, async (c) => {
    await c.say(A, 'morning');
    await until(async () => (await c.cs.live()).segments.length > 0 && c.reports.some((r) => r.report), 'put, and said');
    const stored = c.be.stored.get(A)!.throughSeq;
    c.sw.reports = false;
    c.sw.share = false;
    await ticked(c);
    assert.equal(c.s.status()!.unshared, 'telling');
    await c.restart();
    assert.ok(noteThere(c));
    c.sw.reports = true;
    await until(() => c.cs.row()!.off === true, 'told');
    await until(() => c.s.status()!.unshared === 'off', 'and known to be');
    assert.equal(noteThere(c), false);
    const n = asks(c).length;
    c.threads[A]!.add(c.now(), user('evening'), turnEnd);
    c.advance(2 * HOUR);
    await c.s.uploadNow();
    await ticked(c);
    assert.equal(asks(c).length, n, 'and nothing more');
    assert.equal(c.be.stored.get(A)!.throughSeq, stored);
    assert.ok((await c.cs.live()).segments.length > 0, 'what it sent stays there');
    c.sw.share = true;
    await c.uploaded(A);
    // The hour may have gone up before that text did (a slow computer): it goes again once it's been quiet.
    // A put the tick has begun ends before the clock moves on: asked meanwhile, pass() answers at once, and on
    // a slow computer the clock ran a day and more ahead, with new periods due before the last was up.
    const put = () => (c.s as unknown as { scheduled?: Promise<unknown> }).scheduled;
    await until(async () => (await put(), await c.pass(5 * MIN), (await c.find('evening')).length > 0), 'what was missed is put');
    await until(async () => (await c.s.uploadNow(), !c.cs.row()!.off), 'and shared again');
  }));

test('what was taken out while nothing was shared is out of Convex before a word of sharing again', () =>
  using({ tickMs: 20 }, async (c) => {
    await c.say(A, 'morning');
    await c.say(A, 'mistaken');
    await until(() => c.reports.some((r) => r.report), 'said');
    c.sw.share = false;
    await until(() => c.cs.row()!.off === true, 'told');
    cutTo(c, A, 3, 4);
    heard(c, A);
    await flushed(c);
    const drops = c.be.calls.filter((x) => x.startsWith('dropText')).length;
    let before: number | undefined;
    const seen = () => (before ??= c.be.calls.filter((x) => x.startsWith('dropText')).length - drops);
    const deps = (c.s as unknown as { deps: { text: { backend: () => ArchiveTextBackend } } }).deps;
    const { backend } = deps.text;
    deps.text.backend = () => ({ ...backend(), report: async (r, taken, after) => {
      if (r) seen();
      return backend().report!(r, taken, after);
    } });
    c.sw.share = true;
    await until(async () => (await c.s.uploadNow(), before !== undefined), 'said again');
    assert.equal(before, 1);
  }));

// As a slow computer may have it, every time. `lost`: posted to a worker that stopped before it came to it.
for (const where of ['heard, not sent on', 'nowhere heard of', 'sent and lost', 'its folder not read'] as const)
  test(`a cut made while nothing was shared, ${where}, is out of Convex before a word of sharing again, and doesn't hold that up`, () =>
    using({ tickMs: 20 }, async (c) => {
      await c.say(A, 'morning');
      await c.say(A, 'mistaken');
      await until(() => c.reports.some((r) => r.report), 'said');
      c.sw.share = false;
      await until(() => c.s.status()!.unshared === 'off', 'told');
      const s = c.s as unknown as { flush: () => Promise<void>; index: { post: (m: { kind: string }) => void } };
      const post = s.index.post.bind(s.index);
      // The index never hears of it by itself.
      if (where === 'sent and lost') s.index.post = (m) => void (m.kind === 'update' || post(m));
      else if (where === 'its folder not read') c.known.now.folderRead = () => false;
      else s.flush = () => Promise.resolve();
      cutTo(c, A, 3, 4);
      if (where !== 'nowhere heard of') heard(c, A);
      if (where === 'sent and lost') await flushed(c);
      const drops = () => c.be.calls.filter((x) => x.startsWith('dropText')).length;
      const was = drops();
      let before: number | undefined;
      const deps = (c.s as unknown as { deps: { text: { backend: () => ArchiveTextBackend } } }).deps;
      const { backend } = deps.text;
      deps.text.backend = () => ({ ...backend(), report: async (r, taken, after) => {
        if (r) before ??= drops() - was;
        return backend().report!(r, taken, after);
      } });
      c.sw.share = true;
      await until(async () => (await c.s.uploadNow(), before !== undefined), 'said again');
      assert.equal(before, 1);
    }));

test('a cut the index fails to take out as it is shared again: not a word of sharing till it can, none of it sent, and said once', () =>
  using({ tickMs: 20 }, async (c) => {
    await c.say(A, 'morning');
    await c.say(A, 'mistaken');
    await until(() => c.reports.some((r) => r.report), 'said');
    c.sw.share = false;
    await until(() => c.s.status()!.unshared === 'off', 'told');
    // A build says it each time it tries.
    c.s.scheduleNow = () => Promise.resolve();
    await (c.s as unknown as { scheduled?: Promise<unknown> }).scheduled;
    // None of B was ever sent.
    c.threads[B]!.add(c.now(), user('mislaid'), turnEnd);
    await c.s.range(B, { fromSeq: 1 });
    const db = new DatabaseSync(path.join(c.home, 'archive-search', 'index.db'));
    try {
      db.exec("PRAGMA busy_timeout = 5000; CREATE TRIGGER stuck BEFORE DELETE ON rows BEGIN SELECT RAISE(ABORT, 'stuck'); END; CREATE TRIGGER stuck2 BEFORE INSERT ON dirt_hour BEGIN SELECT RAISE(ABORT, 'stuck'); END");
      (c.s as unknown as { flush: () => Promise<void> }).flush = () => Promise.resolve();
      cutTo(c, A, 3, 4);
      cutTo(c, B, 1, 2);
      const n = c.reports.length;
      const looks = () => c.kinds.filter((k) => k === 'uploadState').length;
      const drops = c.be.calls.filter((x) => x.startsWith('dropText')).length;
      c.sw.share = true;
      await until(async () => (await c.s.uploadNow(), c.s.status()!.unclean?.drops?.length === 2), 'known to be left');
      const from = looks();
      await until(async () => (await c.s.uploadNow(), looks() > from + 10), 'looked at');
      assert.equal(c.be.stored.get(B), undefined);
      assert.deepEqual(c.reports.slice(n).filter((r) => r.report), []);
      assert.equal(c.be.calls.filter((x) => x.startsWith('dropText')).length, drops);
      assert.equal(c.said.filter((x) => x.includes('taking what was cut out')).length, 2, 'once for each');
      db.exec('DROP TRIGGER stuck; DROP TRIGGER stuck2');
      await until(async () => (await c.s.uploadNow(), c.reports.slice(n).some((r) => r.report)), 'said again');
      assert.equal(c.be.calls.filter((x) => x.startsWith('dropText')).length, drops + 1);
    } finally {
      db.close();
    }
  }));

test('switched on and off again while Convex is being told it is off: told once more', () =>
  using({ tickMs: 20 }, async (c) => {
    await c.say(A, 'morning');
    await until(() => c.reports.some((r) => r.report), 'said');
    let let_: (() => void) | undefined;
    const held = new Promise<void>((r) => (let_ = r));
    let offs = 0;
    const deps = (c.s as unknown as { deps: { text: { backend: () => ArchiveTextBackend } } }).deps;
    const { backend } = deps.text;
    deps.text.backend = () => ({ ...backend(), report: async (r, taken, after) => {
      const got = await backend().report!(r, taken, after);
      if (!r && ++offs === 1) await held;
      return got;
    } });
    c.sw.share = false;
    await until(() => offs === 1, 'on its way');
    c.sw.share = true;
    await c.s.uploadNow();
    c.sw.share = false;
    await c.s.uploadNow();
    let_!();
    await until(() => offs === 2, 'once more');
    await until(() => !noteThere(c), 'and known');
  }));

test('sent by an older runner gone back to for a while, which noted nothing: Convex is told all the same', () =>
  using({ tickMs: 20 }, async (c) => {
    await c.say(A, 'morning');
    await until(() => c.reports.some((r) => r.report), 'said');
    await c.s.close();
    fs.rmSync(path.join(c.home, 'archive-search', 'shared'));
    c.sw.share = false;
    await c.restart();
    await until(() => c.cs.row()!.off === true, 'told');
  }));

// Each word said of its index from here on, as it's sent.
const wording = (c: Runner, seen: (word: unknown) => void) => {
  const deps = (c.s as unknown as { deps: { text: { backend: () => ArchiveTextBackend } } }).deps;
  const { backend } = deps.text;
  deps.text.backend = () => ({ ...backend(), report: async (r, taken, after) => (seen(r), backend().report!(r, taken, after)) });
};
const offNow = (c: Runner) => until(() => c.cs.row()?.off === true && c.s.status()!.unshared === 'off', 'told');
const dropsOf = (c: Runner) => c.be.calls.filter((x) => x.startsWith('dropText')).length;

test('shared again: a secret learned while it was off is looked for in all it sent, and taken out, before a word of sharing', () =>
  using({ tickMs: 20 }, async (c) => {
    await c.say(A, 'the code is bluejay-4417-kestrel here');
    await until(() => c.reports.some((r) => r.report), 'said');
    c.sw.share = false;
    await offNow(c);
    const drops = dropsOf(c);
    const at: number[] = [];
    wording(c, (r) => r && at.push(dropsOf(c)));
    c.known.now.add('bluejay-4417-kestrel');
    c.sw.share = true;
    await until(async () => (await c.s.uploadNow(), at.length > 0), 'said again');
    assert.ok(at[0]! > drops, 'taken out first');
  }));

test('shared again just after a start, a secret it knew before not read yet: nothing is said till it is', () =>
  using({ tickMs: 20 }, async (c) => {
    c.known.now.add('bluejay-4417-kestrel');
    await c.say(A, 'morning');
    await until(() => c.reports.some((r) => r.report), 'said');
    c.sw.share = false;
    await offNow(c);
    c.known.now = new KnownValues({ env: {}, folders: false });
    await c.restart();
    const said: unknown[] = [];
    wording(c, (r) => r && said.push(r));
    c.sw.share = true;
    await until(async () => (await c.s.uploadNow(), c.s.status()!.unclean?.held === true), 'waits');
    await ticked(c);
    assert.deepEqual([said.length, c.cs.row()!.off], [0, true]);
    assert.match(formatArchiveSearch(c.s.status()!), /Waiting for: the first few minutes after the runner starts/);
    c.known.now.add('bluejay-4417-kestrel');
    await until(async () => (await c.s.uploadNow(), said.length > 0), 'said');
  }));

for (const how of ['refused', 'failing'] as const)
  test(`shared again, a drop ${how}: nothing is said until it goes, and tb status says what for; then it is`, () =>
    using({ tickMs: 20 }, async (c) => {
      await c.say(A, 'the code is bluejay-4417-kestrel here');
      await until(() => c.reports.some((r) => r.report), 'said');
      c.sw.share = false;
      await offNow(c);
      const said: unknown[] = [];
      wording(c, (r) => r && said.push(r));
      const { api } = c.be;
      let broken = true;
      const dropText: ArchiveTextBackend['dropText'] = async (...a) => {
        if (!broken) return api.dropText(...a);
        if (how === 'refused') return { refused: 'not yours' };
        throw Object.assign(new Error('no'), { data: { kind: 'badArgs' } });
      };
      Object.defineProperty(c.be, 'api', { configurable: true, value: { ...api, dropText } });
      c.known.now.add('bluejay-4417-kestrel');
      c.sw.share = true;
      await until(async () => (await c.s.uploadNow(), c.s.status()!.unclean?.drops !== undefined), 'waits');
      await ticked(c);
      assert.deepEqual([said.length, c.cs.row()!.off, c.s.status()!.unclean!.drops], [0, true, [A]]);
      assert.match(formatArchiveSearch(c.s.status()!), new RegExp(`Waiting for: text to be taken out of 1 thread \\(${A}\\)`));
      // Over a restart too.
      await c.restart();
      wording(c, (r) => r && said.push(r));
      await until(async () => (await c.s.uploadNow(), c.s.status()!.unclean?.drops !== undefined), 'waits still');
      assert.equal(said.length, 0);
      broken = false;
      c.advance(2 * HOUR);
      await until(async () => (await c.s.uploadNow(), said.length > 0), 'said');
      await until(() => c.s.status()!.unclean === undefined && !c.cs.row()!.off, 'and shared');
    }));

test("shared again: a secret put in a thread's folder since its last look, a moment ago, or in an archived one's, looked at once, is taken out first", () =>
  using({ tickMs: 20 }, async (c) => {
    const known = new KnownValues({ env: {} });
    const dirs = [tmpDir(), tmpDir()];
    dirs.forEach((d, i) => known.noteFolder(d, i === 1));
    await known.settled();
    c.known.now = known;
    await c.restart();
    await c.say(A, 'live bluejay-4417-kestrel here');
    await c.say(B, 'archived redwing-5528-osprey there');
    await until(() => c.reports.some((r) => r.report), 'said');
    c.sw.share = false;
    await offNow(c);
    ['bluejay-4417-kestrel', 'redwing-5528-osprey'].forEach((v, i) => fs.writeFileSync(path.join(dirs[i]!, '.env'), `API_SECRET=${v}`));
    const drops = dropsOf(c);
    const at: number[] = [];
    wording(c, (r) => r && at.push(dropsOf(c)));
    c.sw.share = true;
    await until(async () => (await c.s.uploadNow(), at.length > 0), 'said again');
    assert.ok(at[0]! >= drops + 2, 'both taken out first');
    assert.equal(known.count, 2);
  }));

// Drops that Convex won't do, till let.
const dropsFail = (c: Runner) => {
  const { api } = c.be;
  const state = { broken: true };
  const dropText: ArchiveTextBackend['dropText'] = async (...a) => (state.broken ? { refused: 'not yours' } : api.dropText(...a));
  Object.defineProperty(c.be, 'api', { configurable: true, value: { ...api, dropText } });
  return state;
};
for (const how of ['answered that another spoke since, once it is on again', 'taken, its answer lost', 'taken, its answer lost, then on before a start'] as const)
  test(`shared again, the word that it was off ${how}: held all the same till what it sent is made sure of`, () =>
    using({ tickMs: 20 }, async (c) => {
      await c.say(A, 'the code is bluejay-4417-kestrel here');
      await until(() => c.reports.some((r) => r.report), 'said');
      const said: unknown[] = [];
      let offs = 0;
      let answer: (() => void) | undefined;
      const hook = () => {
        const deps = (c.s as unknown as { deps: { text: { backend: () => ArchiveTextBackend } } }).deps;
        const { backend } = deps.text;
        deps.text.backend = () => ({ ...backend(), report: async (r, taken, after) => {
          if (r) said.push(r);
          const got = await backend().report!(r, taken, after);
          if (r) return got;
          offs++;
          if (how.startsWith('taken')) throw new Error('no answer');
          if (offs > 1) return got;
          await new Promise<void>((go) => (answer = go));
          return { stale: c.cs.row()!.at };
        } });
      };
      hook();
      const drops = dropsFail(c);
      c.sw.share = false;
      await until(() => offs > 0 && c.cs.row()!.off === true, 'on its way');
      c.known.now.add('bluejay-4417-kestrel');
      if (how.endsWith('start')) {
        await c.s.close();
        c.sw.share = true;
        await c.restart();
        hook();
      }
      c.sw.share = true;
      await until(async () => (await c.s.uploadNow(), c.s.status()!.unshared === undefined), 'on');
      answer?.();
      await until(async () => (await c.s.uploadNow(), c.s.status()!.unclean?.drops !== undefined), 'waits');
      await ticked(c);
      assert.deepEqual([said.length, c.cs.row()!.off, fs.readFileSync(noteFile(c), 'utf8')], [0, true, 'held']);
      drops.broken = false;
      c.advance(2 * HOUR);
      await until(async () => (await c.s.uploadNow(), said.length > 0), 'said');
      await until(() => fs.readFileSync(noteFile(c), 'utf8') === 'on', 'noted');
      // Closing isn't switching off: not held at the next start.
      await c.restart();
      await ticked(c);
      assert.deepEqual([c.s.status()!.unclean, fs.readFileSync(noteFile(c), 'utf8')], [undefined, 'on']);
    }));

test('shared again while new secret values keep coming: said once all is made sure of for those known as it was switched on', () =>
  using({ tickMs: 20 }, async (c) => {
    await c.say(A, 'the code is bluejay-4417-kestrel here');
    await c.say(B, 'evening');
    await until(() => c.reports.some((r) => r.report), 'said');
    c.sw.share = false;
    await offNow(c);
    const drops = dropsOf(c);
    const at: number[] = [];
    wording(c, (r) => r && at.push(dropsOf(c)));
    c.known.now.add('bluejay-4417-kestrel');
    // One more each time it's asked what's known: every look is behind by the time it ends.
    const { known } = (c.s as unknown as { deps: { known: KnownValues } }).deps;
    const values = known.values.bind(known);
    let n = 0;
    known.values = () => [...values(), ...Array.from({ length: ++n }, (_, i) => `another-value-${i}-of-many`)];
    c.sw.share = true;
    await until(async () => (await c.s.uploadNow(), at.length > 0), 'said');
    assert.ok(at[0]! > drops, 'taken out first');
  }));

test("a runner that has handed the index over: the note of what Convex was told isn't its to write, nor is the word", () =>
  using({ tickMs: 20 }, async (c) => {
    await c.say(A, 'morning');
    await until(() => c.reports.some((r) => r.report), 'said');
    c.sw.share = false;
    await offNow(c);
    await c.s.stopWriting();
    const n = c.reports.length;
    // As the new runner has it.
    fs.writeFileSync(noteFile(c), 'on');
    for (const share of [true, false]) {
      c.sw.share = share;
      await ticked(c);
      assert.deepEqual([fs.readFileSync(noteFile(c), 'utf8'), c.reports.length], ['on', n]);
    }
  }));

for (const [word, how] of [['on', 'handed over'], ['on', 'closed'], ['off', 'handed over'], ['off', 'closed'], ['stale', 'handed over'], ['stale', 'closed']] as const)
  test(`the word that it is ${word === 'stale' ? 'off, answered that another spoke since' : word}, its answer after the runner has ${how}: the note stays as the next one has it`, () =>
    using({ tickMs: 20 }, async (c) => {
      await c.say(A, 'morning');
      await until(() => c.reports.some((r) => r.report), 'said');
      if (word !== 'off') {
        c.sw.share = false;
        await offNow(c);
      }
      if (word === 'stale') {
        // A start asks whether what Convex was told still stands.
        c.sw.sync = false;
        await c.restart();
      }
      let answer: (() => void) | undefined;
      const { deps } = c.s as unknown as { deps: { text: { backend: () => ArchiveTextBackend } } };
      const { backend } = deps.text;
      deps.text.backend = () => ({ ...backend(), report: async (r, taken, after) => {
        const got = await backend().report!(r, taken, after);
        if (!r === (word === 'on') || answer) return got;
        await new Promise<void>((resolve) => (answer = resolve));
        return word === 'stale' ? { stale: 1 } : got;
      } });
      c.sw.share = word === 'on';
      c.sw.sync = true;
      await until(async () => (word === 'on' && (await c.s.uploadNow()), answer !== undefined), 'on its way');
      const { reporting } = c.s as unknown as { reporting: Promise<unknown> };
      await (how === 'closed' ? c.s.close() : c.s.stopWriting());
      // As the next runner has it: one these three words would each write over.
      const theirs = word === 'on' ? 'off 7' : 'held';
      fs.writeFileSync(noteFile(c), theirs);
      answer!();
      await reporting;
      assert.equal(fs.readFileSync(noteFile(c), 'utf8'), theirs);
    }));

test('shared again just after a start, a secret from before read only later: what was sent is looked through for that one too, before a word of sharing', () =>
  using({ tickMs: 20 }, async (c) => {
    c.known.now.add('bluejay-4417-kestrel');
    await c.say(A, 'morning');
    await until(() => c.reports.some((r) => r.report), 'said');
    c.sw.share = false;
    await offNow(c);
    c.known.now = new KnownValues({ env: {}, folders: false });
    await c.restart();
    const said: unknown[] = [];
    wording(c, (r) => r && said.push(r));
    // As a long archive has it: not looked through for the secret till `looked`.
    let looked = false;
    let seen = 0;
    const { index } = c.inner;
    const call = index.call;
    index.call = async (ask, ms) => {
      const got = await call<{ owing: number; newest: number; holdMs?: number }>(ask, ms);
      const { kind, upTo } = ask as { kind: string; upTo?: number };
      if (kind === 'uploadState' && got.holdMs === undefined && !looked) {
        got.owing = (upTo ?? Infinity) >= got.newest ? 1 : 0;
        seen++;
      }
      return got as never;
    };
    c.sw.share = true;
    await until(async () => (await c.s.uploadNow(), c.s.status()!.unclean?.held === true), 'waits');
    c.known.now.add('bluejay-4417-kestrel');
    await until(async () => (await c.s.uploadNow(), seen > 5), 'read');
    await ticked(c);
    assert.deepEqual([said.length, c.cs.row()!.off], [0, true]);
    looked = true;
    await until(async () => (await c.s.uploadNow(), said.length > 0), 'said');
  }));

test('shared again while a thread is still being read in: tb status says that, not that Convex is behind', () =>
  using({ tickMs: 20 }, async (c) => {
    await c.say(A, 'morning');
    await until(() => c.reports.some((r) => r.report), 'said');
    c.sw.share = false;
    await offNow(c);
    const { index } = c.inner;
    const call = index.call;
    index.call = async (ask, ms) => {
      const got = await call<{ threads: { id: string; whole: boolean }[] }>(ask, ms);
      if ((ask as { kind: string }).kind === 'uploadState') for (const t of got.threads) if (t.id === A) t.whole = false;
      return got as never;
    };
    c.sw.share = true;
    await until(async () => (await c.s.uploadNow(), c.s.status()!.unclean?.unread === 1), 'waits');
    assert.match(formatArchiveSearch(c.s.status()!), /Waiting for: 1 thread still being read in here$/m);
  }));

test('shared first, nothing sent before: said at once, with no wait for what was never there', () =>
  using({ share: false, tickMs: 20 }, async (c) => {
    c.threads[A]!.add(NOW, user('zebrafish'), turnEnd);
    await c.s.range(A, { fromSeq: 1 });
    c.sw.share = true;
    await c.s.uploadNow();
    await until(async () => (await c.s.uploadNow(), c.s.status()!.unclean === undefined), 'nothing to wait for');
  }));

test('switched on part way through a look for private threads: that look, begun before, vouches for none', () =>
  using({ tickMs: 20 }, async (c) => {
    await c.say(A, 'morning');
    await until(() => c.reports.some((r) => r.report), 'said');
    c.sw.share = false;
    await offNow(c);
    const drops = dropsOf(c);
    const at: number[] = [];
    wording(c, (r) => r && at.push(dropsOf(c)));
    const deps = (c.s as unknown as { deps: { ids: () => string[]; isPrivate: (id: string) => boolean | undefined } }).deps;
    const { ids, isPrivate } = deps;
    // The second few hundred: A, among the first, was looked at.
    let turned = false;
    deps.ids = () => [...ids(), ...Array.from({ length: 400 }, (_, i) => `t${i}`)];
    deps.isPrivate = (id) => {
      if (id === 't399' && !turned) {
        turned = true;
        c.secret.add(A);
        c.sw.share = true;
        void c.s.uploadNow();
      }
      return id.startsWith('t') ? false : isPrivate(id);
    };
    await until(async () => (await c.s.uploadNow(), at.length > 0), 'said again');
    assert.ok(at[0]! > drops, 'taken out first');
  }));

test('a thread made private while Convex is still to be told sharing is off: nothing is said but that', () =>
  using({}, async (c) => {
    await c.say(A, 'morning');
    await c.pass(20 * MIN);
    await status(c);
    const inner = c.s as unknown as { reported: { threads: object[] }; exclude: (id: string) => void; unnaming: boolean };
    await until(() => inner.reported?.threads !== undefined, 'said');
    // As if B, left out for now, was named in it.
    inner.reported.threads = [{ id: B, why: 'held', from: NOW, n: 1 }];
    const words: unknown[] = [];
    wording(c, (r) => words.push(r));
    c.sw.share = false;
    c.secret.add(B);
    inner.exclude(B);
    await until(() => !inner.unnaming, 'looked at');
    assert.deepEqual(words, []);
  }));

test('sharing off with the index held by another runner, or search off: Convex is told all the same, and tb status says so', () =>
  using({ tickMs: 20 }, async (c) => {
    await c.say(A, 'morning');
    await until(() => c.reports.some((r) => r.report), 'said');
    for (const search of [true, false]) {
      await c.s.close();
      fs.writeFileSync(path.join(c.home, 'archive-search', 'writer.lock'), String(process.ppid));
      fs.writeFileSync(noteFile(c), 'on');
      await c.cs.word({ cant: 'unsure' }, undefined, c.cs.row()!.at);
      c.sw.reports = false;
      c.sw.share = false;
      c.sw.on = search;
      c.again();
      c.s.start();
      await until(() => c.s.status()?.state === (search ? 'waiting' : 'off'), 'not writing');
      assert.match(formatArchiveSearch(c.s.status()!), /sent for search from your other computers: no .*found until Convex has been told/);
      c.sw.reports = true;
      await until(() => c.cs.row()!.off === true, 'told');
      await until(() => !noteThere(c), 'and known');
      if (search) assert.match(formatArchiveSearch(c.s.status()!), /waiting for the runner.*\n {2}sent for search from your other computers: no \("[^"]+" is off in Settings > Advanced > Experiments\)$/);
      else assert.equal(c.s.status(), undefined);
    }
    fs.rmSync(path.join(c.home, 'archive-search', 'writer.lock'));
  }));

test('told it is off: each start asks once whether that stands, and writes nothing; an older runner that shared since is told off again, with search off too', () =>
  using({ tickMs: 20 }, async (c) => {
    await c.say(A, 'morning');
    await until(() => c.reports.some((r) => r.report), 'said');
    c.sw.share = false;
    await offNow(c);
    const { at } = c.cs.row()!;
    for (let i = 0; i < 2; i++) {
      const n = c.reports.length;
      await c.restart();
      await until(() => c.reports.length > n, 'asked');
      await ticked(c);
      assert.deepEqual([c.reports.length, c.cs.row()!.at, c.s.status()!.unshared], [n + 1, at, 'off']);
    }
    await c.s.close();
    // As one from before the switch: it goes on from Convex's last word, and leaves the note be.
    await c.cs.word({ cant: 'unsure' }, undefined, at);
    assert.equal(c.cs.row()!.off, undefined);
    c.sw.on = false;
    c.again();
    c.s.start();
    await until(() => c.cs.row()!.off === true, 'told');
  }));

test('sent by an older runner with nothing noted here, then search switched off: told by what the index says was sent', () =>
  using({ tickMs: 20 }, async (c) => {
    await c.say(A, 'morning');
    await until(() => c.reports.some((r) => r.report), 'said');
    await c.s.close();
    fs.rmSync(noteFile(c));
    c.sw.share = false;
    c.sw.on = false;
    c.again();
    c.s.start();
    await until(() => c.cs.row()!.off === true, 'told');
  }));

test("sharing that can't be noted here: nothing goes, and tb status says why, not that it's switched off", { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () =>
  using({ share: false }, async (c) => {
    const dir = path.dirname(noteFile(c));
    fs.chmodSync(dir, 0o500);
    try {
      c.sw.share = true;
      const s = c.s.status()!;
      assert.ok(typeof s.unshared === 'object', JSON.stringify(s.unshared));
      assert.match(formatArchiveSearch(s), /sent for search from your other computers: no \(it has to be noted on this computer first, and that failed: /);
    } finally {
      fs.chmodSync(dir, 0o700);
    }
    assert.equal(c.s.status()!.unshared, undefined);
  }));

test("the others are told it can't say once Convex holds text of more threads than are read", () =>
  using({}, async (c) => {
    await c.say(A, 'morning');
    await c.pass(20 * MIN);
    const { api } = c.be;
    let page = 0;
    const marks = async () => ({ ...(await api.marks()), marks: [{ threadId: `t${page++}`, throughSeq: 1 }], next: 'more' });
    Object.defineProperty(c.be, 'api', { value: { ...api, marks } });
    c.advance(2 * HOUR);
    await until(async () => (await c.s.uploadNow(), page >= 400), 'the marks asked for');
    const n = c.reports.length;
    const { indexState } = c.s as unknown as { indexState: IndexState };
    await status(c);
    assert.ok(indexState.proof && n > 0);
    assert.deepEqual([c.reports.length, c.cants.map((x) => x.cant), c.cs.row()!.cant], [n, ['unsure'], 'unsure']);
  }));

const taking = (c: { s: unknown }) => (c.s as { uploader: { taken: () => number | undefined; marksSoon: number } }).uploader;
// Sharing begun again: threads looked at for being private, and an upload's look, come before a word of it.
async function onAgain(c: Runner): Promise<void> {
  await lookOf(c);
  await (c.s as unknown as { sweepPrivate: () => Promise<void> }).sweepPrivate();
  // Till all it sent has been made sure of.
  await until(async () => (await c.s.uploadNow(), c.s.status()!.unclean === undefined), 'made sure of');
}
const lookOf = (c: { s: unknown }) => (c.s as { lookAtIndex: () => Promise<void> }).lookAtIndex();

test("text taken out to be sent again: what the others were told says so from that moment, before any look, till it's said anew", () =>
  using({}, async (c) => {
    await c.say(A, 'morning');
    await c.say(B, 'evening');
    const said = c.now();
    await c.pass(20 * MIN);
    await lookOf(c);
    assert.deepEqual([c.cs.row()!.again, c.cs.row()!.threads], [undefined, []]);
    assert.ok(c.cs.row()!.to! > said);
    // As after an update to what's masked: every thread's text goes, and up again.
    for (const m of c.be.stored.values()) m.rules = 1;
    c.advance(2 * HOUR);
    const from = c.be.calls.length;
    await c.s.uploadNow();
    assert.deepEqual(c.be.calls.slice(from).filter((x) => /^(drop|add)Text/.test(x)).sort(), ['addText 0', 'addText 0', 'dropText 0', 'dropText 0']);
    assert.deepEqual(c.cs.row()!.again!.threads.map((t) => t.id).sort(), [A, B]);
    // The report after it knows of them.
    await lookOf(c);
    assert.equal(c.cs.row()!.again, undefined);
    assert.ok(c.cs.row()!.to! <= said, 'in no segment yet');
    await c.pass(20 * MIN);
    await lookOf(c);
    assert.deepEqual([c.cs.row()!.threads, c.cs.row()!.gaps], [[], []]);
  }));

test("text taken out while a report is made: still said once that's sent, as it may not know of it", () =>
  using({}, async (c) => {
    await c.say(A, 'morning');
    await c.pass(20 * MIN);
    await lookOf(c);
    const { index } = c.inner;
    const call = index.call;
    index.call = async (ask, ms) => {
      const r = await call<never>(ask, ms);
      if ((ask as { kind: string }).kind !== 'indexState' || !c.be.stored.size) return r;
      index.call = call;
      for (const m of c.be.stored.values()) m.rules = 1;
      c.advance(2 * HOUR);
      await c.s.uploadNow();
      return r;
    };
    c.advance(10 * MIN);
    await lookOf(c);
    assert.deepEqual(c.cs.row()!.again!.threads.map((t) => t.id), [A]);
    // An answer of a drop's lost: known again once the marks are read.
    c.advance(10 * MIN);
    await lookOf(c);
    assert.equal(c.cs.row()!.again, undefined);
    await c.cs.took(A);
    await c.cs.took(B);
    c.advance(10 * MIN);
    await lookOf(c);
    assert.equal(c.cs.row()!.again!.threads.length, 2);
    c.advance(2 * HOUR);
    await c.s.uploadNow();
    c.advance(10 * MIN);
    await lookOf(c);
    assert.equal(c.cs.row()!.again, undefined);
  }));

test('a period put without a thread that is held: the others are told of its hours in the same moment', () =>
  using({}, async (c) => {
    await c.say(A, 'morning');
    const said = c.now();
    await c.say(B, 'evening');
    await c.pass(20 * MIN);
    await lookOf(c);
    const real = c.known.now.folderRead.bind(c.known.now);
    c.recs.set(A, { ...c.recs.get(A)!, cwd: '/tmp/away' });
    c.known.now.folderRead = (cwd) => cwd !== '/tmp/away' && real(cwd);
    const puts: unknown[] = [];
    const put = c.cs.hooks.put!;
    c.cs.hooks.put = (a, n) => (puts.push(a.lacks), put(a, n));
    // Each look after a put would say it all anew.
    c.sw.reports = false;
    await c.say(B, 'later');
    await c.pass(20 * MIN);
    assert.ok(puts.length && puts.every(Boolean));
    assert.deepEqual(await c.find('morning'), []);
    const row = c.cs.row()!;
    assert.ok(row.again!.spans.some((s) => s.from <= c.now() - 20 * MIN && s.to > c.now() - HOUR), JSON.stringify(row));
    c.sw.reports = true;
    c.advance(10 * MIN);
    await lookOf(c);
    assert.deepEqual([c.cs.row()!.again, c.cs.row()!.to! <= said], [undefined, true]);
  }));

test('while threads are read in again the others are told so, about every 10 minutes: not that search is off, nor nothing at all', () =>
  using({}, async (c) => {
    await c.say(A, 'morning');
    await c.pass(20 * MIN);
    await lookOf(c);
    const n = c.reports.length;
    const { index } = c.inner;
    const call = index.call;
    let as: Partial<IndexState> = { wait: { reading: 2 } };
    index.call = async (ask, ms) => ({ ...(await call<object>(ask, ms)), ...((ask as { kind: string }).kind === 'indexState' ? as : {}) }) as never;
    c.advance(MIN);
    await lookOf(c);
    assert.deepEqual([c.cants, c.cs.row()!.cant], [[], undefined], 'what it said is still true');
    for (let i = 0; i < 20; i++) {
      c.advance(MIN);
      await lookOf(c);
    }
    assert.deepEqual([c.reports.length, c.cants.map((x) => x.cant)], [n, ['reading', 'reading']]);
    // Off, then on with nothing proven yet: off no longer.
    c.sw.on = false;
    await (c.s as unknown as { report: () => Promise<void> }).report();
    assert.equal(c.cs.row()!.off, true);
    c.sw.on = true;
    await onAgain(c);
    as = { proof: undefined };
    c.advance(MIN);
    await lookOf(c);
    assert.deepEqual([c.cs.row()!.off, c.cs.row()!.cant], [undefined, 'unsure']);
    // Able to again: at once.
    as = {};
    c.advance(MIN);
    await lookOf(c);
    assert.ok(c.cs.row()!.to);
    // Not while it doesn't know what's been taken out of Convex.
    (c.s as unknown as { uploader: { taken: () => undefined } }).uploader.taken = () => undefined;
    c.advance(10 * MIN);
    await lookOf(c);
    assert.equal(c.cs.row()!.cant, 'unsure');
  }));

test('switched on again after a folder was made private: nothing is said till every such thread is out of Convex', () =>
  using({ tickMs: 20 }, async (c) => {
    await c.say(A, 'morning');
    await until(() => c.cs.row()?.to !== undefined, 'said');
    c.sw.on = false;
    await until(() => c.cs.row()!.off === true, 'said to be off');
    c.secret.add(A);
    let drops = 0;
    const drop = c.be.dropText.bind(c.be);
    const held = Promise.withResolvers<void>();
    c.be.dropText = async (...a) => (drops++, await held.promise, drop(...a));
    c.sw.on = true;
    const looks = setInterval(() => void c.s.uploadNow(), 20);
    try {
      await until(() => drops > 0, 'its drop asked for');
      await until(() => c.kinds.filter((k) => k === 'indexState').length > 5, 'looked at a few times');
      assert.ok(c.cs.row()!.off && c.be.stored.has(A));
      held.resolve();
      await until(() => !c.cs.row()!.off, 'said again');
      assert.equal(c.be.stored.has(A), false);
    } finally {
      clearInterval(looks);
    }
  }));

test("on a key of its own a computer has no index in Convex to tell of, only that it shares its threads, or that search is off", () =>
  using({}, async (c) => {
    c.sw.owner = false;
    await c.restart();
    await c.cs.b.ctx.db.insert('archiveMarks', { threadId: A, runnerId: 'laptop000001', throughSeq: 1, updatedAt: 1 });
    await c.say(A, 'morning');
    await lookOf(c);
    c.advance(MIN);
    await lookOf(c);
    assert.deepEqual([c.cants.map((x) => x.cant), c.reports], [['unsure'], []]);
    c.advance(10 * MIN);
    await lookOf(c);
    assert.equal(c.cants.length, 2);
    c.sw.on = false;
    await (c.s as unknown as { report: () => Promise<void> }).report();
    assert.deepEqual([c.reports.map((r) => r.report), c.cs.row()!.off], [[null], true]);
  }));

test("a report Convex won't take isn't sent again till it says something else", () =>
  using({}, async (c) => {
    await c.say(A, 'morning');
    await c.pass(20 * MIN);
    await lookOf(c);
    let tries = 0;
    let kind = 'badArgs';
    const { deps } = c.s as unknown as { deps: { text: { backend: () => ArchiveTextBackend } } };
    const { backend } = deps.text;
    deps.text.backend = () => ({ ...backend(), report: async () => (tries++, Promise.reject(Object.assign(new Error('no'), { data: { kind } }))) });
    for (let i = 0; i < 3; i++) {
      c.advance(10 * MIN);
      await lookOf(c);
    }
    assert.equal(tries, 1);
    kind = 'other';
    await c.say(B, 'hours ago', c.now() - 5 * HOUR);
    for (let i = 0; i < 3; i++) {
      c.advance(10 * MIN);
      await lookOf(c);
    }
    assert.equal(tries, 4, 'another, and any other failure is tried again');
  }));

test("a computer the main Mac hasn't let share says nothing of its index, and says it as soon as it's let", () =>
  using({}, async (c) => {
    await c.say(A, 'morning');
    await c.pass(20 * MIN);
    const search = c.s as unknown as { deps: { text: { backend: () => ArchiveTextBackend } }; uploader: { stat: UploadStatus }; report: () => Promise<void> };
    const { deps, uploader } = search;
    const { backend } = deps.text;
    let tries = 0;
    let taken = false;
    deps.text.backend = () => ({ ...backend(), report: async (...a) => (tries++, taken ? backend().report!(...a) : null) });
    const usage = uploader.stat.usage!;
    const looks = async () => {
      for (let i = 0; i < 3; i++) {
        c.advance(10 * MIN);
        await lookOf(c);
      }
    };
    uploader.stat.usage = { ...usage, allowance: 0 };
    await looks();
    assert.equal(tries, 0);
    // That its search is off is said all the same: it wouldn't hear of being let share.
    c.sw.on = false;
    taken = true;
    await search.report();
    assert.equal(c.cs.row()?.off, true);
    c.sw.on = true;
    taken = false;
    tries = 0;
    await onAgain(c);
    // Not heard yet that it's off: Convex takes none (archive.ts indexReport), and that isn't held to have been said.
    uploader.stat.usage = usage;
    await looks();
    const asked = tries;
    taken = true;
    await lookOf(c);
    const said = tries;
    assert.ok(asked > 0 && said > asked, `${asked}, then ${said}`);
    await lookOf(c);
    assert.equal(tries, said, 'said now');
    // Off for a moment: Convex has forgotten what was said, so it's said again at once.
    uploader.stat.usage = { ...usage, allowance: 0 };
    await lookOf(c);
    assert.equal(tries, said);
    uploader.stat.usage = usage;
    await lookOf(c);
    assert.ok(tries > said);
  }));

for (const how of ['handing over', 'its search switched off'] as const)
  test(`a word on its way as another comes between isn't said again as it was (${how})`, () => {
    let going = false;
    return using({ handingOver: () => (going ? 'handing over' : undefined) }, async (c) => {
      await c.say(A, 'morning');
      await c.pass(20 * MIN);
      await lookOf(c);
      const { deps } = c.s as unknown as { deps: { text: { backend: () => ArchiveTextBackend } } };
      const { backend } = deps.text;
      let held: (() => void) | undefined;
      let n = 0;
      deps.text.backend = () => ({ ...backend(), report: async (r, taken, after) => {
        n++;
        if (!held) await new Promise<void>((go) => (held = go));
        return backend().report!(r, taken, after);
      } });
      c.advance(10 * MIN);
      const looking = lookOf(c);
      await until(() => held !== undefined, 'on its way');
      // The next runner's: its search is off.
      await c.cs.report(null);
      if (how === 'handing over') going = true;
      else c.sw.on = false;
      held!();
      await looking;
      assert.equal(c.cs.row()!.off, true);
      assert.equal(n, how === 'handing over' ? 1 : 2);
    });
  });

test('two threads never indexed that turn private, the second as the first is being said: both are out', () =>
  using({}, async (c) => {
    await c.say(A, 'morning');
    await c.pass(20 * MIN);
    const two = ['33333333-cccc-4000-8000-000000000003', '44444444-dddd-4000-8000-000000000004'] as const;
    for (const id of two) {
      new Thread(path.join(c.home, 'threads'), id).add(c.now() - 5 * HOUR, user('evening'));
      c.recs.set(id, meta(id));
    }
    c.advance(MIN);
    await lookOf(c);
    const names = () => (c.cs.row()?.threads ?? []).flatMap((t) => t.some.map((x) => x.id)).sort();
    assert.deepEqual(names(), [...two]);
    const { deps, exclude } = c.s as unknown as { exclude: (id: string) => void; deps: { text: { backend: () => ArchiveTextBackend } } };
    const { backend } = deps.text;
    const hide = (id: string) => (c.secret.add(id), exclude.call(c.s, id));
    let first = true;
    deps.text.backend = () => ({ ...backend(), report: async (r, taken, after) => {
      if (first) hide(two[1]);
      first = false;
      return backend().report!(r, taken, after);
    } });
    hide(two[0]);
    await until(() => !names().length, 'both out');
  }));

test('a runner handing over leaves the word of a thread made private to the next one', () => {
  let going = false;
  return using({ handingOver: () => (going ? 'handing over' : undefined) }, async (c) => {
    await c.say(A, 'morning');
    await c.pass(20 * MIN);
    const C = '33333333-cccc-4000-8000-000000000003';
    new Thread(path.join(c.home, 'threads'), C).add(c.now() - 5 * HOUR, user('evening'));
    c.recs.set(C, meta(C));
    c.advance(MIN);
    await lookOf(c);
    const n = c.reports.length;
    const s = c.s as unknown as { exclude: (id: string) => void; unnaming?: boolean };
    going = true;
    c.secret.add(C);
    s.exclude(C);
    await until(() => !s.unnaming, 'looked at');
    assert.equal(c.reports.length, n);
  });
});

test("a runner handing over says nothing of its index: the next one does", () => {
  let going = false;
  return using({ handingOver: () => (going ? 'handing over' : undefined) }, async (c) => {
    await c.say(A, 'morning');
    await c.pass(20 * MIN);
    const n = c.reports.length;
    going = true;
    c.advance(20 * MIN);
    await status(c);
    assert.equal(c.reports.length, n);
    going = false;
    await status(c);
    assert.equal(c.reports.length, n + 1);
  });
});

test("nothing is said of what a search in Convex has while it holds more segments than it lists, or hasn't said what text it holds", () =>
  using({}, async (c) => {
    await c.say(A, 'morning');
    const { segments } = await c.cs.live();
    const proof = async (more = false) => (await c.inner.index.call<IndexState>({ kind: 'indexState', look: { live: { segments, more }, free: { recent: Infinity, older: Infinity } }, mine: [] }, 10_000)).proof;
    assert.ok(await proof());
    assert.equal(await proof(true), undefined);
    sql(c, "DELETE FROM meta WHERE key = 'marks'");
    assert.equal(await proof(), undefined);
  }));
