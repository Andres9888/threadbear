// The runner's side of stage 3's index segments: the periods
// (archive-periods.ts), what Convex holds as the index records it
// (ArchiveIndex.confirm), the periods each cause touches, and `ze`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers/tmp.ts';
import { ArchiveIndex } from '../../src/archive-index.ts';
import { periodOf, plan, UNDATED_END } from '../../src/archive-periods.ts';
import { KnownValues } from '../../src/secret-values.ts';
import { redactSecrets } from '../../src/redaction.ts';

const NOW = Date.UTC(2026, 11, 19, 15, 30);
const A = '11111111-aaaa-4000-8000-000000000001';
const B = '22222222-bbbb-4000-8000-000000000002';
const SECRET = 'Zq7xW9pL2mN4vB8kR3tY';

type Ev = Record<string, unknown> & { type: string };
class Thread {
  seq = 0;
  readonly file: string;
  constructor(dir: string, id: string) {
    fs.mkdirSync(path.join(dir, id, 'blobs'), { recursive: true });
    this.file = path.join(dir, id, 'events.ndjson');
  }
  // Each event a day apart from `from`, unless it says its own ts.
  add(from: number, ...evs: Ev[]): number {
    for (const e of evs) {
      this.seq++;
      fs.appendFileSync(this.file, JSON.stringify({ seq: this.seq, ts: new Date(from + this.seq * 86_400_000).toISOString(), ...e }) + '\n');
    }
    return this.seq;
  }
}
const user = (text: string): Ev => ({ type: 'user.message', text, images: [] });

function open(o: { values?: string[]; holdMs?: number; dbFile?: string; threadsDir?: string; clock?: { t: number } } = {}) {
  const home = tmpDir();
  const threadsDir = o.threadsDir ?? path.join(home, 'threads');
  const dbFile = o.dbFile ?? path.join(home, 'index.db');
  const known = new KnownValues({ env: {}, folders: false });
  known.adopt(o.values ?? []);
  const clock = o.clock ?? { t: NOW };
  const index = new ArchiveIndex({
    dbFile,
    threadsDir,
    holdMs: o.holdMs ?? 0,
    clock: () => clock.t,
    scrub: (t) => redactSecrets(known.mask(t)).text,
    mask: (t, b, a) => known.maskBetween(t, b, a),
  });
  index.noteValues(known.values());
  const catchUp = (id: string) => {
    while (!index.catchUp(id, [], 1000).done);
  };
  return { home, threadsDir, dbFile, index, known, catchUp, clock };
}

// As piece B records a put: every period clean (nothing else clears dirt).
const clean = (index: ArchiveIndex) => index.db.exec('UPDATE periods SET dirty = 0');
const dirty = (index: ArchiveIndex) => index.dirtyPeriods().map((p) => new Date(p.t0).toISOString().slice(0, 10));

test("periods: undated before 2024, closed months, this month's closed week blocks, the open block, today; -5, 0 and the future land in undated, undated and today", () => {
  const p = plan(NOW);
  const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString().slice(0, 10));
  assert.deepEqual(p[0], { t0: 0, t1: UNDATED_END });
  assert.deepEqual([iso(p[1]!.t0), iso(p[1]!.t1)], ['2024-01-01', '2024-02-01']);
  assert.deepEqual(
    p.slice(-4).map((x) => [iso(x.t0), iso(x.t1)]),
    [
      ['2026-12-01', '2026-12-08'],
      ['2026-12-08', '2026-12-15'],
      ['2026-12-15', '2026-12-19'],
      ['2026-12-19', null],
    ],
  );
  assert.equal(p.length, 1 + 35 + 3 + 1, 'undated, 35 months, two closed blocks and the open one, today');
  for (let i = 1; i < p.length; i++) assert.equal(p[i]!.t0, p[i - 1]!.t1, 'no gaps, no overlaps');
  assert.equal(periodOf(p, -5).t0, 0);
  assert.equal(periodOf(p, 0).t0, 0);
  assert.equal(periodOf(p, NOW + 400 * 86_400_000).t1, null);
  // The first of a month: no blocks, last month closed. A block's first day: the block before is closed, none open.
  assert.deepEqual(plan(Date.UTC(2026, 11, 1, 9)).slice(-2).map((x) => iso(x.t0)), ['2026-11-01', '2026-12-01']);
  assert.deepEqual(plan(Date.UTC(2026, 11, 29, 9)).slice(-2).map((x) => [iso(x.t0), iso(x.t1)]), [['2026-12-22', '2026-12-29'], ['2026-12-29', null]]);
});

