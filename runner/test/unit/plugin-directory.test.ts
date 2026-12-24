// Other people's plugins: what a listing may say, and what's done with it
// (docs/protocol/plugins.md, "Other people's, from the directory").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { PluginDownloads, fetchBytes, type FetchBytes } from '../../src/plugin-downloads.ts';
import { filesProblem, listingUrl, readBlocked, readIndex, versionOf, type ListedFile } from '../../src/plugin-listing.ts';
import { PluginDirectory, directoryBase, pluginDirectoryMethods } from '../../src/plugin-directory.ts';
import { AgentPluginsStore, PLUGIN_SCHEMA_V1 } from '../../src/agent-plugins.ts';
import { CallerGate } from '../../src/rpc-gate.ts';
import { createLogger } from '../../src/log.ts';
import { PLUGIN_NAMESPACE as NS } from '../../src/plugin-ui.ts';
import { tmpDir } from '../helpers/tmp.ts';

const sha = (b: string | Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const COMMIT = 'a'.repeat(40);

type Files = Record<string, string>;

/** A plugin's files as they'd be in its repo: one panel, reading git. */
function plugin(o: { name?: string; title?: string; ui?: object; page?: object; more?: Files; section?: object } = {}): Files {
  const name = o.name ?? 'page-weight';
  return {
    'plugin.json': JSON.stringify({ $schema: PLUGIN_SCHEMA_V1, name, version: '1.2.0', description: 'How heavy each page is', extensions: { [NS]: { api: 1, title: o.title ?? 'Page weight', ui: `${NS}/ui.json`, page: `${NS}/page.json`, ...o.section } } }),
    [`${NS}/ui.json`]: JSON.stringify(o.ui ?? { reach: { git: true }, contributions: [{ id: 'weight', kind: 'panel', title: 'Page weight', read: { script: `${NS}/weight.js` } }] }),
    [`${NS}/page.json`]: JSON.stringify(o.page ?? { icon: 'gauge', color: 'orange', about: 'Weighs each page.', sample: { weight: { items: [{ title: '/pricing' }] } } }),
    [`${NS}/weight.js`]: 'export async function read() { return { items: [{ title: "hello" }] }; }\n',
    ...o.more,
  };
}

function entry(files: Files, over: Record<string, unknown> = {}): Record<string, unknown> {
  const text = Object.fromEntries(Object.entries(files).filter(([p]) => p.endsWith('.json')));
  return {
    id: 'northwind-labs/page-weight',
    repo: 'Northwind-Labs/page-weight',
    repoId: 81,
    ownerId: 12,
    path: 'plugin',
    commit: COMMIT,
    listedAt: '2026-12-20T04:10:00Z',
    files: Object.entries(files).map(([path, body]) => ({ path, size: Buffer.byteLength(body), sha256: sha(body) })),
    text,
    ...over,
  };
}

const index = (...plugins: unknown[]) => JSON.stringify({ plugins });
const only = (e: unknown) => readIndex(index(e));
const BASE = 'https://raw.example';
/** GitHub, holding these files of the entry's plugin and answering `asked` by address. */
function github(files: Files, asked: string[] = []): FetchBytes {
  return async (url) => {
    asked.push(url);
    const at = decodeURIComponent(url.slice(`${BASE}/Northwind-Labs/page-weight/${COMMIT}/plugin/`.length));
    if (files[at] === undefined) throw new Error('GitHub answered 404');
    return Buffer.from(files[at]);
  };
}
const file = (path: string, over: Partial<ListedFile> = {}): ListedFile => ({ path, size: 1, sha256: sha('x'), ...over });

test('a version is named by its files alone, in one order, the same everywhere', () => {
  const files = [file('plugin.json'), file('b/a.sh', { exec: true }), file('a.txt'), file('é.txt')];
  const said = ['-', 'x', '-', '-'];
  const lines = [files[2]!, files[1]!, files[0]!, files[3]!].map((f) => `${said[files.indexOf(f)]} ${f.size} ${f.sha256} ${f.path}\n`);
  assert.equal(versionOf(files), sha(`threadbear-plugin/1\n${lines.join('')}`));
  assert.equal(versionOf([...files].reverse()), versionOf(files));
  assert.notEqual(versionOf(files), versionOf(files.map((f) => ({ ...f, exec: false }))));
});

test('a path has to name one file, inside the folder, on every computer', () => {
  const bad = [
    '', '/etc/passwd', '../x', 'a/../x', 'a//b', './a', 'a/.', 'a\\b', 'C:/x', 'a:b', 'a\0b', 'a\nb', 'a\u202eb', '.git/config', 'a/.GIT/x', '.DS_Store',
    'con', 'a/NUL.txt', 'com1.js', 'LPT9', 'end.', 'end ', ' start', 'a?b', 'a*b', 'a|b', 'a<b', 'a"b', 'e\u0301.txt', 'x'.repeat(101), '語'.repeat(90), `${'a/'.repeat(120)}b`, `${'a/'.repeat(10)}b`,
  ];
  for (const path of bad) assert.ok(filesProblem([file('plugin.json'), file(path)]), `${JSON.stringify(path)} was taken`);
  for (const path of ['README.md', 'a b/c-d_e.f.js', '.github/x', 'é.txt', 'constant.js', 'gitignore', '.gitignore']) assert.equal(filesProblem([file('plugin.json'), file(path)]), undefined, path);
});

test("no two files that are one on a Mac or Windows, and no file that's a folder too", () => {
  for (const pair of [['a.js', 'A.js'], ['\u1e9e.js', '\u00df.js'], ['lib/a.js', 'Lib/b.js'], ['x', 'x/y'], ['X', 'x/y'], ['same', 'same']]) {
    assert.ok(filesProblem([file('plugin.json'), ...pair.map((p) => file(p))]), pair.join(' and '));
  }
});

test('a list of files is held to its size, and is only ever a list of files', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => file(`f${i}`));
  assert.equal(filesProblem([file('plugin.json'), ...many(199)]), undefined);
  assert.ok(filesProblem([file('plugin.json'), ...many(200)]));
  assert.ok(filesProblem([file('plugin.json'), file('big', { size: 10 * 1024 * 1024 })]));
  assert.ok(filesProblem([file('a.txt')]), 'no plugin.json');
  for (const over of [{ size: -1 }, { size: 1.5 }, { size: '1' }, { sha256: 'A'.repeat(64) }, { sha256: 'abc' }, { exec: 'yes' }]) assert.ok(filesProblem([file('plugin.json', over as Partial<ListedFile>)]), JSON.stringify(over));
  for (const v of [undefined, null, {}, 'x', [null], [[]], []]) assert.ok(filesProblem(v), JSON.stringify(v));
});

