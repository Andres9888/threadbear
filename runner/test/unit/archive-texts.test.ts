// A search of the archive in Convex, start to end, without Convex
// (archive-texts.ts): what's shown is what the stored files hold now, asked
// before they're read and after, and what couldn't be is counted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { MAX_BLOCK_TEXT, packFiles, seqsIn, type ArchiveBlock } from '../../src/archive-format.ts';
import type { FindLimits, FindSegment, Place } from '../../src/archive-find.ts';
import { PART_BYTES } from '../../src/archive-segment.ts';
import { SegmentWriter } from '../../src/archive-segment-build.ts';
import { searchText, type Stretch, type TextFile, type TextLimits } from '../../src/archive-texts.ts';

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 1);
const NOW = Date.UTC(2026, 11, 23, 12);
type Doc = { num: number; seq: number; piece?: number; ts?: number; text: string };
const tsOf = (d: Doc) => d.ts ?? T0 + d.seq * MIN;

function segment(docs: Doc[]): FindSegment {
  const w = new SegmentWriter({ runnerId: 'a', rules: 1, t0: T0, t1: null, builtRev: 1, buildSeq: 1 });
  let num = -1;
  for (const d of [...docs].sort((x, y) => x.num - y.num || x.seq - y.seq || (x.piece ?? 0) - (y.piece ?? 0))) {
    if (d.num !== num) w.thread((num = d.num));
    w.add(d.seq, d.piece ?? 0, tsOf(d), d.text);
  }
  const chunks: Buffer[] = [];
  const { header } = w.finish((b) => void chunks.push(Buffer.from(b)));
  const bytes = Buffer.concat(chunks);
  return { id: 's', header, at: 1, readPart: async (part, start, end) => new Uint8Array(bytes.subarray(part * PART_BYTES + start, part * PART_BYTES + end)) };
}
const block = (d: Doc): ArchiveBlock => ({ seq: d.seq, piece: d.piece ?? 0, ts: tsOf(d), kind: 'result', tool: 'Bash', z: d.text ? new Uint8Array(zlib.deflateRawSync(d.text)) : null, len: d.text.length });

type File = TextFile & { data: Uint8Array };
// Files of one stretch, each of the docs given for it.
const meta = { rules: 1, threadId: 'T', fromSeq: 0, toSeq: 1_000_000 };
const file = (id: string, docs: Doc[], known = true): File => {
  const data = packFiles(meta, docs.map(block), 64 * 1024 * 1024)[0]!;
  return { id, bytes: data.length, data, ...(known ? seqsIn(data) : {}) };
};

type Stored = (p: Place) => Stretch<File> | null;
async function run(docs: Doc[], stored: Stored, o: { query?: string; mode?: 'exact'; since?: number; until?: number; text?: Partial<TextLimits>; limits?: Partial<FindLimits>; late?: () => boolean; read?: (f: File) => void | Promise<void>; checked?: (places: Place[]) => void } = {}) {
  const read: string[] = [];
  const { query = 'apple', late = () => false, read: onRead, checked, ...more } = o;
  const got = await searchText(
    [segment(docs)],
    { query, now: NOW, ...more },
    {
      check: async (places) => (checked?.(places), places.map(stored)),
      read: async (f, start, end) => {
        read.push(f.id);
        await onRead?.(f);
        return f.data.slice(start, end);
      },
      late,
    },
  );
  return { ...got, read, seqs: got.text.hits.map((h) => h.seq) };
}

test('a hit is its event as the stored text has it now: its time, kind, tool and a snippet', async () => {
  const d = { num: 1, seq: 3, text: `${'pear '.repeat(200)}the apple is here ${'plum '.repeat(200)}` };
  const { text } = await run([d], () => ({ threadId: 'T', files: [file('f', [{ num: 1, seq: 2, text: 'other' }, d])] }));
  const [h] = text.hits;
  assert.deepEqual({ ...h, snippet: '', score: 0 }, { runnerId: 'a', threadId: 'T', seq: 3, piece: 0, ts: tsOf(d), kind: 'result', tool: 'Bash', snippet: '', score: 0 });
  assert.match(h!.snippet, /the apple is here/);
  assert.ok(h!.snippet.length < 230);
  assert.deepEqual([text.more, text.unsure, text.capped], [false, 0, undefined]);
});

