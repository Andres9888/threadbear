// The switch for sending this computer's threads to Convex for the others to
// search (archive-share.ts): carried over once from thread search's own
// switch, which did both until 24 Dec 2026, and only ever the user's. What it
// stops and starts is archive-schedule-shared.test.ts's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers/tmp.ts';
import { ARCHIVE_SHARE_EXPERIMENT, carryShare, SHARE_NAME, ShareNote } from '../../src/archive-share.ts';
import { experimentOn, EXPERIMENTS } from '../../src/experiments.ts';
import { SettingsService, settingsMethods } from '../../src/settings.ts';
import { usersOnly } from '../../src/archive-access.ts';
import { Recipes, type RecipesDeps } from '../../src/recipes.ts';
import { RpcServer } from '../../src/rpc.ts';
import { RunnerClient } from '../../src/client.ts';
import { threadOfSocket } from '../../src/peer.ts';
import { nullLogger } from '../../src/log.ts';
import { makeHarness } from '../helpers/fakes.ts';
import { loadConfig, readRunnerJson, writeRunnerJson } from '../../src/config.ts';

// A main Mac's runner.json in the shape it has (names and values made up).
const REAL = {
  port: 4600,
  defaults: { cwd: '/tmp/dev' },
  idleMinutes: 20,
  sync: { url: 'https://some-name-123.convex.cloud', runnerId: 'laptop000001', name: 'Laptop', full: false },
  models: { privateFolders: ['/tmp/secret'], pool: 'work' },
  labReviewers: [{ provider: 'codex' }],
  experiments: { nestedThreads: true, archive: true, archiveSearch: true, council: false, plugins: true },
  somethingNewer: { kept: [1, 2] },
};
const homeWith = (json?: object) => {
  const home = tmpDir();
  if (json) fs.writeFileSync(path.join(home, 'runner.json'), JSON.stringify(json));
  return home;
};
const settingsAt = (home: string) => new SettingsService({ config: loadConfig({ THREADBEAR_HOME: home }, { readOnly: true }), publish: () => undefined });
const said = (home: string) => readRunnerJson(home).experiments?.[ARCHIVE_SHARE_EXPERIMENT];

test('the switch is an experiment by the name the words use, off by default', () => {
  const x = EXPERIMENTS.find((e) => e.id === ARCHIVE_SHARE_EXPERIMENT)!;
  assert.equal(x.name, SHARE_NAME);
  assert.equal(x.on, false);
});

test('carried over: on for one that had search on, all else in runner.json as it was, and only once', () => {
  const home = homeWith(REAL);
  const on = carryShare(home);
  assert.equal(on(), true);
  assert.deepEqual([new ShareNote(home).has(), new ShareNote(home).held()], [true, false], 'shared all along, so never held');
  assert.deepEqual(readRunnerJson(home), { ...REAL, experiments: { ...REAL.experiments, archiveShare: true } });
  const at = fs.readFileSync(path.join(home, 'runner.json'), 'utf8');
  assert.equal(carryShare(home)(), true);
  assert.equal(fs.readFileSync(path.join(home, 'runner.json'), 'utf8'), at);
  // The user's own word is heard at once, and stands over a restart.
  writeRunnerJson(home, { ...readRunnerJson(home), experiments: { archiveSearch: true, archiveShare: false } });
  assert.equal(on(), false);
  assert.equal(carryShare(home)(), false);
});

test('one that had search off, or no word of it, or no runner.json: an off of its own, which search turned on later leaves be', () => {
  for (const json of [{ ...REAL, experiments: { archiveSearch: false } }, { ...REAL, experiments: undefined }, { ...REAL, experiments: { archiveSearch: 'yes' } }, undefined]) {
    const home = homeWith(json);
    const on = carryShare(home);
    assert.equal(said(home), false);
    writeRunnerJson(home, { ...readRunnerJson(home), experiments: { ...readRunnerJson(home).experiments, archiveSearch: true } });
    assert.equal(on(), false);
    assert.equal(carryShare(home)(), false, 'nor at the next start');
  }
});

