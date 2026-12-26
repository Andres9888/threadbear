// Another computer's agents over the archive (API 182; docs/archive-search-plan.md,
// stage 4, piece 5): what its own key may search and read, only while the user's
// switch says so, and out of a budget of its own. What may be shown of a
// thread is archive-read-backend.test.ts's table, for both kinds of key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call } from '../helpers/convex-memory.ts';
import { ElsewhereSearch, writeElsewhere, type FarBackend, type Held } from '../../src/archive-elsewhere.ts';
import { archive, ASKER, bruce, events, fine, LAPTOP, MIB, MINI, MINI_KEY, OWNER, report, segment, setup, simple, STUDIO, sync, T, thread, U, where, type S } from '../helpers/archive-memory.ts';

const BRUCE = 'bruce0000001';
const kind = (p: Promise<unknown>) => p.then(() => 'ok', (e: { data?: { kind?: string } }) => e.data?.kind);
type Ask = { key: string; runnerId: string };
const others = (s: S, by: Ask) => call(s.b.ctx, archive.others, { key: by.key, runnerId: by.runnerId }) as Promise<{ computers: { name: string; shares: boolean }[]; more?: true; notLet?: true }>;
// What each of the three says to one that asks.
const all = async (s: S, by: Ask, asker = ASKER) => [await kind(s.search('apple', { ...by, elsewhere: true, asker: { threadId: asker } })), await kind(s.read(T, 0, { ...by, asker: { threadId: asker } })), await others(s, by).then((r) => (r.notLet ? (assert.deepEqual(r, { computers: [], notLet: true }), 'searchOff') : 'ok'), (e: { data?: { kind?: string } }) => e.data?.kind)];
const each = (k: string) => [k, k, k];
const addKey = async (s: S) => (await call(s.b.ctx, sync.addRunnerKey, { key: OWNER, runnerId: BRUCE, name: 'bruce', ownerRunnerId: LAPTOP, replace: true })).key as string;
const row = (s: S) => s.b.rows('archiveUsage').find((u) => u.runnerId === BRUCE);
const listed = async (s: S, id = BRUCE) => ((await call(s.b.ctx, archive.listRunnerArchives, { key: OWNER })) as { runnerId: string; shares: boolean; searches: boolean; used: { searches: number; texts: number; bytes: number; full?: string } }[]).find((r) => r.runnerId === id)!;
// The rest of a purge, a call at a time.
const purge = async (s: S) => {
  for (let i = 0; i < 20; i++) if ((await call(s.b.ctx, sync.purgeRunner, { key: OWNER, runnerId: BRUCE })).done) return;
  assert.fail('purged');
};
const audited = async (s: S) => {
  const { rows } = (await call(s.b.ctx, sync.audit, { key: OWNER, section: 'runnerKeys' })) as { rows: { kind: string; id: string; version: string; runnerId?: string }[] };
  const its = s.b.rows('runnerKeys').find((k) => k.runnerId === BRUCE)!._id;
  const r = rows.find((x) => x.id === its)!;
  assert.equal(await call(s.b.ctx, sync.auditRemove, { key: OWNER, rows: [{ kind: r.kind, id: r.id, version: r.version }] }), 1);
};

test('no key but one the user has let search gets anything of the others, and nothing is read or counted for it', async (t) => {
  const s = await setup(t);
  await simple(s);
  const its = await bruce(s, false);
  const me = { key: its.key, runnerId: its.runnerId };
  const nothing = () => assert.deepEqual([s.b.rows('archiveSearchUse'), s.fetched], [[], []]);
  assert.deepEqual(await all(s, me), each('searchOff'), 'never said');
  await its.allow(false);
  assert.deepEqual(await all(s, me), each('searchOff'), 'said no');
  // That it shares its own threads is no leave to search.
  await call(s.b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: BRUCE, allowed: true });
  assert.deepEqual(await all(s, me), each('searchOff'), 'shares');
  await its.allow(true);
  assert.deepEqual(await all(s, { ...me, runnerId: MINI }), each('forbidden'), "as a runner that isn't its own");
  assert.deepEqual(await all(s, { ...me, runnerId: LAPTOP }), each('forbidden'), 'as the main one');
  assert.deepEqual(await all(s, { key: MINI_KEY, runnerId: MINI }), each('searchOff'), 'another computer, not let');
  assert.equal(await kind(s.search('apple', me)), 'forbidden', "not for an agent: that's the main computer's");
  assert.equal(await kind(s.search('apple', { ...me, elsewhere: true })), 'badArgs', 'no thread named');
  // Another computer's thread, for one of its own.
  await thread(s, U, STUDIO, 8, [[events(8, 1)]]);
  assert.deepEqual((await all(s, me, U)).slice(0, 2), ['forbidden', 'forbidden']);
  nothing();
  assert.deepEqual(await all(s, me), each('ok'));
});

