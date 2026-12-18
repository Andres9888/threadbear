// The archive's text files in Convex (docs/archive-search-plan.md, "The
// files"; stage 2, behind the archiveSearch experiment): a stretch of one
// thread's events as the thread index holds them, scrubbed, one compressed
// block per event piece, with a table at the front saying where each block
// is. Nothing is at the end of a file that a reader needs: Convex refuses a
// request for "the last N bytes", so a reader fetches the front, then the
// blocks it wants by byte range.
//
//   "TBTEXT1\n"   8 bytes, never a picture's signature (uploads.ts checks those)
//   u32           the header's length in bytes, big-endian
//   header        UTF-8 JSON (ArchiveHeader)
//   blocks        each piece's text as raw DEFLATE (RFC 1951), one after another
//
// Pure and dependency-free: the runner writes with it and a Convex function
// (the default runtime has no node:zlib) reads with it, so the inflate here
// is plain JavaScript. Nothing deflates here: the blocks are the thread
// index's own compressed copies (archive-index.ts `rows.z`), already made by
// the runner's zlib, so the text in Convex is byte for byte what the local
// index holds.

/** Bumped when the layout changes: Convex refuses a version it doesn't know. */
export const ARCHIVE_FORMAT = 1;
const MAGIC = 'TBTEXT1\n';
const FRONT = MAGIC.length + 4;

/** One event piece: where it is in the thread, and its text (raw DEFLATE, or none for an empty one). */
export type ArchiveBlock = { seq: number; piece: number; ts: number; kind: string; tool?: string; z: Uint8Array | null; len: number };

// A block's row in the header: [seq, piece, ts, kind (index into kinds),
// tool (index into tools, -1 for none), compressed bytes, characters].
type Row = [number, number, number, number, number, number, number];
export type ArchiveHeader = {
  format: number;
  // SCRUB_RULES_VERSION (redaction.ts) the text was scrubbed under.
  rules: number;
  threadId: string;
  fromSeq: number;
  toSeq: number;
  // One stretch too big for a file goes as several, in order.
  part: number;
  parts: number;
  kinds: string[];
  tools: string[];
  rows: Row[];
};
export type ArchiveMeta = Pick<ArchiveHeader, 'rules' | 'threadId' | 'fromSeq' | 'toSeq'>;
/** A block as read back: where it is in the file (from the file's first byte). */
export type BlockAt = { seq: number; piece: number; ts: number; kind: string; tool?: string; start: number; end: number; len: number };

const enc = new TextEncoder();

function header(meta: ArchiveMeta, part: number, parts: number, blocks: ArchiveBlock[]): Uint8Array {
  const kinds: string[] = [];
  const tools: string[] = [];
  const at = (list: string[], s: string) => {
    let i = list.indexOf(s);
    if (i < 0) i = list.push(s) - 1;
    return i;
  };
  const rows = blocks.map((b): Row => [b.seq, b.piece, b.ts, at(kinds, b.kind), b.tool === undefined ? -1 : at(tools, b.tool), b.z?.length ?? 0, b.len]);
  const h: ArchiveHeader = { format: ARCHIVE_FORMAT, rules: meta.rules, threadId: meta.threadId, fromSeq: meta.fromSeq, toSeq: meta.toSeq, part, parts, kinds, tools, rows };
  return enc.encode(JSON.stringify(h));
}

function file(meta: ArchiveMeta, part: number, parts: number, blocks: ArchiveBlock[]): Uint8Array {
  const h = header(meta, part, parts, blocks);
  const size = FRONT + h.length + blocks.reduce((n, b) => n + (b.z?.length ?? 0), 0);
  const out = new Uint8Array(size);
  out.set(enc.encode(MAGIC), 0);
  new DataView(out.buffer).setUint32(MAGIC.length, h.length);
  out.set(h, FRONT);
  let at = FRONT + h.length;
  for (const b of blocks) {
    if (!b.z?.length) continue;
    out.set(b.z, at);
    at += b.z.length;
  }
  return out;
}