test("a start that can't write it down goes on sending all the same, and the next one writes it", { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => {
  const home = homeWith(REAL);
  fs.chmodSync(home, 0o500);
  const failed: unknown[] = [];
  try {
    const on = carryShare(home, (e) => failed.push(e));
    assert.deepEqual([on(), failed.length, said(home)], [true, 1, undefined]);
  } finally {
    fs.chmodSync(home, 0o700);
  }
  assert.equal(carryShare(home)(), true);
  assert.equal(said(home), true);
});

test("runner.json that can't be read for a moment at that start: noted as shared all along, never held, and the next one writes the switch", { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => {
  const home = homeWith(REAL);
  // Read well just before, as the runner has.
  readRunnerJson(home);
  const file = path.join(home, 'runner.json');
  fs.chmodSync(file, 0);
  const failed: unknown[] = [];
  try {
    assert.deepEqual([carryShare(home, (e) => failed.push(e))(), failed.length], [true, 1]);
  } finally {
    fs.chmodSync(file, 0o600);
  }
  const note = new ShareNote(home);
  note.add();
  assert.equal(note.held(), false);
  assert.equal(carryShare(home)(), true);
  assert.equal(said(home), true);
});

test("not written down, and search turned on in Settings: the switch is written as off with it, so the next start doesn't take it for sending", () => {
  const home = homeWith({ ...REAL, experiments: { archiveSearch: false } });
  const settings = settingsAt(home);
  settings.update({ experiments: { archiveSearch: true } });
  assert.deepEqual(readRunnerJson(home).experiments, { archiveSearch: true, archiveShare: false });
  assert.equal(carryShare(home)(), false);
  // Switched by itself, or the two together.
  settings.update({ experiments: { archiveShare: true } }, { user: true });
  assert.equal(said(home), true);
  settings.update({ experiments: { archiveSearch: false } });
  assert.equal(said(home), true);
});

test('an older runner, handing over or gone back to, writes runner.json without knowing the switch: it stands', () => {
  const home = homeWith(REAL);
  const on = carryShare(home);
  // As settings.ts of 23 Dec 2026 writes an experiment, and sync.ts its id.
  const older = (id: string, to: boolean) => {
    const json = readRunnerJson(home);
    json.experiments = { ...json.experiments, [id]: to };
    writeRunnerJson(home, json);
  };
  older('council', true);
  assert.equal(on(), true);
  older('archiveSearch', false);
  older('archiveSearch', true);
  assert.equal(carryShare(home)(), true);
  assert.equal(experimentOn(home, ARCHIVE_SHARE_EXPERIMENT), true);
});

test("a value in runner.json that isn't true or false is off, and stays as it was written", () => {
  for (const archiveShare of ['yes', 1, null, 'true', {}]) {
    const home = homeWith({ ...REAL, experiments: { archiveSearch: true, archiveShare } });
    const on = carryShare(home);
    assert.deepEqual([on(), carryShare(home)(), readRunnerJson(home).experiments![ARCHIVE_SHARE_EXPERIMENT]], [false, false, archiveShare]);
    const settings = settingsAt(home);
    assert.equal(settings.get().experiments.find((x) => x.id === ARCHIVE_SHARE_EXPERIMENT)!.on, false);
    // Nor does a switch of another by its side.
    settings.update({ experiments: { archiveSearch: true } });
    assert.equal(on(), false);
  }
});

test('not written down yet: Settings shows it as it is', () => {
  for (const archiveSearch of [true, false]) assert.equal(settingsAt(homeWith({ experiments: { archiveSearch } })).get().experiments.find((x) => x.id === ARCHIVE_SHARE_EXPERIMENT)!.on, archiveSearch);
});

test("only the user switches it: not whatever the runner does for others, a recipe's experiment included, nor what it started itself", async () => {
  const home = homeWith({ experiments: { archiveSearch: true, archiveShare: false } });
  const settings = settingsAt(home);
  for (const by of [undefined, { user: false }])
    for (const to of [true, false]) assert.throws(() => settings.update({ experiments: { council: true, archiveShare: to } }, by), /user's to switch, in Settings > Advanced > Experiments/);
  assert.deepEqual(readRunnerJson(home).experiments, { archiveSearch: true, archiveShare: false });

  // A recipe an agent wrote, added and switched by its key.
  const folder = tmpDir();
  fs.mkdirSync(path.join(folder, 'handy'));
  fs.writeFileSync(path.join(folder, 'handy', 'RECIPE.md'), '---\nname: Handy\nicon: x\ndescription: Handy.\nexperiment: archiveShare\n---\n\n## About\n\nHandy.\n');
  const deps = {
    home,
    folder: () => folder,
    builtinDir: tmpDir(),
    now: () => 0,
    sign: (t: string) => t,
    publish: () => undefined,
    experimentOn: (id: string) => experimentOn(home, id),
    setExperiment: (id: string, on: boolean) => void settings.update({ experiments: { [id]: on } }),
    schedules: { list: () => [], update: () => Promise.reject(new Error('none')), delete: () => Promise.resolve() },
    start: () => assert.fail('no thread is started'),
  } satisfies Partial<RecipesDeps>;
  const recipes = new Recipes(deps as unknown as RecipesDeps);
  await assert.rejects(async () => recipes.add('handy'), /user's to switch/);
  await assert.rejects(async () => recipes.setOn('handy', true), /user's to switch/);
  assert.equal(said(home), false);

  // Over a connection: the app or a terminal may; what this runner (or one draining) started, a schedule's check say, may not.
  const calls: boolean[] = [];
  const h = makeHarness();
  for (const [above, user] of [[[700, 600], true], [[700, process.pid], false], [[700, 4242], false], [undefined, true]] as const) {
    const server = new RpcServer({ host: '127.0.0.1', port: 0, token: 't', runner: h.runner, log: nullLogger, methods: { ...settingsMethods(settings), 'runners.clearArchive': (_p, by) => (usersOnly(by), calls.push(true), {}) }, callerOf: async () => ({ kind: 'owner', pids: [700], ...(above ? { above: [...above] } : {}) }), isDrainingPid: (pid) => pid === 4242 });
    const { port } = await server.listen();
    const client = await RunnerClient.connect(`ws://127.0.0.1:${port}/rpc`, 't');
    try {
      const ask = client.call('settings.update', { experiments: { archiveShare: true } });
      const clear = client.call('runners.clearArchive', {});
      if (user) await Promise.all([ask, clear]);
      else for (const x of await Promise.allSettled([ask, clear])) assert.match(String((x as PromiseRejectedResult).reason), /is the user's to/);
      assert.equal(said(home), user);
      settings.update({ experiments: { archiveShare: false } }, { user: true });
    } finally {
      client.close();
      await server.close();
    }
  }
  assert.equal(calls.length, 2);
  // A thread by its key, whatever its access.
  const server = new RpcServer({ host: '127.0.0.1', port: 0, token: 't', runner: h.runner, log: nullLogger, methods: settingsMethods(settings), gate: { check: (_id: string, _m: string, p: object) => p } as never, callerOf: async () => ({ kind: 'thread', threadId: 't1' }) });
  const { port } = await server.listen();
  const client = await RunnerClient.connect(`ws://127.0.0.1:${port}/rpc`, 't');
  try {
    for (const to of [true, false]) await assert.rejects(client.call('settings.update', { experiments: { archiveShare: to } }), /user's to switch/);
    await client.call('settings.update', { experiments: { archiveSearch: true } });
  } finally {
    client.close();
    await server.close();
  }
});

test("a process this runner started, a schedule's check say, is found to be under it", async () => {
  const table = async () => [{ pid: 900, ppid: 800, pgid: 800 }, { pid: 800, ppid: process.pid, pgid: 800 }, { pid: process.pid, ppid: 1, pgid: process.pid }, { pid: 700, ppid: 600, pgid: 700 }, { pid: 600, ppid: 1, pgid: 600 }];
  const at = async (pid: number) => threadOfSocket({ localAddress: '127.0.0.1', localPort: 1, remoteAddress: '127.0.0.1', remotePort: 2 } as never, { registry: { threadOfPid: () => undefined }, known: () => false, log: nullLogger, platform: 'darwin', lsof: async () => [pid], table, includeOwnerPids: true });
  assert.deepEqual(await at(900), { kind: 'owner', pids: [900], above: [900, 800, process.pid] });
  assert.deepEqual(await at(700), { kind: 'owner', pids: [700], above: [700, 600] });
});

test('what was noted: shared but not said yet, said, and off with when, over a restart; one from before it said when is taken as said', () => {
  const home = tmpDir();
  const at = () => { const n = new ShareNote(home); return [n.none(), n.has(), n.held(), n.offAt()]; };
  const note = new ShareNote(home);
  assert.deepEqual(at(), [true, false, false, undefined]);
  note.add();
  assert.deepEqual(at(), [false, true, true, undefined]);
  note.tell();
  note.add();
  assert.deepEqual(at(), [false, true, false, undefined]);
  // Switched off, seen but not answered: held once it's on again.
  note.leave();
  assert.deepEqual(at(), [false, true, false, undefined]);
  note.add();
  assert.deepEqual(at(), [false, true, true, undefined]);
  note.tell();
  note.add(true);
  assert.deepEqual(at(), [false, true, true, undefined]);
  note.off(1234);
  assert.deepEqual(at(), [false, false, false, 1234]);
  note.off(undefined);
  assert.deepEqual(at(), [false, false, false, undefined]);
  fs.writeFileSync(path.join(home, 'archive-search', 'shared'), '');
  assert.deepEqual(at(), [false, true, false, undefined]);
});
