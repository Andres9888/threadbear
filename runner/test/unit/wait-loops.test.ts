import { test } from 'node:test';
import assert from 'node:assert/strict';
import { denyWaitLoop, isWaitCommand, outputFiles, OWN_JOB_REASON, STAYS_UP_MARK, shellCode, sleepSeconds, SHORT_WAIT_MARK, WAIT_LOOP_REASON } from '../../src/wait-loops.ts';

test('sleep arguments read as seconds', () => {
  assert.equal(sleepSeconds('30'), 30);
  assert.equal(sleepSeconds('1.5'), 1.5);
  assert.equal(sleepSeconds('10m'), 600);
  assert.equal(sleepSeconds('2h'), 7200);
  assert.equal(sleepSeconds('1d'), 86_400);
  assert.equal(sleepSeconds('"$DELAY"'), undefined);
});

test('wait loops, long sleeps and CI watches count as waits', () => {
  // The one that kept a thread awake on 17 Nov, shaped like it.
  assert.ok(isWaitCommand('cd ~/dev/me/threadbear && until git merge-base --is-ancestor abc123 main; do sleep 60; done; echo landed'));
  assert.ok(isWaitCommand('while ! curl -sf https://example.com/health; do\n  sleep 5\ndone'));
  assert.ok(isWaitCommand('for i in $(seq 1 120); do gh pr view 72 --json state | grep -q MERGED && break; sleep 30; done'));
  assert.ok(isWaitCommand("bash -c 'until test -f /tmp/done; do sleep 2; done'"));
  assert.ok(isWaitCommand('sleep 1800 && echo "check the deploy"'));
  assert.ok(isWaitCommand('sleep 10m; tb status'));
  assert.ok(isWaitCommand('gh run watch 123456 --exit-status'));
  assert.ok(isWaitCommand('gh pr checks 72 --watch'));
  // Shapes from Codex's review, 18 Nov: the sleep in the condition, a quoted
  // word before it, a nested loop's done first.
  assert.ok(isWaitCommand('while sleep 5; do test -f ready && break; done'));
  assert.ok(isWaitCommand('until test -f ready; do echo "not done"; sleep 5; done'));
  assert.ok(isWaitCommand('until test -f ready; do for x in a b; do echo checking; done; sleep 5; done'));
  assert.ok(isWaitCommand('nohup sh -c "while true; do sleep 30; done" &'));
});

test('ordinary background commands are not waits', () => {
  assert.ok(!isWaitCommand('npm run dev'));
  assert.ok(!isWaitCommand('./check.sh --quick'));
  assert.ok(!isWaitCommand('runner/bin/tb land'));
  assert.ok(!isWaitCommand('sleep 2 && open http://localhost:3000'), 'a short sleep by itself');
  assert.ok(!isWaitCommand('for f in *.mov; do ffmpeg -i "$f" -c:v libx264 "${f%.mov}.mp4"; done'), 'a loop that never sleeps');
  assert.ok(!isWaitCommand('gh pr checks 72'));
  assert.ok(!isWaitCommand('sleepwalk --fast'), 'only sleep the command');
  assert.ok(!isWaitCommand('for f in *.mov; do ffmpeg -i "$f" -metadata title="sleep forever" out.mp4; done'), 'a quoted word is not a command');
});

test('Bash calls that would wait past the turn are refused, and the short-wait mark lets one through', () => {
  const loop = 'until curl -sf localhost:3000; do sleep 1; done';
  assert.equal(denyWaitLoop('Bash', { command: loop, run_in_background: true }), WAIT_LOOP_REASON);
  assert.equal(denyWaitLoop('Bash', { command: loop }), undefined, 'a quick poll in the foreground is a server coming up');
  // A slow poll in the foreground is moved to the background when it times out.
  assert.equal(denyWaitLoop('Bash', { command: 'until test -f ready; do sleep 60; done', timeout: 1000 }), WAIT_LOOP_REASON);
  assert.equal(denyWaitLoop('Bash', { command: 'sleep 2 && curl localhost:3000' }), undefined);
  assert.equal(denyWaitLoop('Bash', { command: `${loop} ${SHORT_WAIT_MARK}`, run_in_background: true }), undefined);
  assert.equal(denyWaitLoop('Bash', { command: `${loop} # Short Wait`, run_in_background: true }), undefined, 'in any letters');
  assert.equal(denyWaitLoop('Bash', { command: 'npm run dev', run_in_background: true }), undefined);
  assert.equal(denyWaitLoop('Read', { file_path: '/tmp/x', run_in_background: true }), undefined);
  assert.equal(denyWaitLoop('Bash', { run_in_background: true }), undefined);
});

test('the reason names the way to wait instead', () => {
  assert.match(WAIT_LOOP_REASON, /schedule_message/);
  assert.match(WAIT_LOOP_REASON, /check/);
  assert.match(WAIT_LOOP_REASON, /snooze/);
  assert.ok(WAIT_LOOP_REASON.includes(SHORT_WAIT_MARK));
});

