// Explicit state machines, sleep-aware timeouts, offline recovery, and carried
// entry supersession for `tb land` (runner/src/land-machine.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CARRIED_MAX_FAILS,
  CARRY_MS,
  CHECK_MAX_MS,
  DEFAULT_LAND_RUN_LIMITS,
  OFFLINE_RETRY_MAX_MS,
  STALE_ENTRY_LOCK_MS,
  classifyLandEntry,
  createActiveClock,
  createInitialLandRun,
  moveLandEntry,
  moveLandRun,
  type QueueEntry,
} from '../../src/land-machine.ts';
import { CHECK_HOSTS_OFFLINE, land, landLimits } from '../../src/worktrees.ts';
import { joinQueue, queueDir, readEntry, setRunning, waiting, waitingLine, writeEntry } from '../../src/land-queue.ts';
import { capture, commit, makeBranch, makeRepo, sh } from '../helpers/worktrees-git.ts';

function sampleEntry(extra: Partial<QueueEntry> = {}): QueueEntry {
  return {
    id: '1-100-abc',
    pid: 100,
    at: 1000,
    branch: 'thread/a0000000',
    path: '/tmp/wt',
    base: 'aaaa',
    commit: 'bbbb',
    ...extra,
  };
}

test('ActiveClock clamps laptop sleep jumps while keeping wall-clock elapsed time', () => {
  const clock = createActiveClock(0, 5_000, 30_000);
  // Normal 5s tick while awake
  assert.deepEqual(clock.sample(5_000), { sleptMs: 0, activeMs: 5_000, wallMs: 5_000 });
  // Normal 10s tick while awake
  assert.deepEqual(clock.sample(15_000), { sleptMs: 0, activeMs: 15_000, wallMs: 15_000 });
  // Laptop sleeps for 1 hour (3,600,000 ms jump): active advances by 5s, slept is 3,595,000 ms
  assert.deepEqual(clock.sample(3_615_000), { sleptMs: 3_595_000, activeMs: 20_000, wallMs: 3_615_000 });
  // Another normal 5s awake tick
  assert.deepEqual(clock.sample(3_620_000), { sleptMs: 0, activeMs: 25_000, wallMs: 3_620_000 });
});

test('classifyLandEntry classifies every queue entry state and drop reason', () => {
  const now = 10_000_000;
  assert.equal(classifyLandEntry(sampleEntry({ result: { landed: 'c', commits: 'x', together: [] } }), { ownerAlive: true, inRunning: false, now }).kind, 'landed');
  assert.deepEqual(classifyLandEntry(sampleEntry({ result: { landed: 'c', commits: 'x', together: [] } }), { ownerAlive: false, inRunning: false, now }), { kind: 'dropped', reason: 'owner_gone' });
  assert.equal(classifyLandEntry(sampleEntry({ refused: { text: 'no', at: 'm' } }), { ownerAlive: true, inRunning: false, now }).kind, 'refused');
  assert.deepEqual(classifyLandEntry(sampleEntry({ refused: { text: 'no', at: 'm' } }), { ownerAlive: false, inRunning: false, now }), { kind: 'dropped', reason: 'owner_gone' });
  assert.equal(classifyLandEntry(sampleEntry(), { ownerAlive: false, inRunning: true, now }).kind, 'checking');
  assert.equal(classifyLandEntry(sampleEntry({ alone: { why: 'x', at: now } }), { ownerAlive: true, inRunning: false, now }).kind, 'alone');
  assert.deepEqual(classifyLandEntry(sampleEntry({ alone: { why: 'x', at: now } }), { ownerAlive: false, inRunning: false, now }), { kind: 'dropped', reason: 'alone_owner_gone' });
  assert.equal(classifyLandEntry(sampleEntry(), { ownerAlive: true, inRunning: false, now }).kind, 'queued');
  assert.deepEqual(classifyLandEntry(sampleEntry(), { ownerAlive: false, inRunning: false, now }), { kind: 'dropped', reason: 'owner_gone' });
  assert.deepEqual(classifyLandEntry(sampleEntry({ inCheckAt: now - 1000 }), { ownerAlive: false, inRunning: false, liveBranchExists: true, now }), { kind: 'dropped', reason: 'superseded' });
  assert.deepEqual(classifyLandEntry(sampleEntry({ inCheckAt: now - 1000, carriedFails: CARRIED_MAX_FAILS }), { ownerAlive: false, inRunning: false, now }), { kind: 'dropped', reason: 'carry_failed_limit' });
  assert.deepEqual(classifyLandEntry(sampleEntry({ inCheckAt: now - CARRY_MS }), { ownerAlive: false, inRunning: false, now }), { kind: 'dropped', reason: 'carry_expired' });
  const carried = classifyLandEntry(sampleEntry({ inCheckAt: now - 5_000, carriedFails: 1 }), { ownerAlive: false, inRunning: false, now });
  assert.deepEqual(carried, { kind: 'carried', inCheckAt: now - 5_000, expiresAt: now - 5_000 + CARRY_MS, fails: 1 });
});