test('a key gone takes the switch with it, and the next one for that computer starts off', async (t) => {
  for (const [how, does] of [
    ['revoked', (s: S) => call(s.b.ctx, sync.revokeRunnerKey, { key: OWNER, runnerId: BRUCE })],
    ['taken out by the audit', audited],
    ['revoked, and all of its purged', async (s: S) => { await call(s.b.ctx, sync.revokeRunnerKey, { key: OWNER, runnerId: BRUCE }); await purge(s); }],
    ['replaced', async () => {}],
  ] as const) {
    const s = await setup(t);
    await simple(s);
    const its = await bruce(s);
    assert.deepEqual(await all(s, its.reads), each('ok'), how);
    await does(s);
    if (how !== 'replaced') {
      assert.deepEqual(await all(s, its.reads), each('auth'), how);
      assert.equal(row(s)?.searches, undefined, how);
      await assert.rejects(its.allow(true), /key is revoked/, 'nor left waiting for the next key');
    }
    const key = await addKey(s);
    assert.deepEqual([await all(s, { key, runnerId: BRUCE }), await all(s, its.reads)], [each('searchOff'), each('auth')], how);
    await its.allow(true);
    assert.deepEqual(await all(s, { key, runnerId: BRUCE }), each('ok'));
    t.mock.restoreAll();
  }
});

test("the switch is the main computer's to set, for a computer with a key of its own, and stands apart from sharing", async (t) => {
  const s = await setup(t);
  await simple(s);
  const its = await bruce(s, false);
  const allow = (key: string, runnerId: string, allowed = true) => kind(call(s.b.ctx, archive.allowSearch, { key, runnerId, allowed }));
  assert.equal(await allow(its.key, BRUCE), 'forbidden', 'never for itself');
  await s.b.ctx.db.insert('runners', { runnerId: 'box', name: 'box', box: { serviceId: 'x' } });
  for (const id of [LAPTOP, 'nobody', 'box']) assert.deepEqual([await allow(OWNER, id), await allow(OWNER, id, false)], ['badArgs', 'badArgs'], id);
  assert.equal(await allow(OWNER, BRUCE, false), 'ok');
  assert.equal(row(s), undefined, 'off is what it is already');
  await its.allow(true);
  const is = async () => ((r) => [r.shares, r.searches])(await listed(s));
  assert.deepEqual(await is(), [false, true], "it shares nothing, and searches");
  const share = (allowed: boolean) => call(s.b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: BRUCE, allowed });
  await share(true);
  assert.deepEqual(await is(), [true, true]);
  await share(false);
  assert.deepEqual(await is(), [false, true]);
  while (!(await call(s.b.ctx, archive.clearRunnerArchive, { key: OWNER, runnerId: BRUCE })).done);
  assert.deepEqual(await is(), [false, true], 'what it sent, cleared');
  await share(true);
  await its.allow(false);
  assert.deepEqual(await is(), [true, false]);
});

