// Whether a text is about work kept in a pool's folders (kept-mentions.ts):
// what a council asks before it hands a question to other logins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tmpDir } from '../helpers/fakes.ts';
import { addressesIn, findKeptMentions, namesRepo, remoteUrls, repoOf, type KeptMentionsOptions } from '../../src/kept-mentions.ts';

const WINDOWS = process.platform === 'win32';

// A home with ~/work kept for a pool, and a checkout two folders down.
function setup() {
  const home = fs.realpathSync(tmpDir('tb-kept-'));
  const kept = path.join(home, 'work');
  const checkout = (dir: string, url: string) => {
    fs.mkdirSync(path.join(home, dir, '.git'), { recursive: true });
    fs.writeFileSync(path.join(home, dir, '.git', 'config'), `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`);
    return path.join(home, dir);
  };
  const app = checkout('work/pr12/app', 'git@github.com:Acme/App.git');
  fs.mkdirSync(path.join(home, 'other'));
  const ask = (text: string, over: Partial<KeptMentionsOptions> = {}) => findKeptMentions({ text, home, cwd: path.join(home, 'other'), folders: [{ poolId: 'work', folder: '~/work' }], ...over });
  const said = async (text: string, over?: Partial<KeptMentionsOptions>) => (await ask(text, over)).mentions.map((m) => m.said);
  return { home, kept, app, checkout, ask, said };
}

test('kept mentions: a path in a kept folder, however it is written', async () => {
  const s = setup();
  for (const text of [
    `Look at ${s.app}/src/a.ts:12, please.`,
    'Look at ~/work/pr12/app/src.',
    'See $HOME/work/new-thing (not there yet)',
    '`~/work`',
    '[the file](~/work/x.md)',
    '--dir=~/work/x',
    `file://${s.kept}/x.html`,
    'See ../work/pr12',
    '~/other/../work/pr12/app',
  ]) assert.equal((await s.ask(text)).mentions[0]?.kind, 'path', text);
  assert.equal((await s.ask('~/work/pr12/app/src/a.ts')).mentions[0]!.at, s.app, 'the checkout it is in, to move into');
  for (const text of ['~/workshop/a.ts', '~/work-old', '~/work.bak/x', '~/other/work/x', 'work/pr12', 'and/or ~5 minutes', `${s.home}`]) assert.deepEqual(await s.said(text), [], text);
});

test('kept mentions: links and names with spaces lead to the same folder', async () => {
  const s = setup();
  fs.symlinkSync(s.app, path.join(s.home, 'other', 'link'));
  assert.deepEqual(await s.said('Read ~/other/link/src/a.ts'), ['~/other/link/src/a.ts']);
  // `link/..` is beside where the link goes, not beside the link.
  assert.deepEqual(await s.said('Read ~/other/link/../b'), ['~/other/link/../b']);
  // The kept folder is itself a link.
  fs.symlinkSync(s.kept, path.join(s.home, 'w'));
  assert.equal((await s.said(`Read ${s.app}/a.ts`, { folders: [{ poolId: 'work', folder: '~/w' }] })).length, 1);
  assert.deepEqual(await s.said('About acme/app', { folders: [{ poolId: 'work', folder: '~/w' }] }), ['acme/app']);
  fs.mkdirSync(path.join(s.home, 'Big Client'));
  const folders = [{ poolId: 'work', folder: '~/Big Client' }];
  for (const text of ['Read ~/Big Client/notes.md now', 'Read ~/Big\\ Client/notes.md', '"~/Big Client/notes.md"', `Read ${s.home}/Big Client.`, `Read ${s.home.replaceAll('\\', '/')}/Big Client/notes.md`]) assert.ok((await s.said(text, { folders })).length > 0, text);
});

