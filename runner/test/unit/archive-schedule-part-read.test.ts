// The archive's index segments put by themselves: threads part read, and cuts
// made or not sent as a period is built.
// How they run it: archive-schedule-rig.ts. In several files as they take minutes
// between them, and a file has 20 at most, however busy the machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { tmpDir } from '../helpers/tmp.ts';
import { MIN, HOUR, A, B, span, TODAY, NOV, user, turnEnd, Thread, openIndex, until, type Runner, using, word, cutTo, heard, flushed, worker, cutsNow, wholeNow, sql, cutAtEach, status } from '../helpers/archive-schedule-rig.ts';

// A thread (A) read to its end and in Convex, now part way through a long stretch more, read slowly; `rest` ends it.
async function partWay(c: Runner) {
  c.threads[A]!.add(c.now(), user('longword'));
  c.threads[B]!.add(c.now(), user('out'), user('stays'));
  await c.uploaded(A);
  await c.uploaded(B);
  await c.pass();
  assert.deepEqual([await c.find('longword'), await c.find('out')], [[TODAY], [TODAY]]);
  c.slowly(true);
  c.threads[A]!.add(c.now(), ...Array.from({ length: 6000 }, (_, i) => user(`${'long words here '.repeat(40)}n${i}`)));
  await c.inner.index.call({ kind: 'update', threads: [{ id: A, cuts: [] }] }, 10_000);
  const part = async () => !(await c.inner.index.call<{ threads: { id: string; whole: boolean }[] }>({ kind: 'uploadState' }, 60_000)).threads.find((t) => t.id === A)!.whole;
  await until(part, 'part read');
  // The schedule goes on, A part read all the while and found after each put.
  const go = async (ms: number, step = 2 * MIN) => {
    const from = c.puts.length;
    for (let t = 0; t < ms; t += step) {
      await c.pass(step, step);
      assert.deepEqual(await c.find('longword'), [TODAY]);
    }
    assert.ok(await part(), 'read too soon to tell');
    return c.puts.slice(from);
  };
  const rest = async () => {
    c.slowly(false);
    for (let i = 0; i < 4000 && (await part()); i++) await new Promise((r) => setTimeout(r, 25));
    await c.uploaded(A);
    await c.pass(40 * MIN);
    assert.deepEqual([await c.find('longword'), await c.find('n5999')], [[TODAY], [TODAY]]);
  };
  // More of B, up in Convex, without waiting for A.
  const say = async (words: string) => {
    c.threads[B]!.add(c.now(), user(words), turnEnd);
    await until(async () => {
      await c.s.range(B, { fromSeq: c.threads[B]!.seq - 1 });
      await c.s.uploadNow();
      return (c.be.stored.get(B)?.throughSeq ?? -1) >= c.threads[B]!.seq;
    }, 'uploaded');
  };
  return { go, rest, say, part };
}

test('S9: a thread part read as the threads are listed again, and as periods are built and put: the schedule goes on, and what Convex had of it is found after every put', () =>
  using({}, async (c) => {
    const { go, rest, say } = await partWay(c);
    await c.inner.index.call({ kind: 'threads', threads: [A, B].map((id) => ({ id, cuts: [] })) }, 10_000);
    await say('beside');
    assert.ok((await go(12 * MIN)).length, 'put meanwhile');
    assert.deepEqual(await c.find('beside'), [TODAY]);
    await rest();
  }));

test('S9: something taken out of a period with a thread part read in it: gone as soon as ever, and that thread still found', () =>
  using({}, async (c) => {
    const { go, rest, part } = await partWay(c);
    c.recs.set(B, { ...c.recs.get(B)!, rewinds: [{ from: 1, to: 1 }] });
    await c.s.range(B, { fromSeq: 2 });
    await until(async () => {
      await c.s.uploadNow();
      return c.be.calls.some((x) => x.startsWith('drop')) && (await part());
    }, 'the drop');
    await go(16 * MIN);
    assert.deepEqual(await c.find('out'), []);
    await rest();
    assert.deepEqual(await c.find('stays'), [TODAY]);
  }));

test('S9: the runner started again with a thread part read: the schedule goes on, and what Convex had of it is found after every put', () =>
  using({}, async (c) => {
    const { go, rest, say } = await partWay(c);
    await c.restart();
    await say('beside');
    assert.ok((await go(14 * MIN)).length, 'put meanwhile');
    assert.deepEqual(await c.find('beside'), [TODAY]);
    await rest();
  }));

