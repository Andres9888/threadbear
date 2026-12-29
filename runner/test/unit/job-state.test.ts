import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeHarness } from '../helpers/fakes.ts';
import { nullLogger } from '../../src/log.ts';
import { JobStates, LOOK_MS, queuedSince, worksElsewhere, type JobProbe, type Output } from '../../src/job-state.ts';
import { joinQueue, readLanding, setRunning, type Landing } from '../../src/land-queue.ts';
import { parseWhere, type BackgroundShell, type TaskFile } from '../../src/stuck-jobs.ts';

const SEC = 1000;
const MIN = 60 * SEC;
const at = 1_798_436_000_000;

// The scripts' own words: heavy on Tinker Desk, scripts/perf-lock.pl,
// scripts/host-turn.sh and desktop/scripts/remote.sh.
const HEAVY_HEAD = [
  'heavy: waiting for a turn on Tinker Desk (2 heavy jobs at a time):',
  '  running 21m    /Volumes/TinkerSSD/agent-work/x.sh  (in /Users/mikeysee)',
  '  running a Threadbear check or build (holds ~/.cache/threadbear-check/lock)',
  '  a Threadbear landing check or app update build is waiting for its turn, and goes first',
  '  waiting 57m    bash encode3.sh  (in /Users/mikeysee)',
].join('\n');
const PERF = 'Waiting for another build or measurement on cloud (/home/mike/.cache/threadbear-check/gate), held by perf-lock pid 132506 for 4m, running: remote.sh from slot-75; 1 other run waiting since before this one...';
const PERF_STILL = 'Still waiting for another build or measurement on tinker-desk: whoever holds it left no note (an older perf-lock.pl or lockf)';

test('output ending in a queue line says since when the job has waited', () => {
  assert.equal(queuedSince(`${HEAVY_HEAD}\n`, at, at), at);
  assert.equal(queuedSince(`${HEAVY_HEAD}\nheavy: still waiting, 30s so far\nheavy: still waiting, 17m so far\n`, at, at + 20 * SEC), at - 17 * MIN);
  assert.equal(queuedSince('heavy: still waiting, 2h50m so far\n', at, at), at - 170 * MIN);
  assert.equal(queuedSince(`${PERF}\n`, at, at + 4 * MIN), at);
  // It says so again every five minutes.
  assert.equal(queuedSince(`copied\n${PERF}\n${PERF_STILL}\n${PERF_STILL}\n`, at, at), at - 10 * MIN);
  assert.equal(queuedSince("Letting a landing's check or the app's update build go first on cloud...\n", at, at + 40 * MIN), at);
  assert.equal(queuedSince('Waiting for another check on tinker-desk to finish...\n', at, at + 40 * MIN), at);
  assert.equal(queuedSince('Waiting for another remote.sh run from this checkout on cloud to finish...\n', at, at + MIN), at);
});

test('output that went on past the queue, or only mentions one, is not in line', () => {
  for (const text of [
    '',
    'heavy: still waiting, 17m so far\nheavy: your turn, after waiting 18m\n',
    'heavy: still waiting, 17m so far\nRunning 12 tests\n',
    `${PERF}\nok    lint   4s\n`,
    'grep: heavy: still waiting, 17m so far (from the log)\n',
    '  running 12 tests\n',
    'Waiting for the server to start...\n',
  ]) assert.equal(queuedSince(text, at, at), undefined, text);
});

test('a queue line its script would have repeated by now no longer counts', () => {
  assert.equal(queuedSince('heavy: still waiting, 17m so far\n', at, at + 3 * MIN), undefined);
  assert.equal(queuedSince(`${PERF_STILL}\n`, at, at + 7 * MIN), undefined, 'perf-lock says nothing when its turn comes');
  assert.equal(queuedSince('Waiting for another remote.sh run from this checkout on cloud to finish...\n', at, at + 11 * MIN), undefined);
});

class FakeProbe implements JobProbe {
  files = new Map<string, TaskFile>();
  own = new Map<string, Output>();
  logs = new Map<string, Output>();
  bySession: BackgroundShell[] = [];
  landings = new Map<string, Landing>();
  looks = 0;
  async taskFile(_s: string, id: string) { return this.files.get(id); }
  async shells(ids: string[]) { this.looks++; return new Map(ids.map((s) => [s, this.bySession] as [string, BackgroundShell[]])); }
  async output(_s: string, id: string) { return this.own.get(id); }
  async log(file: string) { return this.logs.get(file); }
  async landing(cwd: string) { return this.landings.get(cwd); }
}

