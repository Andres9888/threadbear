// Whether a text is about work kept in a pool's folders (kept-mentions.ts):
// what a council asks before it hands a question to other logins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers/fakes.ts';
import { findKeptMentions, namesRepo, remoteUrls, repoName, type KeptMentionsOptions } from '../../src/kept-mentions.ts';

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
  for (const text of ['Read ~/Big Client/notes.md now', 'Read ~/Big\\ Client/notes.md', '"~/Big Client/notes.md"', `Read ${s.home}/Big Client.`]) assert.ok((await s.said(text, { folders })).length > 0, text);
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
  ]) assert.deepEqual(await s.said(text), ['acme/app'], text);
  // The owner alone never counts, nor a package or a folder of that name.
  for (const text of ['https://github.com/acme/site', 'acme/app-two', 'acme/app.js', 'my-acme/app', '@acme/app on npm', '/srv/acme/app/x', 'src/acme/app', 'acme and app']) assert.deepEqual(await s.said(text), [], text);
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
  assert.equal(repoName('/Users/someone/dev/app'), undefined, 'a folder on this disk has no owner');
  assert.equal(repoName('https://token@github.com/Acme/App.git'), 'acme/app');
  assert.ok(!namesRepo('/home/acme/app', 'acme/app'));
});

test('kept mentions: a check that cannot finish says so, never "nothing"', async () => {
  const s = setup();
  for (let i = 0; i < 20; i++) fs.mkdirSync(path.join(s.kept, `d${i}`));
  const over = await s.ask('someone/thing', { maxFolders: 5 });
  assert.match(over.incomplete ?? '', /more than 5 folders/);
  assert.match((await s.ask('someone/thing', { timeoutMs: 0 })).incomplete ?? '', /too long/);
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
