// `tb land` from a thread below Full access, and threads.land, which it calls
// (docs/thread-worktrees.md, "Landing from below Full access"). A file of its
// own as worktrees-landing.test.ts is long already.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { makeHarness } from '../helpers/fakes.ts';
import { land } from '../../src/worktrees.ts';
import { CallerGate } from '../../src/rpc-gate.ts';
import { RpcServer } from '../../src/rpc.ts';
import { threadKey } from '../../src/rpc-auth.ts';
import { readToken } from '../../src/config.ts';
import { nullLogger } from '../../src/log.ts';
import { isInsideMacSandbox } from '../../src/sandbox-ready.ts';
import { PATCH, capture, commit, makeRepo, sh, startTb, until, write } from '../helpers/worktrees-harness.ts';

type Card = { approvalId: string; title: string; input: Record<string, unknown> };

// A thread on Auto in a worktree of its own. An allowed landing is the real
// one, pinned as the runner's command says.
async function autoThread() {
  const { root, main } = makeRepo(PATCH(`{ check: "true" }`));
  const landings: string[] = [];
  const h = makeHarness(undefined, {}, {
    panelsRoot: root,
    landRun: async (command) => {
      landings.push(command);
      const [, expectCommit, expectBase] = /--expect-commit (\w+) --expect-base (\w+)/.exec(command)!;
      const said = capture();
      const code = await land({ path: w.path, branch: w.branch, mainCheckout: main, check: 'true' }, { ...said.opts, expectCommit, expectBase });
      return { ok: code === 0, exitCode: code, text: [...said.out, ...said.err].join('\n'), truncated: false, durationMs: 1 };
    },
  });
  const { thread } = h.runner.create({ text: 'Work', accountId: 'claude-3', permissionMode: 'auto', cwd: main });
  await until(() => Boolean(h.runner.get(thread.id).worktree && h.adapter.last), 'a worktree and a session');
  h.adapter.last.init();
  const w = h.runner.get(thread.id).worktree!;
  const cards = () => h.events(thread.id).filter((e) => e.type === 'approval.requested') as unknown as Card[];
  const respond = (decision: 'allow' | 'deny') => h.runner.respondApproval({ threadId: thread.id, approvalId: cards().at(-1)!.approvalId, decision });
  return {
    h, root, main, id: thread.id, w, landings, cards, respond,
    mainAt: () => sh(main, 'git rev-parse refs/heads/main'),
    add: (name: string, text = `${name}\n`) => { commit(w.path, { [name]: text }, `Add ${name}`); return sh(w.path, 'git rev-parse HEAD'); },
    // Asks where no card should go up: one that does is declined, so the
    // answer says so rather than waiting for ever.
    async ask(asked: string) {
      const before = cards().length;
      let answered = false;
      const res = h.runner.requestLand(thread.id, { commit: asked }).finally(() => { answered = true; });
      await until(() => answered || cards().length > before, 'an answer');
      if (!answered) respond('deny');
      return res;
    },
  };
}
type AutoThread = Awaited<ReturnType<typeof autoThread>>;

// `tb land` as the thread's own shell runs it, against the test's runner.
// `answer` is what a card it leads to is given.
async function threadShell(t: TestContext, x: AutoThread) {
  const token = readToken(x.h.home);
  const server = new RpcServer({ host: '127.0.0.1', port: 0, token, runner: x.h.runner, log: nullLogger, gate: new CallerGate({ runner: x.h.runner }) });
  const { port } = await server.listen();
  t.after(() => server.close());
  const env = { THREADBEAR_HOME: x.h.home, THREADBEAR_PORT: String(port), THREADBEAR_THREAD_ID: x.id, THREADBEAR_THREAD_KEY: threadKey(token, x.id) };
  return async (answer: 'allow' | 'deny' = 'deny') => {
    const before = x.cards().length;
    const tb = startTb(['land'], x.w.path, env);
    let ended = false;
    void tb.done.then(() => { ended = true; });
    await until(() => ended || x.cards().length > before, 'tb land to end or a card');
    if (!ended) x.respond(answer);
    return { ...(await tb.done), asked: x.cards().length > before };
  };
}

// As a sandbox does it, git's private copies can't be made in `home`. (Root
// can write there all the same.)
const ROOT = process.getuid?.() === 0;
function blockCopies(t: TestContext, home: string): () => void {
  const at = path.join(home, 'runner', 'git-snapshots');
  fs.mkdirSync(at, { recursive: true });
  fs.chmodSync(at, 0o555);
  const free = () => fs.chmodSync(at, 0o755);
  t.after(free);
  return free;
}