test('kept mentions: a path written with backslashes, as Windows does', { skip: !WINDOWS && 'Windows paths' }, async () => {
  const s = setup();
  fs.mkdirSync(path.join(s.home, 'Big Client', 'Old Notes'), { recursive: true });
  const folders = [{ poolId: 'work', folder: '~/work' }, { poolId: 'work', folder: '~/Big Client' }];
  for (const text of [
    `Look at ${s.app}\\src\\a.ts:12, please.`,
    `"${s.app.replaceAll('\\', '\\\\')}\\\\a.ts"`,
    'Look at ~\\work\\pr12\\app\\src.',
    '..\\work\\pr12\\app',
    'Check ..\\work\\ for details',
    '"..\\Big Client\\notes.md"',
  ]) assert.ok((await s.said(text, { folders })).length > 0, text);
  for (const text of ['Read work\\pr12\\app\\a.ts', 'Read .\\work\\pr12', 'Check work\\ now', '"work\\pr12\\app\\a.ts"', 'Read Big Client\\Old Notes\\new.md', '"Big Client\\Old Notes\\new.md"']) assert.ok((await s.said(text, { folders, cwd: s.home })).length > 0, text);
  for (const text of ['~\\workshop\\a.ts', 'Q:\\archive\\Big Client\\Old Notes', 'Archive\\Big Client\\Old Notes', '\\\\server\\share\\work\\x']) assert.deepEqual(await s.said(text, { folders, cwd: s.home }), [], text);
});

test("kept mentions: on Windows, .. after a folder that isn't there, and a drive that isn't", { skip: !WINDOWS && 'Windows paths' }, async () => {
  const s = setup();
  fs.symlinkSync(s.app, path.join(s.home, 'other', 'link'));
  assert.deepEqual(await s.said('Read ~/other/link/../../b'), ['~/other/link/../../b']);
  assert.deepEqual(await s.said('Read ~/other/link/missing/../../b'), []);
  for (const folder of ['\\\\?\\Q:\\work', 'Q:\\work']) assert.deepEqual(await s.ask('Read ~/other/a.ts', { folders: [{ poolId: 'work', folder }] }), { mentions: [] }, folder);
});

test('kept mentions: a repo checked out under one, by owner and name together', async () => {
  const s = setup();
  for (const text of [
    'https://github.com/acme/app/pull/7',
    'git@github.com:acme/app.git',
    'ssh://git@github.com/ACME/App',
    'gh pr diff 7 -R acme/app',
    'gh pr diff 7 -Racme/app',
    'gh pr diff --repo=acme/app 7',
    'gh api repos/acme/app/pulls/7',
    'https://api.github.com/repos/acme/app',
    'github.com/acme/app',
    'acme/app#7 is the one.',
    'It is acme/app.',
    'https://example.com/?u=github.com%2Facme%2Fapp',
    'https://github.com/acme/%61pp/pull/7',
    'git%40github.com%3Aacme%2Fapp',
    'gh pr diff 7 --repo=github.com/acme/app',
    'repo:acme/app is:open',
    'ssh://git@ssh.github.com:443/acme/app.git',
    'https://github.com:443/acme/app',
    'https://raw.githubusercontent.com/acme/app/main/a.ts',
    '**acme/app**, and _acme/app_',
    'git clone https://github.com/acme/app.GIT',
  ]) assert.deepEqual(await s.said(text), ['acme/app'], text);
  // The owner alone never counts, nor a package or a folder of that name.
  for (const text of ['https://github.com/acme/site', 'acme/app-two', 'acme/app.js', 'my-acme/app', '@acme/app on npm', '/srv/acme/app/x', 'src/acme/app', 'acme and app', 'https://gitlab.com/acme/app', 'git@gitlab.com:acme/app.git']) assert.deepEqual(await s.said(text), [], text);
  assert.equal((await s.ask('acme/app')).mentions[0]!.at, s.app);
});