const job = (id: string, kind: 'shell' | 'agent' | 'monitor' = 'shell') => ({ id, type: 'local_bash', kind, description: `job ${id}` });

function setUp(tasks = [job('b1')]) {
  const h = makeHarness();
  const probe = new FakeProbe();
  const states = new JobStates({ host: h.runner, clock: h.clock, log: nullLogger, probe });
  const { thread } = h.runner.create({ text: 'Convert the videos', accountId: 'claude-3' });
  const s = h.adapter.last;
  s.init();
  s.out({ kind: 'tasks', tasks });
  s.result('completed');
  const began = h.clock.now();
  const state = (i = 0) => h.runner.get(thread.id).background?.[i]?.state;
  const iso = (ms: number) => new Date(ms).toISOString();
  // A shell with this much CPU, writing to its task file at `wrote`.
  const shell = (cpu: number, more: { command?: string; files?: string[]; cwd?: string } = {}, id = 'b1'): BackgroundShell =>
    ({ taskId: id, cpuSeconds: cpu, commands: ['zsh'], processes: [{ pid: 10, cpuSeconds: cpu, startedAt: began, command: more.command ?? 'npm test', files: more.files, cwd: more.cwd }] });
  const wrote = (text: string, when = h.clock.now(), id = 'b1') => {
    probe.files.set(id, { startedAt: began, lastOutputAt: when });
    probe.own.set(id, { text, writtenAt: when });
  };
  return { h, probe, states, thread, s, began, state, iso, shell, wrote };
}

test('a job in line says so, keeps when it joined, and works from when its turn came', async () => {
  const { h, probe, states, began, state, iso, shell, wrote } = setUp();
  probe.bySession = [shell(0.1)];
  wrote(`${HEAVY_HEAD}\n`);
  await states.look();
  assert.deepEqual(state(), { is: 'queued', since: iso(began) });

  h.clock.advance(17 * MIN + 40 * SEC);
  wrote('heavy: still waiting, 17m so far\n');
  await states.look();
  assert.deepEqual(state(), { is: 'queued', since: iso(began) }, 'the rounding in "17m" does not move it');

  h.clock.advance(MIN);
  const turn = h.clock.now();
  wrote('heavy: still waiting, 18m so far\nheavy: your turn, after waiting 18m\n');
  await states.look();
  assert.deepEqual(state(), { is: 'working', since: iso(turn) });
});

test('a queue line in the log a job writes to counts too, and later output there ends it', async () => {
  const { h, probe, states, began, state, iso, shell, wrote } = setUp();
  wrote('', began);
  probe.bySession = [shell(0.1, { files: ['/tmp/check.log'] })];
  probe.logs.set('/tmp/check.log', { text: `${PERF}\n`, writtenAt: h.clock.now() });
  await states.look();
  assert.equal(state()?.is, 'queued');
  h.clock.advance(MIN);
  probe.logs.set('/tmp/check.log', { text: `${PERF}\nok lint\n`, writtenAt: h.clock.now() });
  await states.look();
  assert.deepEqual(state(), { is: 'working', since: iso(h.clock.now()) });
});

test('output or CPU makes a job working; with neither it is left as today', async () => {
  const { h, probe, states, began, state, iso, shell, wrote } = setUp();
  // An ssh that has said nothing: nobody can tell from here.
  wrote('', began);
  probe.bySession = [shell(0.02)];
  h.clock.advance(5 * MIN);
  await states.look();
  assert.equal(state(), undefined);

  probe.bySession = [shell(3)];
  h.clock.advance(30 * SEC);
  await states.look();
  assert.deepEqual(state(), { is: 'working', since: iso(began) });
});

test('a sub-agent works while its transcript is written; a monitor says nothing', async () => {
  const { h, probe, states, began, state, iso } = setUp([job('a1', 'agent'), job('m1', 'monitor')]);
  h.clock.advance(6 * MIN);
  probe.files.set('a1', { startedAt: began, lastOutputAt: h.clock.now() });
  probe.files.set('m1', { startedAt: began, lastOutputAt: h.clock.now() });
  await states.look();
  assert.deepEqual(state(0), { is: 'working', since: iso(began) });
  assert.equal(state(1), undefined);
});