// A header row's share of the file, for splitting before the header is written.
const ROW_BYTES = 64;

/**
 * The files for one stretch of a thread, each at most `maxBytes`: blocks in
 * order, a new file when the next would pass it. A block that can't fit in a
 * file of its own is the caller's to cut first (it throws). Same blocks,
 * same bytes.
 */
export function packFiles(meta: ArchiveMeta, blocks: ArchiveBlock[], maxBytes: number): Uint8Array[] {
  const groups: ArchiveBlock[][] = [];
  let cur: ArchiveBlock[] = [];
  let size = FRONT + 512;
  for (const b of blocks) {
    const add = (b.z?.length ?? 0) + ROW_BYTES + b.kind.length + (b.tool?.length ?? 0);
    if (FRONT + 512 + add > maxBytes) throw new Error(`a block of ${b.z?.length ?? 0} bytes can't fit in a file of ${maxBytes}`);
    if (cur.length && size + add > maxBytes) {
      groups.push(cur);
      cur = [];
      size = FRONT + 512;
    }
    cur.push(b);
    size += add;
  }
  if (cur.length || !groups.length) groups.push(cur);
  return groups.map((g, i) => file(meta, i, groups.length, g));
}

/** The header, or how many bytes from the front it needs to read it. Throws on a file that isn't one. */
export function readHeader(bytes: Uint8Array): { header: ArchiveHeader; blocks: BlockAt[] } | { need: number } {
  if (bytes.length < FRONT) return { need: FRONT };
  for (let i = 0; i < MAGIC.length; i++) if (bytes[i] !== MAGIC.charCodeAt(i)) throw new Error('not an archive text file');
  const n = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(MAGIC.length);
  if (bytes.length < FRONT + n) return { need: FRONT + n };
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(FRONT, FRONT + n))) as ArchiveHeader;
  if (header.format !== ARCHIVE_FORMAT) throw new Error(`archive text format ${String(header.format)} isn't known here`);
  let at = FRONT + n;
  const blocks = header.rows.map(([seq, piece, ts, kind, tool, z, len]): BlockAt => {
    const b: BlockAt = { seq, piece, ts, kind: header.kinds[kind] ?? '', ...(tool >= 0 ? { tool: header.tools[tool] } : {}), start: at, end: at + z, len };
    at += z;
    return b;
  });
  return { header, blocks };
}

/** A block's text from its bytes (`file.subarray(start, end)`, or a range fetch of them). */
export function blockText(z: Uint8Array): string {
  // A byte-order mark at the start is the text's own (a file read whole), kept as the index has it.
  return z.length ? new TextDecoder('utf-8', { ignoreBOM: true }).decode(inflateRaw(z)) : '';
}

// ---- Raw DEFLATE (RFC 1951), inflate only, in plain JavaScript.

type Tree = { counts: Uint16Array; symbols: Uint16Array };
const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function tree(lengths: ArrayLike<number>, from: number, n: number): Tree {
  const counts = new Uint16Array(16);
  const symbols = new Uint16Array(n);
  for (let i = 0; i < n; i++) counts[lengths[from + i]!]++;
  counts[0] = 0;
  const offs = new Uint16Array(16);
  for (let i = 1; i < 16; i++) offs[i] = offs[i - 1]! + counts[i - 1]!;
  for (let i = 0; i < n; i++) if (lengths[from + i]) symbols[offs[lengths[from + i]!]++] = i;
  return { counts, symbols };
}

let fixed: { lit: Tree; dist: Tree } | undefined;
function fixedTrees(): { lit: Tree; dist: Tree } {
  if (fixed) return fixed;
  const l = new Uint8Array(288);
  l.fill(8, 0, 144);
  l.fill(9, 144, 256);
  l.fill(7, 256, 280);
  l.fill(8, 280, 288);
  fixed = { lit: tree(l, 0, 288), dist: tree(new Uint8Array(30).fill(5), 0, 30) };
  return fixed;
}