test('kept mentions: worktrees, submodules, bare clones and folders kept inside others', async () => {
  const s = setup();
  // A worktree whose own repo is somewhere else.
  const main = s.checkout('elsewhere/tool', 'https://github.com/acme/tool.git');
  fs.mkdirSync(path.join(main, '.git', 'worktrees', 'wt'), { recursive: true });
  fs.writeFileSync(path.join(main, '.git', 'worktrees', 'wt', 'commondir'), '../..\n');
  fs.mkdirSync(path.join(s.kept, 'wt'));
  fs.writeFileSync(path.join(s.kept, 'wt', '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'wt')}\n`);
  assert.deepEqual(await s.said('acme/tool'), ['acme/tool']);
  // One whose repo has gone is passed over.
  fs.mkdirSync(path.join(s.kept, 'gone'));
  fs.writeFileSync(path.join(s.kept, 'gone', '.git'), 'gitdir: /nowhere/at/all\n');
  assert.equal((await s.ask('acme/other')).incomplete, undefined);
  fs.mkdirSync(path.join(s.kept, 'bare.git'));
  fs.writeFileSync(path.join(s.kept, 'bare.git', 'config'), '[remote "origin"]\n\turl = https://github.com/acme/bare\n');
  assert.deepEqual(await s.said('acme/bare'), ['acme/bare']);
  // The deepest kept folder has it, as a thread's pool is picked.
  const both = await s.ask('acme/app and ~/work/pr12/app/a', { folders: [{ poolId: 'work', folder: '~/work' }, { poolId: 'inner', folder: '~/work/pr12' }] });
  assert.deepEqual(both.mentions.map((m) => m.poolIds), [['inner'], ['inner']]);
  assert.deepEqual(remoteUrls('[remote "a"]\nurl = x:o/r\npushurl = "y:o/r"\n[lfs]\nurl = z\n[submodule "s"]\n url = q:o/s'), ['x:o/r', 'y:o/r', 'q:o/s']);
  assert.equal(repoOf('/Users/someone/dev/app'), undefined, 'a folder on this disk has no owner');
  assert.deepEqual(repoOf('https://token@github.com/Acme/App.git'), { host: 'github.com', name: 'acme/app' });
  assert.ok(!namesRepo(addressesIn('/home/acme/app'), { name: 'acme/app' }));
});

test('kept mentions: a check that cannot finish says so, never "nothing"', async (t) => {
  const s = setup();
  for (let i = 0; i < 20; i++) fs.mkdirSync(path.join(s.kept, `d${i}`));
  const over = await s.ask('someone/thing', { maxFolders: 5 });
  assert.match(over.incomplete ?? '', /more than 5 folders/);
  // The time runs out before the first folder is read, however fast the disk is:
  // a real 0ms timer waits 1ms, which a quick machine can finish within.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const late = s.ask('someone/thing', { timeoutMs: 5 });
  t.mock.timers.tick(5);
  t.mock.timers.reset();
  assert.match((await late).incomplete ?? '', /too long/);
  assert.equal((await s.ask('no slash here', { maxFolders: 0 })).incomplete, undefined, 'nothing that could name a repo: no folders read');
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    fs.chmodSync(path.join(s.kept, 'd0'), 0o000);
    try {
      assert.match((await s.ask('someone/thing')).incomplete ?? '', /d0 couldn't be read \(EACCES\)/);
    } finally {
      fs.chmodSync(path.join(s.kept, 'd0'), 0o700);
    }
  }
});

// 24 Dec 2026: scratch clones of the user's own public repos sat under a kept
// folder, so every question with this app's own address in it was refused.
test("kept mentions: a repo that is also the user's own checkout outside is not kept by a copy of it inside", async () => {
  const s = setup();
  const url = 'https://github.com/acme/app/pull/7';
  const mine = s.checkout('dev/app', 'https://github.com/acme/app.git');
  fs.mkdirSync(path.join(mine, 'src'));
  assert.deepEqual(await s.said(url), ['acme/app'], 'a checkout nobody said is theirs changes nothing');
  assert.deepEqual(await s.said(url, { own: [path.join(mine, 'src')] }), [], "the thread's own checkout, from a folder in it");
  assert.deepEqual(await s.said(url, { projects: [mine] }), [], "one of the user's projects");
  assert.deepEqual(await s.said(url, { projects: [path.join(s.home, 'dev')] }), ['acme/app'], 'a folder that only has it inside');
  // A path in the kept folder always counts.
  assert.deepEqual(await s.said(`${url} at ~/work/pr12/app/a.ts`, { own: [mine], projects: [mine] }), ['~/work/pr12/app/a.ts']);
  // Their other repo says nothing about this one.
  assert.deepEqual(await s.said(url, { own: [s.checkout('dev/site', 'https://github.com/acme/site')] }), ['acme/app']);
  // One inside a kept folder, or a worktree of one there, isn't their own.
  assert.deepEqual(await s.said(url, { projects: [s.app] }), ['acme/app']);
  assert.deepEqual(await s.said(url, { projects: [worktreeOf(s.app, path.join(s.home, 'app-threads', 'slot-1'))] }), ['acme/app']);
});

// As git writes one: a .git file in it, and its own folder in the main one's.
function worktreeOf(main: string, dir: string): string {
  const own = path.join(main, '.git', 'worktrees', path.basename(dir));
  fs.mkdirSync(own, { recursive: true });
  fs.writeFileSync(path.join(own, 'commondir'), '../..\n');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.git'), `gitdir: ${own}\n`);
  return dir;
}

test('kept mentions: a worktree of a repo in a kept folder is kept too, wherever it sits', async () => {
  const s = setup();
  const slot = worktreeOf(s.app, path.join(s.home, 'app-threads', 'slot-1'));
  const named = (await s.ask('Compare a and b in ~/app-threads/slot-1/src/auth.ts')).mentions[0]!;
  assert.deepEqual([named.said, named.worktree, named.at], ['~/app-threads/slot-1/src/auth.ts', true, s.app]);
  const own = (await s.ask('Which is better?', { own: [path.join(slot, 'src')], cwd: slot })).mentions[0]!;
  assert.deepEqual([own.kind, own.worktree, own.at], ['path', true, s.app]);
  // From beside it, by its name alone.
  assert.deepEqual(await s.said('See slot-1/src/auth.ts', { cwd: path.join(s.home, 'app-threads') }), ['slot-1/src/auth.ts']);
  // A worktree of a repo nobody keeps.
  const free = worktreeOf(s.checkout('dev/site', 'https://github.com/acme/site'), path.join(s.home, 'site-threads', 'slot-1'));
  assert.deepEqual(await s.said('Which is better?', { own: [free] }), []);
});

test("kept mentions: a checkout with a kept folder inside it, and plain relative paths from above one", async () => {
  const s = setup();
  const mono = s.checkout('mono', 'https://github.com/acme/mono');
  const inner = path.join(mono, 'private');
  fs.mkdirSync(inner);
  fs.mkdirSync(path.join(mono, 'public'));
  const folders = [{ poolId: 'work', folder: '~/mono/private' }];
  const m = (await s.ask('Which is better?', { folders, own: [path.join(mono, 'public')] })).mentions;
  assert.deepEqual(m.map((x) => [x.kind, x.at]), [['holds', inner]]);
  // In a worktree of it the same folder is there to copy.
  const slot = worktreeOf(mono, path.join(s.home, 'mono-threads', 'slot-1'));
  assert.deepEqual(await s.said('Which is better?', { folders, own: [slot] }), [], 'not one without it');
  fs.mkdirSync(path.join(slot, 'private'));
  assert.equal((await s.ask('Which is better?', { folders, own: [slot] })).mentions[0]!.kind, 'holds');
  // A plain folder above one isn't copied, but its paths are read.
  const above = { cwd: s.home, own: [s.home] };
  assert.deepEqual(await s.said('Which is better?', above), []);
  assert.deepEqual(await s.said('Compare work/pr12/app/src/a.ts:12 with other/b.ts.', above), ['work/pr12/app/src/a.ts']);
  assert.deepEqual(await s.said('A better work/life balance, and/or other/thing', above), [], 'words that lead nowhere');
});

test("kept mentions: an initialised submodule's own repo, and its submodules'", async () => {
  const s = setup();
  // Real git, for where it really keeps them.
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'protocol.file.allow=always', ...args], { cwd, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
  const repo = (name: string) => {
    const dir = path.join(s.home, 'src', name);
    fs.mkdirSync(dir, { recursive: true });
    git(dir, 'init', '-q');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'first');
    return dir;
  };
  const [leaf, lib, top] = [repo('leaf'), repo('lib'), repo('top')];
  git(lib, 'submodule', '--quiet', 'add', leaf, 'deep/leaf');
  git(lib, 'commit', '-q', '-m', 'leaf');
  git(top, 'submodule', '--quiet', 'add', lib, 'libs/lib');
  git(top, 'commit', '-q', '-m', 'lib');
  const at = path.join(s.kept, 'pr13', 'top');
  git(s.home, 'clone', '-q', '--recurse-submodules', top, at);
  git(path.join(at, 'libs/lib'), 'remote', 'set-url', 'origin', 'https://github.com/acme/lib');
  git(path.join(at, 'libs/lib/deep/leaf'), 'remote', 'set-url', 'origin', 'https://github.com/acme/leaf');
  assert.deepEqual(await s.said('acme/lib'), ['acme/lib']);
  assert.deepEqual(await s.said('acme/leaf'), ['acme/leaf']);
});

test('kept mentions: a config is read a line at a time, whatever is in it', async () => {
  const s = setup();
  assert.deepEqual(remoteUrls('[remote "a"] ; first\n  URL = git@github.com:acme/app.git # work\n\turl="https://github.com/acme/two" ; x\r\n[Remote "b"] url = q:o/s'), ['git@github.com:acme/app.git', 'https://github.com/acme/two', 'q:o/s']);
  const from = Date.now();
  remoteUrls(`[remote "a"]\nurl = x${' '.repeat(300_000)}y\n${' '.repeat(300_000)}[`);
  assert.ok(Date.now() - from < 1_000, 'a long run of spaces takes no time');
  fs.writeFileSync(path.join(s.app, '.git', 'config'), ' '.repeat(2 * 1024 * 1024 + 1));
  assert.match((await s.ask('someone/thing')).incomplete ?? '', /config is too big to check/);
});

test('kept mentions: what it cannot read stops it, but not in a build folder, nor for words that are no repo', async () => {
  const s = setup();
  for (const text of ['and/or', 'A/B', 'read/write, client/server', '24/7 and 1/2', 'no slash']) assert.equal((await s.ask(text, { maxFolders: 0 })).incomplete, undefined, text);
  if (process.platform === 'win32' || process.getuid?.() === 0) return;
  const shut = path.join(s.home, 'shut');
  const locked = path.join(s.kept, 'pr12', 'target');
  for (const d of [shut, locked]) fs.mkdirSync(d);
  for (const d of [shut, locked]) fs.chmodSync(d, 0o000);
  try {
    assert.equal((await s.ask('someone/thing')).incomplete, undefined, 'build output is not looked in');
    fs.symlinkSync(shut, path.join(s.kept, 'link'));
    assert.match((await s.ask('someone/thing')).incomplete ?? '', /link\/\.git couldn't be read \(EACCES\)/);
  } finally {
    for (const d of [shut, locked]) fs.chmodSync(d, 0o700);
  }
});

test("kept mentions: a place in two pools' folders is each one's, and a repo in both is either's", async () => {
  const s = setup();
  s.checkout('mono', 'https://github.com/acme/mono');
  for (const d of ['a', 'b']) fs.mkdirSync(path.join(s.home, 'mono', d));
  const folders = [{ poolId: 'a', folder: '~/mono/a' }, { poolId: 'b', folder: '~/mono/b' }];
  const pools = async (text: string, own: string[] = []) => (await s.ask(text, { folders, own })).mentions.map((m) => [m.kind, m.poolIds]);
  assert.deepEqual(await pools('Which is better?', [path.join(s.home, 'mono', 'a')]), [['path', ['a']], ['holds', ['a']], ['holds', ['b']]]);
  // A link in one that leads into the other.
  fs.symlinkSync(path.join(s.home, 'mono', 'b'), path.join(s.home, 'mono', 'a', 'link'));
  assert.deepEqual(await pools('See ~/mono/a/link/x.ts'), [['path', ['a']], ['path', ['b']]]);
  for (const d of ['a', 'b']) s.checkout(`mono/${d}/tool`, 'https://github.com/acme/tool');
  assert.deepEqual(await pools('acme/tool'), [['repo', ['a', 'b']]]);
});

test('kept mentions: a clone inside another checkout counts, and git files that cannot be read stop the check', async () => {
  const s = setup();
  s.checkout('work/main', 'https://github.com/acme/main');
  const vendored = s.checkout('work/main/vendor/private', 'https://github.com/acme/private');
  assert.deepEqual((await s.ask('acme/private')).mentions.map((m) => [m.said, m.at]), [['acme/private', vendored]]);
  assert.deepEqual(await s.said('acme/main'), ['acme/main']);
  if (process.platform === 'win32' || process.getuid?.() === 0) return;
  const slot = worktreeOf(s.app, path.join(s.home, 'app-threads', 'slot-1'));
  const built = worktreeOf(s.checkout('dev/site', 'https://github.com/acme/site'), path.join(s.kept, 'build'));
  for (const [dir, text] of [[slot, 'Read ~/app-threads/slot-1/src/auth.ts'], [built, 'someone/thing']] as const) {
    const git = fs.readFileSync(path.join(dir, '.git'), 'utf8').slice('gitdir: '.length).trim();
    assert.equal((await s.ask(text)).incomplete, undefined);
    fs.chmodSync(path.join(git, 'commondir'), 0o000);
    try {
      assert.match((await s.ask(text)).incomplete ?? '', /commondir couldn't be read \(EACCES\)/, text);
    } finally {
      fs.chmodSync(path.join(git, 'commondir'), 0o600);
    }
  }
  // A folder nobody here can look in says nothing.
  const shut = path.join(s.home, 'shut');
  fs.mkdirSync(shut, { mode: 0o000 });
  try {
    assert.equal((await s.ask('Read ~/shut/x.ts')).incomplete, undefined);
  } finally {
    fs.chmodSync(shut, 0o700);
  }
});

test('kept mentions: gh arguments and API paths, names ending in _, ssh names for a host, and a word before a link', async () => {
  const s = setup();
  for (const text of ['gh api /repos/acme/app/pulls/7', 'GET /repos/acme/app', 'pr:https://github.com/acme/app/pull/7', 'url:github.com/acme/app', '_see acme/app_', '__acme/app__']) assert.deepEqual(await s.said(text), ['acme/app'], text);
  for (const text of ['https://github.com/acme/app_', 'acme/app_ is another', 'pr:https://gitlab.com/acme/app/pull/7', 'git@gitlab.com-work:acme/app.git', '/repos/acme']) assert.deepEqual(await s.said(text), [], text);
  s.checkout('work/rw', 'https://github.com/read/write');
  s.checkout('work/under', 'https://github.com/acme/tail_');
  for (const text of ['gh pr diff 7 -R read/write', 'gh pr diff 7 --repo read/write', 'gh pr diff --repo=read/write 7', 'gh pr diff -R "read/write"']) assert.deepEqual(await s.said(text), ['read/write'], text);
  assert.deepEqual(await s.said('it can read/write'), []);
  assert.deepEqual(await s.said('https://github.com/acme/tail_/pull/7 and acme/tail_'), ['acme/tail_']);
  // The kept checkout's own remote may go by the user's name for the host.
  for (const [name, url] of [['one', 'git@github.com-work:acme/one.git'], ['two', 'ssh://git@github.com-work/acme/two.git'], ['three', 'git@github.work:acme/three.git'], ['four', 'git@github-work:acme/four.git']] as const) {
    s.checkout(`work/${name}`, url);
    assert.deepEqual(await s.said(`https://github.com/acme/${name}/pull/7`), [`acme/${name}`], url);
  }
  assert.deepEqual(await s.said('https://gitlab.com/acme/one and https://gitlab.com/acme/two'), [], 'still another host');
});

test('kept mentions: a worktree made by a path through a link is still of the kept repo', async () => {
  const s = setup();
  fs.symlinkSync(s.kept, path.join(s.home, 'w'));
  const slot = worktreeOf(path.join(s.home, 'w', 'pr12', 'app'), path.join(s.home, 'app-threads', 'slot-1'));
  assert.equal((await s.ask('Read ~/app-threads/slot-1/src/auth.ts')).mentions[0]?.worktree, true);
  assert.equal((await s.ask('Which is better?', { own: [slot] })).mentions[0]?.worktree, true);
  // Nor is its repo the user's own.
  assert.deepEqual(await s.said('acme/app', { projects: [slot] }), ['acme/app']);
});

test('kept mentions: plain relative paths with spaces in them', async () => {
  const s = setup();
  fs.mkdirSync(path.join(s.home, 'Big Client', 'Old Notes'), { recursive: true });
  const over = { cwd: s.home, folders: [{ poolId: 'work', folder: '~/Big Client' }] };
  for (const text of ['Read Big Client/Old Notes/a.md now', '"Big Client/Old Notes/a.md"', 'Read Big\\ Client/Old\\ Notes/a.md']) assert.ok((await s.said(text, over)).length > 0, text);
  for (const text of ['Big Client is a name', 'Big Client/server split', '"either Big/small"']) assert.deepEqual(await s.said(text, over), [], text);
});

test('kept mentions: a name that ends in - or _ in a link or after -R is not the one without it', async () => {
  const s = setup();
  for (const text of ['https://github.com/acme/app-', 'gh pr diff 7 -R acme/app-', 'gh pr diff 7 --repo=acme/app_', 'See _notes, then https://github.com/acme/app_', 'git@github.com:acme/app-', 'github.com/acme/app_.', 'gh api /repos/acme/app-', 'gh api repos/acme/app_']) assert.deepEqual(await s.said(text), [], text);
  s.checkout('work/dash', 'https://github.com/acme/dash-');
  for (const text of ['https://github.com/acme/dash-/pull/7', 'https://github.com/acme/dash-.', 'gh pr diff -R acme/dash-', 'gh api /repos/acme/dash-/pulls', 'gh api repos/acme/dash-']) assert.deepEqual(await s.said(text), ['acme/dash-'], text);
  // Marks around it are still marks, and a dash after bare words is a dash.
  for (const text of ['_https://github.com/acme/app_', '__https://github.com/acme/app__.', '_acme/app_', '_see acme/app_', 'acme/app- the main one', 'https://github.com/acme/app:']) assert.deepEqual(await s.said(text), ['acme/app'], text);
});

test('kept mentions: a folder two pools keep, one by a link, is both their own', async () => {
  const s = setup();
  fs.symlinkSync(s.app, path.join(s.home, 'link'));
  for (const b of ['~/link', '~/work/pr12/app']) {
    const folders = [{ poolId: 'a', folder: '~/work/pr12/app' }, { poolId: 'b', folder: b }];
    assert.deepEqual((await s.ask('Which is better?', { folders, own: [s.app] })).mentions.map((m) => [m.kind, m.poolIds]), [['path', ['a']], ['path', ['b']]], b);
    assert.deepEqual((await s.ask('acme/app', { folders })).mentions.map((m) => [m.kind, m.poolIds]), [['repo', ['a', 'b']]], b);
  }
});

test('kept mentions: .. in a plain relative path is beside where a link goes', async () => {
  const s = setup();
  fs.mkdirSync(path.join(s.app, 'src'));
  fs.writeFileSync(path.join(s.app, 'secrets.txt'), '');
  fs.symlinkSync(path.join(s.app, 'src'), path.join(s.home, 'other', 'link'));
  assert.deepEqual(await s.said('Read link/../secrets.txt'), ['link/../secrets.txt']);
});

test("kept mentions: a clone only a worktree has is found, and the worktrees' git folder is read once", async () => {
  const s = setup();
  const slots = Array.from({ length: 5 }, (_, i) => worktreeOf(s.app, path.join(s.kept, 'slots', `slot-${i}`)));
  for (let i = 0; i < 5; i++) fs.mkdirSync(path.join(s.app, '.git', 'modules', `m${i}`), { recursive: true });
  // work, pr12, slots, app and its 5 empty modules, and 5 slots with a src each.
  assert.equal((await s.ask('someone/thing', { maxFolders: 19 })).incomplete, undefined);
  assert.match((await s.ask('someone/thing', { maxFolders: 18 })).incomplete ?? '', /more than 18 folders/);
  assert.deepEqual(await s.said('acme/app'), ['acme/app']);
  s.checkout(path.relative(s.home, path.join(slots[3]!, 'vendor', 'private')), 'https://github.com/acme/private');
  assert.deepEqual(await s.said('https://github.com/acme/private/pull/7'), ['acme/private']);
  // The same in one whose main checkout is elsewhere.
  const slot = worktreeOf(s.checkout('dev/site', 'https://github.com/acme/site'), path.join(s.kept, 'site-1'));
  s.checkout(path.relative(s.home, path.join(slot, 'vendor', 'other')), 'https://github.com/acme/other');
  assert.deepEqual(await s.said('acme/other'), ['acme/other']);
});