test('moveLandEntry separates tentative halve from post-isolation record_carried_fail', () => {
  const e = sampleEntry({ inCheckAt: 1000 });
  // Tentative group_failed halves limit without touching carriedFails.
  const halved = moveLandEntry(e, { kind: 'group_failed', main: 'm1', limit: 2, demoteFix: true }, { ownerAlive: false, inRunning: false });
  assert.equal(halved.action, 'write');
  assert.equal(halved.entry.limit, 2);
  assert.equal(halved.entry.carriedFails, undefined);

  // Post-isolation record_carried_fail increments for dead entries and drops at CARRIED_MAX_FAILS.
  const fail1 = moveLandEntry(halved.entry, { kind: 'record_carried_fail' }, { ownerAlive: false, inRunning: false });
  assert.equal(fail1.action, 'write');
  assert.equal(fail1.entry.carriedFails, 1);

  const fail2 = moveLandEntry(fail1.entry, { kind: 'record_carried_fail' }, { ownerAlive: false, inRunning: false });
  assert.deepEqual(fail2, { action: 'drop', reason: 'carry_failed_limit' });

  // Restoring halve clears limit/limitAt cleanly.
  const restored = moveLandEntry(halved.entry, { kind: 'restore_halve', before: { limit: undefined, limitAt: undefined, ordinaryAt: undefined, carriedFails: undefined } }, { ownerAlive: false, inRunning: false });
  assert.equal(restored.action, 'write');
  assert.equal(restored.entry.limit, undefined);

  // Live entries do not accumulate carriedFails.
  const liveFail = moveLandEntry(e, { kind: 'record_carried_fail' }, { ownerAlive: true, inRunning: false });
  assert.equal(liveFail.action, 'keep');

  // Setting aside or refusing a dead entry drops it cleanly.
  assert.deepEqual(moveLandEntry(e, { kind: 'set_aside', why: 'x', at: 2000 }, { ownerAlive: false, inRunning: false }), { action: 'drop', reason: 'alone_owner_gone' });
  assert.deepEqual(moveLandEntry(e, { kind: 'refuse', text: 'bad', at: 'm1' }, { ownerAlive: false, inRunning: false }), { action: 'drop', reason: 'owner_gone' });
});