for (const [when, how] of [['as it begins', 'not heard of'], ['as it ends', 'heard of']] as const)
    test(`S9: a message cut while its period is built (${when}, ${how}), its thread long to read again: not in what is put`, () =>
      using({}, async (c) => {
        const { say } = await partWay(c);
        await say('more');
        c.advance(15 * MIN);
        const had = c.puts.length;
        const { index } = c.inner;
        const call = index.call;
        index.call = async (ask, ms) => {
          if ((ask as { kind: string }).kind !== 'buildRun') return call(ask, ms);
          index.call = call;
          const answer = when === 'as it ends' ? await call<never>(ask, ms) : undefined;
          cutTo(c, A, 1, 1);
          if (how === 'heard of') heard(c, A);
          return answer ?? call(ask, ms);
        };
        await c.pass();
        assert.ok(c.puts.length > had, 'put all the same');
        assert.equal(await wholeNow(c, A), false, 'read too soon to tell');
        assert.deepEqual([await c.find('longword'), await c.find('more')], [[], [TODAY]]);
        c.slowly(false);
      }));

test("S9: a message cut from a thread part read, whose file then can't be read: gone at the next put, and in no later one", () =>
  using({}, async (c) => {
    const { say } = await partWay(c);
    const { file } = c.threads[A]!;
    fs.renameSync(file, `${file}.was`);
    fs.mkdirSync(file);
    c.slowly(false);
    await until(async () => (await c.inner.index.call<{ failed: number }>({ kind: 'status' }, 60_000)).failed === 1, 'not to be read');
    cutTo(c, A, 1, 1);
    heard(c, A);
    for (let i = 0; i < 6; i++) {
      await say(`beside${i}`);
      await c.pass(20 * MIN);
      assert.deepEqual([await c.find('longword'), await c.find(`beside${i}`)], [[], [TODAY]]);
    }
    assert.equal(await wholeNow(c, A), false);
  }));

test("S9: a cut made while its period is built that can't be sent (its folder's secrets not read): what was built isn't put; its thread is left out till it's sent", () =>
  using({}, async (c) => {
    await word(c, A, 'secretword');
    await c.say(B, 'beside');
    const s = c.s as unknown as { flushIds: (ids: string[]) => Promise<void> };
    const flushIds = s.flushIds.bind(c.s);
    const { index } = c.inner;
    const call = index.call;
    index.call = async (ask, ms) => {
      if ((ask as { kind: string }).kind === 'buildRun' && index.call !== call) {
        index.call = call;
        cutTo(c, A, 1, 1);
        s.flushIds = async (ids) => flushIds(ids.filter((id) => id !== A));
        heard(c, A);
      }
      return call(ask, ms);
    };
    await c.pass();
    assert.deepEqual([await c.find('secretword'), await c.find('beside')], [[], [TODAY]]);
    s.flushIds = flushIds;
    await c.pass(20 * MIN);
    assert.deepEqual(await c.find('secretword'), []);
  }));

test('S9: a message held back as it is posted, just as a build starts: its thread is not put without the rest of its text', () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('november'));
    await c.say(A, 'morning');
    await c.pass(20 * MIN);
    for (const w of ['november', 'morning']) assert.equal((await c.find(w)).length, 1, w);
    // Both of A's periods due again, for B's text.
    c.threads[B]!.add(Date.UTC(2026, 10, 6), user('beside'));
    await c.say(B, 'more');
    // After the look at what was heard, before the snapshot.
    const s = c.s as unknown as { sweepForBuild: () => Promise<void> };
    const sweep = s.sweepForBuild.bind(c.s);
    let times = 0;
    s.sweepForBuild = async () => {
      await sweep();
      if (times++ > 1) return;
      c.threads[A]!.add(c.now(), user(`heldback${times}`));
      cutTo(c, A, c.threads[A]!.seq, c.threads[A]!.seq);
      heard(c, A);
    };
    for (let i = 0; i < 90; i++) {
      await c.pass(MIN, MIN);
      for (const w of ['november', 'morning']) assert.equal((await c.find(w)).length, 1, `${w} after ${i} minutes`);
    }
    assert.ok(times > 2);
    assert.deepEqual(await c.find('beside'), [NOV]);
    assert.deepEqual([await c.find('heldback1'), await c.find('heldback2')], [[], []]);
  }));