for (const [what, does, refused] of [
  ['the switch turned off', (s: S) => call(s.b.ctx, archive.allowSearch, { key: OWNER, runnerId: BRUCE, allowed: false }), 'searchOff'],
  ['its key revoked', (s: S) => call(s.b.ctx, sync.revokeRunnerKey, { key: OWNER, runnerId: BRUCE }), 'auth'],
  ['its key replaced, and the new one let', async (s: S) => { await addKey(s); await call(s.b.ctx, archive.allowSearch, { key: OWNER, runnerId: BRUCE, allowed: true }); }, 'auth'],
  ['its thread found to be started from outside', (s: S) => s.b.ctx.db.insert('threads', { threadId: ASKER, runnerId: BRUCE, title: 'x', startedBy: { kind: 'tool', label: 'x' } }), 'outside'],
] as const) {
  test(`while its text is being read, ${what}: neither a search nor a read gives anything`, async (t) => {
    for (const fn of ['search', 'read'] as const) {
      const s = await setup(t);
      await simple(s);
      const its = await bruce(s);
      let done: Promise<unknown> | undefined;
      s.on.read = async (id) => {
        if (id.startsWith('text')) await (done ??= s.alone(async () => does(s)));
      };
      assert.equal(await kind(fn === 'search' ? s.search('apple', its.as) : s.read(T, 0, its.reads)), refused, fn);
      assert.ok(done && s.fetched.some((id) => id.startsWith('text')), 'after its text was read');
      assert.equal(s.calls.filter((c) => c === (fn === 'search' ? 'searchLast' : 'readLast')).length, 1);
      // Counted at what it read all the same.
      assert.ok(s.b.rows('archiveSearchUse').every((r) => (r.hour as { reads: number }).reads < 100));
      assert.doesNotMatch(s.logs.join(), /apple|Thread|tbr_/);
      t.mock.restoreAll();
    }
  });
}

test('it finds what each of the others shares, the main computer too, and nothing of its own', async (t) => {
  const s = await setup(t);
  await simple(s);
  const its = await bruce(s);
  const minis = events(8, 2);
  await thread(s, U, MINI, 8, minis.map((d) => [[d]]), { key: MINI_KEY });
  await segment(s, MINI, minis);
  const found = async () => where(await s.search('apple', its.as));
  assert.deepEqual(await found(), ['10', '11', '12', '20', '21']);
  await call(s.b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: MINI, allowed: false });
  assert.deepEqual([await found(), await s.read(U, 0, its.reads)], [['10', '11', '12'], null], "one that doesn't share, whatever it may search itself");
  // A thread come over from the main computer is its own now: it has that itself.
  await call(s.b.ctx, archive.allowTextUploads, { key: OWNER, runnerId: BRUCE, allowed: true });
  await s.b.ctx.db.patch(s.b.rows('threads').find((x) => x.threadId === T)!._id, { runnerId: BRUCE });
  assert.deepEqual([await found(), await s.read(T, 0, its.reads)], [[], null]);
  // Asked for by name, itself is still left out.
  assert.deepEqual((await s.search('apple', { ...its.as, runners: [BRUCE] })).computers, []);
});

test('it hears of the others by name and whether they share, and no more', async (t) => {
  const s = await setup(t);
  await simple(s);
  const its = await bruce(s);
  assert.deepEqual(await others(s, its.reads), { computers: [{ name: 'Laptop', shares: true }, { name: 'Mini', shares: false }, { name: 'Studio', shares: false }] });
  // The main computer's own word holds for it as for any.
  await report(s, LAPTOP, null);
  assert.equal((await others(s, its.reads)).computers.find((c) => c.name === 'Laptop')!.shares, false);
});