test('moveLandRun steps through offline retries with backoff and enforces check/round/offline caps', () => {
  const limits = {
    checkMaxMs: CHECK_MAX_MS,
    offlineMaxMs: 100_000,
    offlineRetryDelaysMs: [15_000, 30_000, 60_000],
    maxRounds: 3,
  };
  let s = createInitialLandRun();
  assert.deepEqual(s, { kind: 'ready', round: 1, offlineAttempts: 0 });

  s = moveLandRun(s, { kind: 'start_check', groupSize: 2 }, limits);
  assert.deepEqual(s, { kind: 'checking', round: 1, groupSize: 2, timeoutMs: CHECK_MAX_MS, offlineAttempts: 0 });

  // First offline hit: 15s backoff.
  s = moveLandRun(s, { kind: 'hosts_offline', elapsedActiveMs: 0 }, limits);
  assert.deepEqual(s, { kind: 'waiting_hosts', round: 1, attempt: 1, retryAfterMs: 15_000, elapsedActiveMs: 0 });

  // Retry due -> ready keeping offlineAttempts = 1.
  s = moveLandRun(s, { kind: 'retry_due', elapsedActiveMs: 15_000 }, limits);
  assert.deepEqual(s, { kind: 'ready', round: 1, offlineAttempts: 1 });

  // Second offline hit -> 30s backoff.
  s = moveLandRun(s, { kind: 'start_check', groupSize: 2 }, limits);
  s = moveLandRun(s, { kind: 'hosts_offline', elapsedActiveMs: 20_000 }, limits);
  assert.deepEqual(s, { kind: 'waiting_hosts', round: 1, attempt: 2, retryAfterMs: 30_000, elapsedActiveMs: 20_000 });

  // Third offline hit near cap -> clamped to remaining budget (10s).
  s = moveLandRun(s, { kind: 'retry_due', elapsedActiveMs: 90_000 }, limits);
  s = moveLandRun(s, { kind: 'start_check', groupSize: 2 }, limits);
  s = moveLandRun(s, { kind: 'hosts_offline', elapsedActiveMs: 90_000 }, limits);
  assert.deepEqual(s, { kind: 'waiting_hosts', round: 1, attempt: 3, retryAfterMs: 10_000, elapsedActiveMs: 90_000 });

  // Past offlineMaxMs -> terminal offline_timed_out.
  s = moveLandRun(s, { kind: 'retry_due', elapsedActiveMs: 100_000 }, limits);
  assert.deepEqual(s, { kind: 'failed', reason: 'offline_timed_out' });

  // Round cap stops an unbounded halving or restack-before-check loop.
  let r = createInitialLandRun();
  for (let i = 1; i <= 3; i++) {
    r = moveLandRun(r, { kind: 'start_check', groupSize: 2 }, limits);
    r = moveLandRun(r, { kind: 'check_failed', hasGroup: true, canIsolate: false }, limits);
  }
  assert.deepEqual(r, { kind: 'failed', reason: 'max_rounds' });
  let restack = createInitialLandRun();
  for (let i = 1; i <= 3; i++) restack = moveLandRun(restack, { kind: 'restack_before_check' }, limits);
  assert.deepEqual(restack, { kind: 'failed', reason: 'max_rounds' });

  // Check timeout transitions cleanly to check_timed_out.
  const t = moveLandRun(moveLandRun(createInitialLandRun(), { kind: 'start_check', groupSize: 1 }, DEFAULT_LAND_RUN_LIMITS), { kind: 'check_timed_out' }, DEFAULT_LAND_RUN_LIMITS);
  assert.deepEqual(t, { kind: 'failed', reason: 'check_timed_out' });
  assert.equal(OFFLINE_RETRY_MAX_MS, 15 * 60_000);
});

test('waiting() drops a dead carried entry superseded by a live entry on the same branch and prunes stale .lock files', () => {
  const { main } = makeRepo();
  const common = path.join(main, '.git');
  const base = sh(main, 'git rev-parse main');
  const now = Date.now();

  const old = joinQueue(common, { branch: 'thread/slot7', path: main, base, commit: base });
  fs.writeFileSync(path.join(queueDir(common), `${old.id}.json`), JSON.stringify({ ...old, pid: 2 ** 22 + 12345, inCheckAt: now - 5_000 }));
  const live = joinQueue(common, { branch: 'thread/slot7', path: main, base, commit: base });

  // Add an orphaned .lock file older than STALE_ENTRY_LOCK_MS.
  const orphanLock = path.join(queueDir(common), '100-99999-deadbe.lock');
  fs.writeFileSync(orphanLock, '');
  const past = new Date(now - STALE_ENTRY_LOCK_MS - 60_000);
  fs.utimesSync(orphanLock, past, past);

  const kept = waiting(common, now);
  assert.deepEqual(kept.map((e) => e.id), [live.id]);
  assert.equal(readEntry(common, old.id), undefined, 'dead carried entry superseded by live entry was dropped');
  assert.ok(!fs.existsSync(orphanLock), 'stale orphan .lock file was pruned');
});

