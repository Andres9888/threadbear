// The runner's side of stage 3's index segments: the periods
// (archive-periods.ts), what Convex holds as the index records it
// (ArchiveIndex.confirm), the periods each cause touches, and `ze`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers/tmp.ts';
import { ArchiveIndex, isLeftOutNote, leftOutNote, type Confirm } from '../../src/archive-index.ts';
import { buildDir, SegmentBuild, type BuildResult, type PeriodBuilt } from '../../src/archive-build.ts';
import { partsReader, SegmentReader, segmentTokens } from '../../src/archive-segment.ts';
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

function open(o: { values?: string[]; holdMs?: number; dbFile?: string; threadsDir?: string; clock?: { t: number }; scrub?: (t: string) => string } = {}) {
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
    now: () => clock.t,
    scrub: o.scrub ?? ((t) => redactSecrets(known.mask(t)).text),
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

// ---- the build (archive-build.ts)

const C = '33333333-cccc-4000-8000-000000000003';
const NUMS: Record<string, number> = { [A]: 1, [B]: 2 };

// What the upload's answers do: `sent` as it went up, then Convex's mark.
function held(index: ArchiveIndex, marks: Confirm[]): void {
  for (const m of marks) index.noteSent(m.id, m.through);
  index.confirm(marks);
}

type Built = { r: BuildResult; dir: string; keep: string; buildGen: number };
// A build as the worker runs it, a slice of `sliceMs` at a time (0: one piece
// of work a slice), `between` after each; the segments kept to read back.
function build(index: ArchiveIndex, dbFile: string, o: { at?: number; nums?: Record<string, number>; sliceMs?: number; between?: (slice: number) => void } = {}): Built {
  const periods = o.at !== undefined ? [periodOf(plan(NOW), o.at)] : index.dirtyPeriods().map((p) => ({ t0: p.t0, t1: p.t1 }));
  const snap = index.buildSnapshot(periods);
  if ('wait' in snap) throw new Error(`held for ${snap.wait} ms`);
  for (const p of snap.periods) for (const t of p.threads) t.num ??= (o.nums ?? NUMS)[t.id];
  const keep = path.join(tmpDir(), 'kept');
  const dir = buildDir(dbFile);
  const b = new SegmentBuild(index, snap, { dir, runnerId: 'laptop000001', keep });
  for (let i = 0; ; i++) {
    const r = b.step(o.sliceMs ?? 1000);
    if (r) return { r, dir, keep, buildGen: snap.buildGen };
    o.between?.(i);
  }
}
const periodsOf = (r: BuildResult): PeriodBuilt[] => {
  assert.ok('periods' in r, JSON.stringify(r));
  return r.periods;
};
async function reader(keep: string, t0: number): Promise<SegmentReader> {
  return SegmentReader.open(
    partsReader(async (part, start, end) => {
      const f = fs.readFileSync(path.join(keep, `${t0}.${part}`));
      return new Uint8Array(f.subarray(start, end));
    }),
  );
}
// Each posting as "num:seq".
async function hits(seg: SegmentReader, word: string): Promise<string[]> {
  const p = await seg.lookup(word);
  return p ? [...p.hi].map((hi, i) => `${hi}:${Math.floor(p.lo[i]! / 256)}`) : [];
}
const maxZe = (index: ArchiveIndex) => (index.db.prepare('SELECT max(ze) AS z FROM rows').get() as { z: number }).z;

test("a build takes only what Convex holds: up to the mark, no plain hole (a mixed one is in), no private thread, none without a number; its files go", async () => {
  const { index, threadsDir, catchUp, dbFile } = open();
  const OCT = Date.UTC(2026, 9, 1);
  new Thread(threadsDir, A).add(OCT, user('alpha one'), user('bravo two'), user('charlie three'), user('delta four'), user('echo five'));
  new Thread(threadsDir, B).add(OCT, user('foxtrot private'));
  new Thread(threadsDir, C).add(OCT, user('golf numberless'));
  for (const id of [A, B, C]) catchUp(id);
  held(index, [
    { id: A, through: 4, rev: 1, holes: [{ from: 2, to: 2 }, { from: 3, to: 3, mixed: true }] },
    { id: B, through: 1, rev: 1 },
    { id: C, through: 1, rev: 1 },
  ]);
  index.exclude(B);
  const { r, dir, keep, buildGen } = build(index, dbFile, { sliceMs: 0 });
  const [oct] = periodsOf(r);
  assert.equal(periodsOf(r).length, 1);
  assert.deepEqual([oct!.t0, oct!.threads, oct!.noNum], [OCT, 2, 1], 'A, and C left out with no number; B gone with its rows');
  assert.ok(!fs.existsSync(dir), 'the temporary files went');
  assert.ok(fs.existsSync(path.join(keep, `${OCT}.0`)));
  const seg = await reader(keep, OCT);
  assert.deepEqual(await hits(seg, 'alpha'), ['1:1']);
  assert.deepEqual(await hits(seg, 'bravo'), [], 'in a plain hole');
  assert.deepEqual(await hits(seg, 'charlie'), ['1:3'], 'a mixed hole may hold it');
  assert.deepEqual(await hits(seg, 'delta'), ['1:4']);
  assert.deepEqual(await hits(seg, 'echo'), [], 'past the mark');
  assert.deepEqual(await hits(seg, 'foxtrot'), []);
  assert.deepEqual(await hits(seg, 'golf'), []);
  // Exact search equals a scan of what went in.
  const rows = index.db.prepare('SELECT id, z FROM rows WHERE id >> 32 = (SELECT n FROM threads WHERE id = ?) ORDER BY id').all(A) as { id: number; z: Uint8Array }[];
  for (const word of ['one', 'two', 'three', 'four', 'five']) {
    const scan = rows
      .filter((x) => [1, 3, 4].includes(Math.floor((x.id % 2 ** 32) / 256)) && segmentTokens(index.rowText(x.id, x.z).raw).includes(word))
      .map((x) => `1:${Math.floor((x.id % 2 ** 32) / 256)}`);
    assert.deepEqual(await hits(seg, word), scan, word);
  }
  assert.ok(maxZe(index) <= buildGen);
  assert.deepEqual(dirty(index), ['2026-10-01'], "thrown away (piece B records a put): still dirty");
});

test('values changing between two slices stop the build: nothing kept, and no `ze` above the build\'s epoch', () => {
  const { index, threadsDir, catchUp, dbFile, known } = open({ values: [SECRET] });
  new Thread(threadsDir, A).add(Date.UTC(2026, 9, 1), ...Array.from({ length: 600 }, (_, i) => user(`row ${i} words`)));
  catchUp(A);
  held(index, [{ id: A, through: 600, rev: 1 }]);
  // Rows with ze 0 (from before stage 3), so the build masks and stamps them.
  index.db.exec('UPDATE rows SET ze = 0');
  const LATER = 'Pw4nX8qL3zT6vK9mB2rY';
  const { r, dir, keep, buildGen } = build(index, dbFile, {
    sliceMs: 0,
    between: (i) => {
      if (i !== 1) return;
      known.adopt([SECRET, LATER]);
      index.noteValues(known.values());
    },
  });
  assert.ok('aborted' in r, JSON.stringify(r));
  assert.ok(!fs.existsSync(dir) && !fs.existsSync(keep));
  assert.ok(maxZe(index) <= buildGen);
  assert.ok((index.db.prepare('SELECT count(*) AS c FROM rows WHERE ze = ?').get(buildGen) as { c: number }).c > 0, 'the rows masked before it stopped are stamped, at the epoch they were masked with');
  assert.ok(index.valuesEpoch() > buildGen);
});

test('a value gone at a start holds the build; once forgotten it builds; back again, the rows a build found clean are masked for it', async () => {
  const V = 'Vk3mR8pX2qL7wN5tZ9bJ';
  const W = 'Wd6nT2xQ8pL4vR9mK3zH';
  const first = open({ values: [V, W], holdMs: 60_000 });
  first.index.close();
  const clock = { t: NOW };
  const { index, threadsDir, catchUp, dbFile, known } = open({ dbFile: first.dbFile, threadsDir: first.threadsDir, values: [W], holdMs: 60_000, clock });
  const OCT = Date.UTC(2026, 9, 1);
  // In while V is gone: the scrub doesn't know it, so it's kept as written.
  new Thread(threadsDir, A).add(OCT, user(`plain ${V} words`));
  catchUp(A);
  held(index, [{ id: A, through: 1, rev: 1 }]);
  assert.ok('wait' in index.buildSnapshot([{ t0: OCT, t1: Date.UTC(2026, 10, 1) }]), 'held while a value is gone');
  clock.t += 61_000;
  const one = build(index, dbFile);
  assert.deepEqual(await hits(await reader(one.keep, OCT), V.toLowerCase()), ['1:1'], 'not a value known now');
  // Back: newer than the build that found the row clean, so masked.
  known.adopt([W, V]);
  index.noteValues(known.values());
  assert.ok(index.valuesEpoch() > one.buildGen);
  const two = build(index, dbFile);
  const seg = await reader(two.keep, OCT);
  assert.deepEqual(await hits(seg, V.toLowerCase()), []);
  assert.deepEqual(await hits(seg, 'plain'), ['1:1']);
  assert.equal(periodsOf(two.r)[0]!.masked, 1);
});

test('a random sweep: wherever a row says it is clean of the values known (`ze` ≥ the newest), masking it changes nothing', () => {
  // mulberry32
  let seed = 7;
  const rand = (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) % n;
  };
  const pool = Array.from({ length: 12 }, (_, i) => `Sv${i}q7xW9pL2mN4vB8kR3t${i}`);
  const { index, threadsDir, catchUp, dbFile, known } = open({ values: [] });
  const t = new Thread(threadsDir, A);
  let checked = 0;
  for (let round = 0; round < 40; round++) {
    const op = rand(4);
    if (op === 0) {
      known.adopt(pool.filter(() => rand(3) === 0));
      index.noteValues(known.values());
    } else if (op === 1) {
      t.add(Date.UTC(2026, 9, 1), ...Array.from({ length: 1 + rand(4) }, () => user(`text ${rand(3) ? 'plain' : pool[rand(pool.length)]} and ${rand(3) ? 'words' : pool[rand(pool.length)]}`)));
      catchUp(A);
      held(index, [{ id: A, through: t.seq, rev: round }]);
    } else {
      const change = op === 3;
      build(index, dbFile, {
        sliceMs: 0,
        between: () => {
          if (!change || rand(2)) return;
          known.adopt(pool.filter(() => rand(2) === 0));
          index.noteValues(known.values());
        },
      });
    }
    const newest = (index.db.prepare('SELECT max(epoch) AS e FROM vals WHERE present = 1').get() as { e: number | null }).e ?? 0;
    for (const r of index.db.prepare('SELECT id, z, ze FROM rows WHERE z IS NOT NULL').all() as { id: number; z: Uint8Array; ze: number }[]) {
      if (r.ze < newest) continue;
      const raw = index.rowText(r.id, r.z).raw;
      assert.equal(known.mask(raw), raw, `round ${round}`);
      checked++;
    }
  }
  assert.ok(checked > 20, `${checked} rows checked`);
});