test("text that no longer holds the words, or may not be shown, before its read or after, isn't; the next best comes in its place", async () => {
  const docs = Array.from({ length: 40 }, (_, i) => ({ num: i + 1, seq: 1, ts: T0 + i * MIN, text: 'apple' }));
  // Newest first: 40, 39...
  let asked = 0;
  const seen = new Map<number, number>();
  const { text, read } = await run(
    docs,
    (p) => {
      asked++;
      const n = (seen.get(p.num) ?? 0) + 1;
      seen.set(p.num, n);
      if (p.num === 40) return null;
      // Taken out while it was read.
      if (p.num === 39 && n > 1) return null;
      return { threadId: `t${p.num}`, files: [file(`f${p.num}`, [{ num: p.num, seq: 1, text: p.num === 38 ? 'pear' : p.num === 37 ? '' : 'apple' }])] };
    },
    { mode: 'exact', text: { shown: 5 } },
  );
  assert.deepEqual(text.hits.map((h) => h.threadId), ['t36', 't35', 't34', 't33', 't32']);
  assert.ok(!read.includes('f40'), 'nothing read of one that may not be');
  assert.equal(text.more, true);
  assert.equal(text.unsure, 0);
  assert.ok(asked < 30);
  // Every one shown was asked about after its text was read.
  for (const n of [32, 33, 34, 35, 36]) assert.equal(seen.get(n), 2);
});

test('the only one taken out while it was read makes room for the next best too, and any left after are said', async () => {
  const docs = Array.from({ length: 8 }, (_, i) => ({ num: i + 1, seq: 1, ts: T0 + i * MIN, text: 'apple' }));
  let of8 = 0;
  const stored = (p: Place) => (p.num === 8 && ++of8 > 1 ? null : { threadId: `t${p.num}`, files: [file(`f${p.num}`, [{ num: p.num, seq: 1, text: 'apple' }])] });
  const five = { mode: 'exact' as const, limits: { places: 6 }, text: { shown: 5 } };
  const { text } = await run(docs, stored, five);
  assert.deepEqual([text.hits.map((h) => h.threadId), text.more], [['t7', 't6', 't5', 't4', 't3'], true]);
  of8 = 0;
  assert.equal((await run(docs.slice(2), stored, five)).text.more, false, 'nothing left');
});

test('no more reads of text at once than it may', async () => {
  const docs = Array.from({ length: 9 }, (_, i) => ({ num: i + 1, seq: 1, text: 'apple' }));
  let [now, top] = [0, 0];
  const got = await run(docs, (p) => ({ threadId: `t${p.num}`, files: [file(`f${p.num}`, [{ num: p.num, seq: 1, text: 'apple' }])] }), {
    text: { atOnce: 4 },
    read: async () => {
      top = Math.max(top, ++now);
      await new Promise((r) => setImmediate(r));
      now--;
    },
  });
  assert.deepEqual([got.text.hits.length, top], [9, 4]);
});

test('all of the places kept are tried when the best are gone, and it ends', async () => {
  const docs = Array.from({ length: 300 }, (_, i) => ({ num: i + 1, seq: 1, ts: T0 + i * MIN, text: 'apple' }));
  const one = (p: Place) => (p.num === 2 ? { threadId: 't2', files: [file('f', [{ num: 2, seq: 1, text: 'apple' }])] } : null);
  const { text } = await run(docs, one, { mode: 'exact' });
  assert.deepEqual([text.hits.map((h) => h.threadId), text.more], [['t2'], false]);
  const none = await run(docs, () => null, { mode: 'exact' });
  assert.deepEqual([none.text.hits, none.text.more, none.text.unsure], [[], false, 0]);
});