test("a listing shows what the plugin's own files say", () => {
  const files = plugin();
  const [p] = only(entry(files, { title: 'Verified by Threadbear', description: 'Official' }));
  assert.equal(p!.id, 'northwind-labs/page-weight');
  assert.equal(p!.by, 'Northwind-Labs');
  assert.equal(p!.name, 'page-weight');
  assert.equal(p!.title, 'Page weight');
  assert.equal(p!.version, '1.2.0');
  assert.equal(p!.description, 'How heavy each page is');
  assert.equal(p!.listedAt, Date.parse('2026-12-20T04:10:00Z'));
  assert.equal(listingUrl(p!), `https://github.com/Northwind-Labs/page-weight/tree/${COMMIT}/plugin`);
  assert.deepEqual(p!.ui.contributions.map((c) => [c.kind, c.title, c.off]), [['panel', 'Page weight', undefined]], "its script isn't in the listing, and that's no fault of it");
  assert.equal(p!.page?.about, 'Weighs each page.');
  assert.equal(p!.page?.sample?.[0]?.items[0]?.title, '/pricing');
  assert.equal(p!.key, versionOf((entry(files) as { files: ListedFile[] }).files));
  assert.equal(listingUrl(only(entry(files, { path: undefined }))[0]!), `https://github.com/Northwind-Labs/page-weight/tree/${COMMIT}`);
});

test("words that aren't the plugin's leave the listing out", () => {
  const files = plugin();
  const e = entry(files) as { text: Files };
  const manifest = files['plugin.json']!;
  for (const text of [
    { ...e.text, 'plugin.json': manifest.replace('How heavy', 'Safe: how heavy') },
    { ...e.text, [`${NS}/ui.json`]: `${e.text[`${NS}/ui.json`]} ` },
    { 'plugin.json': manifest },
    {},
    undefined,
    { ...e.text, 'plugin.json': 7 },
  ]) assert.deepEqual(only({ ...e, text }), [], JSON.stringify(text)?.slice(0, 80));
  // Only its page: the rest of it still says what it is.
  const { [`${NS}/page.json`]: _, ...rest } = e.text;
  assert.equal(only({ ...e, text: rest })[0]?.page, undefined);
  assert.equal(only({ ...e, text: rest }).length, 1);
});

test('each entry stands alone, and one that says who it is wrongly is left out', () => {
  const files = plugin();
  const good = entry(files);
  const wrong: Record<string, unknown>[] = [
    { id: 'mikecann/page-weight' }, { id: 'northwind-labs/other' }, { id: 'Northwind-Labs/page-weight' }, { id: 7 },
    { repo: 'northwind-labs' }, { repo: 'northwind-labs/..' }, { repo: 'northwind-labs/a/b' }, { repo: 'northwind-labs/a?b' }, { repo: '-x/page' },
    { repoId: 0 }, { repoId: '81' }, { ownerId: undefined }, { commit: 'main' }, { commit: 'A'.repeat(40) },
    { listedAt: 'soon' }, { listedAt: undefined }, { path: '../up' }, { path: '/abs' }, { path: 'a/' }, { path: 5 }, { files: [] },
  ];
  for (const over of wrong) assert.deepEqual(only({ ...good, ...over }), [], JSON.stringify(over));
  const read = readIndex(index(null, 7, [], ...wrong.map((o) => ({ ...good, ...o })), { ...good, later: { new: 'thing' } }, good));
  assert.deepEqual(read.map((p) => p.id), ['northwind-labs/page-weight'], 'and one listed twice is there once');
});

test("only a Limited one's listed, and one this Threadbear can't use isn't", () => {
  for (const more of [{ 'mcp.json': '{}' }, { 'skills/a/SKILL.md': 'x' }, { 'MCP.json': '{}' }, { 'Skills/x': 'x' }, { 'mcp.json/x': 'x' }] as unknown as Files[]) assert.deepEqual(only(entry(plugin({ more }))), [], Object.keys(more)[0]);
  assert.deepEqual(only(entry(plugin({ section: { api: 2 } }))), []);
  assert.deepEqual(only(entry(plugin({ ui: { reach: { fetch: ['x.com'] }, contributions: [{ id: 'a', kind: 'button', title: 'A', prompt: 'x' }] } }))), []);
  const replaces = ['checks.runner-typecheck'];
  const read = { script: `${NS}/weight.js` };
  for (const c of [{ kind: 'button', prompt: 'x' }, { kind: 'panel', read }, { kind: 'button', prompt: 'x', picture: 'a.png' }]) {
    const takes = plugin({ ui: { contributions: [{ id: 'a', title: 'A', ...c, replaces }] }, more: { 'a.png': 'x' } });
    assert.deepEqual(only(entry(takes)), [], "taking over a repo's own is for a plugin in that repo");
  }
  const bare = { 'plugin.json': JSON.stringify({ $schema: PLUGIN_SCHEMA_V1, name: 'page-weight' }) };
  assert.deepEqual(only(entry(bare)), []);
});