test('S9: the same, held back while a build waits to start', () =>
  using({}, async (c) => {
    await c.say(A, 'morning');
    await c.pass(20 * MIN);
    assert.equal((await c.find('morning')).length, 1);
    await c.say(B, 'more');
    // Told once to wait, and one held back in the look after that wait.
    const call = c.inner.index.call;
    let waits = 0;
    c.inner.index.call = (async (ask: { kind: string }, ms: number) => (ask.kind === 'buildStart' && !waits++ ? { wait: 1 } : call(ask, ms))) as typeof call;
    const s = c.s as unknown as { sweepForBuild: () => Promise<void> };
    const sweep = s.sweepForBuild.bind(c.s);
    let backs = 0;
    s.sweepForBuild = async () => {
      await sweep();
      if (!waits || backs++) return;
      c.threads[A]!.add(c.now(), user('heldback'));
      cutTo(c, A, c.threads[A]!.seq, c.threads[A]!.seq);
      heard(c, A);
    };
    c.advance(16 * MIN);
    await c.pass();
    assert.ok(backs > 1);
    assert.deepEqual([await c.find('more'), await c.find('morning'), await c.find('heldback')], [[TODAY], [TODAY], []]);
  }));

test("S9: a list of live segments cut short says nothing of the rest: what is taken out of any period hurries the shared wait", async () => {
  const w = worker();
  const home = tmpDir();
  const db = path.join(home, 'archive-search', 'index.db');
  const t = new Thread(path.join(home, 'threads'), A);
  t.add(Date.now(), user('one'), user('two'));
  const today = (id: string) => ({ id, t0: Date.UTC(2026, 9, 1), t1: Date.UTC(2026, 10, 1), bytes: 1 });
  const free = { recent: 1e12, older: 1e12 };
  try {
    await w.call({ kind: 'values', values: [] });
    const init = async () => {
      let up = await w.call({ kind: 'init', dbFile: db, threadsDir: path.join(home, 'threads') });
      while ((up as { more?: true } | undefined)?.more) up = await w.call({ kind: 'initMore' });
      await w.call({ kind: 'threads', threads: [{ id: A, cuts: [] }] });
      await w.call({ kind: 'confirm', marks: [{ id: A, through: 2, rev: 1, holes: [] }], complete: true });
      await w.call({ kind: 'sent', marks: [[A, 2]] });
    };
    await init();
    const due = async (look?: object) => ((await w.call({ kind: 'buildDue', ...(look ? { look } : {}) })) as { look?: true; due?: object });
    await until(async () => Boolean((await due()).look), 'read');
    const look = (more: boolean) => ({ live: { segments: [today('x')], more }, free, at: Date.now() });
    // A failure of everyone's five times over, 12 minutes ago, then something taken out.
    const fail = () => {
      const d = new DatabaseSync(db, { timeout: 10_000 });
      d.prepare('INSERT OR REPLACE INTO seg_tries(t0, t1, at, fails, dseq) VALUES (-1, NULL, ?, 5, 0)').run(Date.now() - 12 * MIN);
      d.close();
    };
    await due(look(false));
    const cut = { kind: 'catchUp', threadId: A, cuts: [{ from: 1, to: 1 }], maxMs: 5000 };
    await w.call(cut);
    fail();
    assert.deepEqual(await due(), {}, 'not in any it lists');
    const clear = new DatabaseSync(db, { timeout: 10_000 });
    clear.exec('DELETE FROM seg_tries');
    clear.close();
    await due(look(true));
    fail();
    assert.deepEqual(await due(), { look: true }, 'cut short');
    // Nor once one of those it did list is put (no build here has ended: it says so, having heard what's live).
    await w.call({ kind: 'buildDone', buildSeq: 0, live: [today('x')], more: true }).catch(() => undefined);
    fail();
    assert.deepEqual(await due(), { look: true }, 'a put after it');
    const again = new DatabaseSync(db, { timeout: 10_000 });
    again.exec('DELETE FROM seg_tries');
    again.close();
    await due(look(false));
    fail();
    assert.deepEqual(await due(), {});
    await w.call({ kind: 'putUnsure' });
    assert.deepEqual(await due(), { look: true }, 'a put with no answer');
    await due(look(false));
    fail();
    assert.deepEqual(await due(), {});
    await init();
    await until(async () => Boolean((await due()).look), 'the index opened again');
  } finally {
    await w.close();
  }
});