test("a stretch in files: the one with the event is read by its own seqs, or found by halving where they aren't stored", async () => {
  const all = Array.from({ length: 160 }, (_, i) => ({ num: 1, seq: i * 2, text: `apple e${i * 2}x` }));
  for (const known of [true, false]) {
    const files = Array.from({ length: 16 }, (_, k) => file(`f${k}`, all.slice(k * 10, (k + 1) * 10), known));
    for (const seq of [0, 18, 20, 158, 160, 318]) {
      const { text, read, seqs } = await run(all, () => ({ threadId: 'T', files }), { query: `e${seq}x` });
      assert.deepEqual(seqs, [seq], `${known} ${seq}`);
      assert.match(text.hits[0]!.snippet, new RegExp(`e${seq}x`));
      const headers = read.length - 1;
      assert.ok(known ? headers === 1 : headers <= 5, `${known} ${seq}: ${headers} headers read`);
    }
  }
});

test("an event over two files, and one cut otherwise than the index had it: its other pieces are tried, as far as they're near", async () => {
  const pieces = (n: number, at: number) => Array.from({ length: n }, (_, piece) => ({ num: 1, seq: 5, piece, text: piece === at ? 'an apple' : 'pear' }));
  for (const known of [true, false]) {
    // Pieces 0 to 2 in one file, 3 to 5 in the next, both of seq 5.
    const files = (at: number) => [file('a', pieces(6, at).slice(0, 3), known), file('b', pieces(6, at).slice(3), known)];
    for (const at of [0, 2, 3, 5]) {
      const { text } = await run(pieces(6, at), () => ({ threadId: 'T', files: files(at) }));
      assert.deepEqual(text.hits.map((h) => h.piece), [at], `${known} ${at}`);
    }
    // The index has it in piece 1; the text, in piece 0 now, or past all there is.
    assert.deepEqual((await run(pieces(6, 1), () => ({ threadId: 'T', files: files(0) }))).text.hits.map((h) => h.piece), [0]);
    assert.deepEqual((await run(pieces(9, 8), () => ({ threadId: 'T', files: files(5) }))).text.hits.map((h) => h.piece), [5]);
  }
  // Not every piece of a very long one.
  const far = await run(pieces(40, 0), () => ({ threadId: 'T', files: [file('a', pieces(40, 39))] }));
  assert.deepEqual([far.text.hits.length, far.read.length], [0, 6]);
  // An event that isn't in them.
  const gone = await run([{ num: 1, seq: 7, text: 'apple' }], () => ({ threadId: 'T', files: [file('a', [{ num: 1, seq: 5, text: 'apple' }], false), file('b', [{ num: 1, seq: 9, text: 'apple' }], false)] }));
  assert.deepEqual([gone.text.hits, gone.text.unsure], [[], 0]);
});

test('dates are to the millisecond, though the index has whole minutes', async () => {
  const docs = [0, 10_000, 20_000].map((ms, i) => ({ num: 1, seq: i, ts: T0 + ms, text: 'apple' }));
  const { seqs } = await run(docs, () => ({ threadId: 'T', files: [file('f', docs)] }), { since: T0 + 10_000, until: T0 + 20_000 });
  assert.deepEqual(seqs, [1]);
});

test('ranked: text with any of the words; exact: every word and phrase, in order', async () => {
  const docs = [{ num: 1, seq: 1, text: 'red apple' }, { num: 1, seq: 2, text: 'apple red' }, { num: 1, seq: 3, text: 'apple' }];
  const files = [file('f', docs)];
  const of = async (query: string, mode?: 'exact') => (await run(docs, () => ({ threadId: 'T', files }), { query, ...(mode ? { mode } : {}) })).seqs.sort();
  assert.deepEqual(await of('red apple'), [1, 2, 3]);
  assert.deepEqual(await of('red apple', 'exact'), [1, 2]);
  assert.deepEqual(await of('"red apple"', 'exact'), [1]);
});