test('half an hour with no output and no CPU is quiet, counted from the last sign of life', async () => {
  const { h, probe, states, began, state, iso, shell, wrote } = setUp();
  wrote('Building\n');
  probe.bySession = [shell(1)];
  await states.look();
  assert.equal(state()?.is, 'working');
  h.clock.advance(29 * MIN);
  await states.look();
  assert.equal(state()?.is, 'working');
  h.clock.advance(5 * MIN);
  await states.look();
  assert.deepEqual(state(), { is: 'quiet', since: iso(began) });

  // It moves again.
  wrote('Building\nLinking\n');
  await states.look();
  assert.deepEqual(state(), { is: 'working', since: iso(began) });
});

test('a silent job seen for the first time is not called quiet on one look', async () => {
  const { h, probe, states, began, state, shell, wrote } = setUp();
  wrote('', began);
  h.clock.advance(50 * MIN);
  probe.bySession = [shell(0.1)];
  await states.look();
  assert.equal(state(), undefined, 'it may be using the CPU');
  h.clock.advance(5 * MIN);
  await states.look();
  assert.equal(state()?.is, 'quiet');
});

test('a landing is in line, then working, by the landing queue; one it does not know is left as today', async () => {
  const { h, probe, states, began, state, iso, shell, wrote } = setUp();
  wrote('', began);
  probe.bySession = [shell(0.1, { command: 'node /x/bin/tb land', cwd: '/wt/slot-1' })];
  probe.landings.set('/wt/slot-1', { is: 'queued', since: began - 1000 });
  h.clock.advance(40 * MIN);
  await states.look();
  assert.deepEqual(state(), { is: 'queued', since: iso(began - 1000) });
  probe.landings.set('/wt/slot-1', { is: 'working', since: h.clock.now() });
  await states.look();
  assert.deepEqual(state(), { is: 'working', since: iso(h.clock.now()) });

  probe.landings.clear();
  h.clock.advance(10 * MIN);
  await states.look();
  assert.equal(state(), undefined, 'silent by design, so never quiet');
});

test('a job waiting for Mike to press Done is never called quiet', async () => {
  const { h, probe, states, began, state, shell, wrote } = setUp();
  wrote('', began);
  probe.bySession = [shell(0.1, { command: 'node /x/browserbear handoff t1 --wait --timeout 7200' })];
  await states.look();
  h.clock.advance(40 * MIN);
  await states.look();
  assert.equal(state(), undefined);
});

test('a look that changes nothing sends nothing, and a new turn takes the states off', async () => {
  const { h, probe, states, thread, state, shell, wrote } = setUp();
  probe.bySession = [shell(0.1)];
  wrote('Building\n');
  await states.look();
  const sent = () => h.notes.filter((n) => n.method === 'thread.updated').length;
  const before = sent();
  h.clock.advance(MIN);
  wrote('Building more\n');
  await states.look();
  assert.equal(sent(), before);

  h.runner.send(thread.id, 'How is it going?');
  assert.equal(state(), undefined);
});

test('nothing is looked at with no job left running, and start() looks until stopped', async () => {
  const { h, probe, states, s, shell, wrote } = setUp();
  probe.bySession = [shell(0.1)];
  wrote('Building\n');
  states.start();
  h.clock.advance(LOOK_MS);
  await new Promise((r) => setImmediate(r));
  assert.equal(probe.looks, 1);
  s.out({ kind: 'tasks', tasks: [] });
  await states.look();
  assert.equal(probe.looks, 1);
  states.stop();
});

test('where a process writes and works, from lsof', () => {
  const where = parseWhere('p10\nfcwd\ntDIR\nn/wt/slot-1\nf1\ntREG\nn/tmp/check.log\nf2\ntREG\nn/tmp/check.log\np11\nfcwd\ntDIR\nn/\nf1\ntPIPE\nn->0xabc\nf2\ntCHR\nn/dev/null\n');
  assert.deepEqual(where.get(10), { files: ['/tmp/check.log'], piped: false, cwd: '/wt/slot-1' });
  assert.deepEqual(where.get(11), { files: [], piped: true, cwd: '/' });
});