test('waitingLine reports when the holder is waiting for check hosts to come back online', () => {
  const { main } = makeRepo();
  const common = path.join(main, '.git');
  const times = path.join(common, 'threadbear-land-times.log');
  const now = Date.now();
  setRunning(common, {
    startedAt: now - 10_000,
    branches: ['thread/holder'],
    pid: process.pid,
    waitingHosts: { attempt: 2, retryAt: now + 25_000 },
  });
  const line = waitingLine(common, times, undefined, now);
  assert.match(line, /waiting for check hosts to come back online \(retry #2, next try in 25s\)/);
  setRunning(common, undefined);
});

test('land retries automatically when check exits CHECK_HOSTS_OFFLINE and lands once hosts return', async () => {
  const { root, main } = makeRepo();
  const a = makeBranch(main, 'a0000000');
  commit(a.path, { 'a.txt': 'a\n' }, 'Add a');
  const before = { ...landLimits };
  Object.assign(landLimits, { offlineMaxMs: 10_000, offlineRetryDelaysMs: [50, 50] });
  try {
    const marker = path.join(root, 'offline-once');
    const cmd = `if [ ! -f '${marker}' ]; then touch '${marker}'; echo "None of cloud,tinker-desk can be reached" >&2; exit ${CHECK_HOSTS_OFFLINE}; fi; true`;
    const cap = capture();
    const code = await land({ ...a, check: cmd }, cap.opts);
    assert.equal(code, 0, cap.err.join('\n'));
    assert.match(cap.out.join('\n'), /waiting \d+s before retrying \(attempt 1\)/);
    assert.ok(fs.existsSync(path.join(main, 'a.txt')));
  } finally {
    Object.assign(landLimits, before);
  }
});

test('land stops cleanly when check hits checkMaxMs timeout', async () => {
  const { main } = makeRepo();
  const a = makeBranch(main, 'a0000000');
  commit(a.path, { 'a.txt': 'a\n' }, 'Add a');
  const before = { ...landLimits };
  Object.assign(landLimits, { checkMaxMs: 250, checkWallMaxMs: 5_000 });
  try {
    const cap = capture();
    const code = await land({ ...a, check: 'sleep 30' }, cap.opts);
    assert.equal(code, 1);
    assert.match(cap.err.join('\n'), /The check timed out/);
    assert.ok(!fs.existsSync(path.join(main, 'a.txt')));
  } finally {
    Object.assign(landLimits, before);
  }
});

test('a dead carried entry that already failed is dropped when its branch commits fixes on top', async () => {
  const { main } = makeRepo();
  const common = path.join(main, '.git');
  const a = makeBranch(main, 'a0000000');
  const b = makeBranch(main, 'b0000000');
  commit(a.path, { 'a.txt': 'a\n' }, 'Add a');
  commit(b.path, { 'b.txt': 'bad\n' }, 'Add b broken');
  const base = sh(main, 'git rev-parse main');
  const brokenCommit = sh(b.path, 'git rev-parse HEAD');

  // Old dead carried entry for b's broken commit, already failed once.
  const old = joinQueue(common, { branch: b.branch, path: b.path, base, commit: brokenCommit, check: 'test ! -f b.txt || grep -q fixed b.txt', checkFrom: '' });
  writeEntry(common, { ...old, pid: 2 ** 22 + 12345, inCheckAt: Date.now() - 1000, carriedFails: 1, limit: 1, limitAt: base });

  // Thread b commits a fix on top of its branch without starting a new tb land yet.
  commit(b.path, { 'b.txt': 'fixed\n' }, 'Fix b');

  // Holder a lands cleanly without stacking b's old broken commit, and drops the stale entry.
  const cap = capture();
  const code = await land({ ...a, check: 'test ! -f b.txt || grep -q fixed b.txt' }, cap.opts);
  assert.equal(code, 0, cap.err.join('\n'));
  assert.ok(fs.existsSync(path.join(main, 'a.txt')));
  assert.ok(!fs.existsSync(path.join(main, 'b.txt')), 'old broken commit of b was not stacked');
  assert.equal(readEntry(common, old.id), undefined, 'stale failed carried entry was dropped');
});

test('a failure on main does not increment carriedFails or evict a carried entry across halved retries', async () => {
  const { main } = makeRepo();
  const common = path.join(main, '.git');
  const a = makeBranch(main, 'a0000000');
  const b = makeBranch(main, 'b0000000');
  const c = makeBranch(main, 'c0000000');
  commit(a.path, { 'a.txt': 'a\n' }, 'Add a');
  commit(b.path, { 'b.txt': 'b\n' }, 'Add b');
  commit(c.path, { 'c.txt': 'c\n' }, 'Add c');
  const base = sh(main, 'git rev-parse main');
  const bCommit = sh(b.path, 'git rev-parse HEAD');
  const cCommit = sh(c.path, 'git rev-parse HEAD');

  // Check fails on main and every branch with --only naming unit tests.
  const failingOnMain =
    'if [ -n "${THREADBEAR_CHECK_ONLY:-}" ]; then echo \'FAIL  unit tests  1s\'; echo \'To run only what failed again: --only "unit tests"\'; echo \'--only ran: "unit tests"\'; exit 1; fi; ' +
    'echo \'FAIL  unit tests  1s\'; echo \'To run only what failed again: --only "unit tests"\'; exit 1';

  // Two companions: b is dead carried at 1 failure, c is also carried at 0
  // failures so round 1 has [a, b, c] (halves to limit 2 -> round 2 has [a, b],
  // skipping repeat findBroken via `looked` while still failing on main).
  const carriedB = joinQueue(common, { branch: b.branch, path: b.path, base, commit: bCommit, check: failingOnMain, checkFrom: '' });
  writeEntry(common, { ...carriedB, pid: 2 ** 22 + 12345, inCheckAt: Date.now() - 2000, carriedFails: 1 });
  const carriedC = joinQueue(common, { branch: c.branch, path: c.path, base, commit: cCommit, check: failingOnMain, checkFrom: '' });
  writeEntry(common, { ...carriedC, pid: 2 ** 22 + 12346, inCheckAt: Date.now() - 1000 });

  const cap = capture();
  const code = await land({ ...a, check: failingOnMain }, cap.opts);
  assert.equal(code, 1);
  const after = readEntry(common, carriedB.id);
  assert.ok(after, 'carried entry must stay queued across halved retries when main itself fails');
  assert.equal(after.carriedFails, 1, 'carriedFails must not increment on a repeat failure on main');
});

test('a timed-out check whose wrapper exits early still kills its reparented background worker', { skip: process.platform === 'win32' }, async () => {
  const { root, main } = makeRepo();
  const a = makeBranch(main, 'a0000000');
  commit(a.path, { 'a.txt': 'a\n' }, 'Add a');
  const pidFile = path.join(root, 'worker.pid');
  const before = { ...landLimits };
  Object.assign(landLimits, { checkMaxMs: 500, checkWallMaxMs: 5_000 });
  try {
    // Wrapper spawns a background worker that inherits stdout and ignores TERM,
    // then the wrapper exits immediately (reparenting the worker).
    const cmd = `sh -c 'trap "" TERM; echo $$ > "${pidFile}"; exec sleep 60' & exit 0`;
    const cap = capture();
    const code = await land({ ...a, check: cmd }, cap.opts);
    assert.equal(code, 1);
    assert.match(cap.err.join('\n'), /The check timed out/);
    const workerPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
    assert.ok(Number.isInteger(workerPid) && workerPid > 0);
    // Worker must be dead shortly after SIGKILL fires.
    let alive = true;
    for (let i = 0; i < 60; i++) {
      try {
        process.kill(workerPid, 0);
      } catch {
        alive = false;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(alive, false, `reparented worker pid ${workerPid} should have been killed`);
  } finally {
    Object.assign(landLimits, before);
  }
});