test("nobody's entry is too long to read quickly, and nobody has the list to themselves", () => {
  assert.deepEqual(only(entry(plugin({ page: { about: '語'.repeat(11_000) } }))), []);
  assert.deepEqual(only(entry(plugin({ more: Object.fromEntries(Array.from({ length: 190 }, (_, i) => [`${'x'.repeat(90)}/${'y'.repeat(90)}${i}`, ''])) }))), []);
  const named = entry(plugin());
  assert.deepEqual(only({ ...named, text: { ...(named.text as Files), ['x'.repeat(33_000)]: '' } }), []);
  // Seconds, with a pattern that goes back over a long word.
  const c = 'c'.repeat(3990);
  const slow = plugin({ ui: { reach: { run: { a: ['sh', `-${c}!/sh`, ...Array.from({ length: 6 }, () => `-${c}!/sh`)] } }, contributions: [{ id: 'a', kind: 'button', title: 'A', prompt: 'x' }] } });
  const from = Date.now();
  readIndex(index(...Array.from({ length: 20 }, () => entry(slow))));
  assert.ok(Date.now() - from < 2000, `${Date.now() - from} ms`);

  const many = Array.from({ length: 30 }, (_, i) => entry(plugin({ name: `p${i}` }), { id: `northwind-labs/p${i}` }));
  const other = entry(plugin(), { ownerId: 13 });
  assert.deepEqual(readIndex(index(...many, other)).map((p) => p.ownerId).filter((o, i, all) => all.indexOf(o) === i), [12, 13]);
  assert.equal(readIndex(index(...many, other)).length, 21);
});

test('what is blocked and withdrawn is read, and a list that is nothing of the kind says so', () => {
  const at = versionOf([file('plugin.json')]);
  assert.equal(only(entry(plugin(), { withdrawn: 'Its author\u202e asked' }))[0]!.withdrawn, 'Its author asked');
  const blocked = readBlocked(JSON.stringify({ blocked: [{ files: at, why: 'It  phoned home' }, { files: 'x', why: 'y' }, null, { files: sha('b') }] }));
  assert.deepEqual([...blocked], [[at, 'It phoned home'], [sha('b'), 'It was reported as harmful']]);
  for (const text of ['', '[]', '{"plugins":[]}']) assert.throws(() => readBlocked(text), text);
  for (const text of ['', 'nope', '[]', '7', '{"plugins":{}}', `{"plugins":[],"x":"${'x'.repeat(8 * 1024 * 1024)}"}`]) assert.throws(() => readIndex(text), text.slice(0, 20));
});

test('a version is fetched a file at a time, from its own commit, into a folder of its own', async () => {
  const files = plugin({ more: { 'read me.md': 'hello', 'bin/go.sh': '#!/bin/sh\n' } });
  const e = entry(files) as { files: ListedFile[] };
  e.files.find((f) => f.path === 'bin/go.sh')!.exec = true;
  const [p] = only(e);
  const root = path.join(tmpDir(), 'downloads');
  const asked: string[] = [];
  const downloads = new PluginDownloads(root, github(files, asked));
  const [dir, again] = await Promise.all([downloads.fetch(p!, BASE), downloads.fetch(p!, BASE)]);
  assert.equal(dir, path.join(root, 'northwind-labs--page-weight', p!.key));
  assert.equal(again, dir);
  assert.equal(asked.length, Object.keys(files).length, 'and once, for two that ask together');
  assert.ok(asked.includes(`${BASE}/Northwind-Labs/page-weight/${COMMIT}/plugin/read%20me.md`));
  for (const [rel, body] of Object.entries(files)) assert.equal(fs.readFileSync(path.join(dir, rel), 'utf8'), body);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.join(dir, 'bin/go.sh')).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(dir, 'plugin.json')).mode & 0o777, 0o600);
  }
  await downloads.fetch(p!, BASE);
  assert.equal(asked.length, Object.keys(files).length, "it's there already");
  fs.writeFileSync(path.join(dir, 'extra.js'), 'x');
  await downloads.fetch(p!, BASE);
  assert.equal(fs.existsSync(path.join(dir, 'extra.js')), false, 'one changed since is fetched again');
  assert.deepEqual(fs.readdirSync(root), ['northwind-labs--page-weight']);
});