test("a left-out note is never in a segment, and the note and its test agree", async () => {
  assert.ok(isLeftOutNote(leftOutNote(false, 12, 'it has more pieces than an event can')));
  assert.ok(isLeftOutNote(leftOutNote(true, 0, 'nowhere in it could be cut without maybe splitting a secret')));
  assert.ok(!isLeftOutNote(`say ${leftOutNote(false, 1, 'x')}`));
  // A scrub that makes runs of k one k: nowhere in the blob cuts cleanly, so most of it is a note.
  const { index, threadsDir, catchUp, dbFile } = open({ scrub: (x) => x.replace(/k{2,}/g, 'k') });
  const OCT = Date.UTC(2026, 9, 1);
  const t = new Thread(threadsDir, A);
  fs.writeFileSync(path.join(threadsDir, A, 'blobs', 'r1.txt'), 'k'.repeat(6 * 1024 * 1024));
  t.add(OCT, { type: 'tool.call', itemId: 'r1', name: 'Bash', kind: 'command', title: 'Bash', input: { command: 'cat zebrafish' } }, { type: 'tool.result', itemId: 'r1', ok: true, text: 'kkk', truncated: true, blobPath: 'r1.txt', images: [] });
  catchUp(A);
  held(index, [{ id: A, through: 2, rev: 1 }]);
  const notes = (index.db.prepare('SELECT id, z FROM rows WHERE z IS NOT NULL').all() as { id: number; z: Uint8Array }[]).filter((r) => isLeftOutNote(index.rowText(r.id, r.z).raw));
  assert.equal(notes.length, 1, 'the note is a row of its own');
  const { r, keep } = build(index, dbFile);
  const seg = await reader(keep, OCT);
  assert.deepEqual(await hits(seg, 'zebrafish'), ['1:1']);
  for (const word of ['rest', 'output', 'nowhere', 'splitting']) assert.deepEqual(await hits(seg, word), [], word);
  assert.equal(periodsOf(r)[0]!.docs, 1, 'the call alone: the note is all there is of the result');
});