test('output that goes down a pipe where nobody can see it is never called quiet', async () => {
  const { h, probe, states, began, state, shell, wrote } = setUp();
  wrote('', began);
  const piped = shell(0.1);
  piped.processes![0].piped = true;
  probe.bySession = [piped];
  await states.look();
  h.clock.advance(40 * MIN);
  await states.look();
  assert.equal(state(), undefined);
});

// Both from 28 Dec 2026, 36 minutes in with nothing in their output: one in
// line on the cloud machine, one behind it on remote.sh's own lock.
test('a job waiting on another machine with no line to read is left as today', async () => {
  const shapes = [
    ['/bin/bash desktop/scripts/remote.sh cloud -- bash -c cd desktop && cargo clippy', "ssh -o ServerAliveInterval=30 cloud env THREADBEAR_PERF_LOCK_LABEL='remote.sh from slot-16' bash"],
    ['/bin/bash desktop/scripts/remote.sh cloud -- desktop/scripts/spec.sh', 'perl -e use Fcntl ":flock"; flock($f, LOCK_EX) or exit 1 1'],
    ['/bin/bash /w/scripts/check-remote.sh cloud,tinker-desk --quick'],
    ['ssh tinker-desk ~/.local/bin/heavy bash encode.sh'],
  ];
  for (const commands of shapes) {
    const { h, probe, states, began, state, shell, wrote } = setUp();
    wrote('', began);
    // Copying the checkout over takes some CPU here, which isn't its turn.
    for (const [minute, cpu] of [[1, 3], [36, 3.1], [6, 3.1], [30, 3.2]]) {
      h.clock.advance(minute * MIN);
      const tree = shell(cpu, { command: "/bin/zsh -c 'x' > /tmp/x.log" });
      tree.processes!.push(...commands.map((command, i) => ({ command, pid: 20 + i, cpuSeconds: 0, startedAt: began })));
      probe.bySession = [tree];
      await states.look();
      assert.equal(state(), undefined, `${commands[0]} after ${minute}m`);
    }
    // Back on this Mac, its half hour starts over.
    probe.bySession = [shell(3.2)];
    for (let i = 0; i < 5; i++) {
      h.clock.advance(5 * MIN);
      await states.look();
      assert.equal(state(), undefined);
    }
    h.clock.advance(6 * MIN);
    await states.look();
    assert.equal(state()?.is, 'quiet');
  }
});

test('waiting on another machine is told by the process, not by text that mentions it', () => {
  for (const line of ['ssh box ls', '/usr/bin/ssh -T box', 'bash scripts/check-remote.sh cloud', 'perl /w/scripts/perf-lock.pl - bash x', '/bin/bash /Users/m/.local/bin/heavy make']) assert.equal(worksElsewhere(line), true, line);
  for (const line of ['/bin/zsh -c desktop/scripts/remote.sh cloud -- x; sleep 9999', 'grep ssh notes.txt', 'node server.mjs ssh', 'sleep 60', '']) assert.equal(worksElsewhere(line), false, line);
});

test("a landing's place is read from the queue's files, which are left alone", () => {
  const wt = path.join('/wt', 'slot-1');
  const common = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-landing-'));
  try {
    const mine = joinQueue(common, { branch: 'thread/a', path: wt, base: 'b', commit: 'c' } as Parameters<typeof joinQueue>[1]);
    assert.deepEqual(readLanding(common, path.join(wt, 'runner')), { is: 'queued', since: mine.at });
    assert.equal(readLanding(common, `${wt}0`), undefined);
    setRunning(common, { startedAt: 5000, branches: ['thread/a'], entries: [mine.id], pid: process.pid });
    assert.deepEqual(readLanding(common, wt), { is: 'working', since: 5000 });
    setRunning(common, { startedAt: 5000, branches: ['thread/a'], entries: [mine.id], pid: process.pid, waitingHosts: { attempt: 1, retryAt: 9000 } });
    assert.equal(readLanding(common, wt)?.is, 'queued', 'no machine to check on yet');
    assert.equal(fs.readdirSync(path.join(common, 'threadbear-land-queue')).length, 1);
  } finally {
    fs.rmSync(common, { recursive: true, force: true });
  }
});