test("a file that can't be read is counted, not passed over in silence; one since taken out isn't told of", async () => {
  const docs = [1, 2, 3].map((num) => ({ num, seq: 1, text: 'apple' }));
  const seen = new Set<number>();
  const { text } = await run(
    docs,
    (p) => {
      if (p.num === 3 && seen.has(3)) return null;
      seen.add(p.num);
      return { threadId: `t${p.num}`, files: [file(`f${p.num}`, [docs[p.num - 1]!])] };
    },
    { read: (f) => (f.id === 'f1' ? undefined : Promise.reject(new Error('its read failed'))) },
  );
  assert.deepEqual([text.hits.map((h) => h.threadId), text.unsure, text.capped], [['t1'], 1, undefined]);
});

test('it stops at the reads, the bytes and the time it may take, and says so', async () => {
  const docs = Array.from({ length: 60 }, (_, i) => ({ num: i + 1, seq: 1, ts: T0 + i * MIN, text: 'apple' }));
  const stored = (p: Place) => ({ threadId: `t${p.num}`, files: [file(`f${p.num}`, [docs[p.num - 1]!])] });
  for (const text of [{ reads: 10 }, { bytes: 1000 }]) {
    const got = await run(docs, stored, { mode: 'exact', text });
    assert.equal(got.text.capped, 'text');
    assert.ok(got.text.hits.length < 30 && got.text.unsure > 0 && got.text.hits.length + got.text.unsure === 60, `${got.text.hits.length} ${got.text.unsure}`);
    assert.ok(got.text.reads <= (text.reads ?? Infinity) && got.text.bytes <= (text.bytes ?? Infinity) && got.read.length === got.text.reads);
  }
  let reads = 0;
  const slow = await run(docs, stored, { mode: 'exact', late: () => reads > 5, read: () => void reads++ });
  assert.equal(slow.text.capped, 'time');
  assert.equal(slow.read.length, 6);
  // Late before the index is read: said by how far back it got.
  const never = await run(docs, stored, { late: () => true });
  assert.deepEqual([never.read, never.found.reach.map((r) => r.none), never.found.failed.map((f) => f.why)], [[], [true], ['out of time']]);
});

test('what it had in reserve when it could read no more is counted, and more of a thread than it shows is said', async () => {
  const docs = Array.from({ length: 45 }, (_, i) => ({ num: i + 1, seq: 1, ts: T0 + i * MIN, text: 'apple' }));
  // Newest first, the 30 answered: 20 are read, 9 are gone, and the last is one read too many; 15 more were kept.
  const gone = (p: Place) => p.num <= 25 && p.num > 16;
  const stored = (p: Place) => (gone(p) ? null : { threadId: `t${p.num}`, files: [file(`f${p.num}`, [docs[p.num - 1]!])] });
  const { text } = await run(docs, stored, { mode: 'exact', limits: { places: 30 }, text: { reads: 41 } });
  assert.deepEqual([text.capped, text.hits.length, text.unsure, text.more], ['text', 20, 10, true], 'the one, 9 of those kept in place of those gone, and the rest not even asked for');
  const one = Array.from({ length: 6 }, (_, seq) => ({ num: 1, seq, text: 'apple' }));
  const of = async (n: number) => (await run(one.slice(0, n), () => ({ threadId: 'T', files: [file('f', one)] }))).text;
  assert.deepEqual([(await of(4)).more, (await of(6)).hits.length, (await of(6)).more], [false, 4, true]);
});