test('marks read before the rows are in, a build in between: the rows going in at or below the mark touch their periods', () => {
  const { index, threadsDir, catchUp } = open();
  index.confirm([{ id: A, through: 3, rev: 1 }]);
  assert.deepEqual(dirty(index), [], 'no rows yet: nothing to touch');
  const t = new Thread(threadsDir, A);
  t.add(Date.UTC(2026, 9, 1), user('one'), user('two'), user('three'), user('four'), user('five'));
  catchUp(A);
  // Seqs 1 to 3 (October 2nd to 4th) are what Convex holds: October's touched; 4 and 5 are past the mark.
  assert.deepEqual(dirty(index), ['2026-10-01']);
  clean(index);
  t.add(Date.UTC(2026, 11, 10), user('six'));
  catchUp(A);
  assert.deepEqual(dirty(index), [], 'past the mark: nothing Convex holds yet');
});

test("a thread's file read again (a new n): what Convex holds stays, and the delete and the inserts touch", () => {
  const { index, threadsDir, catchUp } = open();
  const t = new Thread(threadsDir, A);
  t.add(Date.UTC(2026, 9, 1), user('one'), user('two'));
  catchUp(A);
  index.confirm([{ id: A, through: 2, rev: 4 }]);
  clean(index);
  const n = (index.db.prepare('SELECT n FROM threads WHERE id = ?').get(A) as { n: number }).n;
  // Rewritten under it: another file, its first events another day.
  fs.writeFileSync(`${t.file}.tmp`, '');
  fs.renameSync(`${t.file}.tmp`, t.file);
  t.seq = 0;
  t.add(Date.UTC(2026, 10, 1), user('one again'), user('two again'));
  catchUp(A);
  assert.notEqual((index.db.prepare('SELECT n FROM threads WHERE id = ?').get(A) as { n: number }).n, n);
  assert.deepEqual(index.confirmedOf(A), { through: 2, rev: 4, holes: [] });
  assert.deepEqual(dirty(index), ['2026-10-01', '2026-11-01'], "the old rows' month (deleted) and the new ones' (inserted)");
});

test('a thread gone from a complete marks read goes to -1, touching all it held; a read cut off lowers nothing', () => {
  const { index, threadsDir, catchUp } = open();
  new Thread(threadsDir, A).add(Date.UTC(2026, 9, 1), user('one'), user('two'));
  new Thread(threadsDir, B).add(Date.UTC(2026, 10, 1), user('three'));
  catchUp(A);
  catchUp(B);
  index.confirm([
    { id: A, through: 2, rev: 1 },
    { id: B, through: 1, rev: 2 },
  ]);
  clean(index);
  index.confirm([{ id: B, through: 1, rev: 2 }]);
  assert.equal(index.confirmedOf(A)!.through, 2, 'not every mark read: says nothing of A');
  index.confirm([{ id: B, through: 1, rev: 2 }], { complete: true });
  assert.equal(index.confirmedOf(A)!.through, -1);
  assert.deepEqual(dirty(index), ['2026-10-01']);
});