test("one computer searching in a loop stops at its own budget; the main computer's searches go on, and another's", async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 24, 12, 5) });
  const s = await setup(t);
  await simple(s);
  const its = await bruce(s);
  await call(s.b.ctx, archive.allowSearch, { key: OWNER, runnerId: MINI, allowed: true });
  await s.read(T, 0, its.reads);
  let n = 0;
  while ((await kind(s.search('apple', its.as))) === 'ok') assert.ok(++n < 1000, 'it stops');
  // At least 50 reads each: 15,000 an hour, the last with room for the 1,000 it might make.
  assert.equal(n, 280);
  const { used } = await listed(s);
  assert.deepEqual([used.searches, used.texts, used.full], [n, 1, 'hour']);
  assert.ok(used.bytes > 0 && used.bytes < 128 * MIB);
  for (let i = 0; i < 20; i++) assert.equal(await kind(s.search('apple', { runnerId: STUDIO, elsewhere: true, asker: { threadId: ASKER } })), 'ok');
  assert.equal(await kind(s.search('apple', { key: MINI_KEY, runnerId: MINI, elsewhere: true, asker: { threadId: ASKER } })), 'ok');
  assert.deepEqual((await listed(s, MINI)).used.searches, 1);
  // However many of them loop.
  const keys = s.b.rows('archiveSearchUse').find((r) => r.key === 'keys')!;
  await s.b.ctx.db.patch(keys._id, { hour: { ...(keys.hour as object), reads: 60_000 } });
  assert.deepEqual([await kind(s.search('apple', { key: MINI_KEY, runnerId: MINI, elsewhere: true, asker: { threadId: ASKER } })), await kind(s.search('apple'))], ['rateLimited', 'ok']);
  // The next hour it may again; the day's count goes on, and starts anew with the day.
  t.mock.timers.tick(3_600_000);
  assert.equal(await kind(s.search('apple', its.as)), 'ok');
  assert.deepEqual([(await listed(s)).used.searches, (await listed(s)).used.full], [n + 1, undefined]);
  t.mock.timers.tick(24 * 3_600_000);
  assert.deepEqual((await listed(s)).used, { searches: 0, texts: 0, bytes: 0 });
});