test("S9: a cut the index can't take out of its rows: its thread is left out whole, and noted; once it can, all but the cut is back", () =>
  using({}, async (c) => {
    c.threads[A]!.add(c.now(), user('secretword'), user('stays'));
    await c.uploaded(A);
    await c.say(B, 'beside');
    await c.pass();
    const db = () => new DatabaseSync(path.join(c.home, 'archive-search', 'index.db'), { timeout: 10_000 });
    const run = (sql: string) => {
      const d = db();
      d.exec(sql);
      d.close();
    };
    run("CREATE TRIGGER no BEFORE DELETE ON rows BEGIN SELECT RAISE(ABORT, 'no'); END");
    cutTo(c, A, 1, 1);
    heard(c, A);
    await flushed(c);
    c.threads[B]!.add(c.now(), user('more'), turnEnd);
    await until(async () => {
      await c.s.range(B, { fromSeq: c.threads[B]!.seq - 1 });
      await c.s.uploadNow();
      return (c.be.stored.get(B)?.throughSeq ?? -1) >= c.threads[B]!.seq;
    }, 'uploaded');
    await c.pass(15 * MIN);
    assert.deepEqual([await c.find('secretword'), await c.find('stays'), await c.find('more')], [[], [], [TODAY]]);
    const d = db();
    assert.deepEqual(d.prepare('SELECT id FROM left_out').all().map((r) => (r as { id: string }).id), [A]);
    d.close();
    assert.ok(c.said.some((m) => m.includes('taking what was cut out of a thread failed')));
    // Listed again every ten minutes: nothing's built again for it, and it's said for what it is.
    const built = c.builds();
    for (let i = 0; i < 36; i++) {
      await c.inner.index.call({ kind: 'threads', threads: [A, B].map((id) => ({ id, cuts: cutsNow(c, id) })) }, 10_000);
      await c.pass(10 * MIN, 10 * MIN);
    }
    assert.ok(c.builds() - built <= 3, `${c.builds() - built} builds`);
    const { leftOut } = await c.inner.index.call<{ leftOut: { held: string[]; cut: { ids: string[] } } }>({ kind: 'indexState' }, 60_000);
    assert.deepEqual([leftOut.held, leftOut.cut.ids], [[], [A]]);
    assert.equal((await status(c)).leftOut.cut?.n, 1);
    run('DROP TRIGGER no');
    c.advance(HOUR);
    await c.inner.index.call({ kind: 'threads', threads: [A, B].map((id) => ({ id, cuts: cutsNow(c, id) })) }, 10_000);
    await c.uploaded(A);
    await c.pass(20 * MIN);
    assert.deepEqual([await c.find('secretword'), await c.find('stays')], [[], [TODAY]]);
  }));

test("S9: a cut the index couldn't take out as a build started, and could by its end: what's put has the rest of its thread", () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('stays'));
    await c.uploaded(A);
    await c.pass(20 * MIN);
    assert.deepEqual(await c.find('stays'), [NOV]);
    const run = (sql: string) => {
      const d = new DatabaseSync(path.join(c.home, 'archive-search', 'index.db'), { timeout: 10_000 });
      d.exec(sql);
      d.close();
    };
    run(`CREATE TRIGGER no BEFORE UPDATE OF cuts ON threads WHEN NEW.id = '${A}' BEGIN SELECT RAISE(ABORT, 'no'); END`);
    // One held back as it's posted: it takes out no row, so nothing else says the index changed.
    c.threads[A]!.add(c.now(), user('secretword'));
    cutTo(c, A, 2, 2);
    heard(c, A);
    await flushed(c);
    c.threads[B]!.add(Date.UTC(2026, 10, 6), user('more'), turnEnd);
    await until(async () => {
      await c.s.range(B, { fromSeq: c.threads[B]!.seq - 1 });
      await c.s.uploadNow();
      return (c.be.stored.get(B)?.throughSeq ?? -1) >= c.threads[B]!.seq;
    }, 'uploaded');
    const call = c.inner.index.call;
    let on = true;
    let t0 = 0;
    c.inner.index.call = (async (ask: { kind: string; t0?: number }, ms: number) => {
      if (ask.kind === 'buildStart') t0 = ask.t0!;
      if (t0 === Date.UTC(2026, 10, 1) && ask.kind === 'buildEnd' && on) (run('DROP TRIGGER no'), (on = false));
      return call(ask, ms);
    }) as typeof call;
    for (let i = 0; i < 90; i++) {
      await c.pass(MIN, MIN);
      assert.deepEqual(await c.find('stays'), [NOV], `after ${i} minutes`);
    }
    assert.ok(!on);
    assert.deepEqual([await c.find('secretword'), await c.find('more')], [[], [NOV]]);
  }));