test('holes changing touch the seqs whose state changed; a rev past the one known touches all it holds; the same answer again touches nothing', () => {
  const { index, threadsDir, catchUp } = open();
  new Thread(threadsDir, A).add(Date.UTC(2026, 6, 1), ...Array.from({ length: 70 }, (_, i) => user(`event ${i}`)));
  catchUp(A);
  index.confirm([{ id: A, through: 70, rev: 5 }]);
  clean(index);
  index.confirm([{ id: A, through: 70, rev: 5 }]);
  assert.deepEqual(dirty(index), []);
  // Seqs 33 to 35 (August 2nd to 4th) become a hole.
  index.confirm([{ id: A, through: 70, rev: 5, holes: [{ from: 33, to: 35 }] }]);
  assert.deepEqual(dirty(index), ['2026-08-01']);
  clean(index);
  // Mixed now (two joined): its state changed again.
  index.confirm([{ id: A, through: 70, rev: 5, holes: [{ from: 33, to: 35, mixed: true }] }]);
  assert.deepEqual(dirty(index), ['2026-08-01']);
  clean(index);
  // A rev this runner doesn't know of (a re-send it never heard about): everything up to the mark.
  index.confirm([{ id: A, through: 70, rev: 9, holes: [{ from: 33, to: 35, mixed: true }] }]);
  assert.deepEqual(dirty(index), ['2026-07-01', '2026-08-01', '2026-09-01']);
});

test('a lost dropText(T, 0) answer, then the same stretch sent again to the same mark: touched by the ok, and by the rev on a marks read', () => {
  const { index, threadsDir, catchUp } = open();
  new Thread(threadsDir, A).add(Date.UTC(2026, 9, 1), user('one'), user('two'), user('three'));
  catchUp(A);
  index.confirm([{ id: A, through: 3, rev: 1 }]);
  clean(index);
  // The drop's answer never came: the index still says 3. The re-send's ok says 3 again.
  index.confirm([{ id: A, through: 3, rev: 2 }], { stretch: { id: A, from: 0, to: 3 } });
  assert.deepEqual(dirty(index), ['2026-10-01'], 'by the ok, though the mark is where it was');
  clean(index);
  // Or that answer lost too: the next marks read sees its rev.
  index.confirm([{ id: A, through: 3, rev: 3 }]);
  assert.deepEqual(dirty(index), ['2026-10-01'], 'by the rev');
});

test("a row is known clean of the values known as it went in (`ze`), unless one was gone then", () => {
  const { index, threadsDir, catchUp } = open({ values: [SECRET] });
  new Thread(threadsDir, A).add(Date.UTC(2026, 9, 1), user(`key ${SECRET}`));
  catchUp(A);
  const ze = () => (index.db.prepare('SELECT ze FROM rows ORDER BY id').all() as { ze: number }[]).map((r) => r.ze);
  assert.deepEqual(ze(), [index.valuesEpoch()]);
  // A value gone (held for a while at a start): a row in now is known clean of nothing.
  const held = open({ values: [SECRET], holdMs: 60_000 });
  held.index.close();
  const again = open({ dbFile: held.dbFile, threadsDir: held.threadsDir, holdMs: 60_000 });
  new Thread(held.threadsDir, B).add(Date.UTC(2026, 9, 1), user('later'));
  again.catchUp(B);
  assert.deepEqual((again.index.db.prepare('SELECT ze FROM rows').all() as { ze: number }[]).map((r) => r.ze), [0]);
});

test('an index from before stage 3 opens without a rebuild: rows keep their text, `ze` 0, the new tables made', () => {
  const { index, threadsDir, catchUp, dbFile } = open();
  new Thread(threadsDir, A).add(Date.UTC(2026, 9, 1), user('one'));
  catchUp(A);
  // As stage 2 left it.
  index.db.exec('DROP INDEX rows_ts; DROP TABLE confirmed; DROP TABLE nums; DROP TABLE periods; ALTER TABLE rows DROP COLUMN ze');
  index.close();
  const { index: again } = open({ dbFile, threadsDir });
  assert.deepEqual((again.db.prepare('SELECT ze FROM rows').all() as { ze: number }[]).map((r) => r.ze), [0]);
  assert.ok(again.db.prepare("SELECT 1 AS x FROM sqlite_master WHERE name = 'rows_ts'").get());
  assert.equal(again.search({ query: 'one' }).threads.length, 1, 'not built again');
});