test("the runner's side of it: told why while the switch is off, no word of a search sent; on, it searches at once; off again, nothing", async (t) => {
  const s = await setup(t);
  await simple(s);
  await report(s, LAPTOP, fine());
  const its = await bruce(s, false);
  let now = Date.now();
  const asked: string[] = [];
  const logs: string[] = [];
  let out = 0;
  const as = <T>(fn: string, f: () => Promise<T>) => (asked.push(fn), out++, f().finally(() => out--));
  const backend = {
    keyed: true,
    search: ({ query, ...a }: { query: string }) => as('search', () => s.search(query, { ...its.reads, ...a })),
    read: ({ threadId, fromSeq, ...a }: { threadId: string; fromSeq: number }) => as('read', () => s.read(threadId, fromSeq, { ...its.reads, ...a })),
    others: () => as('others', () => others(s, its.reads)),
  } as unknown as FarBackend;
  const say = (m: string) => void logs.push(m);
  const far = new ElsewhereSearch({ backend: () => backend, log: { info: say, warn: say, error: say, debug: () => {} } as never, now: () => now });
  // Its ticks over the next five minutes.
  const tick = async () => {
    for (let i = 0; i < 5; i++, now += 60_000) {
      await far.look();
      // What it asks behind a look is answered in its own time: a busy machine's took longer than a fixed wait.
      do await new Promise((r) => setImmediate(r));
      while (out);
    }
  };
  const search = async (held?: Held) => {
    const w = writeElsewhere(await far.search(ASKER, { query: 'apple', mode: 'ranked' }, held), { mode: 'ranked', now: Date.now(), here: () => false, brief: (x) => x, label: (k) => k });
    return [w.list(10, 8000).text, ...w.lines].join('\n');
  };
  const OFF = /^\nOnly this computer was searched: it isn't allowed to search the others, which the user can change on the main computer \(tb runner archive\)\. Anything on other computers may be missing\.$/;
  for (let i = 0; i < 5; i++) assert.match(await search(), OFF);
  assert.ok(asked.length <= 2 && asked.every((x) => x === 'others'), 'asked who shares, and never the search itself');
  await assert.rejects(far.read(ASKER, { threadId: T, fromSeq: 1 }), (e: Error & { cant?: true }) => /isn't on this computer, and other computers' can't be read: it isn't allowed to search the others/.test(e.message) && e.cant === true);
  // Turned on: known within five minutes.
  await its.allow(true);
  await tick();
  assert.match(await search(), /Thread 7 {2}\[on Laptop; /);
  assert.equal((await far.read(ASKER, { threadId: T, fromSeq: 1 }))!.events.length, 2);
  // Held back by something from outside: Convex refuses its search as the main computer's.
  assert.match(await search(async () => 'email'), /this thread is held back by something from outside/);
  await its.allow(false);
  assert.match(await search(), OFF, 'though it knew who shares a moment ago');
  await tick();
  asked.length = 0;
  await tick();
  assert.deepEqual(asked, ['others'], 'once in five minutes of ticks');
  assert.match(await search(), OFF);
  assert.deepEqual(asked, ['others', 'others'], "and an agent's try sets off a look, never a search");
  assert.deepEqual(logs.length, 1, 'a switch that is off is no fault to log');
});

test('Convex hanging holds up nobody on a computer that is not let: at once when that is known, 2 s when nothing was ever heard', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  };
  const hang = () => new Promise<never>(() => {});
  const off = async () => ({ computers: [], notLet: true });
  const sent: string[] = [];
  const make = (others: () => Promise<unknown>) => {
    const backend = { keyed: true, others, search: () => (sent.push('search'), hang()), read: () => (sent.push('read'), hang()) } as unknown as FarBackend;
    return { backend: backend as unknown as Record<string, unknown>, far: new ElsewhereSearch({ backend: () => backend, log: { warn: () => {}, debug: () => {} } as never, now: () => Date.now() }) };
  };
  // How each ended, after so long and no sooner.
  const after = async (far: ElsewhereSearch, ms: number) => {
    let n = 0;
    const said = Promise.all([
      far.search(ASKER, { query: 'x', mode: 'ranked' }).then((e) => (n++, e.kind === 'failed' ? e.failed.why : e.kind)),
      far.read(ASKER, { threadId: T, fromSeq: 0 }).then(() => 'read', (e: Error) => (n++, e.message)),
    ]);
    await settle();
    if (ms) {
      t.mock.timers.tick(ms - 1);
      await settle();
      assert.equal(n, 0);
      t.mock.timers.tick(1);
      await settle();
    }
    assert.equal(n, 2, `both by ${ms} ms`);
    return said;
  };
  const told = make(off);
  await told.far.look();
  await settle();
  told.backend.others = hang;
  for (let i = 0; i < 3; i++) {
    const [search, read] = await after(told.far, 0);
    assert.equal(search, 'notLet');
    assert.match(read!, /it isn't allowed to search the others/);
    t.mock.timers.tick(31_000);
    await settle();
  }
  const [search, read] = await after(make(hang).far, 2000);
  assert.equal(search, 'quiet');
  assert.match(read!, /Convex isn't answering/);
  assert.deepEqual(sent, [], 'nothing of what was asked for went');
});

test('over what it may read with others still on their way says to try again soon', async () => {
  let give = (_: unknown) => {};
  let n = 0;
  const over = () => Promise.reject(Object.assign(new Error('x'), { data: { kind: 'rateLimited', per: 'hour', again: Date.now() } }));
  const backend = { others: async () => ({ computers: [{ name: 'Laptop', shares: true }] }), search: () => (n++ ? over() : new Promise((r) => (give = r))) } as unknown as FarBackend;
  const far = new ElsewhereSearch({ backend: () => backend, log: { warn: () => {}, debug: () => {} } as never, now: () => Date.now() });
  const lines = async () => writeElsewhere(await far.search(ASKER, { query: 'x', mode: 'ranked' }), { mode: 'ranked', now: Date.now(), here: () => false, brief: (x) => x, label: (k) => k }).lines.join('\n');
  const first = far.search(ASKER, { query: 'x', mode: 'ranked' });
  while (!n) await new Promise((r) => setImmediate(r));
  assert.match(await lines(), /read all they may this hour, or too many are running at once: try again in a minute\./);
  give({ hits: [], computers: [], unread: [], leftOut: [], more: false, unsure: 0 });
  await first;
  far.forget();
  (backend as unknown as { search: unknown }).search = over;
  assert.match(await lines(), /read all they may this hour; again from /);
});
