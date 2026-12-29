// The servers plugins' panels show (docs/protocol/plugins.md, "A panel with a
// server"): that each checkout gets its own, that nothing else is ever ended
// for one, and that none is left behind.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createLogger } from '../../src/log.ts';
import { groupAlive, killGroup } from '../../src/proc.ts';
import { PluginServers, type ServerOf } from '../../src/plugin-servers.ts';
import { tmpDir } from '../helpers/tmp.ts';

const skip = process.platform === 'win32';
const node = process.execPath;
// Serves its folder's name, and says who it is.
const SERVE = `const http = require('node:http');
require('node:fs').writeFileSync('pid', String(process.pid));
console.log('starting');
setTimeout(() => http.createServer((_, res) => res.end(process.cwd())).listen(Number(process.argv[2]), '127.0.0.1'), 100);`;
// One that won't end when asked, with a program of its own that won't either.
// It's up only once that one is ignoring SIGTERM too: on a slow Mac it was
// still starting when it was asked, and went (bruce's update, 28 Dec 2026).
const STUBBORN = `process.on('SIGTERM', () => {});
const kid = require('node:child_process').spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); console.log("ready")'], { stdio: ['ignore', 'pipe', 'ignore'] });
require('node:fs').writeFileSync('kid', String(kid.pid));
kid.stdout.once('data', () => {
${SERVE}
});`;
const WORDS = [node, 'serve.js', '{port}'];

const started = new Set<number>();
after(() => { for (const pid of started) killGroup(pid, 'SIGKILL'); });

function setup(name: string, opts: { upWithinMs?: number; graceMs?: number } = {}) {
  const root = fs.realpathSync(tmpDir(name));
  const home = path.join(root, 'home');
  const changed: string[] = [];
  const make = () => new PluginServers({ home, log: createLogger(null), changed: (cwd) => changed.push(cwd), ...opts });
  const checkout = (dir: string, script = SERVE): ServerOf => {
    const cwd = path.join(root, dir);
    fs.mkdirSync(cwd, { recursive: true });
    fs.writeFileSync(path.join(cwd, 'serve.js'), script);
    return { plugin: 'storybook', panel: 'storybook', cwd };
  };
  const pid = (of: ServerOf) => {
    const n = Number(fs.readFileSync(path.join(of.cwd, 'pid'), 'utf8'));
    started.add(n);
    return n;
  };
  const kept = () => (fs.existsSync(path.join(home, 'plugin-servers')) ? fs.readdirSync(path.join(home, 'plugin-servers')).filter((f) => f.endsWith('.json')) : []);
  return { root, home, changed, make, servers: make(), checkout, pid, kept };
}
const page = (port: number) => new Promise<string>((resolve, reject) => http.get({ port, host: '127.0.0.1', agent: false }, (res) => { let s = ''; res.on('data', (d) => (s += d)); res.on('end', () => resolve(s)); }).on('error', reject));
const there = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(done: () => boolean): Promise<void> {
  for (const end = Date.now() + 10_000; !done(); await new Promise((r) => setTimeout(r, 10))) assert.ok(Date.now() < end, 'it never happened');
}

test('each checkout gets its own, on its own port, and back on the same one next time', { skip }, async () => {
  const t = setup('servers-own');
  const [a, b] = [t.checkout('a'), t.checkout('b')];
  assert.equal(t.servers.port(a, WORDS), undefined);
  // Pressed in two threads of one checkout at once: one server.
  const [first, again, other] = await Promise.all([t.servers.start(a, WORDS), t.servers.start(a, WORDS), t.servers.start(b, WORDS)]);
  assert.equal(first, again);
  assert.equal(first.ok && other.ok, true, first.text + other.text);
  const [pa, pb] = [t.servers.port(a, WORDS)!, t.servers.port(b, WORDS)!];
  assert.notEqual(pa, pb);
  assert.deepEqual([await page(pa), await page(pb)], [a.cwd, b.cwd], 'it says it is up only once it answers');
  assert.match(first.text, /^Running on port \d+\. What it prints goes to /);
  const [ida, idb] = [t.pid(a), t.pid(b)];
  await t.servers.stop(a);
  assert.equal(groupAlive(ida), false);
  assert.equal(groupAlive(idb), true, "another checkout's goes on");
  assert.equal(t.servers.port(a, WORDS), undefined);
  assert.ok(t.changed.includes(a.cwd));
  assert.equal((await t.servers.start(a, WORDS)).ok, true);
  assert.equal(t.servers.port(a, WORDS), pa);
  t.pid(a);
  await t.servers.sweep((of) => of.cwd === b.cwd);
  assert.deepEqual(t.servers.running(), [{ plugin: 'storybook', panel: 'storybook', cwd: b.cwd }]);
  await t.servers.sweep(() => false);
  assert.equal(groupAlive(idb), false);
  assert.deepEqual(t.kept(), []);
});

