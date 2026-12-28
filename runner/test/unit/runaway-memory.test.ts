import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { makeHarness } from '../helpers/fakes.ts';
import { nullLogger } from '../../src/log.ts';
import { RunawayMemory, parseTop, realProbe, type MemoryProbe, type Proc } from '../../src/runaway-memory.ts';

const GB = 1024 ** 3;

class FakeProbe implements MemoryProbe {
  procs: Proc[] = [];
  used = new Map<number, number>();
  listed = 0;
  asked: number[][] = [];
  killed: number[] = [];
  duringMeasuring = () => {};
  refuse = new Set<number>();
  async processes() {
    this.listed++;
    return this.procs;
  }
  async footprints(pids: number[]) {
    this.asked.push(pids);
    this.duringMeasuring();
    return this.used;
  }
  kill({ pid }: Proc) {
    if (this.refuse.has(pid)) throw new Error('kill ESRCH');
    this.killed.push(pid);
  }
}

function setUp() {
  const h = makeHarness();
  const probe = new FakeProbe();
  const { thread } = h.runner.create({ text: 'Run the tests', accountId: 'claude-3' });
  h.adapter.last.init();
  const clis = [{ pid: 100, threadId: thread.id }];
  const experiment = { on: true };
  const check = new RunawayMemory({ on: () => experiment.on, host: h.runner, clis: () => clis, clock: h.clock, log: nullLogger, limit: 48 * GB, probe });
  // A thread's CLI, its shell and the test under it, as on 25 Dec 2026.
  probe.procs = [
    { pid: 100, ppid: 1, rss: 0.25 * GB, started: 'Mon', name: 'claude' },
    { pid: 101, ppid: 100, rss: 0.01 * GB, started: 'Mon', name: 'zsh' },
    { pid: 102, ppid: 101, rss: 8.5 * GB, started: 'Mon', name: 'node' },
    { pid: 200, ppid: 1, rss: 9 * GB, started: 'Mon', name: 'the user\'s own' },
  ];
  const told = () => h.events(thread.id).filter((e) => e.type === 'user.message' && e.origin === 'runner').map((e) => String(e.text));
  return { h, thread, clis, experiment, probe, check, told };
}

test('a program using more memory than the computer has is stopped by itself, and its thread told', async () => {
  const { probe, check, told } = setUp();
  probe.used = new Map([[102, 187 * GB]]);
  await check.sweep();
  assert.deepEqual(probe.killed, [102]);
  assert.equal(told().length, 1);
  assert.match(told()[0], /187 GB/);
  assert.match(told()[0], /- node, process 102\b/);
});

test('with the experiment off nothing is listed, measured or stopped, and turning it on needs no restart', async () => {
  const { experiment, probe, check } = setUp();
  probe.used = new Map([[102, 187 * GB]]);
  experiment.on = false;
  await check.sweep();
  assert.equal(probe.listed, 0);
  assert.deepEqual(probe.killed, []);
  experiment.on = true;
  await check.sweep();
  assert.deepEqual(probe.killed, [102]);
});

test('start() looks every 15 seconds until stopped, so the experiment can be switched on later', { skip: process.platform !== 'darwin' }, async () => {
  const { h, experiment, probe, check } = setUp();
  probe.used = new Map([[102, 187 * GB]]);
  const wait15s = async () => {
    h.clock.advance(15_000);
    await new Promise((r) => setImmediate(r));
  };
  experiment.on = false;
  check.start();
  await wait15s();
  assert.deepEqual(probe.killed, []);
  experiment.on = true;
  await wait15s();
  assert.deepEqual(probe.killed, [102]);
  check.stop();
  await wait15s();
  assert.deepEqual(probe.killed, [102]);
});

test('a program the threads did not start is never measured or stopped', async () => {
  const { probe, check, told } = setUp();
  probe.used = new Map([[200, 187 * GB]]);
  await check.sweep();
  assert.deepEqual(probe.asked, [[102]]);
  assert.deepEqual(probe.killed, []);
  assert.deepEqual(told(), []);
});

test('a big program that fits in the computer is left alone', async () => {
  const { probe, check, told } = setUp();
  probe.used = new Map([[102, 48 * GB]]);
  await check.sweep();
  assert.deepEqual(probe.killed, []);
  assert.deepEqual(told(), []);
});

test("a thread's own CLI is not stopped", async () => {
  const { probe, check } = setUp();
  probe.procs[0].rss = 9 * GB;
  probe.used = new Map([[100, 187 * GB]]);
  await check.sweep();
  assert.deepEqual(probe.killed, []);
});