test("S9: that Convex lists only some of what's live is told to the index with a put", () =>
  using({}, async (c) => {
    c.threads[A]!.add(Date.UTC(2026, 10, 5), user('november'));
    await c.say(A, 'today');
    await c.pass(20 * MIN);
    c.threads[A]!.add(Date.UTC(2026, 10, 6), user('later'));
    await c.uploaded(A);
    const { segments } = await c.cs.live();
    c.cs.hooks.live = () => ({ answer: { segments, more: true } as never });
    const asks: { kind: string; more?: true }[] = [];
    const call = c.inner.index.call;
    c.inner.index.call = (async (ask: { kind: string }, ms: number) => (asks.push(ask), call(ask, ms))) as typeof call;
    await c.pass(2 * HOUR, 10 * MIN);
    // The first of them go by what it listed before.
    assert.equal(asks.findLast((a) => a.kind === 'buildDone')?.more, true);
  }));

// What the runner sends every ten minutes: all its threads, with their cuts.
const listing = (c: Runner) => c.inner.index.call({ kind: 'threads', threads: [A, B].map((id) => ({ id, cuts: cutsNow(c, id) })) }, 10_000);
const notes = (c: Runner) => {
  const d = new DatabaseSync(path.join(c.home, 'archive-search', 'index.db'), { timeout: 10_000 });
  const all = d.prepare('SELECT why FROM left_out').all().map((r) => (r as { why: number }).why);
  d.close();
  return all;
};
const ENDS: [string, (c: Runner) => Promise<void>][] = [
  ['applied as a build starts', async (c) => {
    await c.say(B, 'today');
    const call = c.inner.index.call;
    let on = true;
    c.inner.index.call = (async (ask: { kind: string }, ms: number) => {
      if (ask.kind === 'buildStart' && on) (sql(c, 'DROP TRIGGER no'), (on = false));
      return call(ask, ms);
    }) as typeof call;
  }],
  ['taken back', async (c) => {
    // Its rows are as they should be, so nothing of it is sent again.
    c.recs.set(A, { ...c.recs.get(A)!, rewinds: [] });
    heard(c, A);
    await flushed(c);
    sql(c, 'DROP TRIGGER no');
    await c.uploaded(A);
  }],
  // None of these has another build due, so only the listing tries.
  ['applied as the threads are listed', async (c) => {
    sql(c, 'DROP TRIGGER no');
    await listing(c);
  }],
  ['applied, and clearing its note fails the first time', async (c) => {
    sql(c, "CREATE TRIGGER stay BEFORE DELETE ON left_out BEGIN SELECT RAISE(ABORT, 'no'); END; DROP TRIGGER no");
    await listing(c);
    assert.equal(notes(c).length, 1);
    sql(c, 'DROP TRIGGER stay');
    await listing(c);
  }],
  ['applied by a read, and clearing its note fails the first time', async (c) => {
    sql(c, "CREATE TRIGGER stay BEFORE DELETE ON left_out BEGIN SELECT RAISE(ABORT, 'no'); END; DROP TRIGGER no");
    await c.uploaded(A);
    assert.equal(notes(c).length, 1);
    sql(c, 'DROP TRIGGER stay');
    await listing(c);
  }],
  ["applied by a read that then can't open the file", async (c) => {
    fs.renameSync(c.threads[A]!.file, `${c.threads[A]!.file}.was`);
    fs.mkdirSync(c.threads[A]!.file);
    sql(c, 'DROP TRIGGER no');
    heard(c, A);
    await flushed(c);
    await listing(c);
  }],
  ['applied before a restart, its note left', async (c) => {
    sql(c, `DROP TRIGGER no; UPDATE threads SET cuts = '[{"from":2,"to":2}]' WHERE id = '${A}'`);
    await c.restart();
    await listing(c);
  }],
];
for (const [how, end] of ENDS)
  test(`S9: left out of a period its cut isn't in, a thread is built into it again once the cut is ${how}`, () =>
    using({}, async (c) => {
      c.threads[A]!.add(Date.UTC(2026, 10, 5), user('stays'));
      await c.uploaded(A);
      await c.pass(20 * MIN);
      assert.deepEqual(await c.find('stays'), [NOV]);
      sql(c, `CREATE TRIGGER no BEFORE UPDATE OF cuts ON threads WHEN NEW.id = '${A}' BEGIN SELECT RAISE(ABORT, 'no'); END`);
      c.threads[A]!.add(c.now(), user('secretword'));
      cutTo(c, A, 2, 2);
      heard(c, A);
      await flushed(c);
      c.threads[B]!.add(Date.UTC(2026, 10, 6), user('more'), turnEnd);
      await until(async () => {
        await c.s.range(B, { fromSeq: c.threads[B]!.seq - 1 });
        await c.s.uploadNow();
        return (c.be.stored.get(B)?.throughSeq ?? -1) >= c.threads[B]!.seq;
      }, 'uploaded');
      await c.pass(HOUR, 10 * MIN);
      assert.deepEqual([await c.find('more'), await c.find('stays'), notes(c).length], [[NOV], [], 1]);
      await end(c);
      await c.pass(3 * HOUR, 10 * MIN);
      assert.deepEqual([await c.find('more'), await c.find('stays'), notes(c)], [[NOV], [NOV], []]);
      assert.deepEqual(await c.find('secretword'), how === 'taken back' ? [TODAY] : []);
    }));