test('it outlives the runner, and the next one can stop it', { skip }, async () => {
  const t = setup('servers-restart');
  const a = t.checkout('a');
  await t.servers.start(a, WORDS);
  const [port, id] = [t.servers.port(a, WORDS), t.pid(a)];
  const next = t.make();
  assert.equal(next.port(a, WORDS), port);
  await next.stop(a);
  assert.equal(groupAlive(id), false);
  assert.deepEqual(t.make().running(), []);
});

test("a number that's another program's now is never ended for it", { skip }, async () => {
  const t = setup('servers-reused');
  const a = t.checkout('a');
  await t.servers.start(a, WORDS);
  const mine = t.pid(a);
  const file = path.join(t.home, 'plugin-servers', t.kept()[0]!);
  const was = JSON.parse(fs.readFileSync(file, 'utf8'));
  await t.servers.stop(a);
  assert.equal(groupAlive(mine), false);
  // A stranger, with what was written down for the one that's gone.
  const stranger = spawn(node, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
  started.add(stranger.pid!);
  const put = (over: object) => fs.writeFileSync(file, JSON.stringify({ ...was, pid: stranger.pid, ...over }));
  put(was.started ? { started: 'utc:1', lstart: 'Thu Jan  1 00:00:01 1970' } : { lstart: 'Thu Jan  1 00:00:01 1970' });
  const next = t.make();
  assert.deepEqual(next.running(), []);
  await next.sweep(() => false);
  assert.equal(groupAlive(stranger.pid!), true);
  // Nor by a file that isn't ours to read, or says it's for another checkout.
  for (const over of [{ pid: 1 }, { pid: -1 }, { pid: 'x' }, { cwd: '/elsewhere' }]) {
    put(over);
    assert.deepEqual(t.make().running(), [], JSON.stringify(over));
  }
  fs.writeFileSync(file, '{');
  assert.deepEqual(t.make().running(), []);
});

test("one from before a restart that has gone isn't taken for whatever has its number now", { skip }, async () => {
  const t = setup('servers-gone');
  const a = t.checkout('a');
  await t.servers.start(a, WORDS);
  t.pid(a);
  const next = t.make();
  const stranger = spawn(node, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
  started.add(stranger.pid!);
  // Its number, once it has been given out again, as it's too slow to wait for.
  const [kept] = (next as unknown as { servers: Map<string, { pid: number; started?: string; lstart: string }> }).servers.values();
  Object.assign(kept!, { pid: stranger.pid }, kept!.started ? { started: 'utc:1' } : { lstart: 'Thu Jan  1 00:00:01 1970' });
  t.changed.length = 0;
  await next.sweep(() => false);
  assert.equal(groupAlive(stranger.pid!), true);
  assert.ok(t.changed.includes(a.cwd));
  await t.servers.stop(a);
});

test("one that fails says why, and one that never answers is stopped", { skip }, async () => {
  const t = setup('servers-fail', { upWithinMs: 700 });
  const bad = await t.servers.start(t.checkout('bad', "console.error('\\u001b[31mno such story\\u001b[39m'); process.exit(3)"), WORDS);
  assert.deepEqual([bad.ok, bad.exitCode, bad.text], [false, 3, 'no such story']);
  const gone = await t.servers.start(t.checkout('gone'), ['no-such-program-here', '{port}']);
  assert.deepEqual([gone.ok, gone.text], [false, "no-such-program-here wasn't found"]);
  const quiet = t.checkout('quiet', "require('node:fs').writeFileSync('pid', String(process.pid)); setInterval(() => {}, 1000)");
  const never = await t.servers.start(quiet, WORDS);
  assert.equal(never.ok, false);
  assert.match(never.text, /Nothing answered on port \d+/);
  assert.equal(groupAlive(t.pid(quiet)), false);
  assert.deepEqual(t.kept(), []);
});

test('all of it goes, what it started and what will not go by itself too', { skip }, async () => {
  const t = setup('servers-group', { graceMs: 200 });
  const a = t.checkout('a', STUBBORN);
  await t.servers.start(a, WORDS);
  const id = t.pid(a);
  const kid = Number(fs.readFileSync(path.join(a.cwd, 'kid'), 'utf8'));
  await t.servers.stop(a);
  await until(() => !groupAlive(id));
  await until(() => !there(kid));
});

test("one whose first program goes as it's asked still counts until the rest have", { skip }, async () => {
  const t = setup('servers-wrapper', { graceMs: 1500 });
  // As npx: it goes at once, and what it started doesn't.
  const a = t.checkout('a', STUBBORN.replace("process.on('SIGTERM', () => {});\n", ''));
  await t.servers.start(a, WORDS);
  const [id, kid] = [t.pid(a), Number(fs.readFileSync(path.join(a.cwd, 'kid'), 'utf8'))];
  void t.servers.stop(a);
  await until(() => !there(id));
  assert.equal(there(kid), true);
  // Clearing the folder up waits for all of it, and so does a Start pressed meanwhile.
  await Promise.all([t.servers.stop(a), t.servers.sweep(() => false)]);
  await until(() => !there(kid));
  // A Start pressed after a Stop caught the last one on its way is a new one.
  const first = t.servers.start(a, WORDS);
  await t.servers.stop(a);
  const again = await t.servers.start(a, WORDS);
  assert.deepEqual([(await first).text, again.ok], ['Stopped before it was up.', true]);
  assert.equal(await page(t.servers.port(a, WORDS)!), a.cwd);
  t.pid(a);
  await t.servers.stop(a);
});

test('one that ends by itself takes its panel with it', { skip }, async () => {
  const t = setup('servers-ends', { graceMs: 200 });
  const a = t.checkout('a', STUBBORN);
  await t.servers.start(a, WORDS);
  t.changed.length = 0;
  process.kill(t.pid(a), 'SIGKILL');
  await until(() => t.changed.includes(a.cwd));
  await until(() => !there(Number(fs.readFileSync(path.join(a.cwd, 'kid'), 'utf8'))));
  assert.equal(t.servers.port(a, WORDS), undefined);
  // Its record goes once all of it is seen to have gone.
  await until(() => t.kept().length === 0);
});

test('two that would pick the same port at once each get their own', { skip }, async () => {
  const t = setup('servers-ports');
  const all = Array.from({ length: 6 }, (_, i) => t.checkout(`c${i}`));
  // As if every checkout's name came to the same port, which none listens on yet.
  const from = Number.parseInt;
  Number.parseInt = () => 7;
  try {
    assert.ok((await Promise.all(all.map((of) => t.servers.start(of, WORDS)))).every((o) => o.ok));
  } finally {
    Number.parseInt = from;
  }
  assert.equal(new Set(all.map((of) => t.servers.port(of, WORDS))).size, all.length);
  for (const of of all) assert.equal(await page(t.servers.port(of, WORDS)!), of.cwd);
  all.forEach((of) => t.pid(of));
  await t.servers.sweep(() => false);
});

test('what may run is asked just before it does, with its port in it', { skip }, async () => {
  const t = setup('servers-may');
  const a = t.checkout('a');
  const asked: string[][] = [];
  const no = await t.servers.start(a, WORDS, (said) => { asked.push(said); return false; });
  assert.deepEqual([no.ok, t.servers.running(), t.kept()], [false, [], []]);
  assert.match(asked[0]![2]!, /^\d+$/);
  assert.equal(fs.existsSync(path.join(a.cwd, 'pid')), false);
  // Turned off, or its folder cleaned up, while it's still looking for a port.
  const start = t.servers.start(a, WORDS);
  await Promise.all([t.servers.sweep(() => false), start]);
  assert.equal((await start).text, 'Stopped before it was up.');
  assert.deepEqual([t.servers.running(), t.kept()], [[], []]);
});

test('everyone who stops it waits for its end, and a Start then waits too', { skip }, async () => {
  const t = setup('servers-stop-twice', { graceMs: 300 });
  const a = t.checkout('a', STUBBORN);
  await t.servers.start(a, WORDS);
  const id = t.pid(a);
  const first = t.servers.stop(a);
  assert.equal(t.servers.port(a, WORDS), undefined, 'on its way out is not up');
  await t.servers.sweep(() => false);
  assert.equal(groupAlive(id), false);
  await first;
  fs.rmSync(path.join(a.cwd, 'pid'));
  await t.servers.start(a, WORDS);
  const next = t.pid(a);
  const [, again] = await Promise.all([t.servers.stop(a), t.servers.start(a, WORDS)]);
  assert.equal(again.ok, true, again.text);
  assert.notEqual(t.pid(a), next);
  assert.equal(await page(t.servers.port(a, WORDS)!), a.cwd);
  await t.servers.stop(a);
});

test("what a panel started before its plugin's update isn't shown as its new one, and goes when that starts", { skip }, async () => {
  const t = setup('servers-updated');
  const a = t.checkout('a');
  await t.servers.start(a, WORDS);
  const old = t.pid(a);
  const NEW = [node, 'serve.js', '{port}', '--new'];
  // The same after a restart between the update and the old one being ended.
  for (const servers of [t.servers, t.make()]) assert.deepEqual([servers.port(a, NEW), typeof servers.port(a, WORDS)], [undefined, 'number']);
  assert.equal((await t.servers.start(a, NEW)).ok, true);
  assert.equal(groupAlive(old), false);
  assert.equal(groupAlive(t.pid(a)), true);
  assert.equal(await page(t.servers.port(a, NEW)!), a.cwd);
  assert.equal(t.kept().length, 1);
  await t.servers.stop(a);
});

test('the runner taking over and the one finishing up know what each other started', { skip }, async () => {
  const t = setup('servers-handover');
  const a = t.checkout('a');
  const next = t.make();
  await t.servers.start(a, WORDS);
  const [port, id] = [t.servers.port(a, WORDS)!, t.pid(a)];
  // Started by the old one after the new one had looked: found, not started twice.
  assert.equal(next.port(a, WORDS), undefined);
  assert.match((await next.start(a, WORDS)).text, new RegExp(`already on port ${port}`));
  // The new one swaps it for another: the old one's end of it leaves that written down.
  await next.stop(a);
  await next.start(a, WORDS);
  const now = t.pid(a);
  assert.notEqual(now, id);
  assert.equal(t.servers.port(a, WORDS), undefined);
  await t.servers.sweep(() => true);
  assert.equal(t.kept().length, 1);
  assert.equal(t.make().port(a, WORDS), next.port(a, WORDS));
  await next.stop(a);
});

test('one left half started by a restart is taken on once it answers, or ended when it never does', { skip }, async () => {
  const t = setup('servers-half', { upWithinMs: 60_000 });
  const a = t.checkout('a', SERVE.replace('100)', '1200)'));
  void t.servers.start(a, WORDS);
  await until(() => t.kept().length === 1 && fs.existsSync(path.join(a.cwd, 'pid')));
  const id = t.pid(a);
  const next = t.make();
  assert.equal(next.port(a, WORDS), undefined, "it isn't up yet");
  await next.sweep(() => true);
  assert.equal(groupAlive(id), true, 'the runner that started it may still be waiting');
  await until(() => t.servers.port(a, WORDS) !== undefined);
  await next.sweep(() => true);
  assert.equal(next.port(a, WORDS), t.servers.port(a, WORDS));
  await next.stop(a);
  // Start pressed again meanwhile waits for the one that's on its way, and only one ever runs.
  const going = t.servers.start(a, WORDS);
  await until(() => t.kept().length === 1 && Number(fs.readFileSync(path.join(a.cwd, 'pid'), 'utf8')) !== id);
  const second = t.pid(a);
  const after = t.make();
  assert.equal((await after.start(a, WORDS)).ok, true);
  assert.equal(t.pid(a), second);
  assert.equal(groupAlive(second), true);
  await after.stop(a);
  assert.equal(groupAlive(second), false);
  await going;
  // One nobody wants is ended without waiting for it.
  void t.servers.start(a, WORDS);
  await until(() => t.kept().length === 1 && Number(fs.readFileSync(path.join(a.cwd, 'pid'), 'utf8')) !== second);
  const third = t.pid(a);
  await t.make().sweep(() => false);
  assert.equal(groupAlive(third), false);
  const never = t.checkout('never', "require('node:fs').writeFileSync('pid', String(process.pid)); setInterval(() => {}, 1000)");
  void t.servers.start(never, WORDS);
  await until(() => t.kept().length === 1 && fs.existsSync(path.join(never.cwd, 'pid')));
  const file = path.join(t.home, 'plugin-servers', t.kept()[0]!);
  // As long ago as its start says (the time zone's worth of slack a start is matched with aside).
  const late = new PluginServers({ home: t.home, log: createLogger(null), changed: () => {}, upWithinMs: -11_000 });
  await late.sweep(() => true);
  assert.equal(groupAlive(t.pid(never)), false);
  assert.equal(fs.existsSync(file), false);
});

test("one that couldn't be written down still runs, and can be stopped", { skip }, async () => {
  const t = setup('servers-disk');
  const a = t.checkout('a');
  await t.servers.start(a, WORDS);
  const file = path.join(t.home, 'plugin-servers', t.kept()[0]!);
  await t.servers.stop(a);
  fs.mkdirSync(file);
  assert.equal((await t.servers.start(a, WORDS)).ok, true);
  const id = t.pid(a);
  await t.servers.stop(a);
  assert.equal(groupAlive(id), false);
});