for (const [what, change] of [
  ['its number went to another program', (s: ReturnType<typeof setUp>) => (s.probe.procs = s.probe.procs.map((p) => (p.pid === 102 ? { ...p, started: 'Tue' } : p)))],
  ["the thread's CLI ended", (s: ReturnType<typeof setUp>) => void s.clis.pop()],
  ['the experiment was switched off', (s: ReturnType<typeof setUp>) => (s.experiment.on = false)],
  ['the thread was archived', (s: ReturnType<typeof setUp>) => s.h.runner.update({ threadId: s.thread.id, archived: true })],
  // Its CLI is on its way out, and a message would wake it.
  ['the thread was hibernated', (s: ReturnType<typeof setUp>) => s.h.runner.update({ threadId: s.thread.id, snoozedUntil: new Date(s.h.clock.now() + 3_600_000).toISOString() })],
  // Ended and not yet reaped, or it let the memory go.
  ['it let go of its memory', (s: ReturnType<typeof setUp>) => (s.probe.procs = s.probe.procs.map((p) => (p.pid === 102 ? { ...p, rss: 0 } : p)))],
  ['the runner was stopping', (s: ReturnType<typeof setUp>) => s.check.stop()],
] as const) {
  test(`nothing is stopped when ${what} while it was measured`, async () => {
    const s = setUp();
    s.probe.used = new Map([[102, 187 * GB]]);
    s.probe.duringMeasuring = () => void change(s);
    await s.check.sweep();
    assert.deepEqual(s.probe.asked, [[102]]);
    assert.deepEqual(s.probe.killed, []);
    assert.deepEqual(s.told(), []);
  });
}

test('told while a card waits on the user, the message goes after the turn, so the card stays', async () => {
  const { h, thread, probe, check, told } = setUp();
  probe.used = new Map([[102, 187 * GB]]);
  const { rec } = h.runner.threads.get(thread.id)!;
  rec.status = 'waiting';
  await check.sweep();
  assert.deepEqual(probe.killed, [102]);
  assert.deepEqual(told(), []);
  assert.deepEqual(rec.queue.map((q) => q.wakeReason), ['A program used too much memory']);
});

test("a CLI the runner uses for itself, not a thread's, is not looked under", async () => {
  const { clis, probe, check } = setUp();
  clis[0].threadId = 'commands:claude-3';
  await check.sweep();
  assert.deepEqual(probe.asked, []);
});

test('one program that cannot be stopped does not save the next', async () => {
  const { probe, check, told } = setUp();
  probe.procs.push({ pid: 103, ppid: 101, rss: 8 * GB, started: 'Mon', name: 'node' });
  probe.used = new Map([[102, 187 * GB], [103, 90 * GB]]);
  for (const [stuck, other] of [[102, 103], [103, 102]]) {
    probe.killed = [];
    probe.refuse = new Set([stuck]);
    await check.sweep();
    assert.deepEqual(probe.killed, [other]);
  }
  assert.equal(told().length, 2);
});

test('nothing is measured while every program is small', async () => {
  const { probe, check } = setUp();
  probe.procs[2].rss = 0.5 * GB;
  await check.sweep();
  assert.deepEqual(probe.asked, []);
});

test("top's sizes are read in every unit it prints, with its marks for growing and shrinking", () => {
  const text = 'Processes: 1110 total\nPhysMem: 27G used\n\nPID    MEM\n88730  187G+\n25940  2407M\n14875  2752K-\n9      512B\n';
  assert.deepEqual([...parseTop(text)], [[88730, 187 * GB], [25940, 2407 * 1024 ** 2], [14875, 2752 * 1024], [9, 512]]);
});

test('on a real Mac a program is listed with its parent and without its arguments, measured and stopped', { skip: process.platform !== 'darwin' }, async () => {
  const child = spawn(process.execPath, ['-e', 'process.title = "npm exec tool --token=made-up"; globalThis.kept = Buffer.alloc(200 * 1024 ** 2, 1); console.log("ready"); setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    await once(child.stdout, 'data');
    const probe = realProbe();
    const row = (await probe.processes()).find((p) => p.pid === child.pid);
    assert.equal(row?.ppid, process.pid);
    assert.equal(row!.name, path.basename(process.execPath));
    assert.ok(Math.abs(Date.parse(row!.started) - Date.now()) < 60_000, row!.started);
    assert.ok(row!.rss > 100 * 1024 ** 2, `rss ${row!.rss}`);
    const used = (await probe.footprints([child.pid!])).get(child.pid!)!;
    assert.ok(used > 200 * 1024 ** 2 && used < 1024 ** 3, `footprint ${used}`);
    const gone = once(child, 'exit');
    // Not when its number has gone to a program started at another time.
    assert.throws(() => probe.kill({ ...row!, started: 'Mon Jan  1 00:00:00 2024' }), /no longer/);
    assert.equal(child.exitCode ?? child.signalCode, null);
    probe.kill(row!);
    assert.equal((await gone)[1], 'SIGKILL');
  } finally {
    child.kill('SIGKILL');
  }
});