test('the reason keeps a job the turn started apart from a wait on something outside', () => {
  // 18 Dec: told to snooze while its own tb land was in the queue, an agent lost the landing.
  const own = WAIT_LOOP_REASON.indexOf('a job this turn started');
  const outside = WAIT_LOOP_REASON.indexOf('something outside this CLI');
  assert.ok(own >= 0 && outside > own, 'its own job comes first');
  const ownPart = WAIT_LOOP_REASON.slice(own, outside);
  assert.match(ownPart, /tb land/);
  assert.match(ownPart, /end the turn without snooze/);
  assert.match(ownPart, /leaves the queue/);
  assert.doesNotMatch(ownPart, /schedule_message/);
  assert.doesNotMatch(WAIT_LOOP_REASON.slice(outside), /landing/);
});

// CPU time of fn: the clock alone fails on a busy machine (a Linux follower's
// update build took 78 ms, 18 Nov; Ville's Mac at a load of 37, 169 ms, 20 Nov).
function cpuMs(fn: () => void): number {
  const t = process.cpuUsage();
  fn();
  const d = process.cpuUsage(t);
  return (d.user + d.system) / 1000;
}

// Fails unless fn's time grows in line with n. Under `limit` passes at once;
// over it, a slow core (an update build at background priority on an M1's
// efficiency cores took over 250 ms, 27 Dec) is told from a slow read by a
// quarter of the input: about 4 times the time when linear, 16 when quadratic.
function assertLinear(fn: (n: number) => void, n: number, what: string, limit = 250): void {
  let big = Infinity;
  let small = Infinity;
  for (let i = 0; i < 5; i++) {
    big = Math.min(big, cpuMs(() => fn(n)));
    if (big < limit) return;
    small = Math.min(small, cpuMs(() => fn(n / 4)));
    if (big < small * 8) return;
  }
  assert.fail(`${what}: ${big} ms of CPU, ${small} ms for a quarter of it`);
}

test('a long command is read in linear time', () => {
  // 10 KB of unclosed loops took 300 ms with the first regex (Codex's review).
  assertLinear((n) => {
    const big = 'while x; do '.repeat(n);
    isWaitCommand(big);
    isWaitCommand(big + ' sleep 5');
  }, 5000, 'unclosed loops', 500);
});

test('the reason says to poll on a cron, never a one-off that would drop the wait', () => {
  assert.match(WAIT_LOOP_REASON, /cron/);
  assert.doesNotMatch(WAIT_LOOP_REASON, /`when`/);
});

test('quoted text and printed heredocs are not code, but -c scripts and heredocs a shell reads are (Codex review round 2)', () => {
  assert.ok(!isWaitCommand('printf "wait for CI; sleep 60"', false));
  assert.ok(!isWaitCommand("cat <<'EOF' > poll.sh\nuntil test -f ready; do sleep 60; done\nEOF\nchmod +x poll.sh"));
  assert.ok(isWaitCommand("bash <<'EOF'\nuntil test -f ready; do sleep 60; done\nEOF"));
  assert.ok(isWaitCommand("ssh tinker-desk bash -s <<'EOF'\nwhile true; do sleep 30; done\nEOF"));
  // A sleep whose length is quoted still sleeps.
  assert.ok(isWaitCommand('until test -f ready; do sleep "60"; done'));
  assert.ok(isWaitCommand('until test -f ready; do sleep "$DELAY"; done'));
  assert.equal(shellCode(`echo "a \\" b" 'c' && bash -c 'sleep 9'`), 'echo  _   _  && bash -c  sleep 9 ');
});

test('foreground timers are refused; quick polls and CI watches in the turn are not', () => {
  assert.ok(isWaitCommand('sleep 600', false));
  assert.ok(!isWaitCommand('until test -f ready; do sleep 5; done', false));
  assert.ok(!isWaitCommand('gh pr checks 72 --watch', false));
});

test('many gh pr checks without --watch are read in linear time', () => {
  assertLinear((n) => isWaitCommand('gh pr checks '.repeat(n)), 4000, 'gh pr checks');
});

test('round 3: here-strings, bash -lc, ssh commands, substitutions, quoted lengths, printed text in a script', () => {
  assert.ok(isWaitCommand('grep -q ready <<<ready\nuntil test -f ready; do sleep 60; done'));
  assert.ok(isWaitCommand("bash -lc 'until test -f ready; do sleep 60; done'", false));
  assert.ok(isWaitCommand("ssh tinker-desk 'until test -f ready; do sleep 60; done'", false));
  assert.ok(isWaitCommand('result="$(until test -f ready; do sleep 60; done)"', false));
  assert.ok(isWaitCommand('sleep "600"', false));
  assert.ok(isWaitCommand('until test -f ready; do sleep "60"; done', false));
  assert.ok(!isWaitCommand(`python3 -c 'print("example: sleep 60 before retrying")'`, false));
  assert.ok(!isWaitCommand(`bash -c 'printf "%s\\n" "example: sleep 60 before retrying"'`, false));
  assert.ok(!isWaitCommand(`git commit -m "Fix the loop that would sleep 60 s; done"`, false));
  assert.ok(!isWaitCommand("gh pr create --title x --body \"$(cat <<'EOF'\nWe used to sleep 60 in a while loop; do not.\nEOF\n)\"", false));
});

