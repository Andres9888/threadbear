// What a Cloud machine makes sure of before it sleeps (sync.ts flushAll, under
// prepareCloudSleep): everything changed is up, the sidebar index and commands'
// finishes included, or it says it isn't.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeHarness, tick } from '../helpers/fakes.ts';
import { nullLogger } from '../../src/log.ts';
import { ConvexSync } from '../../src/sync.ts';

const KEY = `tbr_${'b'.repeat(64)}`;
const URL = 'https://dep.convex.cloud';

test("flushAll waits for a flush already going, runs its own to the end, and fails if anything is left or it failed", async () => {
  const h = makeHarness();
  const t = h.runner.create({ text: 'hi', cwd: h.cfg.defaults.cwd, accountId: 'claude-main' }).thread;
  let release!: () => void;
  let gate: Promise<void> | undefined;
  let fail = false;
  const upserts: number[] = [];
  const sync = new ConvexSync({
    config: { enabled: true, url: URL, name: 'cloud', runnerId: 'cloud0runner' },
    key: KEY,
    runner: h.runner,
    version: '0.1.0+test',
    startedAt: '2026-11-19T00:00:00.000Z',
    clock: h.clock,
    log: nullLogger,
    post: async (_kind, fn) => {
      if (fn === 'sync:heartbeat') return { apiVersion: 89 };
      if (fn === 'sync:upsertThreads') {
        upserts.push(Date.now());
        if (gate) await gate;
        if (fail) throw new Error('network down');
      }
      return null;
    },
  });
  sync.start();
  await sync.flushNow();
  // A flush under way, held up; a change made meanwhile.
  gate = new Promise((r) => (release = r));
  h.runner.update({ threadId: t.id, title: 'one' });
  void sync.flushNow();
  await tick();
  h.runner.update({ threadId: t.id, title: 'two' });
  let done = false;
  const all = sync.flushAll().then(() => (done = true));
  await tick(10);
  assert.equal(done, false, 'it waits for the flush going');
  const before = upserts.length;
  gate = undefined;
  release();
  await all;
  assert.ok(upserts.length > before, 'and then runs one of its own, with the change made meanwhile');
  // A flush that fails: so does flushAll.
  fail = true;
  h.runner.update({ threadId: t.id, title: 'three' });
  await assert.rejects(sync.flushAll(), /didn't all go up: network down/);
  await sync.stop();
});

test('flushAll waiting on a flush when the sync stops fails, rather than spinning for good', async () => {
  const h = makeHarness();
  const t = h.runner.create({ text: 'hi', cwd: h.cfg.defaults.cwd, accountId: 'claude-main' }).thread;
  let release!: () => void;
  let gate: Promise<void> | undefined;
  const sync = new ConvexSync({
    config: { enabled: true, url: URL, name: 'cloud', runnerId: 'cloud0runner' },
    key: KEY,
    runner: h.runner,
    version: '0.1.0+test',
    startedAt: '2026-11-19T00:00:00.000Z',
    clock: h.clock,
    log: nullLogger,
    post: async (_kind, fn) => {
      if (fn === 'sync:heartbeat') return { apiVersion: 89 };
      if (fn === 'sync:upsertThreads' && gate) await gate;
      return null;
    },
  });
  sync.start();
  await sync.flushNow();
  gate = new Promise((r) => (release = r));
  h.runner.update({ threadId: t.id, title: 'one' });
  void sync.flushNow();
  await tick();
  const all = sync.flushAll();
  await tick(10);
  // The sync stops (a handover) while it waits.
  const stopped = sync.stop();
  gate = undefined;
  release();
  await assert.rejects(all, /sync/);
  await stopped;
});

test("flushAll waits for the sidebar index's rows too, and fails when they do", async () => {
  const h = makeHarness();
  const t = h.runner.create({ text: 'hi', cwd: h.cfg.defaults.cwd, accountId: 'claude-main' }).thread;
  const calls: string[] = [];
  let indexFails = 0;
  const sync = new ConvexSync({
    config: { enabled: true, url: URL, name: 'cloud', runnerId: 'cloud0runner' },
    key: KEY,
    home: h.home,
    runner: h.runner,
    version: '0.1.0+test',
    startedAt: '2026-11-19T00:00:00.000Z',
    clock: h.clock,
    log: nullLogger,
    post: async (_kind, fn) => {
      calls.push(fn);
      if (fn === 'sync:heartbeat') return { apiVersion: 89 };
      if (fn === 'sync:messageHeads') return [];
      if (fn === 'sync:setThreadIndex' && indexFails-- > 0) throw new Error('network down');
      return null;
    },
    subscriber: { subscribe: () => () => {}, close: () => {} },
  });
  sync.start();
  await tick(10);
  await sync.flushAll();
  assert.ok(calls.includes('sync:upsertThreads'));
  assert.ok(calls.includes('sync:appendMessages'));
  assert.ok(calls.includes('sync:setThreadIndex'), "the sidebar index's row went up before flushAll resolved");
  // An index write that fails fails flushAll.
  indexFails = 1;
  h.runner.update({ threadId: t.id, title: 'renamed' });
  await assert.rejects(sync.flushAll(), /sidebar index didn't go up/);
  await sync.stop();
});

test("a command's finish goes once at a time: flushAll waits for one already on its way rather than send it again beside it", async () => {
  const h = makeHarness();
  const t = h.runner.create({ text: 'hi', cwd: h.cfg.defaults.cwd, accountId: 'claude-main' }).thread;
  const sent: string[] = [];
  let push!: (v: unknown) => void;
  let gate: Promise<void> | undefined;
  let open!: () => void;
  let fail = true;
  const sync = new ConvexSync({
    config: { enabled: true, url: URL, name: 'cloud', runnerId: 'cloud0runner' },
    key: KEY,
    runner: h.runner,
    version: '0.1.0+test',
    startedAt: '2026-11-19T00:00:00.000Z',
    clock: h.clock,
    log: nullLogger,
    post: async (_kind, fn, args) => {
      if (fn === 'sync:heartbeat') return { apiVersion: 89 };
      if (fn === 'sync:takeCommand') return true;
      if (fn === 'sync:messageHeads') return [];
      if (fn === 'sync:finishCommand') {
        sent.push(String(args.commandId));
        if (gate) await gate;
        if (fail) throw new Error('network down');
      }
      return null;
    },
    subscriber: { subscribe: (fn, _a, onUpdate) => ((fn === 'sync:pendingCommands' && (push = onUpdate)), () => {}), close: () => {} },
    commands: { send: () => undefined, respondApproval: () => undefined, answerSecret: () => undefined, update: () => undefined, markSeen: () => undefined, create: () => ({ thread: t }), share: () => undefined },
  });
  sync.start();
  await tick();
  // Its first try fails; a heartbeat's retry is then held up on its way.
  push([{ commandId: 'c1', kind: 'send', threadId: t.id, args: { text: 'a' }, createdAt: 1 }]);
  await tick(10);
  assert.deepEqual(sent, ['c1']);
  fail = false;
  gate = new Promise((r) => (open = r));
  h.clock.advance(60_000);
  await tick(10);
  assert.deepEqual(sent, ['c1', 'c1'], 'the retry is on its way');
  // flushAll starts meanwhile: it waits for that one and, as it went, sends none of its own.
  const all = sync.flushAll();
  await tick(10);
  assert.deepEqual(sent, ['c1', 'c1']);
  gate = undefined;
  open();
  await all;
  assert.deepEqual(sent, ['c1', 'c1']);
  await sync.stop();
});

test("a finish that can't go fails flushAll, and goes with the next heartbeat once it can", async () => {
  const h = makeHarness();
  const t = h.runner.create({ text: 'hi', cwd: h.cfg.defaults.cwd, accountId: 'claude-main' }).thread;
  const finished: string[] = [];
  let push!: (v: unknown) => void;
  let fail = true;
  const sync = new ConvexSync({
    config: { enabled: true, url: URL, name: 'cloud', runnerId: 'cloud0runner' },
    key: KEY,
    runner: h.runner,
    version: '0.1.0+test',
    startedAt: '2026-11-19T00:00:00.000Z',
    clock: h.clock,
    log: nullLogger,
    post: async (_kind, fn, args) => {
      if (fn === 'sync:heartbeat') return { apiVersion: 89 };
      if (fn === 'sync:takeCommand') return true;
      if (fn === 'sync:messageHeads') return [];
      if (fn === 'sync:finishCommand') {
        if (fail) throw new Error('network down');
        finished.push(String(args.commandId));
      }
      return null;
    },
    subscriber: { subscribe: (fn, _a, onUpdate) => ((fn === 'sync:pendingCommands' && (push = onUpdate)), () => {}), close: () => {} },
    commands: { send: () => undefined, respondApproval: () => undefined, answerSecret: () => undefined, update: () => undefined, markSeen: () => undefined, create: () => ({ thread: t }), share: () => undefined },
  });
  sync.start();
  await tick();
  push([{ commandId: 'c1', kind: 'send', threadId: t.id, args: { text: 'a' }, createdAt: 1 }]);
  await tick(10);
  await assert.rejects(sync.flushAll(), /finish didn't go up/);
  assert.deepEqual(finished, []);
  fail = false;
  h.clock.advance(60_000);
  await tick(10);
  assert.deepEqual(finished, ['c1']);
  await sync.flushAll();
  assert.deepEqual(finished, ['c1']);
  await sync.stop();
});
