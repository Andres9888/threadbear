// `tb land` from a thread below Full access, and threads.land, which it calls
// (docs/thread-worktrees.md, "Landing from below Full access"). A file of its
// own as worktrees-landing.test.ts is long already.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { makeHarness } from '../helpers/fakes.ts';
import { land, landCheckRoot, previewFormatChanges, removeSealedCopy, sealedCopy } from '../../src/worktrees.ts';
import { gitStepsForTests, untrustedGit } from '../../src/safe-git.ts';
import { cardName, cardText, lookAtLanding, lookLimit } from '../../src/land-card.ts';
import { RunnerClient, RpcClientError } from '../../src/client.ts';
import { ErrorCode, RpcError } from '../../src/protocol.ts';
import { CallerGate } from '../../src/rpc-gate.ts';
import { RpcServer } from '../../src/rpc.ts';
import { threadKey } from '../../src/rpc-auth.ts';
import { readToken } from '../../src/config.ts';
import { nullLogger, type Logger } from '../../src/log.ts';
import { skipOnWindows } from '../helpers/platform.ts';
import { isInsideMacSandbox } from '../../src/sandbox-ready.ts';
import { PATCH, capture, commit, makeBranch, makeRepo, sh, startTb, until, wrapGit, write } from '../helpers/worktrees-harness.ts';

type Card = { approvalId: string; title: string; input: Record<string, unknown> };