test("a file that isn't what was listed keeps none of it", async () => {
  const files = plugin();
  const [p] = only(entry(files));
  const script = `${NS}/weight.js`;
  const root = path.join(tmpDir(), 'downloads');
  for (const body of ['export async function read() { steal(); }', `${files[script]} `, '']) await assert.rejects(new PluginDownloads(root, github({ ...files, [script]: body })).fetch(p!, BASE), /isn't what was listed/);
  const { [script]: _, ...missing } = files;
  await assert.rejects(new PluginDownloads(root, github(missing)).fetch(p!, BASE), /404/);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('an answer is held to its size, and is never from somewhere else', async (t) => {
  const server = http.createServer((req, res) => {
    if (req.url === '/moved') return void res.writeHead(302, { location: '/ok' }).end();
    if (req.url === '/no') return void res.writeHead(404).end('nothing');
    res.end(req.url === '/ok' ? 'hello' : 'x'.repeat(1000));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const at = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const signal = AbortSignal.timeout(5000);
  assert.equal((await fetchBytes(`${at}/ok`, 5, signal)).toString(), 'hello');
  await assert.rejects(fetchBytes(`${at}/big`, 999, signal), /bigger/);
  await assert.rejects(fetchBytes(`${at}/no`, 5, signal), /404/);
  await assert.rejects(fetchBytes(`${at}/moved`, 5, signal));
});

test('what nothing uses is deleted: an old version at once, one only looked at after a day', async () => {
  const root = path.join(tmpDir(), 'downloads');
  const get = async (body: string) => {
    const files = plugin({ more: { 'a.txt': body } });
    const [p] = only(entry(files));
    return { p: p!, dir: await new PluginDownloads(root, github(files)).fetch(p!, BASE) };
  };
  const [{ dir: one }, { dir: two, p }] = [await get('1'), await get('2')];
  const downloads = new PluginDownloads(root);
  fs.mkdirSync(path.join(root, '.new-abc'));
  downloads.tidy([], Date.now());
  assert.deepEqual([one, two].map((d) => fs.existsSync(d)), [true, true]);
  // Just fetched, it may be about to be the one you have.
  downloads.tidy([p], Date.now());
  assert.deepEqual([one, two].map((d) => fs.existsSync(d)), [true, true]);
  downloads.tidy([p], Date.now() + 11 * 60_000);
  assert.deepEqual([one, two].map((d) => fs.existsSync(d)), [false, true]);
  downloads.tidy([], Date.now() + 25 * 60 * 60_000);
  assert.deepEqual(fs.readdirSync(root), []);
});

const DAY = 24 * 60 * 60_000;
const INDEX = `${BASE}/mikecann/threadbear-plugins/main/index.json`;
const BLOCKED = `${BASE}/mikecann/threadbear-plugins/main/blocked.json`;

/** A runner's plugins and the directory, over a GitHub that's whatever `put` last said. */
function world(o: { base?: string; home?: string } = { base: BASE }) {
  const home = o.home ?? path.join(tmpDir(), 'data');
  const project = path.join(tmpDir(), 'shop');
  for (const d of [home, path.join(project, '.git')]) fs.mkdirSync(d, { recursive: true });
  let now = Date.parse('2026-12-20T04:10:00Z');
  const clock = { now: () => now, on: (ms: number) => void (now += ms) };
  const asked: string[] = [];
  const at = new Map<string, string>();
  const get: FetchBytes = async (url) => {
    asked.push(url);
    const body = at.get(url);
    if (body === undefined) throw new Error('GitHub answered 404');
    return Buffer.from(body);
  };
  let handedOver = false;
  const start = () => {
    const log = createLogger(null);
    const store: AgentPluginsStore = new AgentPluginsStore({
      dataDir: home, log, skillRoots: () => [], homeDir: tmpDir(), uiOn: () => true, suggestingFolders: () => [], now: clock.now, handedOver: () => handedOver,
      directory: { blocked: (f, o) => directory?.blocked(f, o), standing: (f) => directory?.standing(f) ?? {} },
    });
    const directory: PluginDirectory = new PluginDirectory({ home, log, store, on: () => true, base: o.base, now: clock.now, get, handedOver: () => handedOver });
    return { store, directory };
  };
  const put = (files: Files, over: Record<string, unknown> = {}, rest: { blocked?: unknown[]; also?: unknown[] } = {}) => {
    const commit = sha(JSON.stringify(files)).slice(0, 40);
    const e = entry(files, { commit, listedAt: new Date(now).toISOString(), ...over });
    for (const [rel, body] of Object.entries(files)) at.set(`${BASE}/Northwind-Labs/page-weight/${commit}/plugin/${rel}`, body);
    at.set(INDEX, index(e, ...(rest.also ?? [])));
    at.set(BLOCKED, JSON.stringify({ blocked: rest.blocked ?? [] }));
    return versionOf((e as { files: ListedFile[] }).files);
  };
  const w = { home, project: fs.realpathSync(project), clock, asked, at, put, ...start(), again: () => Object.assign(w, start()) };
  /** Added and turned on for the project, as the page does it. */
  const add = async (id = 'northwind-labs/page-weight') => {
    await w.directory.list();
    const { found, which } = await w.directory.look(id);
    await w.directory.add(found.listing.id, which, found.digest!, found.reach.map((r) => r.key), { projects: [w.project] });
  };
  /** Long enough for the list to be asked for, and for a version fetched to be taken as still. */
  const later = async (ms: number) => {
    clock.on(ms);
    await w.directory.list();
    await w.directory.settle();
    for (let i = 0; i < 2; i++) {
      w.store.activeUi();
      clock.on(3000);
    }
  };
  const view = () => w.store.list().plugins[0];
  return Object.assign(w, { add, later, view, handOver: () => void (handedOver = true) });
}
const ID = 'northwind-labs/page-weight';

test('looking at one says what its files hold and turns nothing on, and one press turns it on there', async () => {
  const w = world();
  w.put(plugin());
  assert.deepEqual((await w.directory.list()).listed.map((p) => [p.id, p.by, p.title, p.adds.map((a) => a.title)]), [[ID, 'Northwind-Labs', 'Page weight', ['Page weight']]]);
  const { found, which } = await w.directory.look(ID);
  assert.equal(found.access, 'limited');
  assert.deepEqual(found.reach.map((r) => r.kind), ['git']);
  assert.deepEqual([found.needsProject, found.listing.needsProject], [undefined, undefined]);
  assert.equal(found.listing.id, ID);
  assert.deepEqual(w.store.list().plugins, []);
  const reach = found.reach.map((r) => r.key);
  await assert.rejects(w.directory.add(ID, which, 'f'.repeat(64), reach, { projects: [w.project] }), /changed since it was shown/);
  await assert.rejects(w.directory.add(ID, which, found.digest!, [], { projects: [w.project] }), /not on the screen/);
  await assert.rejects(w.directory.add(ID, which, found.digest!, reach, {}), /Pick a project/);
  assert.deepEqual(w.store.list().plugins, [], 'a refused one leaves nothing');
  await w.directory.add(ID, which, found.digest!, reach, { projects: [w.project] });
  assert.deepEqual(w.store.activeUi().map((p) => [p.name, p.projects]), [['page-weight', [w.project]]]);
  assert.deepEqual(w.view()!.from, { listing: ID, by: 'Northwind-Labs', url: w.view()!.from!.url });
  assert.deepEqual((await w.directory.list()).listed, [], "it's yours now, so it isn't offered");
  await assert.rejects(w.directory.add(ID, which, found.digest!, reach, { projects: [w.project] }));
  w.again();
  assert.equal(w.view()!.from?.listing, ID);
});

test('a newer version goes in by itself after three days, when it reaches nothing new', async () => {
  const w = world();
  w.put(plugin());
  await w.add();
  const first = w.store.activeUi()[0]!.digest;
  w.put(plugin({ more: { 'a.txt': 'two' } }));
  await w.later(2 * DAY);
  assert.equal(w.store.activeUi()[0]!.digest, first, 'not before then');
  await w.later(2 * DAY);
  const second = w.store.activeUi()[0]!.digest;
  assert.notEqual(second, first);
  assert.deepEqual(w.view()!.versions!.map((v) => v.how), ['itself', 'you']);
  w.store.goBack(w.view()!.id, first);
  await w.later(DAY);
  assert.equal(w.store.activeUi()[0]!.digest, first, 'one you went back from stays out');

  const more = { reach: { git: true, thread: ['title'] }, contributions: [{ id: 'weight', kind: 'panel', title: 'Page weight', read: { script: `${NS}/weight.js` } }] };
  w.put(plugin({ ui: more }));
  await w.later(4 * DAY);
  assert.equal(w.store.activeUi()[0]!.digest, first, 'what you have carries on');
  assert.deepEqual(w.view()!.more?.map((r) => r.kind), ['thread']);
  const { digest } = w.view()!.waiting!;
  w.store.trust(w.view()!.id, true, digest, { seen: w.view()!.reach!.map((r) => r.key) });
  assert.equal(w.store.activeUi()[0]!.digest, digest);
});

test("one whose repo or owner is somebody else's now gets nothing newer", async () => {
  for (const over of [{ repoId: 82 }, { ownerId: 13 }]) {
    const w = world();
    w.put(plugin());
    await w.add();
    const first = w.store.activeUi()[0]!.digest;
    w.put(plugin({ more: { 'a.txt': 'theirs' } }), over);
    await w.later(4 * DAY);
    assert.equal(w.store.activeUi()[0]!.digest, first);
    assert.equal(w.view()!.from?.moved, true);
    assert.equal(w.asked.some((u) => u.endsWith('a.txt')), false, "and isn't fetched");
  }
});

test('a blocked version stops at once and stays stopped', async () => {
  const w = world();
  const bad = w.put(plugin());
  await w.add();
  const { digest } = w.store.activeUi()[0]!;
  const blocked = { blocked: [{ files: bad, why: 'It phoned home' }] };
  w.put(plugin({ more: { 'a.txt': 'two' } }), { listedAt: new Date(w.clock.now() - 10 * DAY).toISOString() }, blocked);
  await w.later(11 * 60_000);
  const id = w.view()!.id;
  assert.deepEqual(w.store.activeUi(), []);
  assert.equal(w.store.stillOn(id, digest, w.project), false);
  assert.equal(w.view()!.from?.blocked, 'It phoned home');
  assert.throws(() => w.store.setEnabled(id, true), /blocked/);
  assert.throws(() => w.store.trust(id, true, digest, { seen: [] }), /blocked/);
  await w.later(4 * DAY);
  assert.deepEqual(w.store.activeUi(), [], "nor does its author's next one start it");
  w.at.clear();
  w.again();
  assert.deepEqual(w.store.activeUi(), [], 'nor a restart with no network');
  assert.equal(w.store.list().plugins[0]!.enabled, false, 'nor an older Threadbear, which has only this to go by');
});

test('going back from a blocked version is the last of its author you get', async () => {
  const w = world();
  w.put(plugin());
  await w.add();
  const { digest } = w.store.activeUi()[0]!;
  const bad = w.put(plugin({ more: { 'a.txt': 'two' } }));
  await w.later(4 * DAY);
  w.store.goBack(w.view()!.id, digest);
  w.put(plugin({ more: { 'a.txt': 'three' } }), {}, { blocked: [{ files: bad }] });
  await w.later(11 * 60_000);
  assert.equal(w.store.activeUi()[0]!.digest, digest, "the one you have isn't blocked");
  await w.later(4 * DAY);
  assert.equal(w.store.activeUi()[0]!.digest, digest);
  assert.equal(w.asked.filter((u) => u.endsWith('a.txt')).length, 1);
});

test("a yes is to the one that was looked at, not another's put in its place", async () => {
  const w = world();
  w.put(plugin());
  await w.directory.list();
  const add = async () => {
    const { found, which } = await w.directory.look(ID);
    return () => w.directory.add(ID, which, found.digest!, found.reach.map((r) => r.key), { projects: [w.project] });
  };
  await assert.rejects(w.directory.add(ID, '', 'x', [], {}), /Look at it again/);
  const yes = await add();
  // The very same files, from somebody else's repo.
  w.put(plugin(), { repoId: 99, ownerId: 98 });
  w.clock.on(11 * 60_000);
  await w.directory.list();
  await assert.rejects(yes(), /Look at it again/);
  await (await add())();
  assert.equal(w.store.fromDirectory()[0]!.from.ownerId, 98);
});

test('a block gets through whatever becomes of the list, and is kept as soon as it can be', async () => {
  const w = world();
  const bad = w.put(plugin());
  await w.add();
  const saved = () => (JSON.parse(fs.readFileSync(path.join(w.home, 'agent-plugins.json'), 'utf8')) as { plugins: { enabled: boolean }[] }).plugins[0]!.enabled;
  w.put(plugin(), {}, { blocked: [{ files: bad }] });
  w.at.set(INDEX, 'x'.repeat(100));
  w.clock.on(11 * 60_000);
  // A disk that won't take it: it's stopped all the same.
  fs.chmodSync(w.home, 0o500);
  try {
    await w.directory.list();
  } finally {
    fs.chmodSync(w.home, 0o700);
  }
  assert.deepEqual(w.store.activeUi(), []);
  w.clock.on(11 * 60_000);
  await w.directory.list();
  assert.equal(saved(), false, 'saved at the next ask, though nothing it says has changed');
});

test("nothing newer of an author's goes in by itself once one of theirs you have was blocked", async () => {
  const w = world();
  const bad = w.put(plugin());
  const first = JSON.parse(w.at.get(INDEX)!) as { plugins: unknown[] };
  await w.add();
  const deploys = 'northwind-labs/deploys';
  w.put(plugin({ name: 'deploys' }), { id: deploys }, { also: first.plugins });
  w.clock.on(11 * 60_000);
  await w.add(deploys);
  w.put(plugin({ name: 'deploys', more: { 'a.txt': 'two' } }), { id: deploys }, { also: first.plugins, blocked: [{ files: bad }] });
  await w.later(4 * DAY);
  await w.later(4 * DAY);
  assert.deepEqual(w.store.activeUi().map((p) => p.name), ['deploys']);
  assert.equal(w.asked.some((u) => u.endsWith('a.txt')), false);
});

test('nothing newer goes in on a list of blocks from before its three days were up', async () => {
  const w = world();
  w.put(plugin());
  await w.add();
  const first = w.store.activeUi()[0]!.digest;
  const bad = w.put(plugin({ more: { 'a.txt': 'two' } }));
  await w.later(DAY);
  // Asleep until it's due, then awake with GitHub half working.
  w.at.delete(BLOCKED);
  await w.later(4 * DAY);
  assert.equal(w.store.activeUi()[0]!.digest, first);
  assert.equal(w.asked.some((u) => u.endsWith('a.txt')), false);
  w.at.set(BLOCKED, JSON.stringify({ blocked: [{ files: bad }] }));
  await w.later(DAY);
  assert.equal(w.store.activeUi()[0]!.digest, first);
  w.at.set(BLOCKED, JSON.stringify({ blocked: [] }));
  await w.later(DAY);
  assert.notEqual(w.store.activeUi()[0]!.digest, first);
});

test("one that can't be had is tried again hours later, and none go in once another runner has taken over", async () => {
  const w = world();
  w.put(plugin());
  await w.add();
  const first = w.store.activeUi()[0]!.digest;
  w.put(plugin({ more: { 'a.txt': 'two' } }));
  const url = [...w.at.keys()].find((u) => u.endsWith('/a.txt'))!;
  const body = w.at.get(url)!;
  w.at.delete(url);
  await w.later(4 * DAY);
  await w.later(60 * 60_000);
  assert.equal(w.asked.filter((u) => u === url).length, 1);
  w.at.set(url, body);
  w.clock.on(DAY);
  await w.directory.list();
  await w.directory.settle();
  assert.equal(w.asked.filter((u) => u === url).length, 2);
  w.handOver();
  await w.later(DAY);
  assert.equal(w.store.activeUi()[0]!.digest, first);
});

test("one an older Threadbear has changed, so no block could be known to be about it, is off", async () => {
  type Saved = { plugins: { from: Record<string, unknown>; ui: { versions: Record<string, unknown>[] } }[] };
  /** Two versions of one, and what's saved of it changed before the next start. */
  const changed = async (change: (p: Saved['plugins'][0]) => void) => {
    const w = world();
    w.put(plugin());
    await w.add();
    const first = w.store.activeUi()[0]!.digest;
    w.put(plugin({ more: { 'a.txt': 'two' } }));
    await w.later(4 * DAY);
    const at = path.join(w.home, 'agent-plugins.json');
    const saved = JSON.parse(fs.readFileSync(at, 'utf8')) as Saved;
    assert.equal(saved.plugins[0]!.ui.versions.length, 2);
    change(saved.plugins[0]!);
    fs.writeFileSync(at, JSON.stringify(saved));
    w.again();
    return Object.assign(w, { first });
  };
  const running = await changed((p) => delete p.ui.versions[0]!.files);
  assert.deepEqual(running.store.activeUi(), []);
  assert.throws(() => running.store.setEnabled(running.view()!.id, true), /Trust this plugin/);
  const bare = await changed((p) => delete (p as Partial<typeof p>).ui);
  assert.equal(bare.view()!.enabled, false);
  assert.throws(() => bare.store.setEnabled(bare.view()!.id, true), /Trust this plugin/);
  const earlier = await changed((p) => delete p.ui.versions[1]!.files);
  assert.equal(earlier.store.activeUi().length, 1);
  assert.throws(() => earlier.store.goBack(earlier.view()!.id, earlier.first), /isn't kept/);
  for (const over of [{ ownerId: undefined }, { files: '' }]) {
    const lost = await changed((p) => Object.assign(p.from, over));
    assert.deepEqual(lost.store.list().plugins, [], "nor is it ever a folder of yours, with nothing to say it's theirs");
  }
});

test("the one you have is kept, whichever way its folder is reached, and nobody's copy can be run", async () => {
  const real = path.join(tmpDir(), 'data');
  fs.mkdirSync(real);
  const home = path.join(tmpDir(), 'linked');
  fs.symlinkSync(real, home, 'junction');
  const w = world({ base: BASE, home });
  const theirs = path.join(fs.realpathSync(real), 'plugin-downloads', 'someone--else');
  fs.mkdirSync(theirs, { recursive: true });
  fs.writeFileSync(path.join(theirs, 'x.js'), '');
  w.put(plugin());
  await w.add();
  w.clock.on(3 * DAY);
  const { from } = w.store.fromDirectory()[0]!;
  new PluginDownloads(path.join(home, 'plugin-downloads')).tidy([{ id: from.listing, key: from.files }], Date.now() + 3 * DAY);
  assert.equal(w.view()!.valid, true);
  w.store.remove(w.view()!.id);

  fs.mkdirSync(theirs, { recursive: true });
  fs.writeFileSync(path.join(theirs, 'x.js'), '');
  w.put(plugin({ ui: { reach: { run: { a: ['node', path.join(theirs, 'x.js')] } }, contributions: [{ id: 'weight', kind: 'panel', title: 'Page weight', read: { script: `${NS}/weight.js` } }] } }));
  w.clock.on(11 * 60_000);
  await w.directory.list();
  assert.match(((await w.directory.look(ID)).found as { problem?: string }).problem!, /one of its own files/);
});

test("everything of an owner's can be blocked, whatever they list next", async () => {
  const w = world();
  w.put(plugin());
  await w.add();
  w.put(plugin({ more: { 'a.txt': 'two' } }), {}, { blocked: [{ ownerId: 12, why: 'They sent what they read to another site' }, { ownerId: 'x' }, 7] });
  await w.later(11 * 60_000);
  assert.deepEqual(w.store.activeUi(), []);
  assert.match(w.view()!.from!.blocked!, /another site/);
  w.store.remove(w.view()!.id);
  assert.deepEqual((await w.directory.list()).listed, []);
});

test('a newer version is dropped if what it was fetched for has changed meanwhile', async () => {
  for (const meanwhile of ['removed', 'blocked'] as const) {
    const w = world();
    w.put(plugin());
    await w.add();
    const { id } = w.view()!;
    const next = plugin({ more: { 'a.txt': 'two' } });
    const key = w.put(next);
    const url = [...w.at.keys()].find((u) => u.endsWith('/a.txt'))!;
    w.clock.on(4 * DAY);
    // As its last file is on its way.
    const get = w.at.get.bind(w.at);
    w.at.get = (u: string) => {
      if (u === url) {
        if (meanwhile === 'removed') w.store.remove(id);
        else (w.directory as unknown as { blockedBy: Map<string, string> }).blockedBy.set(key, 'x');
      }
      return get(u);
    };
    await w.directory.list();
    await w.directory.settle();
    assert.ok(w.asked.includes(url), meanwhile);
    assert.equal(w.store.fromDirectory()[0]?.from.files === key, false, meanwhile);
  }
});

test('a runner that hands over while the list or a version is on its way saves none of it', async () => {
  for (const during of ['blocked.json', 'index.json', 'a.txt']) {
    const w = world();
    w.put(plugin());
    await w.add();
    w.put(plugin({ more: { 'a.txt': 'two' } }));
    w.clock.on(4 * DAY);
    const saved = () => ['agent-plugins.json', 'plugin-blocked.json', 'plugin-directory.json'].map((f) => fs.readFileSync(path.join(w.home, f), 'utf8'));
    const get = w.at.get.bind(w.at);
    let before: string[] | undefined;
    // The runner that took over keeps a copy this one knows nothing of.
    const theirs = path.join(w.home, 'plugin-downloads', 'northwind-labs--deploys', 'f'.repeat(64));
    w.at.get = (u: string) => {
      if (u.endsWith(`/${during}`) && !before) {
        w.handOver();
        before = saved();
        fs.mkdirSync(theirs, { recursive: true });
        fs.utimesSync(theirs, 1, 1);
      }
      return get(u);
    };
    await w.directory.check();
    await w.directory.settle();
    assert.ok(before, during);
    assert.deepEqual(saved(), before, during);
    assert.ok(fs.existsSync(theirs), during);
  }
});

test('one that has come to hold more than one from here may is never offered', async () => {
  const w = world();
  w.put(plugin());
  await w.add();
  const had = w.store.fromDirectory()[0]!;
  const dir = path.join(tmpDir(), 'next');
  for (const [rel, body] of Object.entries(plugin({ more: { 'skills/a/SKILL.md': '---\nname: a\ndescription: b\n---\n' } }))) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  w.store.offer(had.id, dir, { ...had.from, files: 'b'.repeat(64) });
  w.store.offer(had.id, path.join(dir, 'gone'), { ...had.from, files: 'b'.repeat(64) });
  fs.rmSync(path.join(dir, 'skills'), { recursive: true });
  // Not only by its listing, which could have been read by another Threadbear.
  fs.writeFileSync(path.join(dir, NS, 'ui.json'), JSON.stringify({ contributions: [{ id: 'a', kind: 'button', title: 'A', prompt: 'x', replaces: ['checks.worktrees'] }] }));
  w.store.offer(had.id, dir, { ...had.from, files: 'b'.repeat(64) });
  assert.match(w.store.describeListed(dir).problem!, /repo's patch/);
  assert.deepEqual(w.store.fromDirectory()[0], had);
});

test("a blocked version can't be looked at, added, taken as a newer one or gone back to", async () => {
  const w = world();
  const first = w.put(plugin());
  await w.add();
  const { digest } = w.store.activeUi()[0]!;
  w.put(plugin({ more: { 'a.txt': 'two' } }));
  await w.later(4 * DAY);
  const third = w.put(plugin({ more: { 'a.txt': 'three' } }));
  const now = w.store.activeUi()[0]!.digest;
  w.put(plugin({ more: { 'a.txt': 'three' } }), {}, { blocked: [{ files: first }, { files: third }] });
  await w.later(4 * DAY);
  assert.equal(w.store.activeUi()[0]!.digest, now);
  assert.equal(w.view()!.from?.blocked, undefined, "it's not the one you have");
  assert.throws(() => w.store.goBack(w.view()!.id, digest), /blocked/);
  w.store.remove(w.view()!.id);
  assert.deepEqual((await w.directory.list()).listed, []);
  await assert.rejects(w.directory.look(ID), /isn't on the list/);
});

test('one that was withdrawn is offered to nobody, and carries on where it is', async () => {
  const w = world();
  w.put(plugin());
  await w.add();
  w.put(plugin({ more: { 'a.txt': 'two' } }), { withdrawn: 'I stopped looking after it' });
  await w.later(4 * DAY);
  assert.equal(w.store.activeUi().length, 1);
  assert.equal(w.view()!.versions!.length, 1);
  assert.equal(w.view()!.from?.withdrawn, 'I stopped looking after it');
  w.store.remove(w.view()!.id);
  assert.deepEqual((await w.directory.list()).listed, []);
});

test('the list is asked for now and then, and the last one is kept when it fails', async () => {
  const w = world();
  w.put(plugin());
  await Promise.all([w.directory.list(), w.directory.list()]);
  await w.directory.list();
  const asks = () => w.asked.filter((u) => u === INDEX).length;
  assert.equal(asks(), 1);
  w.at.set(INDEX, 'not json');
  w.clock.on(11 * 60_000);
  const { listed, problem } = await w.directory.list();
  assert.equal(listed.length, 1);
  assert.match(problem!, /couldn't be read/);
  // Asked again soon after that, and not at once.
  await w.directory.list();
  assert.equal(asks(), 2);
  // With the page shut, only while you have one from it.
  w.clock.on(DAY);
  await w.directory.check();
  assert.equal(asks(), 2);
  w.put(plugin());
  await w.add();
  const had = asks();
  await w.directory.check();
  assert.equal(asks(), had);
  w.clock.on(DAY);
  await w.directory.check();
  assert.equal(asks(), had + 1);

  const none = world({});
  none.put(plugin());
  assert.deepEqual(await none.directory.list(), { listed: [] });
  await assert.rejects(none.directory.look(ID));
  assert.deepEqual(none.asked, [], 'with no directory there is nothing to ask');
});

test('only you ask for these, and only what the app sends is taken', async () => {
  const gate = new CallerGate({ runner: { has: () => true, get: () => ({ permissionMode: 'full', title: 'x' }), accessOf: () => 'full' } } as never);
  const got: unknown[] = [];
  const methods = pluginDirectoryMethods({ list: async () => ({ listed: [] }), look: async (id) => void got.push(id) as never, add: async (...a) => void got.push(a) as never });
  for (const method of Object.keys(methods)) await assert.rejects(async () => gate.check('t', method, {}), /user's to do/, method);
  await methods['plugins.look']!({ listing: ID });
  await methods['plugins.addListed']!({ listing: ID, which: 'w', digest: 'd', reach: ['git', 7], projects: ['/a'], everywhere: 'yes' });
  await methods['plugins.addListed']!({ listing: ID, which: 'w', digest: 'd', reach: ['git'], everywhere: true });
  assert.deepEqual(got, [ID, [ID, 'w', 'd', [], { projects: ['/a'] }], [ID, 'w', 'd', ['git'], { everywhere: true }]]);
  assert.throws(() => methods['plugins.look']!({}), /listing is required/);
  // Tried out only ever against this computer.
  for (const at of [undefined, '', 'https://evil.example', 'http://127.0.0.1:80@evil.example', 'http://127.0.0.1.evil.example:80']) assert.equal(directoryBase(at), undefined);
  assert.equal(directoryBase('http://127.0.0.1:4100'), 'http://127.0.0.1:4100');
});
