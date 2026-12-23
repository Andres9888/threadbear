import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeHarness, tick } from '../helpers/fakes.ts';
import { RpcServer } from '../../src/rpc.ts';
import { RunnerClient } from '../../src/client.ts';
import { startOwnThread } from '../../src/own-threads.ts';
import { tmpDir } from '../helpers/tmp.ts';
import { FakeClock } from '../../src/clock.ts';
import { nullLogger } from '../../src/log.ts';
import { ErrorCode, RpcError } from '../../src/protocol.ts';
import { BringIn, parseBringIn, releaseAsked, releaseDay, releaseThreads } from '../../src/bring-in.ts';
import type { BringInSetting } from '../../src/bring-in.ts';
import type { UpstreamStatus } from '../../src/upstream.ts';

const DAY = 24 * 60 * 60_000;

function rig(setting: BringInSetting = 5) {
  const clock = new FakeClock();
  const started: { text: string; title: string; why: string }[] = [];
  const sent: { threadId: string; text: string }[] = [];
  const archived = new Set<string>();
  const s = { setting };
  const b = new BringIn({
    home: tmpDir('tb-bring-in-'),
    clock,
    log: nullLogger,
    setting: () => s.setting,
    start: (r) => {
      started.push(r);
      return `t${started.length}`;
    },
    place: (id) => (archived.has(id) ? 'archived' : 'open'),
    show: () => undefined,
    send: (threadId, text) => sent.push({ threadId, text }),
  });
  return { b, clock, started, sent, archived, s };
}

function release(tag: string, changes = 3, important?: { commit: string; why: string }[]): UpstreamStatus {
  return { state: 'available', release: { tag, commit: 'c', changes, subjects: [], ...(important ? { important } : {}) } };
}