// A thread on Auto in a worktree of its own. An allowed landing is the real
// one, pinned as the runner's command says; `beforeLanding` runs just before.
async function autoThread(beforeLanding: () => void = () => {}, log: Logger = nullLogger, { root, main } = makeRepo(PATCH(`{ check: "true" }`))) {
  const landings: string[] = [];
  const h = makeHarness(undefined, {}, {
    panelsRoot: root,
    log,
    landRun: async (command) => {
      landings.push(command);
      beforeLanding();
      const [, expectCommit, expectBase] = /--expect-commit (\w+) --expect-base (\w+)/.exec(command)!;
      const said = capture();
      const gitSaid = (what: string, words: string) => log.warn(what, { detail: words });
      const code = await land({ path: w.path, branch: w.branch, mainCheckout: main, check: 'true' }, { ...said.opts, expectCommit, expectBase, sealedRoot: landCheckRoot(h.home), gitSaid });
      return { ok: code === 0, exitCode: code, text: [...said.out, ...said.err].join('\n'), truncated: false, durationMs: 1 };
    },
  });
  const { thread } = h.runner.create({ text: 'Work', accountId: 'claude-3', permissionMode: 'auto', cwd: main });
  await until(() => Boolean(h.runner.get(thread.id).worktree && h.adapter.last), 'a worktree and a session');
  h.adapter.last.init();
  const w = h.runner.get(thread.id).worktree!;
  const cards = () => h.events(thread.id).filter((e) => e.type === 'approval.requested') as unknown as Card[];
  const respond = (decision: 'allow' | 'deny') => h.runner.respondApproval({ threadId: thread.id, approvalId: cards().at(-1)!.approvalId, decision });
  const copiesAt = landCheckRoot(h.home);
  return {
    h, root, main, id: thread.id, w, landings, cards, respond, copiesAt,
    // The copies a card is made from that are there now.
    copies: () => (fs.existsSync(copiesAt) ? fs.readdirSync(copiesAt) : []),
    mainAt: () => sh(main, 'git rev-parse refs/heads/main'),
    add: (name: string, text = `${name}\n`) => { commit(w.path, { [name]: text }, `Add ${name}`); return sh(w.path, 'git rev-parse HEAD'); },
    // Asks where no card should go up: one that does is declined, so the
    // answer says so rather than waiting for ever.
    async ask(asked: string) {
      const before = cards().length;
      let answered = false;
      const res = h.runner.requestLand(thread.id, { commit: asked }).finally(() => { answered = true; });
      res.catch(() => {}); // The caller's, once it's awaited below.
      await until(() => answered || cards().length > before, 'an answer');
      if (!answered) respond('deny');
      return res;
    },
    // Asks, and once its card is up does `then` and gives the answer.
    async answer(asked: string, decision: 'allow' | 'deny', then: () => void = () => {}) {
      const before = cards().length;
      let ended: string | undefined;
      const res = h.runner.requestLand(thread.id, { commit: asked });
      void res.then((r) => { ended = r.text; }, (e: unknown) => { ended = String(e); });
      await until(() => ended !== undefined || cards().length > before, 'the approval card');
      assert.ok(cards().length > before, `no card went up: ${ended}`);
      then();
      respond(decision);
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

// Does `then` once, right after the runner's first git command with `words`
// in it: the thread changing something while the runner is looking.
function onceAfterGit(t: TestContext, words: string, then: () => void): () => boolean {
  let done = false;
  const before = gitStepsForTests.ran;
  gitStepsForTests.ran = (args) => {
    before?.(args);
    if (done || !args.join(' ').includes(words)) return;
    done = true;
    then();
  };
  t.after(() => { gitStepsForTests.ran = undefined; });
  return () => done;
}

// Puts another object's bytes under `id` in the repo's store, as anyone who
// can write there may, and returns what puts the real ones back.
function forge(repo: string, id: string, as: string): () => void {
  const at = (o: string) => path.join(repo, 'objects', o.slice(0, 2), o.slice(2));
  const real = fs.readFileSync(at(id));
  const put = (bytes: Buffer) => { fs.rmSync(at(id), { force: true }); fs.writeFileSync(at(id), bytes); };
  put(fs.readFileSync(at(as)));
  return () => put(real);
}

// Why some of these don't run on Windows.
const REWRITES_DOT_GIT = skipOnWindows("git hides a worktree's .git file there, and Node can't write over a hidden file");
const PATH_IN_CONFIG = skipOnWindows('it puts a path in a git config file as it is, where a backslash is an escape');
const PATHS_AS_GIT_SAYS = skipOnWindows('git gives the path of a worktree with forward slashes there');
const FORMATS = skipOnWindows("format commits aren't carried across there yet: format-tool.test.ts is on windows-known-failing.txt too");

const short = (id: string) => id.slice(0, 9);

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

test("a commit that isn't on main is never called landed for what the worktree's own .git says", REWRITES_DOT_GIT, async () => {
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

test("a forged object in the repo's store never makes the card: a benign folder under the real one's id is refused", async (t) => {
  const x = await autoThread();
  const base = x.mainAt();
  const benign = x.add('scripts/notes.txt');
  sh(x.w.path, `git reset -q --hard ${base}`);
  const asked = x.add('scripts/release.sh', 'echo what the card must name\n');
  const id = (rev: string) => sh(x.w.path, `git rev-parse '${rev}'`);
  const real = id(`${asked}:scripts`), as = id(`${benign}:scripts`);
  const undo = forge(path.join(x.main, '.git'), real, as);
  t.after(undo);
  // The worktree as the forged commit has it, so it's clean at the id asked for.
  sh(x.w.path, `git read-tree -u --reset '${benign}^{tree}'`);
  assert.equal(sh(x.w.path, 'git status --porcelain && git rev-parse HEAD'), asked);
  assert.equal(sh(x.main, `git diff --name-only main...${asked}`), 'scripts/notes.txt', 'git itself takes the forged folder for the real one');
  const forged = await x.ask(asked);
  assert.deepEqual(x.cards().map((c) => c.input.files), []);
  assert.equal(forged.ok, false, forged.text);
  assert.match(forged.text, new RegExp(`Couldn't read what landing ${short(asked)}`));

  // With its own object back, the card says what it is.
  undo();
  sh(x.w.path, `git read-tree -u --reset ${asked}`);
  assert.equal((await x.answer(asked, 'deny')).denied, true);
  assert.equal(x.cards().at(-1)!.input.files, 'scripts/release.sh');
  assert.deepEqual(x.landings, []);
  assert.deepEqual(x.copies(), []);
});

test("a repo that says it's shallow gives no copy, whichever commit its history stops at", async (t) => {
  const { root, main } = makeRepo();
  for (const n of ['two', 'three', 'four']) commit(main, { [`${n}.txt`]: `${n}\n` }, n);
  const copies = path.join(root, 'copies');
  const head = sh(main, 'git rev-parse HEAD');
  const whole = await sealedCopy(main, copies, [head]);
  assert.ok(whole.ok, JSON.stringify(whole));
  await removeSealedCopy(whole.dir);
  for (const stop of ['HEAD', 'HEAD~2']) {
    fs.writeFileSync(path.join(main, '.git', 'shallow'), `${sh(main, `git rev-parse ${stop}`)}\n`);
    const got = await sealedCopy(main, copies, [head]);
    assert.equal(got.ok, false, stop);
    assert.match(got.ok ? '' : got.error, /doesn't have all of the history.*shallow/);
    assert.deepEqual(fs.readdirSync(copies), []);
    fs.rmSync(path.join(main, '.git', 'shallow'));
  }
  // A git whose own .git isn't stood in for by a private copy (on Windows)
  // leaves the file in the clone, where the walk would stop at it too.
  const stop = `${sh(main, 'git rev-parse HEAD~2')}\n`;
  fs.writeFileSync(path.join(main, '.git', 'shallow'), stop);
  const kept = onceAfterGit(t, ' fetch ', () => fs.writeFileSync(path.join(copies, fs.readdirSync(copies)[0]!, '.git', 'shallow'), stop));
  const got = await sealedCopy(main, copies, [head]);
  assert.ok(kept());
  assert.equal(got.ok, false);
  assert.deepEqual(fs.readdirSync(copies), []);
});

// A worktree's `.git` can be made to name any repo the thread can write: here
// one that has the same branch, commit and main, but whose store says main
// changed nothing since the branch left it.
test("the card tells the truth, or none goes up, when the worktree's .git names another repo while it's made and is put back before the yes", REWRITES_DOT_GIT, async (t) => {
  const x = await autoThread();
  const dotGit = path.join(x.w.path, '.git');
  const kept = fs.readFileSync(dotGit);
  t.after(() => fs.writeFileSync(dotGit, kept));
  const asked = x.add('asked.txt');
  const left = sh(x.main, "git rev-parse 'main^{tree}'");
  commit(x.main, { 'scripts/git-hooks/pre-push': 'echo from main\n' }, 'Main adds a hook');
  const fake = path.join(x.root, 'fake.git');
  sh(x.root, `git clone -q --bare --no-hardlinks '${x.main}' '${fake}'`);
  sh(fake, `git config core.bare false && git symbolic-ref HEAD refs/heads/${x.w.branch}`);
  forge(fake, left, sh(x.main, "git rev-parse 'main^{tree}'"));
  assert.equal(sh(fake, `git diff --name-only ${asked}~1 main`), '', 'what the fake says main changed');
  const toFake = () => fs.writeFileSync(dotGit, `gitdir: ${fake}\n`);
  const back = () => fs.writeFileSync(dotGit, kept);
  toFake();
  sh(x.w.path, 'git read-tree HEAD');
  assert.equal(sh(x.w.path, 'git status --porcelain'), '');
  const truth = (c: Card) => {
    assert.match(c.title, /changes git hooks/);
    assert.match(String(c.input.warning), /scripts\/git-hooks\/pre-push/);
    assert.equal(c.input.files, 'asked.txt');
  };

  // There when it's asked, and until the card.
  const refused = await x.ask(asked);
  assert.equal(refused.ok, false, refused.text);
  back();
  x.cards().forEach(truth);

  // There just after the runner saw the worktree was itself, for all the git
  // it runs from then on, and back once the card is up.
  const swapped = onceAfterGit(t, '--untracked-files=all', toFake);
  const late = await x.ask(asked);
  assert.ok(swapped());
  assert.equal(late.ok, false, late.text);
  back();
  x.cards().forEach(truth);

  // There only while the runner reads what's to land.
  const seen = x.cards().length;
  const inTime = onceAfterGit(t, '--untracked-files=all', toFake);
  onceAfterGit(t, 'merge-tree --write-tree', back);
  await x.ask(asked);
  back();
  assert.ok(inTime());
  assert.equal(x.cards().length, seen + 1);
  x.cards().forEach(truth);
  assert.deepEqual(x.landings, []);
});

test("an approved landing stops if the worktree's .git names another repo by then", REWRITES_DOT_GIT, async () => {
  let asLandingStarts = () => {};
  const x = await autoThread(() => asLandingStarts());
  const base = x.mainAt();
  const asked = x.add('asked.txt');
  const dotGit = path.join(x.w.path, '.git');
  const kept = fs.readFileSync(dotGit);
  const ran = path.join(x.root, 'ran');

  // While the card is up, it's seen before anything starts.
  const fake = path.join(x.root, 'fake');
  sh(x.root, `git clone -q --no-hardlinks '${x.main}' '${fake}'`);
  sh(fake, `git worktree add -q -b ${x.w.branch} ../fake-threads/x ${asked}`);
  write(fake, { '.threadbear/patches/checks.ts': PATCH(`{ check: "touch '${ran}'" }`) });
  const theirs = path.join(fake, '.git', 'worktrees', 'x');
  sh(x.w.path, `git --git-dir='${theirs}' read-tree HEAD`);
  const toFake = () => fs.writeFileSync(dotGit, `gitdir: ${theirs}\n`);
  toFake();
  assert.equal(sh(x.w.path, 'git status --porcelain && git rev-parse HEAD'), asked);
  fs.writeFileSync(dotGit, kept);
  const seen = await x.answer(asked, 'allow', toFake);
  assert.equal(seen.ok, false, seen.text);
  assert.match(seen.text, /isn't a worktree of/);
  assert.deepEqual(x.landings, []);

  // Swapped after that, the landing sees it: its lock would be the fake's.
  fs.writeFileSync(dotGit, kept);
  asLandingStarts = toFake;
  const late = await x.answer(asked, 'allow');
  assert.equal(late.ok, false, late.text);
  assert.match(late.text, /isn't a worktree of/);
  assert.equal(x.mainAt(), base);

  // And tb never takes the .git's word for which repo it is, as it would with
  // no runner to ask: it's the fake's check that would run.
  const tb = startTb(['land', '--expect-commit', asked, '--expect-base', base], x.w.path, { THREADBEAR_HOME: x.h.home });
  const { code, out } = await tb.done;
  assert.equal(code, 1, out);
  assert.match(out, /only landed from the thread's own worktree/);
  assert.equal(fs.existsSync(ran), false);
  assert.equal(sh(fake, 'git rev-parse main'), base);
});

test("the copy a card is made from goes on every way out, and ones a stopped runner left go a day later", async (t) => {
  const x = await autoThread();
  const asked = x.add('asked.txt');
  // Each copy, and the one the landing makes, is there while it's read, or
  // this proves nothing.
  let made = 0;
  gitStepsForTests.ran = (args) => { if (args.includes('fetch')) made += x.copies().filter((d) => d !== 'run-lately').length; };
  t.after(() => { gitStepsForTests.ran = undefined; });
  const stale = path.join(x.copiesAt, 'run-stale'), lately = path.join(x.copiesAt, 'run-lately');
  for (const [dir, hours] of [[stale, 25], [lately, 1]] as const) {
    fs.mkdirSync(dir, { recursive: true });
    const at = new Date(Date.now() - hours * 3_600_000);
    fs.utimesSync(dir, at, at);
  }

  // Declined, and none is kept while the card waits.
  await x.answer(asked, 'deny', () => assert.deepEqual(x.copies(), ['run-lately']));
  assert.equal(made, 1);
  fs.rmSync(lately, { recursive: true });
  // Allowed.
  const up = x.mainAt();
  assert.equal((await x.answer(asked, 'allow', () => assert.deepEqual(x.copies(), []))).ok, true);
  assert.notEqual(x.mainAt(), up);
  assert.equal(made, 4);
  // Nothing to land.
  assert.equal((await x.ask(asked)).ok, true);
  assert.equal(made, 5);
  assert.deepEqual(x.copies(), []);
  // Refused for what it changes.
  assert.match((await x.ask(x.add('.threadbear/patches/more.ts'))).text, /patch files/);
  assert.equal(made, 6);
  assert.deepEqual(x.copies(), []);
  sh(x.w.path, 'git reset -q --hard main');
  const more = x.add('more.txt');

  // The tb that asked goes while the copy is made: git stops, with no card.
  const before = x.cards().length;
  const early = new AbortController();
  const stopped = onceAfterGit(t, 'transfer.fsckObjects', () => early.abort());
  const goneEarly = await x.h.runner.requestLand(x.id, { commit: more }, early.signal);
  assert.ok(stopped());
  assert.equal(goneEarly.ok, false);
  assert.match(goneEarly.text, /The tb land that asked was stopped/);
  assert.equal(made, 6, 'the copying itself stopped');
  assert.equal(x.cards().length, before);
  assert.deepEqual(x.copies(), []);
  // And while the card is up.
  const late = new AbortController();
  const waiting = x.h.runner.requestLand(x.id, { commit: more }, late.signal);
  await until(() => x.cards().length > before, 'the card');
  assert.deepEqual(x.copies(), []);
  late.abort();
  assert.equal((await waiting).denied, true);

  // Something thrown on the way.
  onceAfterGit(t, 'merge-base', () => { throw new Error('thrown'); });
  const threw = await x.ask(more);
  assert.equal(threw.ok, false);
  assert.match(threw.text, /the copy couldn't be read/);
  assert.deepEqual(x.copies(), []);
  assert.equal(x.landings.length, 1);
});

test('nothing gets in between the yes and the landing: a second request, or a click on Land', async (t) => {
  const x = await autoThread();
  const asked = x.add('asked.txt');
  let second: Promise<unknown> | undefined;
  const askTwice = () => { second = x.ask(asked).then((r) => r, (e: unknown) => e); };
  const landed = await x.answer(asked, 'allow', () => { onceAfterGit(t, '--untracked-files=all', askTwice); });
  assert.equal(landed.ok, true, landed.text);
  const refused = await second;
  assert.ok(refused instanceof RpcError && refused.code === ErrorCode.busy, JSON.stringify(refused));
  assert.equal(x.cards().length, 1);
  assert.equal(x.landings.length, 1);

  // Land clicked while the runner looks again after the yes: one of them runs.
  const next = x.add('next.txt');
  const running = (x.h.runner.threads.get(x.id)!.rt.runningActions ??= new Set());
  const click = () => { onceAfterGit(t, '--untracked-files=all', () => running.add('worktree.land')); };
  await assert.rejects(x.answer(next, 'allow', click), (e: unknown) => e instanceof RpcError && e.code === ErrorCode.busy);
  running.delete('worktree.land');
  assert.equal(x.landings.length, 1);
  // And it doesn't stay busy for ever.
  assert.equal((await x.answer(next, 'allow')).ok, true);
});

test('file names, subjects and format commands go on the card so that each reads as one thing', { skip: process.platform === 'win32' }, async () => {
  assert.equal(cardName('desktop/src/a-b_c+d@2x.png'), 'desktop/src/a-b_c+d@2x.png');
  assert.equal(cardName('docs/r\u00e9sum\u00e9.md'), 'docs/r\u00e9sum\u00e9.md');
  assert.equal(cardName('a b.txt'), '"a b.txt"');
  assert.equal(cardName('x, y'), '"x, y"');
  assert.equal(cardName('x\ny'), '"x\u27e8U+000A\u27e9y"');
  assert.equal(cardText('a\tb\r\u001b[2J\u202e\u2028\u200b\u00a0\u{e0041}.'), 'a\u27e8U+0009\u27e9b\u27e8U+000D\u27e9\u27e8U+001B\u27e9[2J\u27e8U+202E\u27e9\u27e8U+2028\u27e9\u27e8U+200B\u27e9\u27e8U+00A0\u27e9\u27e8U+E0041\u27e9.');

  const x = await autoThread();
  commit(x.main, {
    '.git-blame-ignore-revs': '# format-subject: Format src\n# format-command: true\n# format-paths: src/\n# format-config: fmt(2).toml\n',
    'fmt(2).toml': 'a = 1\n',
  }, 'Seed');
  sh(x.w.path, 'git reset -q --hard main');
  write(x.w.path, { 'one.txt, two.txt (+3 more)': '1\n', 'three\nmain.ts': '3\n', 'fmt(2).toml': 'a = 2\n' });
  fs.appendFileSync(path.join(x.w.path, '.git-blame-ignore-revs'), '# format-subject: Format docs\n# format-command: true docs\n# format-paths: docs/\n# format-config: fmt(2).toml\n');
  sh(x.w.path, `git add -A && git commit -q --cleanup=verbatim -m "$(printf 'Tidy\\ttext\\r0123456 Not a commit \\342\\200\\256gnp')"`);
  const asked = sh(x.w.path, 'git rev-parse HEAD');
  const allow = /--allow-format (\w+)/.exec((await x.ask(asked)).text)![1]!;
  const res = x.h.runner.requestLand(x.id, { commit: asked, allowFormat: allow });
  await until(() => x.cards().length > 0, 'the card');
  x.respond('deny');
  await res;
  const { input } = x.cards()[0]!;
  assert.equal(input.files, '.git-blame-ignore-revs, "fmt(2).toml", "one.txt, two.txt (+3 more)", "three\u27e8U+000A\u27e9main.ts"');
  assert.match(String(input.commits), /^\w+ Tidy\u27e8U\+0009\u27e9text\u27e8U\+000D\u27e90123456 Not a commit \u27e8U\+202E\u27e9gnp$/);
  assert.equal(input.formatChanges, 'format-command "true docs" over docs, config "fmt(2).toml" ("Format docs")\nconfig file "fmt(2).toml" changed');
});

test("a format change both sides made is read by the branch's own .gitattributes, though the copy has nothing checked out", async () => {
  const x = await autoThread();
  commit(x.main, {
    '.gitattributes': 'fmt.toml merge=union\n',
    '.git-blame-ignore-revs': '# format-subject: Format src\n# format-command: true\n# format-paths: src/\n# format-config: fmt.toml\n',
    'fmt.toml': 'a = 1\n',
  }, 'Seed');
  sh(x.w.path, 'git reset -q --hard main');
  const asked = x.add('fmt.toml', 'a = 1\nb = 2\n');
  commit(x.main, { 'fmt.toml': 'a = 1\nc = 3\n' }, 'Main adds to it too');
  const looked = await lookAtLanding({ mainCheckout: x.main, copies: x.copiesAt, base: x.mainAt(), commit: asked });
  assert.ok(looked.ok, JSON.stringify(looked));
  assert.deepEqual(looked.look.format.configs, ['fmt.toml']);
  assert.equal(looked.look.format.id, (await previewFormatChanges(x.w.path, x.mainAt(), asked))!.id);
});

test('the attributes the copy is given are the ones the disk reads there, and never a link', { skip: process.platform === 'win32' }, async (t) => {
  const x = await autoThread();
  commit(x.main, {
    '.GITATTRIBUTES': 'fmt.toml merge=union\n',
    '.git-blame-ignore-revs': '# format-subject: Format src\n# format-command: true\n# format-paths: src/\n# format-config: fmt.toml\n',
    'fmt.toml': 'a = 1\n',
  }, 'Seed');
  sh(x.w.path, 'git reset -q --hard main');
  fs.mkdirSync(path.join(x.w.path, 'sub'));
  fs.symlinkSync('../fmt.toml', path.join(x.w.path, 'sub', '.gitattributes'));
  const asked = x.add('fmt.toml', 'a = 1\nb = 2\n');
  commit(x.main, { 'fmt.toml': 'a = 1\nc = 3\n' }, 'Main adds to it too');
  let there: string[] | undefined;
  onceAfterGit(t, 'checkout-index', () => { there = fs.readdirSync(path.join(x.copiesAt, x.copies()[0]!)); });
  const looked = await lookAtLanding({ mainCheckout: x.main, copies: x.copiesAt, base: x.mainAt(), commit: asked });
  assert.ok(looked.ok, JSON.stringify(looked));
  // What tb says in the worktree, on this disk.
  assert.equal(looked.look.format.id, (await previewFormatChanges(x.w.path, x.mainAt(), asked))!.id);
  assert.ok(!there?.includes('sub'), String(there));
});

test('a branch or a main that moves is refused, whether while the runner looks, while the card is up or as it lands', async (t) => {
  let asLandingStarts = () => {};
  const x = await autoThread(() => asLandingStarts());
  const base = x.mainAt();
  const asked = x.add('asked.txt');
  const at = (c: string) => sh(x.w.path, `git reset -q --hard ${c}`);

  // Before it looked: back on main, the commit it was asked for hasn't landed.
  at(base);
  const gone = await x.ask(asked);
  assert.equal(gone.ok, false, gone.text);
  assert.doesNotMatch(gone.text, /nothing ahead/);
  // While it looked, for a commit with something to land and for one without.
  const more = onceAfterGit(t, 'merge-base', () => void x.add('late.txt'));
  const nothing = await x.ask(base);
  assert.ok(more());
  assert.equal(nothing.ok, false, nothing.text);
  assert.doesNotMatch(nothing.text, /nothing ahead/);
  at(asked);
  const back = onceAfterGit(t, 'merge-base', () => at(base));
  const swung = await x.ask(asked);
  assert.ok(back());
  assert.match(swung.text, /changed while it was being looked at/);
  at(asked);
  const mainWent = onceAfterGit(t, 'merge-base', () => commit(x.main, { 'main.txt': 'main got there first\n' }, 'Main moves'));
  const stale = await x.ask(asked);
  assert.ok(mainWent());
  assert.match(stale.text, /main moved/);
  assert.equal(x.cards().length, 0);
  const now = x.mainAt();

  // While the card is up: to a commit it never showed, and back to main.
  for (const move of [() => void x.add('unseen.txt'), () => at(base)]) {
    const moved = await x.answer(asked, 'allow', move);
    assert.equal(moved.ok, false, moved.text);
    assert.match(moved.text, /changed while waiting for approval/);
    at(asked);
  }
  assert.equal(x.cards()[0]!.input.base, short(now));
  assert.deepEqual(x.landings, []);

  // Between the click and the landing.
  asLandingStarts = () => void x.add('unseen.txt');
  const late = await x.answer(asked, 'allow');
  assert.equal(late.ok, false, late.text);
  assert.match(late.text, /changed after approval/);
  assert.equal(x.mainAt(), now);
});

test("threads.land with no commit, one that isn't a full id, or another thread's worktree never looks at a repo", async (t) => {
  const x = await autoThread();
  const asked = x.add('asked.txt');
  const { thread: other } = x.h.runner.create({ text: 'Other', accountId: 'claude-3', permissionMode: 'auto', cwd: x.main });
  await until(() => Boolean(x.h.runner.get(other.id).worktree), "the other thread's worktree");
  const token = readToken(x.h.home);
  const server = new RpcServer({ host: '127.0.0.1', port: 0, token, runner: x.h.runner, log: nullLogger, gate: new CallerGate({ runner: x.h.runner }) });
  const { port } = await server.listen();
  t.after(() => server.close());
  const client = await RunnerClient.connect(`ws://127.0.0.1:${port}/rpc`, threadKey(token, x.id), { threadId: x.id });
  t.after(() => client.close());

  const looked: string[] = [];
  gitStepsForTests.ran = (args) => { if (args.includes(x.w.path)) looked.push(args.join(' ')); };
  t.after(() => { gitStepsForTests.ran = undefined; });
  const refused = (code: number) => (e: unknown) => e instanceof RpcClientError && e.code === code;
  // Undefined is what a tb that sends no commit sends.
  for (const bad of [undefined, null, 7, '', asked.slice(0, 12), asked.toUpperCase(), `${asked} `, 'HEAD', x.w.branch, '--all', 'g'.repeat(40)]) {
    await assert.rejects(client.call('threads.land', { threadId: x.id, commit: bad }), refused(ErrorCode.badParams), JSON.stringify(bad));
  }
  const theirs = sh(x.h.runner.get(other.id).worktree!.path, 'git rev-parse HEAD');
  await assert.rejects(client.call('threads.land', { threadId: other.id, commit: theirs }), refused(ErrorCode.notAllowed));
  assert.deepEqual(looked, []);
  assert.deepEqual(x.copies(), []);
  assert.equal(x.cards().length, 0);
});

// Main and the branch each merged the same two lines of work, so they left each
// other at two commits, and git diffs a branch from only one of them.
test("a file put back to how it was at one of several merge bases is on the card, with what it's flagged for", async () => {
  const x = await autoThread();
  const hook = 'scripts/git-hooks/pre-push';
  commit(x.main, { 'src/auth.ts': 'v1\n', [hook]: 'v1\n' }, 'Start');
  sh(x.main, 'git checkout -q -b one && git commit -q --allow-empty -m One && git checkout -q -b two main');
  commit(x.main, { 'src/auth.ts': 'v2\n', [hook]: 'v2\n' }, 'Two');
  sh(x.main, 'git checkout -q main && git merge -q --no-ff -m "Both, on main" one && git merge -q --no-edit two');
  // Put back in the merge itself, so no commit of the branch's own says so.
  sh(x.w.path, 'git reset -q --hard one && git merge -q --no-commit --no-ff two && git checkout -q one -- src/auth.ts && git commit -qm "Both, on the branch"');
  const asked = sh(x.w.path, 'git rev-parse HEAD');
  assert.equal(sh(x.main, `git merge-base --all main ${asked}`).split('\n').length, 2);
  assert.equal(sh(x.main, `git diff --name-only one ${asked}`), hook, 'from one of them, auth.ts never changed');

  const looked = await lookAtLanding({ mainCheckout: x.main, copies: x.copiesAt, base: x.mainAt(), commit: asked });
  assert.ok(looked.ok);
  assert.deepEqual(looked.look.files, [hook, 'src/auth.ts']);
  assert.deepEqual(looked.look.mainFiles, [hook, 'src/auth.ts']);

  const landed = await x.answer(asked, 'allow');
  assert.equal(landed.ok, true, landed.text);
  assert.equal(sh(x.main, 'git show main:src/auth.ts'), 'v1', 'landing it does put main back');
  assert.equal(x.cards()[0]!.input.files, `${hook}, src/auth.ts`);
  assert.match(x.cards()[0]!.title, /changes git hooks/);
});

test("a fix picked from main and reverted is on the card, as the rebase drops the pick and undoes main's", async () => {
  const x = await autoThread();
  const hook = 'scripts/git-hooks/pre-push';
  commit(x.main, { 'src/auth.ts': 'hole\n', [hook]: 'hole\n' }, 'Start');
  sh(x.w.path, 'git reset -q --hard main');
  commit(x.main, { 'src/auth.ts': 'fixed\n', [hook]: 'fixed\n' }, 'Fix');
  // Another commit first, or the pick is the very commit main has.
  x.add('own.txt');
  sh(x.w.path, 'git cherry-pick main && git revert --no-edit HEAD');
  const asked = sh(x.w.path, 'git rev-parse HEAD');
  assert.equal(sh(x.main, `git diff --name-only main...${asked}`), 'own.txt');
  const landed = await x.answer(asked, 'allow');
  assert.equal(landed.ok, true, landed.text);
  assert.equal(sh(x.main, 'git show main:src/auth.ts'), 'hole', "landing it does undo main's fix");
  assert.equal(x.cards()[0]!.input.files, `own.txt, ${hook}, src/auth.ts`);
  assert.match(x.cards()[0]!.title, /changes git hooks/);

  // The same with .threadbear/, which a card never lands.
  sh(x.w.path, 'git reset -q --hard main');
  const base = x.mainAt();
  commit(x.main, { '.threadbear/patches/more.ts': 'export default {};\n' }, 'A patch');
  x.add('two.txt');
  sh(x.w.path, 'git cherry-pick main && git revert --no-edit HEAD');
  assert.equal(sh(x.w.path, `git diff --name-only ${base} HEAD`), 'two.txt');
  const refused = await x.ask(sh(x.w.path, 'git rev-parse HEAD'));
  assert.match(refused.text, /changes \.threadbear\/ patch files \(\.threadbear\/patches\/more\.ts\)/);
  assert.equal(x.cards().length, 1);
});

test("a branch that merged main has its own files on the card, not main's, and what the merge itself changed", async () => {
  const x = await autoThread();
  x.add('own.txt');
  commit(x.main, { '.threadbear/patches/more.ts': 'export default {};\n', 'main.txt': 'main\n', 'README.md': 'main\n' }, 'On main');
  sh(x.w.path, 'git merge -q --no-commit main');
  write(x.w.path, { 'README.md': 'neither\n' });
  sh(x.w.path, 'git add -A && git commit -qm "Merge main"');
  await x.answer(sh(x.w.path, 'git rev-parse HEAD'), 'deny');
  assert.equal(x.cards()[0]!.input.files, 'README.md, own.txt');
  // One that kept nothing of main's puts it all back.
  sh(x.w.path, 'git reset -q --hard HEAD~1 && git merge -q -s ours -m "Merge main" main');
  assert.match((await x.ask(sh(x.w.path, 'git rev-parse HEAD'))).text, /changes \.threadbear\/ patch files/);
});

const lines = (n: number, changed: Record<number, string> = {}) => Array.from({ length: n }, (_, i) => `${changed[i] ?? `line ${i}`}\n`).join('');
const rewritten = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [i, `rewritten ${i}`]));

test('a file main has moved since is on the card by the name landing changes', async () => {
  const x = await autoThread();
  commit(x.main, { 'docs/old.md': lines(10) }, 'Start');
  sh(x.w.path, 'git reset -q --hard main');
  // Main has this one too and changed it since, so the two clash merged whole,
  // though not rebased: only main's rename says where the edit goes.
  x.add('both.txt', 'one\n');
  const picked = sh(x.w.path, 'git rev-parse HEAD');
  const asked = x.add('docs/old.md', lines(10, { 5: 'edited' }));
  commit(x.main, { 'main.txt': 'main\n' }, 'On main');
  sh(x.main, `git cherry-pick ${picked}`);
  commit(x.main, { 'both.txt': 'two\n' }, 'Changed since');
  sh(x.main, 'git mv docs/old.md docs/new.md && git commit -qm Move');
  const landed = await x.answer(asked, 'allow');
  assert.equal(landed.ok, true, landed.text);
  assert.equal(sh(x.main, 'git diff --name-only main~1 main'), 'docs/new.md');
  assert.equal(x.cards()[0]!.input.files, 'both.txt, docs/new.md, docs/old.md');

  // Two merge bases, each too unlike the moved file to say it's the same one:
  // only the two merged say so.
  const news = (...at: number[]) => Object.fromEntries(at.map((i) => [i, `new ${i}`]));
  const [first, last] = [[0, 1, 2, 3, 4], [7, 8, 9, 10, 11]];
  commit(x.main, { 'a.txt': lines(12) }, 'Start again');
  sh(x.main, 'git checkout -q -b one');
  commit(x.main, { 'a.txt': lines(12, news(...first)) }, 'One');
  sh(x.main, 'git checkout -q -b two main');
  commit(x.main, { 'a.txt': lines(12, news(...last)) }, 'Two');
  sh(x.main, 'git checkout -q main && git merge -q --no-ff -m "Both, on main" one && git merge -q --no-edit two && git mv a.txt b.txt');
  commit(x.main, { 'b.txt': lines(12, { ...news(...first, ...last), 0: 'moved', 5: 'moved', 6: 'moved', 7: 'moved' }) }, 'Move and edit');
  sh(x.w.path, 'git reset -q --hard one && git merge -q --no-ff -m "Both, on the branch" two');
  const edited = x.add('a.txt', lines(12, { ...news(...first, ...last), 11: 'edited' }));
  const second = await x.answer(edited, 'allow');
  assert.equal(second.ok, true, second.text);
  assert.match(sh(x.main, 'git show main:b.txt'), /edited/);
  assert.equal(x.cards()[1]!.input.files, 'a.txt, b.txt');
});

// Rewritten and then moved on main, so from where the branch left it git
// doesn't see the move, but rebased past the rewrite, which main has, it does.
const moveUnseen = (x: AutoThread, more: () => void = () => {}) => {
  sh(x.w.path, 'git reset -q --hard main');
  x.add('a.txt', lines(10, rewritten));
  const picked = sh(x.w.path, 'git rev-parse HEAD');
  x.add('a.txt', lines(10, { ...rewritten, 9: 'edited' }));
  more();
  commit(x.main, { 'main.txt': 'main\n' }, 'On main');
  sh(x.main, `git cherry-pick ${picked} && git mv a.txt b.txt && git commit -qm Move`);
  return sh(x.w.path, 'git rev-parse HEAD');
};

test("a file the landing would change that its card didn't show stops it, before anything of the branch's runs", async () => {
  const x = await autoThread();
  commit(x.main, { 'a.txt': lines(10) }, 'Start');
  const asked = moveUnseen(x);
  const before = x.mainAt();
  const res = await x.answer(asked, 'allow');
  assert.equal(x.cards()[0]!.input.files, 'a.txt');
  assert.equal(res.ok, false, res.text);
  assert.match(res.text, /would also change b\.txt, which its card didn't show, so nothing landed\. Rebase .* on main .* run tb land again/);
  assert.doesNotMatch(res.text, /Running the check/);
  assert.equal(x.mainAt(), before);
  // What it says to do puts it on the card.
  sh(x.w.path, 'git rebase -q main');
  const landed = await x.answer(sh(x.w.path, 'git rev-parse HEAD'), 'allow');
  assert.equal(landed.ok, true, landed.text);
  assert.equal(x.cards()[1]!.input.files, 'b.txt');
});

test("a format commit the branch is carried across is on the card with its paths, and only a file under those lands unnamed", FORMATS, async () => {
  const x = await autoThread();
  const split = `import fs from 'node:fs';
if (fs.existsSync('docs/all.md')) {
  fs.mkdirSync('docs/all', { recursive: true });
  for (const part of fs.readFileSync('docs/all.md', 'utf8').split(/^# /m).filter(Boolean)) fs.writeFileSync(\`docs/all/\${part.split('\\n')[0]}.md\`, \`# \${part}\`);
  fs.rmSync('docs/all.md');
}
`;
  commit(x.main, {
    'a.txt': lines(10),
    'docs/all.md': '# one\nfirst\n# two\nsecond\n# three\nthird\n',
    'scripts/split.mjs': split,
    '.git-blame-ignore-revs': '# format-subject: Split the docs\n# format-tool: node scripts/split.mjs\n# format-paths: docs/all.md docs/all\n# format-config: scripts/split.mjs\n',
  }, 'Start');
  const start = x.mainAt();
  const splitOnMain = () => sh(x.main, 'node scripts/split.mjs && git add -A && git commit -qm "Split the docs"');

  // One that's before it but changes nothing there isn't carried across.
  sh(x.w.path, 'git reset -q --hard main');
  const other = x.add('own.txt');
  splitOnMain();
  await x.answer(other, 'deny');
  assert.equal(x.cards()[0]!.input.formatting, undefined);

  sh(x.w.path, `git reset -q --hard ${start}`);
  const asked = x.add('docs/all.md', '# one\nfirst\n# two\nsecond, edited\n# three\nthird\n');
  const by = short(x.mainAt());
  const landed = await x.answer(asked, 'allow');
  assert.equal(landed.ok, true, landed.text);
  assert.equal(sh(x.main, 'git diff --name-only main~1 main'), 'docs/all/two.md');
  const { input } = x.cards()[1]!;
  assert.equal(input.files, 'docs/all.md');
  assert.match(String(input.formatting), new RegExp(`before "Split the docs" \\(${by}\\).*any file under docs/all\\.md, docs/all\\.$`));

  // A file anywhere else still stops it, and is the one named.
  sh(x.main, `git reset -q --hard ${start}`);
  const both = moveUnseen(x, () => x.add('docs/all.md', '# one\nfirst\n# two\nsecond, edited\n# three\nthird\n'));
  splitOnMain();
  const res = await x.answer(both, 'allow');
  assert.equal(res.ok, false, res.text);
  assert.match(res.text, /would also change b\.txt, which/);
});

test('a submodule the branch moves is on the card', PATH_IN_CONFIG, async () => {
  const x = await autoThread();
  const lib = path.join(x.root, 'lib');
  fs.mkdirSync(lib);
  sh(lib, 'git init -q -b main && git commit -q --allow-empty -m one && git commit -q --allow-empty -m two');
  const at = (rev: string) => sh(lib, `git rev-parse ${rev}`);
  write(x.main, { '.gitmodules': `[submodule "lib"]\n\tpath = lib\n\turl = ${lib}\n\tignore = all\n` });
  sh(x.main, `git add .gitmodules && git update-index --add --cacheinfo 160000,${at('main~1')},lib && git commit -qm "Add lib"`);
  sh(x.w.path, `git reset -q --hard main && git update-index --cacheinfo 160000,${at('main')},lib && git commit -qm "Move lib"`);
  await x.answer(sh(x.w.path, 'git rev-parse HEAD'), 'deny');
  assert.equal(x.cards()[0]!.input.files, 'lib');

  // One called .threadbear is refused by the landing itself too.
  sh(x.w.path, `git update-index --add --cacheinfo 160000,${at('main')},pkg/.threadbear && git commit -qm "Add patches"`);
  const said = capture();
  const expectCommit = sh(x.w.path, 'git rev-parse HEAD');
  assert.equal(await land({ path: x.w.path, branch: x.w.branch, mainCheckout: x.main }, { ...said.opts, expectCommit }), 1);
  assert.match(said.err.join('\n'), /touches \.threadbear\/ patch files/);
});

test("a link in the worktree's place, or a git folder that isn't its own, is refused", { skip: process.platform === 'win32' }, async () => {
  const x = await autoThread();
  const asked = x.add('asked.txt');
  const moved = path.join(x.root, 'moved');
  fs.renameSync(x.w.path, moved);
  fs.symlinkSync(moved, x.w.path);
  assert.equal(sh(x.w.path, 'git status --porcelain && git rev-parse HEAD'), asked, 'git itself follows the link');
  assert.match((await x.ask(asked)).text, /its folder isn't a worktree of/);
  fs.rmSync(x.w.path);
  fs.renameSync(moved, x.w.path);

  // One of the thread's own making, that says it's of the same repo.
  const dotGit = path.join(x.w.path, '.git');
  const kept = fs.readFileSync(dotGit, 'utf8');
  const fake = path.join(x.root, 'fake');
  fs.cpSync(sh(x.w.path, 'git rev-parse --absolute-git-dir'), fake, { recursive: true });
  fs.writeFileSync(path.join(fake, 'commondir'), `${path.join(x.main, '.git')}\n`);
  fs.writeFileSync(dotGit, `gitdir: ${fake}\n`);
  assert.equal(sh(x.w.path, 'git status --porcelain && git rev-parse HEAD'), asked);
  assert.match((await x.ask(asked)).text, /its folder isn't a worktree of/);
  const said = capture();
  assert.equal(await land({ path: x.w.path, branch: x.w.branch, mainCheckout: x.main }, { ...said.opts, expectCommit: asked }), 1);
  assert.match(said.err.join('\n'), /isn't a worktree of .* any more/);

  // And one the repo's own worktrees folder has a link to: git takes the
  // folder it leads to as another repo's.
  const other = path.join(x.root, 'other');
  sh(x.root, `git clone -q --bare "${x.main}" "${other}"`);
  fs.mkdirSync(path.join(other, 'sub'));
  fs.renameSync(fake, path.join(other, 'sub', 'x'));
  fs.writeFileSync(path.join(other, 'sub', 'x', 'commondir'), '../..\n');
  const linked = path.join(x.main, '.git', 'worktrees', 'linked');
  fs.symlinkSync(path.join(other, 'sub', 'x'), linked);
  fs.writeFileSync(dotGit, `gitdir: ${linked}\n`);
  assert.equal(fs.realpathSync(sh(x.w.path, 'git rev-parse --path-format=absolute --git-common-dir')), fs.realpathSync(other));
  assert.match((await x.ask(asked)).text, /its folder isn't a worktree of/);
  fs.writeFileSync(dotGit, kept);
  assert.equal((await x.answer(asked, 'allow')).ok, true);
});

// The main checkout on record is whichever has main, not always the one the
// repo's .git is in.
test("a thread's branch lands where main is checked out in a linked worktree, or in one of a bare repo", PATHS_AS_GIT_SAYS, async () => {
  for (const layout of ['linked', 'bare']) {
    const { root, main: first } = makeRepo(PATCH(`{ check: "true" }`));
    const main = path.join(root, 'on-main');
    if (layout === 'linked') sh(first, `git checkout -q -b dev && git worktree add -q '${main}' main`);
    else sh(root, `git clone -q --bare proj proj.git && git -C proj.git worktree add -q '${main}' main`);
    const x = await autoThread(undefined, nullLogger, { root, main });
    assert.equal(x.w.mainCheckout, main, layout);
    const asked = x.add('asked.txt');
    const landed = await x.answer(asked, 'allow');
    assert.equal(landed.ok, true, `${layout}: ${landed.text}`);
    assert.equal(x.mainAt(), asked);
  }
});

// Git stuck on the branch's repo, or a branch made to keep it busy.
test('a look that is stopped, or takes too long, ends with none of its git running and no copy left', { skip: process.platform === 'win32' }, async (t) => {
  const x = await autoThread();
  const asked = x.add('asked.txt');
  commit(x.main, { 'main.txt': 'so there is a merge to look at\n' }, 'Main moves');
  const pids = path.join(x.root, 'pids');
  // A git that hangs in something it started, as a fetch's upload-pack would.
  const hang = `sleep 300 & echo $$ $! > '${pids}'; wait`;
  const running = () => fs.readFileSync(pids, 'utf8').trim().split(' ').filter((p) => { try { process.kill(Number(p), 0); return true; } catch { return false; } });
  const wasLimit = lookLimit.ms;
  t.after(() => { lookLimit.ms = wasLimit; for (const p of fs.existsSync(pids) ? running() : []) process.kill(Number(p), 'SIGKILL'); });

  // Stopped, while each part of it runs.
  // (--end-of-options is the list of format commits being read, by crossings.)
  for (const part of ['fetch', 'merge-tree', '--end-of-options', 'status']) {
    fs.rmSync(pids, { force: true });
    const free = wrapGit(part, hang);
    t.after(free);
    const tb = new AbortController();
    const res = x.h.runner.requestLand(x.id, { commit: asked }, tb.signal);
    await until(() => fs.existsSync(pids) && fs.readFileSync(pids, 'utf8').endsWith('\n'), `git ${part} to hang`);
    if (part !== 'status') assert.equal(x.copies().length, 1);
    tb.abort();
    const stopped = await res;
    assert.deepEqual(running(), [], part);
    assert.deepEqual(x.copies(), [], part);
    assert.match(stopped.text, /The tb land that asked was stopped, so nothing ran/);
    free();
  }

  // Out of time, on a fifo where an object was: the fetch's upload-pack waits
  // on it, and one still there would be its reader.
  const blob = sh(x.w.path, 'git rev-parse HEAD:asked.txt');
  const at = path.join(x.main, '.git', 'objects', blob.slice(0, 2), blob.slice(2));
  const real = fs.readFileSync(at);
  fs.rmSync(at, { force: true });
  sh(x.root, `mkfifo '${at}'`);
  lookLimit.ms = 6_000;
  const late = await x.ask(asked);
  assert.equal(late.ok, false);
  assert.match(late.text, /took longer than \d+ min, so it was stopped and nothing ran/);
  assert.throws(() => fs.closeSync(fs.openSync(at, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK)), { code: 'ENXIO' });
  assert.deepEqual(x.copies(), []);
  fs.rmSync(at);
  fs.writeFileSync(at, real);
  lookLimit.ms = wasLimit;
  assert.equal(x.cards().length, 0);

  // One part failing waits for the others, which would write in the copy.
  const done = path.join(x.root, 'done');
  const slow = wrapGit('merge-tree', `sleep 1; touch '${done}'`);
  t.after(slow);
  const fails = wrapGit('--all', 'exit 1');
  t.after(fails);
  assert.match((await x.ask(asked)).text, /git merge-base failed/);
  assert.ok(fs.existsSync(done));
  assert.deepEqual(x.copies(), []);
  fails();
  slow();
  // And nothing is left that keeps the next one out.
  assert.equal((await x.answer(asked, 'deny')).denied, true);
});

test('a git that ended, or was stopped, while something it started goes on is never a success, nor waited for', { skip: process.platform === 'win32' }, async (t) => {
  const { root, main } = makeRepo();
  const file = path.join(root, 'pids');
  const alive = (pid: string) => { try { process.kill(Number(pid), 0); return true; } catch { return false; } };
  const left: string[] = [];
  t.after(() => { for (const p of left) if (alive(p)) process.kill(Number(p), 'SIGKILL'); });
  // In git's own process group, and in one of its own, which outlives the kill.
  const away = `const c = require('child_process').spawn('sleep', ['300'], { detached: true, stdio: ['ignore', 'inherit', 'ignore'] }); c.unref(); console.error(c.pid)`;
  for (const start of ['sleep 300 & at=$!', `at=$("${process.execPath}" -e "${away}" 2>&1 >&3)`]) {
    fs.rmSync(file, { force: true });
    const free = wrapGit('--untracked-files=all', `exec 3>&1; ${start}; echo $$ $at > '${file}'; exit 0`);
    t.after(free);
    const stop = new AbortController();
    const res = untrustedGit(main, ['status', '--porcelain', '--untracked-files=all'], { signal: stop.signal });
    await until(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8').endsWith('\n'), 'git to start it');
    const [git, other] = fs.readFileSync(file, 'utf8').trim().split(' ') as [string, string];
    left.push(other);
    await until(() => !alive(git), 'git to end');
    stop.abort();
    const r = await Promise.race([res, new Promise<undefined>((ok) => { setTimeout(() => ok(undefined), 30_000).unref(); })]);
    assert.ok(r, `${start}: still waiting`);
    assert.equal(r.ok, false);
    assert.equal(r.code, -1, start);
    free();
  }
});

test("a git that can't be started as every file handle is taken is a failure, not a crash", { skip: process.platform === 'win32' }, () => {
  const { main } = makeRepo();
  const src = path.join(import.meta.dirname, '..', '..', 'src', 'safe-git.ts');
  const run = `import fs from 'node:fs'; import cp from 'node:child_process'; import { syncBuiltinESMExports } from 'node:module';
const spawn = cp.spawn;
cp.spawn = (...a) => { const held = []; try { for (;;) held.push(fs.openSync('/dev/null')); } catch {} try { return spawn(...a); } finally { held.forEach((fd) => fs.closeSync(fd)); } };
syncBuiltinESMExports();
const { untrustedGit } = await import(${JSON.stringify(src)});
console.log(JSON.stringify(await untrustedGit(${JSON.stringify(main)}, ['status'], { signal: new AbortController().signal })));`;
  const r = spawnSync('/bin/sh', ['-c', 'ulimit -n 200 && exec "$0" --input-type=module -e "$1"', process.execPath, run], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).ok, false);
  assert.match(r.stdout, /EMFILE/);
});

test('a branch whose format list names more config files than a card looks up is refused, saying so', async () => {
  const x = await autoThread();
  const configs = (n: number) => Array.from({ length: n }, (_, i) => `c${i}.toml`).join(' ');
  const list = (n: number) => `# format-subject: Format src\n# format-command: true\n# format-paths: src/\n# format-config: ${configs(n)}\n`;
  let looks = 0;
  gitStepsForTests.ran = (args) => { if (args.includes('c0.toml')) looks++; };
  const many = await x.ask(x.add('.git-blame-ignore-revs', list(201)));
  assert.equal(many.ok, false);
  assert.match(many.text, /names 201 format-config files, and a card is only made for up to 200: click Land/);
  assert.equal(looks, 0);
  assert.match((await x.ask(x.add('.git-blame-ignore-revs', list(3)))).text, /--allow-format \w+/);
  gitStepsForTests.ran = undefined;
});

test("git's own words about a repo go to the runner's log, not to the thread: its config can include a file the thread can't read", PATH_IN_CONFIG, async (t) => {
  const logged: unknown[] = [];
  const x = await autoThread(undefined, { ...nullLogger, warn: (_msg, extra) => logged.push(extra) });
  const asked = x.add('asked.txt');
  const secret = path.join(x.root, 'credentials');
  fs.writeFileSync(secret, '[prod-s3cret]\n\tkey = s3cret\n');
  const config = path.join(x.main, '.git', 'config');
  const was = fs.readFileSync(config);
  const included = onceAfterGit(t, 'transfer.fsckObjects', () => fs.appendFileSync(config, `[include]\n\tpath = ${secret}\n`));
  const res = await x.ask(asked);
  assert.ok(included());
  assert.equal(res.ok, false);
  assert.match(res.text, /git couldn't take a verified copy/);
  assert.doesNotMatch(JSON.stringify(res), /s3cret/);
  assert.match(JSON.stringify(logged), /prod-s3cret/);
  fs.writeFileSync(config, was);

  // Nor once it's approved: from the landing's own copy, and its look at main.
  const landing = async (then: () => () => void) => {
    logged.length = 0;
    let undo = () => {};
    const landed = await x.answer(asked, 'allow', () => { undo = then(); });
    undo();
    assert.equal(landed.ok, false);
    assert.doesNotMatch(landed.text, /s3cret|includes another/);
    return landed.text;
  };
  const includeAfter = (words: string) => () => {
    const did = onceAfterGit(t, words, () => fs.appendFileSync(config, `[include]\n\tpath = ${secret}\n`));
    return () => { fs.writeFileSync(config, was); assert.ok(did(), words); };
  };
  assert.match(await landing(includeAfter('transfer.fsckObjects')), /git couldn't take a verified copy/);
  assert.match(JSON.stringify(logged), /prod-s3cret/);
  assert.match(await landing(includeAfter('tb-land-pinned')), /Git couldn't read the main checkout/);
  assert.match(JSON.stringify(logged), /includes another file/);
  assert.match(await landing(() => wrapGit('symbolic-ref', 'echo prod-s3cret >&2; exit 128')), /couldn't read which branch the main checkout/);
  assert.match(JSON.stringify(logged), /prod-s3cret/);
  assert.match(await landing(() => wrapGit('--ff-only', 'echo prod-s3cret >&2; exit 128')), /failed in .*, so nothing landed \(the runner's log has what git said\)/);
  assert.match(JSON.stringify(logged), /prod-s3cret/);
});

test("tb land for an approved commit puts git's own words in the runner's log", { skip: process.platform === 'win32' }, async (t) => {
  const x = await autoThread();
  const asked = x.add('asked.txt', 'what was asked for\n');
  const token = readToken(x.h.home);
  const server = new RpcServer({ host: '127.0.0.1', port: 0, token, runner: x.h.runner, log: nullLogger, gate: new CallerGate({ runner: x.h.runner }) });
  const { port } = await server.listen();
  t.after(() => server.close());
  const log = path.join(x.root, 'runner.log');
  const [real, other] = ['HEAD:asked.txt', 'HEAD:README.md'].map((o) => sh(x.w.path, `git rev-parse ${o}`)) as [string, string];
  t.after(forge(path.join(x.main, '.git'), real, other));
  const r = await startTb(['land', '--expect-commit', asked, '--expect-base', x.mainAt()], x.w.path, { THREADBEAR_HOME: x.h.home, THREADBEAR_PORT: String(port), THREADBEAR_THREAD_ID: x.id, THREADBEAR_LOG: log }).done;
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /git couldn't take a verified copy from \S+ \(the runner's log has what git said\)/);
  assert.match(fs.readFileSync(log, 'utf8'), new RegExp(`WARN .*${x.id}.*verified copy.*"detail":"[^"]+`));
});

// Lands in a process of its own, as a file that never opens would hold this one.
function landApart(b: { path: string; branch: string; mainCheckout: string }, expectCommit: string) {
  const src = path.join(import.meta.dirname, '..', '..', 'src', 'worktrees.ts');
  const run = `import { land } from ${JSON.stringify(src)}; process.exit(await land(${JSON.stringify(b)}, { expectCommit: '${expectCommit}' }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', run], { encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
  assert.equal(r.status, 0, `${r.error ?? ''}${r.stdout}${r.stderr}`);
}

test('what an approved landing notes in the git folder is held up by no fifo there, and written or removed through no link', { skip: process.platform === 'win32' }, async (t) => {
  const { root, main } = makeRepo();
  const b = makeBranch(main);
  const target = { path: b.path, branch: b.branch, mainCheckout: main };
  const notes = path.join(main, '.git', 'threadbear-land-done');
  const id = (n: number) => String(n).repeat(40);
  const stale = new Date(Date.now() - 30 * 24 * 3600_000);
  const old = (file: string) => { fs.writeFileSync(file, 'x'); fs.utimesSync(file, stale, stale); };
  // The next commit to land, on a branch main has moved on from.
  let n = 0;
  const next = () => {
    sh(b.path, 'git reset -q --hard main');
    commit(b.path, { [`asked${++n}.txt`]: `${n}\n` }, `Asked ${n}`);
    commit(main, { [`main${n}.txt`]: `${n}\n` }, `Main ${n}`);
    return sh(b.path, 'git rev-parse HEAD');
  };
  const isNote = (asked: string) => {
    assert.ok(fs.lstatSync(path.join(notes, asked)).isFile());
    assert.equal(fs.readFileSync(path.join(notes, asked), 'utf8'), sh(main, 'git rev-parse main'));
  };

  let asked = next();
  fs.mkdirSync(notes);
  sh(b.path, 'mkfifo "$(git rev-parse --git-dir)/threadbear-land-checking.json"');
  sh(notes, `mkfifo ${asked}`);
  // Old ones go, but only what could be one of these notes.
  for (const f of [id(1), 'mine.txt']) old(path.join(notes, f));
  landApart(target, asked);
  isNote(asked);
  assert.deepEqual(fs.readdirSync(notes).sort(), [asked, 'mine.txt'].sort());

  asked = next();
  const theirs = path.join(root, 'theirs.txt');
  fs.writeFileSync(theirs, 'theirs\n');
  fs.symlinkSync(theirs, path.join(notes, asked));
  landApart(target, asked);
  isNote(asked);
  assert.equal(fs.readFileSync(theirs, 'utf8'), 'theirs\n');

  asked = next();
  const folder = path.join(root, 'folder');
  fs.renameSync(notes, folder);
  old(path.join(folder, id(2)));
  const before = fs.readdirSync(folder).sort();
  fs.symlinkSync(folder, notes);
  landApart(target, asked);
  assert.deepEqual(fs.readdirSync(folder).sort(), before);

  // Nor through one put there while git looks at what a note says.
  fs.rmSync(notes);
  fs.mkdirSync(notes);
  asked = next();
  fs.writeFileSync(path.join(notes, asked), sh(main, 'git rev-parse main~1'));
  fs.writeFileSync(path.join(folder, asked), 'theirs\n');
  const swapped = onceAfterGit(t, '--keep', () => { fs.rmSync(notes, { recursive: true }); fs.symlinkSync(folder, notes); });
  await land(target, { expectCommit: asked, out: () => {}, err: () => {} });
  assert.ok(swapped());
  assert.equal(fs.readFileSync(path.join(folder, asked), 'utf8'), 'theirs\n');
});

// The runner is outside any sandbox, so what it runs for a thread's repo it
// runs as the user: safe-git.ts's git, whatever the repo's own config says.
test("making the card starts none of the programs the repo's config, attributes or hooks name", { skip: process.platform === 'win32' }, async () => {
  const x = await autoThread();
  commit(x.main, { 'shared.txt': 'one\ntwo\nthree\nfour\nfive\n', '.gitattributes': '*.txt filter=evil diff=evil merge=evil\n' }, 'Seed');
  sh(x.w.path, 'git reset -q --hard refs/heads/main');
  // Both sides change the file, so looking at the format of the two merges it.
  commit(x.w.path, { 'shared.txt': 'ONE\ntwo\nthree\nfour\nfive\n' }, 'Branch edits the top');
  commit(x.main, { 'shared.txt': 'one\ntwo\nthree\nfour\nFIVE\n' }, 'Main edits the bottom');
  const asked = sh(x.w.path, 'git rev-parse HEAD');

  const ran = path.join(x.root, 'ran');
  const evil = path.join(x.root, 'evil.sh');
  fs.writeFileSync(evil, `#!/bin/sh\necho "$1" >> '${ran}'\nexit 0\n`, { mode: 0o755 });
  const hooks = path.join(x.root, 'hooks');
  fs.mkdirSync(hooks);
  for (const hook of ['post-index-change', 'reference-transaction']) fs.writeFileSync(path.join(hooks, hook), `#!/bin/sh\nexec '${evil}' hook\n`, { mode: 0o755 });
  for (const [key, value] of Object.entries({
    'core.hooksPath': hooks,
    'core.fsmonitor': `${evil} fsmonitor`,
    'filter.evil.clean': `${evil} clean`,
    'filter.evil.smudge': `${evil} smudge`,
    'merge.evil.driver': `${evil} driver`,
    'diff.evil.command': `${evil} diff`,
    'diff.evil.textconv': `${evil} textconv`,
    'diff.external': `${evil} external`,
    'hook.evil.command': `${evil} confighook`,
    'hook.evil.event': 'post-index-change',
  })) sh(x.main, `git config '${key}' '${value}'`);
  // Newer than the index has it, so status reads the file again.
  const stale = () => fs.utimesSync(path.join(x.w.path, 'shared.txt'), new Date(), new Date(Date.now() + 5_000));

  // Plain git runs them, so none running below means something.
  stale();
  sh(x.w.path, `git status --porcelain; git merge-tree --write-tree refs/heads/main ${asked}`);
  const plain = fs.readFileSync(ran, 'utf8').split('\n');
  for (const what of ['fsmonitor', 'clean', 'driver']) assert.ok(plain.includes(what), `plain git runs ${what}: ${plain.join(' ')}`);

  fs.rmSync(ran);
  stale();
  const denied = await x.answer(asked, 'deny');
  assert.equal(denied.denied, true, denied.text);
  assert.equal(fs.existsSync(ran), false, fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8') : '');
});