for (const how of ['', ', nor its hours marked the first time'])
  test(`S9: a word whose cut the index can't take out${how} is out of Convex all the same, with nothing else said; said in tb status, and built for only once`, () =>
    using({}, async (c) => {
      const seq = await word(c, A, 'secretword');
      await c.pass();
      assert.deepEqual(await c.find('secretword'), [TODAY]);
      sql(c, "CREATE TRIGGER no BEFORE DELETE ON rows BEGIN SELECT RAISE(ABORT, 'no'); END");
      if (how) sql(c, "CREATE TRIGGER nor BEFORE INSERT ON dirt_hour BEGIN SELECT RAISE(ABORT, 'no'); END");
      cutTo(c, A, seq, seq);
      heard(c, A);
      await flushed(c);
      await listing(c);
      if (how) {
        sql(c, 'DROP TRIGGER nor');
        await listing(c);
      }
      // Before any build has gone without it, as well.
      const now = async () => ((x) => [x.cut?.n, x.unread.n])((await status(c)).leftOut);
      assert.deepEqual([notes(c), await now()], [[], [1, 0]]);
      const d = new DatabaseSync(path.join(c.home, 'archive-search', 'index.db'), { timeout: 10_000 });
      assert.deepEqual(d.prepare('SELECT DISTINCT kind FROM dirt_hour').all().map((r) => (r as { kind: string }).kind), ['drop']);
      d.close();
      await c.pass(20 * MIN, MIN);
      assert.deepEqual(await c.find('secretword'), []);
      assert.deepEqual([notes(c).length, await now()], [1, [1, 0]]);
      const built = c.builds();
      for (let i = 0; i < 36; i++) {
        await listing(c);
        await c.pass(10 * MIN, 10 * MIN);
      }
      assert.ok(c.builds() - built <= 3, `${c.builds() - built} builds`);
      sql(c, 'DROP TRIGGER no');
      // Said no more once it's in, by the listing or by a read before that.
      if (how) await c.uploaded(A);
      else await listing(c);
      assert.deepEqual([notes(c), (await status(c)).leftOut.cut?.n], [[], 0]);
    }));