test('a long line before a heredoc is read in linear time', () => {
  assertLinear((n) => isWaitCommand('true;'.repeat(n) + 'cat <<EOF\nx\nEOF'), 8000, 'a long line');
});

// Commands from the week to 27 Dec 2026, when the mark was on most of them.
test("watching the turn's own background job is refused, mark or not", () => {
  const jobs = [{ id: 'bf4evema2', files: outputFiles('cd ~/app && ./check.sh > /tmp/lib-build.log 2>&1') }];
  const run = (command: string, own = jobs) => denyWaitLoop('Bash', { command }, own);
  assert.equal(run('sleep 58; tail -1 /tmp/lib-build.log | cut -c1-170 # short wait'), OWN_JOB_REASON);
  assert.equal(run('for i in $(seq 57); do [ -s $O/bf4evema2.output ] && break; sleep 10; done # short wait'), OWN_JOB_REASON);
  assert.equal(run('until grep -q done /tmp/lib-build.log; do sleep 5; done'), OWN_JOB_REASON);

  assert.equal(run('tail -5 /tmp/lib-build.log'), undefined, 'one look');
  assert.equal(run('sleep 3; tail -5 /tmp/lib-build.log'), undefined, 'a moment first');
  assert.equal(run('until grep -q "Local:" /tmp/lib-build.log; do sleep 1; done'), undefined, 'a server coming up');
  assert.equal(run('for i in 1 2 3; do curl -sf localhost:3000 && break; sleep 10; done # short wait'), undefined, 'waits on something else');
  assert.equal(run('sleep 58; tail -1 /tmp/lib-build.log # short wait', []), undefined, 'the job is over');
  assert.equal(run('sleep 58; tail -1 /tmp/lib-build.log2 # short wait'), undefined, 'another file');
  assert.equal(run('for x in a b; do echo $x; done; sleep 5; tail -5 /tmp/lib-build.log'), undefined, 'one look, after a loop');
  assert.equal(run('for x in a b; do echo $x; done; sleep 5; for y in 1 2; do tail -1 /tmp/lib-build.log; done'), undefined, 'between loops');
  assert.equal(run('# for the build\nsleep 5\ntail -5 /tmp/lib-build.log # done'), undefined, 'a comment is no loop');
  assert.equal(run('while sleep 5; do grep -q done /tmp/lib-build.log && break; done'), OWN_JOB_REASON);
  assert.equal(run('while :; do for x in 1 2; do echo $x; done; tail -1 /tmp/lib-build.log; sleep 10; done'), OWN_JOB_REASON, 'after an inner loop');
  for (const other of ['/var/tmp/lib-build.log', '/tmp/lib-build.log.1', '/tmp/lib-build.log/x']) assert.equal(run(`sleep 25; tail ${other} # short wait`), undefined, other);
  assert.equal(run('tail -1 /tmp/lib-build.log; sleep 25; curl -s localhost:3000 # short wait'), undefined, 'the sleep is for something else');
  assert.equal(run(`sleep 90; grep expired /tmp/lib-build.log ${STAYS_UP_MARK}`), undefined, 'one mark is enough');
  // A server never ends, so nothing would wake the agent.
  assert.equal(run(`curl -s localhost:3000/start && sleep 25 && grep expired /tmp/lib-build.log ${STAYS_UP_MARK}`), undefined);
});

test("the files a command writes are read from its redirects and tee", () => {
  assert.deepEqual(outputFiles('npm test > /tmp/a.log 2>&1; make | tee -a $OUT/b.log >/dev/null'), ['/tmp/a.log', '$OUT/b.log']);
  assert.deepEqual(outputFiles('make > out/build.log'), [], "can be another folder's");
  for (const c of ['npm run dev', `jq 'select(.version > "/1.0.0")' x.json`, "awk '$3 >/tmp/x' f", "node -e 'x => /foo/bar.test(x)'"]) assert.deepEqual(outputFiles(c), [], c);
});

test('a huge command full of heredoc marks is read in linear time', () => {
  assertLinear((n) => shellCode('<<a '.repeat(n)), 100_000, 'heredoc marks');
  for (const [c, n] of [['\n', 300_000], [' ', 300_000], ['while ', 60_000], ['; ', 150_000]] as const) {
    assertLinear((k) => denyWaitLoop('Bash', { command: `${c.repeat(k)}x bjob12345` }, [{ id: 'bjob12345', files: [] }]), n, JSON.stringify(c));
  }
});

test('the reason for its own job says ending the turn is safe, and how', () => {
  assert.match(OWN_JOB_REASON, /you get a turn by yourself when it ends/);
  assert.match(OWN_JOB_REASON, /needs "nothing" and no snooze/);
  assert.match(OWN_JOB_REASON, /askWhen "jobsEnd"/);
});