/** Inflates raw DEFLATE data. Throws on data that isn't. */
export function inflateRaw(src: Uint8Array): Uint8Array {
  let pos = 0;
  let bitBuf = 0;
  let bitCnt = 0;
  let out = new Uint8Array(Math.max(1024, src.length * 4));
  let n = 0;
  const need = (k: number) => {
    if (n + k <= out.length) return;
    let size = out.length * 2;
    while (size < n + k) size *= 2;
    const grown = new Uint8Array(size);
    grown.set(out.subarray(0, n));
    out = grown;
  };
  const bits = (k: number): number => {
    while (bitCnt < k) {
      if (pos >= src.length) throw new Error('inflate: data ends early');
      bitBuf |= src[pos++]! << bitCnt;
      bitCnt += 8;
    }
    const v = bitBuf & ((1 << k) - 1);
    bitBuf >>>= k;
    bitCnt -= k;
    return v;
  };
  const decode = (t: Tree): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len < 16; len++) {
      code |= bits(1);
      const count = t.counts[len]!;
      if (code - first < count) return t.symbols[index + code - first]!;
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new Error('inflate: bad code');
  };
  for (;;) {
    const last = bits(1);
    const type = bits(2);
    if (type === 0) {
      bitBuf = 0;
      bitCnt = 0;
      if (pos + 4 > src.length) throw new Error('inflate: data ends early');
      const len = src[pos]! | (src[pos + 1]! << 8);
      const nlen = src[pos + 2]! | (src[pos + 3]! << 8);
      if ((len ^ 0xffff) !== nlen) throw new Error('inflate: bad stored block');
      pos += 4;
      if (pos + len > src.length) throw new Error('inflate: data ends early');
      need(len);
      out.set(src.subarray(pos, pos + len), n);
      n += len;
      pos += len;
    } else if (type === 1 || type === 2) {
      let lit: Tree;
      let dist: Tree;
      if (type === 1) ({ lit, dist } = fixedTrees());
      else {
        const hlit = bits(5) + 257;
        const hdist = bits(5) + 1;
        const hclen = bits(4) + 4;
        const cl = new Uint8Array(19);
        for (let i = 0; i < hclen; i++) cl[CL_ORDER[i]!] = bits(3);
        const clTree = tree(cl, 0, 19);
        const lengths = new Uint8Array(hlit + hdist);
        for (let i = 0; i < hlit + hdist; ) {
          const sym = decode(clTree);
          if (sym < 16) lengths[i++] = sym;
          else {
            let rep: number;
            let val = 0;
            if (sym === 16) {
              if (!i) throw new Error('inflate: bad lengths');
              val = lengths[i - 1]!;
              rep = 3 + bits(2);
            } else if (sym === 17) rep = 3 + bits(3);
            else rep = 11 + bits(7);
            if (i + rep > hlit + hdist) throw new Error('inflate: bad lengths');
            lengths.fill(val, i, i + rep);
            i += rep;
          }
        }
        lit = tree(lengths, 0, hlit);
        dist = tree(lengths, hlit, hdist);
      }
      for (;;) {
        const sym = decode(lit);
        if (sym < 256) {
          need(1);
          out[n++] = sym;
        } else if (sym === 256) break;
        else {
          const li = sym - 257;
          if (li >= 29) throw new Error('inflate: bad length');
          const len = LEN_BASE[li]! + bits(LEN_EXTRA[li]!);
          const di = decode(dist);
          if (di >= 30) throw new Error('inflate: bad distance');
          const d = DIST_BASE[di]! + bits(DIST_EXTRA[di]!);
          if (d > n) throw new Error('inflate: distance too far back');
          need(len);
          for (let i = 0; i < len; i++, n++) out[n] = out[n - d]!;
        }
      }
    } else throw new Error('inflate: bad block type');
    if (last) return out.subarray(0, n);
  }
}