test('the biggest texts are read one at a time, and small ones together', async () => {
  const docs = [1, 2, 3].map((num) => ({ num, seq: 1, text: 'apple' }));
  // The most blocks being read at once: a file's first read is its header's.
  const most = async (text: string) => {
    const files = new Map(docs.map((d) => [d.num, file(`f${d.num}`, [{ ...d, text }])]));
    const seen = new Set<string>();
    let [now, top] = [0, 0];
    const got = await run(docs, (p) => ({ threadId: `t${p.num}`, files: [files.get(p.num)!] }), {
      read: async (f) => {
        if (!seen.has(f.id)) return void seen.add(f.id);
        top = Math.max(top, ++now);
        for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
        now--;
      },
    });
    assert.equal(got.text.hits.length, 3);
    return top;
  };
  assert.equal(await most('apple'), 3);
  assert.equal(await most(`${'x'.repeat(MAX_BLOCK_TEXT - 6)} apple`), 1);
});

test("a file's header is read once for all its places", async () => {
  const docs = [1, 2, 3].map((seq) => ({ num: 1, seq, text: 'apple' }));
  const f = file('f', docs);
  const { seqs, read } = await run(docs, () => ({ threadId: 'T', files: [f] }), { mode: 'exact' });
  assert.deepEqual([seqs, read.length], [[3, 2, 1], 4]);
});

// As stored before the upload left such names out (archive-format.ts toolName).
function named(f: File, tool: string): File {
  const n = new DataView(f.data.buffer, f.data.byteOffset).getUint32(8);
  const h = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(f.data.subarray(12, 12 + n)).toString()), tools: [tool] }));
  const front = Buffer.from(f.data.subarray(0, 12));
  front.writeUInt32BE(h.length, 8);
  const data = new Uint8Array(Buffer.concat([front, h, f.data.subarray(12 + n)]));
  return { ...f, bytes: data.length, data };
}

test("a file with a command's whole text as a tool's name is read, and no such name is shown", async () => {
  const d = { num: 1, seq: 3, text: 'an apple' };
  const of = async (tool: string) => (await run([d], () => ({ threadId: 'T', files: [named(file('f', [d]), tool)] }))).text;
  for (const tool of [`cat <<'X' ${'some words '.repeat(5000)}`, 'x'.repeat(2000), 'cat secrets.txt', 'A=b']) {
    const { hits, unsure } = await of(tool);
    assert.deepEqual([hits.length, unsure, hits[0]?.tool], [1, 0, undefined], tool.slice(0, 20));
  }
  for (const tool of ['Bash', 'mcp__some-server__do_it', 'functions.exec:1']) assert.equal((await of(tool)).hits[0]!.tool, tool);
});

test("why a place couldn't be read is counted in fixed words, or by the error's class, never its message", async () => {
  const docs = [1, 2, 3, 4, 5].map((num) => ({ num, seq: 1, text: 'apple' }));
  const { text } = await run(
    docs,
    (p) => {
      const f = file(`f${p.num}`, [docs[p.num - 1]!]);
      // The header's length says more than there may be.
      if (p.num < 3) f.data.set([0xff, 0xff, 0xff, p.num], 8);
      return { threadId: `t${p.num}`, files: [f] };
    },
    { read: (f) => (f.id === 'f3' ? Promise.reject(new TypeError('about an apple')) : f.id === 'f5' ? Promise.reject(Object.assign(new Error('about an apple'), { name: '' })) : undefined) },
  );
  assert.deepEqual([text.hits.length, text.unsure, text.faults], [1, 4, { 'not an archive text file: a header of N bytes': 2, TypeError: 1, failed: 1 }]);
});

test('a long header is read to its end', async () => {
  const docs = Array.from({ length: 5000 }, (_, seq) => ({ num: 1, seq, text: seq === 4000 ? 'apple' : 'pear' }));
  const { text, read } = await run([docs[4000]!], () => ({ threadId: 'T', files: [file('f', docs)] }));
  assert.deepEqual([text.hits.map((h) => h.seq), read.length], [[4000], 3]);
});