test("tb land in a sandbox that keeps git's copies from being made asks the runner, whose checks refuse or put up the card", { skip: ROOT || process.platform === 'win32' }, async (t) => {
  const x = await autoThread();
  const tbLand = await threadShell(t, x);
  blockCopies(t, x.h.home);
  const asked = x.add('asked.txt');

  write(x.w.path, { 'loose.txt': 'not committed\n' });
  const dirty = await tbLand();
  assert.equal(dirty.code, 1, dirty.out);
  assert.match(dirty.out, /uncommitted changes/);
  assert.doesNotMatch(dirty.out, /detached HEAD/);
  assert.equal(dirty.asked, false);
  fs.rmSync(path.join(x.w.path, 'loose.txt'));

  const landed = await tbLand('allow');
  assert.equal(landed.code, 0, landed.out);
  assert.match(landed.out, /^This shell's sandbox .*Threadbear is asked.*\n/);
  assert.ok(landed.asked);
  assert.equal(x.mainAt(), asked);

  const nothing = await tbLand();
  assert.equal(nothing.code, 0, nothing.out);
  assert.match(nothing.out, /has nothing ahead of main/);
  assert.equal(nothing.asked, false);

  // A conflict is the landing's to find, after the card.
  x.add('both.txt', 'from the branch\n');
  commit(x.main, { 'both.txt': 'from main\n' }, 'Main has one too');
  const clash = await tbLand('allow');
  assert.equal(clash.code, 1, clash.out);
  assert.ok(clash.asked);
  assert.match(clash.out, new RegExp(`Rebasing ${x.w.branch} on main ran into conflicts in:\\n  both\\.txt\\n.*main wasn't touched.*git rebase main in ${x.w.path}`));
  assert.equal(sh(x.main, 'git log -1 --format=%s'), 'Main has one too');
});

test("tb land only leaves the look to the runner when git's copies can't be made, not for a git that fails some other way", { skip: ROOT || process.platform === 'win32' }, async (t) => {
  const x = await autoThread();
  const tbLand = await threadShell(t, x);
  x.add('asked.txt');

  // Not a refusal to write: said as it is, in the shell.
  fs.mkdirSync(path.join(x.h.home, 'runner'), { recursive: true });
  const at = path.join(x.h.home, 'runner', 'git-snapshots');
  fs.rmSync(at, { recursive: true, force: true });
  fs.writeFileSync(at, '');
  const file = await tbLand();
  assert.equal(file.code, 1, file.out);
  assert.equal(file.asked, false);
  assert.match(file.out, /couldn't read which branch the main checkout[\s\S]*git-snapshots/);
  fs.rmSync(at);

  // With nothing in the way, the look is the shell's own.
  write(x.w.path, { 'loose.txt': 'not committed\n' });
  const dirty = await tbLand();
  assert.match(dirty.out, /uncommitted changes[\s\S]*loose\.txt/);
  fs.rmSync(path.join(x.w.path, 'loose.txt'));

  // A repo git can't read is refused in the shell, copies or none.
  const head = path.join(sh(x.w.path, 'git rev-parse --absolute-git-dir'), 'HEAD');
  const was = fs.readFileSync(head);
  fs.writeFileSync(head, 'ref: refs/heads/gone\n');
  t.after(() => fs.writeFileSync(head, was));
  const broken = await tbLand();
  assert.equal(broken.code, 1, broken.out);
  blockCopies(t, x.h.home);
  const both = await tbLand();
  assert.equal(both.code, 1, both.out);
  assert.match(both.out, /Couldn't read HEAD/);
  assert.equal(x.cards().length, 0);
});

test("the Mac's own sandbox is told from git's other failures", { skip: process.platform !== 'darwin' || isInsideMacSandbox() }, async () => {
  const x = await autoThread();
  const ask = `import { gitCopiesBlocked } from ${JSON.stringify(path.join(import.meta.dirname, '..', '..', 'src', 'safe-git.ts'))}; console.log(gitCopiesBlocked());`;
  const node = [process.execPath, '--input-type=module', '-e', ask];
  const env = { ...process.env, THREADBEAR_HOME: x.h.home };
  const run = (cmd: string[]) => spawnSync(cmd[0], cmd.slice(1), { env, encoding: 'utf8' });
  const box = ['/usr/bin/sandbox-exec', '-p', '(version 1)(allow default)(deny file-write*)'];
  // With the folder there and with none, as before the runner's first copy.
  for (const there of [false, true]) {
    if (there) fs.mkdirSync(path.join(x.h.home, 'runner', 'git-snapshots'), { recursive: true });
    const inside = run([...box, ...node]);
    assert.equal(inside.stdout.trim(), 'true', inside.stderr);
  }
  assert.equal(run(node).stdout.trim(), 'false');
});

test('what the runner answers tb land is printed without the escapes a file name can carry', { skip: ROOT || process.platform === 'win32' }, async (t) => {
  const x = await autoThread();
  const tbLand = await threadShell(t, x);
  blockCopies(t, x.h.home);
  x.add('.threadbear/patches/\u001b]52;c;aGk=\u0007hi\u001b[2J.ts');
  const refused = await tbLand();
  assert.equal(refused.code, 1);
  assert.match(refused.out, /changes \.threadbear\/ patch files \(\.threadbear\/patches\/hi\.ts\)/);
  assert.doesNotMatch(refused.out, /[\u0000-\u0008\u000b-\u001f\u007f]/);
});

test("a commit that isn't on main is never called landed for what the worktree's own .git says", async () => {
  const x = await autoThread();
  const asked = x.add('asked.txt');
  // A repo of the thread's own making, with the commit on its main.
  const dotGit = path.join(x.w.path, '.git');
  const kept = fs.readFileSync(dotGit);
  const fake = path.join(x.root, 'fake.git');
  sh(x.root, `git clone -q --bare ${JSON.stringify(x.main)} ${JSON.stringify(fake)}`);
  sh(fake, `git config core.bare false && git update-ref refs/heads/main ${asked} && git update-ref refs/heads/${x.w.branch} ${asked} && git symbolic-ref HEAD refs/heads/${x.w.branch}`);
  fs.writeFileSync(dotGit, `gitdir: ${fake}\n`);
  sh(x.w.path, 'git read-tree HEAD');
  assert.equal(sh(x.w.path, 'git status --porcelain'), '');
  const res = await x.ask(asked);
  assert.equal(res.ok, false, res.text);
  assert.doesNotMatch(res.text, /nothing ahead/);
  fs.writeFileSync(dotGit, kept);
  assert.deepEqual(x.landings, []);
});