test('waits out the timer from the first look, then starts one thread', () => {
  const { b, clock, started } = rig(5);
  assert.equal(b.consider(release('release/2026-11-01')), 'waiting');
  clock.advance(4 * DAY);
  assert.equal(b.consider(release('release/2026-11-05')), 'waiting');
  clock.advance(1 * DAY);
  assert.equal(b.consider(release('release/2026-11-06')), 'started');
  assert.equal(started.length, 1);
  assert.equal(started[0].title, "Bring in Mike's release of 6 Nov");
  assert.match(started[0].text, /docs\/bringing-in-updates\.md/);
  assert.match(started[0].text, /every 5 days/);
  // The verified commit, not a ref name a later fetch could move (F31).
  assert.match(started[0].text, /merge of its commit c /);
  // Security review finding 3 (a), 9 Nov 2026: nothing from the release
  // runs before the owner says go. It's worked out in git's objects, not
  // checked out, and its checks and installs wait.
  assert.match(started[0].text, /scripts\/merge-preview\.sh/);
  assert.match(started[0].text, /without checking anything out/);
  assert.match(started[0].text, /Run nothing from it until I say go/);
  assert.match(started[0].text, /no \.\/check\.sh, no npm ci/);
  assert.doesNotMatch(started[0].text, /run the checks, then tell me/);
  assert.match(started[0].text, /Once I say go, merge it in this thread's worktree, run the checks/);
});

test('nothing waiting starts nothing, however long it has been', () => {
  const { b, clock, started } = rig(5);
  b.consider({ state: 'idle' });
  clock.advance(30 * DAY);
  assert.equal(b.consider({ state: 'idle' }), 'nothing');
  assert.equal(b.consider(release('release/2026-11-06', 0)), 'nothing');
  assert.equal(started.length, 0);
});

test('never a second thread while the first is open: a newer release goes to it, on the same timer', () => {
  const { b, clock, started, sent, archived } = rig(5);
  b.consider(release('release/2026-11-01'));
  clock.advance(5 * DAY);
  assert.equal(b.consider(release('release/2026-11-06')), 'started');
  // A newer one before the timer's up waits for it.
  assert.equal(b.consider(release('release/2026-11-07')), 'waiting');
  clock.advance(5 * DAY);
  assert.equal(b.consider(release('release/2026-11-11')), 'sent');
  assert.equal(started.length, 1);
  assert.deepEqual(sent.map((x) => x.threadId), ['t1']);
  assert.match(sent[0].text, /release\/2026-11-11/);
  assert.match(sent[0].text, /merge of its commit c without checking anything out/);
  assert.match(sent[0].text, /run nothing from it until I say go/);
  // Already told it about this one: nothing more, however long.
  clock.advance(10 * DAY);
  assert.equal(b.consider(release('release/2026-11-11')), 'waiting');
  // Archived: the next one is a new thread.
  archived.add('t1');
  clock.advance(5 * DAY);
  assert.equal(b.consider(release('release/2026-11-13')), 'started');
  assert.equal(started.length, 2);
});

test('an important release goes straight away, once, unless it is off', () => {
  const { b, started, s } = rig(5);
  const imp = [{ commit: 'abc', why: 'keeps API keys out of Convex' }];
  assert.equal(b.consider(release('release/2026-11-06', 3, imp)), 'started');
  assert.equal(started[0].title, 'Important update from Mike (6 Nov)');
  assert.match(started[0].text, /keeps API keys out of Convex/);
  // Seen: the same important commit doesn't go again, even in a newer release.
  assert.equal(b.consider(release('release/2026-11-07', 4, imp)), 'waiting');
  s.setting = 'off';
  assert.equal(b.consider(release('release/2026-11-08', 5, [{ commit: 'def', why: 'another' }])), 'off');
});

test("'important' only ever starts one for an important release", () => {
  const { b, clock, started } = rig('important');
  b.consider(release('release/2026-11-01'));
  clock.advance(60 * DAY);
  assert.equal(b.consider(release('release/2026-12-30')), 'waiting');
  assert.equal(b.consider(release('release/2026-12-31', 3, [{ commit: 'x', why: 'data fix' }])), 'started');
  assert.match(started[0].text, /only starts these for releases Mike marks important/);
});

test("a Bring Them In thread someone started by hand counts as the open one", () => {
  const clock = new FakeClock();
  const started: string[] = [];
  const sent: string[] = [];
  const b = new BringIn({
    home: tmpDir('tb-bring-in-'), clock, log: nullLogger, setting: () => 5,
    start: () => { started.push('x'); return 'mine'; },
    place: (id) => (id === 'theirs' ? 'open' : undefined),
    show: () => undefined,
    send: (id) => sent.push(id),
    openByHand: () => 'theirs',
  });
  b.consider(release('release/2026-11-01'));
  clock.advance(5 * DAY);
  assert.equal(b.consider(release('release/2026-11-06')), 'sent');
  assert.deepEqual(sent, ['theirs']);
  assert.equal(started.length, 0);
});

test('parseBringIn and releaseDay', () => {
  assert.equal(parseBringIn(5), 5);
  assert.equal(parseBringIn('important'), 'important');
  assert.equal(parseBringIn('off'), 'off');
  for (const bad of [0, -1, 1.5, 400, 'weekly', null, undefined]) assert.equal(parseBringIn(bad), undefined, String(bad));
  assert.equal(releaseDay('release/2026-11-06'), '6 Nov');
});

test("a release's day is this Mac's, from when it was tagged, not Mike's", () => {
  // release/2026-11-15 went out at 8:26 am on 14 Nov in California.
  const tz = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles';
  try {
    assert.equal(releaseDay('release/2026-11-15', '2026-11-14T16:26:37.000Z'), '14 Nov');
    assert.equal(releaseDay('release/2026-11-15', 'soon'), '15 Nov', "a date that doesn't parse: the name's");
    const { b, clock, started } = rig(5);
    const r = release('release/2026-11-15');
    const dated = { ...r, release: { ...r.release!, date: '2026-11-14T16:26:37.000Z' } };
    b.consider(dated);
    clock.advance(5 * DAY);
    assert.equal(b.consider(dated), 'started');
    assert.equal(started[0]!.title, "Bring in Mike's release of 14 Nov");
  } finally {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  }
});

test("the same important words on several commits are said once", () => {
  const { b, started } = rig(5);
  const r = release('release/2026-11-06');
  b.consider({ ...r, release: { ...r.release!, important: [{ commit: 'a', why: 'security fixes' }, { commit: 'b', why: 'security fixes' }] } } as never);
  assert.equal(started[0]!.text.split('- security fixes').length - 1, 1);
});

// 22 Dec 2026: a fork had nine threads for one release. The timer started one,
// and each press of Bring Them In over the next 19 hours started another,
// while the first waited for its checks.
const COMMIT = '55ebd07d183b9ae2bd5a0207c6d4702fdf4e5e18';
const bringText = (tag: string) => `Bring in Mike's release ${tag} (137 new changes) to this copy of Threadbear. Merge its commit ${COMMIT}, the one its signature was checked for. Follow docs/bringing-in-updates.md, and ask me before it lands.`;
const discussText = (tag: string) => `Mike's release ${tag} has 137 new changes for this copy of Threadbear. Before bringing any of it in, talk me through it: what's in it that I'd notice.`;
const TAG = 'release/2026-12-22';

async function app(peers?: Parameters<typeof releaseThreads>[1]) {
  const h = makeHarness();
  const home = tmpDir('tb-bring-in-');
  const b = new BringIn({
    home, clock: h.clock, log: nullLogger, setting: () => 1,
    start: (r) => startOwnThread(h.runner, r, undefined),
    ...releaseThreads(h.runner, peers),
  });
  const server = new RpcServer({ host: '127.0.0.1', port: 0, token: 'test-token-0123456789', runner: h.runner, log: nullLogger, bringIn: b });
  const { port } = await server.listen();
  const c = await RunnerClient.connect(`ws://127.0.0.1:${port}/rpc`, 'test-token-0123456789');
  const press = async (text: string): Promise<string> => (await c.call('threads.create', { text, title: "Bring in Mike's release of 21 Dec", permissionMode: 'full' })).thread.id;
  const all = () => h.runner.list(['inbox', 'snoozed', 'archived']);
  return { h, b, c, home, press, all, close: async () => { c.close(); await server.close(); } };
}

test('Bring Them In opens the thread already on that release, however often it is pressed', async () => {
  const { h, c, press, all, close } = await app();
  try {
    const first = await press(bringText(TAG));
    assert.equal(await press(bringText(TAG)), first, 'while it runs');
    h.runner.update({ threadId: first, snoozedUntil: new Date(h.clock.now() + DAY).toISOString() });
    assert.equal(await press(bringText(TAG)), first, 'snoozed');
    h.runner.update({ threadId: first, archived: true });
    assert.equal(await press(discussText(TAG)), first, "archived, and by Let's Discuss");
    assert.equal(h.runner.get(first).archivedAt, undefined, 'back in the inbox');
    assert.equal(all().length, 1);
    // Nothing more was said to it: a yes already given there still stands.
    assert.equal(h.events(first).filter((e) => e.type === 'user.message').length, 1);
    // Another release, or a deleted thread, starts one.
    const next = await press(bringText('release/2026-12-23'));
    assert.notEqual(next, first);
    assert.equal(await press(bringText('release/2026-12-23')), next);
    await c.call('threads.delete', { threadId: next });
    assert.notEqual(await press(bringText('release/2026-12-23')), next);
  } finally { await close(); }
});

test('two presses at once start one thread', async () => {
  const { press, all, close } = await app();
  try {
    const [x, y] = await Promise.all([press(bringText(TAG)), press(bringText(TAG))]);
    assert.equal(x, y);
    assert.equal(all().length, 1);
  } finally { await close(); }
});

test("Bring Them In opens the timer's thread, and the timer keeps to a pressed one", async () => {
  const { h, b, press, all, close } = await app();
  try {
    const up = { state: 'available', release: { tag: TAG, commit: COMMIT, changes: 137, subjects: [], important: [{ commit: 'x', why: 'a fix' }] } } as UpstreamStatus;
    assert.equal(b.consider(up), 'started');
    const [timers] = all();
    assert.equal(await press(bringText(TAG)), timers.id);
    h.runner.update({ threadId: timers.id, archived: true });
    h.clock.advance(DAY);
    // Archived with the release still waiting: a reminder there, not another thread.
    assert.equal(b.consider(up), 'sent');
    assert.equal(all().length, 1);
    assert.equal(h.runner.get(timers.id).archivedAt, undefined);
  } finally { await close(); }
});

test("Bring Them In after Let's Discuss asks the thread that discussed it, once", async () => {
  const { h, press, all, close } = await app();
  try {
    const id = await press(discussText(TAG));
    h.adapter.last.init();
    h.adapter.last.result('completed');
    await tick();
    assert.equal(await press(bringText(TAG)), id);
    assert.equal(await press(bringText(TAG)), id);
    const said = h.events(id).filter((e) => e.type === 'user.message').map((e) => e.text);
    assert.deepEqual(said, [discussText(TAG), bringText(TAG)]);
    assert.equal(all().length, 1);
  } finally { await close(); }
});

test("Bring Them In while Let's Discuss is still starting its thread gets its go-ahead there", async () => {
  const { h, press, all, close } = await app();
  try {
    const [x, y] = await Promise.all([press(discussText(TAG)), press(bringText(TAG))]);
    assert.equal(x, y);
    assert.equal(all().length, 1);
    h.adapter.last.init();
    h.adapter.last.result('completed');
    await tick();
    assert.deepEqual(h.events(x).filter((e) => e.type === 'user.message').map((e) => e.text), [discussText(TAG), bringText(TAG)]);
  } finally { await close(); }
});

test("a press after one that couldn't start its thread starts it", async () => {
  const { b, h, all, close } = await app();
  try {
    const failed = b.pressed({ tag: TAG, discuss: false }, bringText(TAG), () => Promise.reject(new Error('disk full')));
    const second = b.pressed({ tag: TAG, discuss: false }, bringText(TAG), async () => h.runner.create({ text: bringText(TAG) }));
    await assert.rejects(failed, /disk full/);
    assert.equal((await second).thread.id, all()[0].id);
  } finally { await close(); }
});

test("the timer's message to a discussing thread leaves Bring Them In its go-ahead to give", async () => {
  const { h, b, press, close } = await app();
  try {
    const id = await press(discussText(TAG));
    h.adapter.last.init();
    h.adapter.last.result('completed');
    await tick();
    const up = { state: 'available', release: { tag: TAG, commit: COMMIT, changes: 137, subjects: [], important: [{ commit: 'x', why: 'a fix' }] } } as UpstreamStatus;
    assert.equal(b.consider(up), 'sent');
    h.adapter.last.result('completed');
    await tick();
    assert.equal(await press(bringText(TAG)), id);
    const said = h.events(id).filter((e) => e.type === 'user.message').map((e) => e.text);
    assert.equal(said.length, 3);
    assert.equal(said[2], bringText(TAG));
  } finally { await close(); }
});

// CodeRabbit's review, 23 Dec 2026: the next four.
test("a press for another release leaves the first one's thread to open again", async () => {
  const { h, press, all, close } = await app();
  const other = 'release/2026-12-23';
  try {
    const first = await press(discussText(TAG));
    h.adapter.last.init();
    h.adapter.last.result('completed');
    await tick();
    const next = await press(bringText(other));
    assert.notEqual(next, first);
    h.runner.update({ threadId: first, archived: true });
    assert.equal(await press(bringText(TAG)), first);
    assert.equal(await press(bringText(TAG)), first);
    assert.equal(await press(bringText(other)), next);
    assert.equal(all().length, 2);
    // It was only discussing that one: its go-ahead still went to it, once.
    assert.deepEqual(h.events(first).filter((e) => e.type === 'user.message').map((e) => e.text), [discussText(TAG), bringText(TAG)]);
  } finally { await close(); }
});

test('presses for two releases at once keep both threads', async () => {
  const { press, all, close } = await app();
  const other = 'release/2026-12-23';
  try {
    const [x, y] = await Promise.all([press(bringText(TAG)), press(bringText(other))]);
    assert.equal(await press(bringText(TAG)), x);
    assert.equal(await press(bringText(other)), y);
    assert.equal(all().length, 2);
  } finally { await close(); }
});

test("a thread on its way from a runner that died isn't started again", async () => {
  const arriving = new Set<string>();
  let givenUp: RpcError | undefined;
  const { h, b, home, press, all, close } = await app({ owns: () => false, isArriving: (id) => arriving.has(id), notHereYet: () => givenUp, summaries: () => [] });
  try {
    arriving.add('on-its-way');
    fs.mkdirSync(`${home}/runner`, { recursive: true });
    fs.writeFileSync(`${home}/runner/bring-in.json`, JSON.stringify({ since: new Date(h.clock.now() - 9 * DAY).toISOString(), threadId: 'on-its-way', tag: TAG }));
    await assert.rejects(press(bringText(TAG)), /moving to the updated runner/);
    // Given up on: a moment's wait won't bring it, so it doesn't say so.
    givenUp = new RpcError(ErrorCode.other, "That thread couldn't be opened after an update: restarting Threadbear's runner tries again.");
    await assert.rejects(press(bringText(TAG)), /restarting Threadbear's runner tries again/);
    assert.equal(b.consider(release(TAG)), 'waiting');
    assert.equal(all().length, 0);
  } finally { await close(); }
});

test("a thread or a go-ahead whose record couldn't be saved isn't made or sent twice", async () => {
  const { h, home, press, all, close } = await app();
  try {
    // A file where its folder goes: every save fails.
    fs.rmSync(`${home}/runner`, { recursive: true, force: true });
    fs.writeFileSync(`${home}/runner`, '');
    const id = await press(discussText(TAG));
    h.adapter.last.init();
    h.adapter.last.result('completed');
    await tick();
    assert.equal(await press(bringText(TAG)), id);
    assert.equal(await press(bringText(TAG)), id);
    assert.equal(all().length, 1);
    assert.deepEqual(h.events(id).filter((e) => e.type === 'user.message').map((e) => e.text), [discussText(TAG), bringText(TAG)]);
    // Saved once it can be.
    fs.rmSync(`${home}/runner`);
    assert.equal(await press(bringText(TAG)), id);
    assert.equal(JSON.parse(fs.readFileSync(`${home}/runner/bring-in.json`, 'utf8')).threadId, id);
  } finally { await close(); }
});

test('only the app\'s own words name a release, and they match what the app sends', () => {
  assert.deepEqual(releaseAsked(bringText(TAG)), { tag: TAG, discuss: false });
  assert.deepEqual(releaseAsked(discussText(TAG)), { tag: TAG, discuss: true });
  for (const t of ['Fix the button', `Why did "${bringText(TAG)}" start nine threads?`, "Bring in Mike's release"]) assert.equal(releaseAsked(t), undefined);
  // The desktop app writes them (bring_in_prompt, discuss_prompt): reword one there and this says to change releaseAsked with it.
  const rust = fs.readFileSync(new URL('../../../desktop/core/src/updates.rs', import.meta.url), 'utf8');
  assert.ok(rust.includes('"Bring in Mike\'s release {} ({} new change{}) to this copy of Threadbear.'));
  assert.ok(rust.includes('"Mike\'s release {} has {} new change{} for this copy of Threadbear. Before bringing any of it in'));
});