test('S9: a note of a thread left out for a cut is one an older runner ends too, and this one never ends as a held one', () => {
  const o = openIndex();
  const t = new Thread(o.threadsDir, A);
  t.add(Date.UTC(2026, 10, 5), user('x'));
  o.catchUp(A);
  o.index.noteSent(A, 1);
  o.index.confirm([{ id: A, through: 1, rev: 1, holes: [] }]);
  const nov = o.index.periods().find((p) => span(p) === NOV)!;
  const why = () => o.index.db.prepare('SELECT why FROM left_out').all().map((r) => (r as { why: number }).why);
  const only = new Set([A]);
  const none = new Set<string>();
  const OLDER = 2;
  o.index.buildSnapshot([nov], none, only);
  assert.ok(why()[0]! & OLDER);
  o.index.leftOutOver('held', [A]);
  assert.equal(why().length, 1);
  assert.deepEqual([o.index.leftOut().held, o.index.leftOut().cut.ids], [[], [A]]);
  // Both: each ends on its own.
  o.index.buildSnapshot([nov], only, none);
  assert.deepEqual([o.index.leftOut().held, o.index.leftOut().cut.ids], [[A], [A]]);
  o.index.leftOutOver('cut', [A]);
  assert.deepEqual([o.index.leftOut().held, o.index.leftOut().cut.ids], [[A], []]);
  assert.ok(why()[0]! & OLDER);
  o.index.leftOutOver('held', [A]);
  assert.deepEqual(why(), []);
  // One an older runner wrote is a held one's; what it leaves of this one's is ended as what it was.
  for (const [was, over] of [[2, 'held'], [4, 'cut'], [8, 'held']] as const) {
    o.index.db.prepare('INSERT INTO left_out VALUES (?, ?, ?, ?)').run(A, nov.t0, nov.t1, was);
    o.index.leftOutOver(over === 'held' ? 'cut' : 'held', [A]);
    assert.equal(why().length, 1);
    o.index.leftOutOver(over, [A]);
    assert.deepEqual(why(), []);
  }
  o.index.close();
});

test("S9: a cut the index can take out only by a build's end, of a thread with nothing in its period, doesn't make it go again", () =>
  using({}, async (c) => {
    await c.say(A, 'morning');
    await c.pass(20 * MIN);
    c.threads[B]!.add(Date.UTC(2026, 10, 6), user('more'), turnEnd);
    await c.uploaded(B);
    sql(c, "CREATE TRIGGER no BEFORE UPDATE OF cuts ON threads BEGIN SELECT RAISE(ABORT, 'no'); END");
    // Past its end: a row taken out ends a build under way, whoever's it was.
    cutTo(c, A, 1000, 1000);
    heard(c, A);
    await flushed(c);
    const call = c.inner.index.call;
    const november: string[] = [];
    let on = false;
    c.inner.index.call = (async (ask: { kind: string; t0?: number }, ms: number) => {
      if (ask.kind === 'buildStart') on = ask.t0 === Date.UTC(2026, 10, 1);
      if (on && /^build(Start|End|Cancel)$/.test(ask.kind)) november.push(ask.kind);
      if (on && ask.kind === 'buildEnd') sql(c, 'DROP TRIGGER IF EXISTS no');
      return call(ask, ms);
    }) as typeof call;
    await c.pass(2 * HOUR);
    assert.deepEqual([await c.find('more'), november], [[NOV], ['buildStart', 'buildEnd']]);
  }));

test("S9: a cut not sent as a build starts, of a thread with nothing in its period, doesn't make it go again", () =>
  using({}, async (c) => {
    await c.say(A, 'morning');
    await c.pass(20 * MIN);
    c.threads[B]!.add(Date.UTC(2026, 10, 6), user('more'), turnEnd);
    await c.uploaded(B);
    cutAtEach(c);
    const call = c.inner.index.call;
    let starts = 0;
    c.inner.index.call = (async (ask: { kind: string; t0?: number }, ms: number) => {
      if (ask.kind === 'buildStart' && ask.t0 === Date.UTC(2026, 10, 1)) starts++;
      return call(ask, ms);
    }) as typeof call;
    await c.pass(2 * HOUR);
    assert.deepEqual([await c.find('more'), starts], [[NOV], 1]);
  }));

test("S9: with marks of more threads in Convex than are read, a build to put says so, not that it's a minute's wait", () =>
  using({}, async (c) => {
    await c.say(A, 'morning');
    const { api } = c.be;
    let page = 0;
    const marks = async () => ({ ...(await api.marks()), marks: [{ threadId: `t${page++}`, throughSeq: 1 }], next: 'more' });
    Object.defineProperty(c.be, 'api', { value: { ...api, marks } });
    await c.s.close();
    sql(c, "DELETE FROM meta WHERE key = 'marks'");
    await c.restart();
    await until(async () => (await c.s.uploadNow(), page >= 400), 'the marks asked for');
    assert.deepEqual(await c.s.build({ upload: true }), { failed: 'nothing can be put: Convex holds text of more threads than are read here (400)' });
  }));
