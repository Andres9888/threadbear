// The thread index: a SQLite full-text index (FTS5) of this runner's own
// threads, one document per event (archive-docs.ts), in its own database
// file in the data folder (the archiveSearch experiment;
// docs/archive-search-plan.md, stage 1). Synchronous, as node:sqlite is:
// the runner only ever uses it from a worker thread (archive-worker.ts),
// and catching a thread up works in slices of bounded time.
//
// The table is contentless (no copy of the text, which is on disk in the
// thread's events.ndjson), with each event's time, kind, tool and byte
// offset kept beside it, so a snippet is one read of that line. Its rowid
// is the thread's number here times 2^32 plus the event's seq, so a thread,
// or any range of one, is a rowid range.
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { openSqlite } from './sqlite.ts';
import type { PersistedEvent } from './protocol.ts';
import { DocBuilder, eventText, exactMatch, rankedMatch, RECENCY_BOOST, recencyFactor, snippet, type RawDoc } from './archive-docs.ts';
import { SCRUB_RULES_VERSION } from './redaction.ts';

// Bumped when what a document holds changes: the index is built again.
const FORMAT = 1;
const THREAD = 2 ** 32;
// The most of one document's text that's indexed (a pasted log, a whole blob).
const MAX_DOC_CHARS = 8 * 1024 * 1024;
const READ_CHUNK = 1024 * 1024;
// Threads whose withhold state is kept between slices.
const STATES = 64;
// Ranked search: documents looked at first, and the most it widens to.
// Each look scores every matching event again, and asking for more costs
// little more than asking for fewer (only the times of those used are read).
const FIRST_ROWS = 20_000;
const MAX_ROWS = 2_000_000;
const EXACT_READS = 20_000;
// How much of an event a snippet is looked for in (and scrubbed again).
const SNIPPET_SPAN = 4000;

export type Cut = { from: number; to: number };
export type Hit = { seq: number; ts: number; kind: string; tool?: string; snippet: string };
export type ThreadHits = { threadId: string; hits: Hit[] };
export type SearchOptions = {
  query: string;
  mode?: 'ranked' | 'exact';
  // Threads to show (ranked) or events (exact), and where the last page ended.
  limit?: number;
  cursor?: string;
  hitsPerThread?: number;
  // ms since 1970. Events from `since` on and before `until`.
  since?: number;
  until?: number;
  // Only these threads, or none of these.
  only?: string[];
  exclude?: string[];
  now?: number;
};
export type SearchAnswer = { threads: ThreadHits[]; next?: string; words: string[] };
export type RangeAnswer = { events: { seq: number; ts: number; kind: string; tool?: string; text: string; cut?: number }[]; next?: number; nextOffset?: number };
export type CatchUp = { done: boolean; events: number };

type ThreadRow = { n: number; id: string; seq: number; offset: number; cuts: string };
type DocRow = { rowid: number; ts: number; kind: string; tool: string | null; off: number };

export class ArchiveIndex {
  readonly db: DatabaseSync;
  private threadsDir: string;
  private scrub: (text: string) => string;
  private states = new Map<string, DocBuilder>();
  private writes = new Map<string, StatementSync>();
  private insert: StatementSync;
  private delRange: StatementSync;

  constructor(o: { dbFile: string; threadsDir: string; scrub: (text: string) => string }) {
    this.threadsDir = o.threadsDir;
    this.scrub = o.scrub;
    fs.mkdirSync(path.dirname(o.dbFile), { recursive: true });
    this.db = openSqlite(o.dbFile);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;');
    this.db.exec('CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    const want = `${FORMAT}/${SCRUB_RULES_VERSION}`;
    const have = (this.db.prepare("SELECT value FROM meta WHERE key = 'format'").get() as { value?: string } | undefined)?.value;
    if (have !== want) {
      // Another format, or text scrubbed under other rules: built again.
      this.db.exec('DROP TABLE IF EXISTS docs; DROP TABLE IF EXISTS threads;');
    }
    this.db.exec(`CREATE TABLE IF NOT EXISTS threads(n INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, seq INTEGER NOT NULL DEFAULT 0, offset INTEGER NOT NULL DEFAULT 0, cuts TEXT NOT NULL DEFAULT '', first_ts INTEGER, last_ts INTEGER)`);
    this.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS docs USING fts5(body, ts UNINDEXED, kind UNINDEXED, tool UNINDEXED, off UNINDEXED, content='', contentless_delete=1, contentless_unindexed=1, tokenize='unicode61')`);
    this.write("INSERT OR REPLACE INTO meta(key, value) VALUES('format', ?)", want);
    this.insert = this.db.prepare('INSERT OR REPLACE INTO docs(rowid, body, ts, kind, tool, off) VALUES (?, ?, ?, ?, ?, ?)');
    this.delRange = this.db.prepare('DELETE FROM docs WHERE rowid BETWEEN ? AND ?');
    // FTS5's own rows can have ids past 2^53, which run() would report as a number.
    this.insert.setReadBigInts(true);
    this.delRange.setReadBigInts(true);
  }

  close(): void {
    this.db.close();
  }

  // A change. FTS5's own rows can have ids past 2^53, and a statement's
  // last insert id would be read as a number, which throws.
  private write(sql: string, ...params: (string | number | null)[]): void {
    let st = this.writes.get(sql);
    if (!st) {
      st = this.db.prepare(sql);
      st.setReadBigInts(true);
      this.writes.set(sql, st);
    }
    st.run(...params);
  }

  setScrub(scrub: (text: string) => string): void {
    this.scrub = scrub;
  }

  private row(id: string): ThreadRow | undefined {
    return this.db.prepare('SELECT n, id, seq, offset, cuts FROM threads WHERE id = ?').get(id) as ThreadRow | undefined;
  }

  private file(id: string): string {
    return path.join(this.threadsDir, id, 'events.ndjson');
  }

  /** Every thread with anything indexed. */
  ids(): string[] {
    return (this.db.prepare('SELECT id FROM threads').all() as { id: string }[]).map((r) => r.id);
  }

  /** Whether the thread has events not indexed yet. */
  behind(id: string): boolean {
    let size: number;
    try {
      size = fs.statSync(this.file(id)).size;
    } catch {
      return false;
    }
    return size !== (this.row(id)?.offset ?? 0);
  }

  /** Whether catchUp has anything to do for it: new events, or other cuts. */
  needs(id: string, cuts: Cut[] = []): boolean {
    const r = this.row(id);
    return this.behind(id) || (r !== undefined && r.cuts !== JSON.stringify(cuts));
  }

  /** Takes a thread out: deleted, moved away or no longer this runner's. */
  drop(id: string): void {
    const r = this.row(id);
    this.states.delete(id);
    if (!r) return;
    this.db.exec('BEGIN');
    try {
      this.delRange.run(r.n * THREAD, r.n * THREAD + THREAD - 1);
      this.write('DELETE FROM threads WHERE n = ?', r.n);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /**
   * Indexes what's new in the thread, for at most `maxMs` (then it says it isn't done).
   * `cuts`: the seq ranges an edit took out and messages held back (thread.json's
   * `rewinds` and `withheldSeqs`), taken out of the index too.
   */
  catchUp(id: string, cuts: Cut[] = [], maxMs = 100): CatchUp {
    const started = Date.now();
    const file = this.file(id);
    let fd: number;
    try {
      fd = fs.openSync(file, 'r');
    } catch {
      return { done: true, events: 0 };
    }
    let events = 0;
    try {
      const size = fs.fstatSync(fd).size;
      let r = this.row(id);
      if (r && size < r.offset) {
        // Not the file it was (a thread that moved away and came back): again from the start.
        this.drop(id);
        r = undefined;
      }
      if (!r) {
        this.write('INSERT INTO threads(id) VALUES (?)', id);
        r = this.row(id)!;
      }
      const base = r.n * THREAD;
      const cutKey = JSON.stringify(cuts);
      const cutOut = (seq: number) => cuts.some((c) => seq >= c.from && seq <= c.to);
      let builder = this.states.get(id);
      if (!builder || r.offset === 0) {
        builder = new DocBuilder();
        // What's already in decides what follows (a background job's output,
        // a diff under an earlier call): read again, nothing indexed.
        if (r.offset > 0) readLines(fd, 0, r.offset, (e) => void builder!.see(e));
        builder.retract.length = 0;
      }
      this.states.delete(id);
      this.states.set(id, builder);
      if (this.states.size > STATES) this.states.delete(this.states.keys().next().value!);

      let offset = r.offset;
      let seq = r.seq;
      let first: number | undefined;
      let last: number | undefined;
      this.db.exec('BEGIN');
      try {
        if (cutKey !== r.cuts) {
          for (const c of cuts) this.delRange.run(base + Math.max(0, c.from), base + Math.min(THREAD - 1, c.to));
        }
        offset = readLines(fd, r.offset, size, (e, at) => {
          if (typeof e.seq !== 'number') return;
          seq = Math.max(seq, e.seq);
          events++;
          if (e.type === 'thread.rewound') {
            this.delRange.run(base + Math.max(0, e.fromSeq), base + Math.min(THREAD - 1, e.toSeq));
            return;
          }
          const doc = builder!.see(e);
          for (const x of builder!.retract.splice(0)) {
            this.insert.run(base + x.seq, '', x.ts, `withheld:${x.reason}`, x.tool, null);
          }
          if (!doc || cutOut(doc.seq)) return;
          this.put(id, base, doc, at);
          if (doc.ts) {
            first ??= doc.ts;
            last = doc.ts;
          }
        }, () => Date.now() - started >= maxMs);
        this.write('UPDATE threads SET seq = ?, offset = ?, cuts = ?, first_ts = coalesce(first_ts, ?), last_ts = coalesce(?, last_ts) WHERE n = ?', seq, offset, cutKey, first ?? null, last ?? null, r.n);
        this.db.exec('COMMIT');
      } catch (e) {
        this.db.exec('ROLLBACK');
        // The state saw events that didn't go in: read again next time.
        this.states.delete(id);
        throw e;
      }
      return { done: offset >= size, events };
    } finally {
      fs.closeSync(fd);
    }
  }

  private put(id: string, base: number, doc: RawDoc, off: number): void {
    if (doc.kind === 'withheld') {
      this.insert.run(base + doc.seq, '', doc.ts, `withheld:${doc.reason ?? ''}`, doc.tool ?? null, off);
      return;
    }
    const raw = doc.blob ? (this.blobText(id, doc.blob) ?? doc.text) : doc.text;
    let body: string;
    try {
      body = this.scrub(raw.length > MAX_DOC_CHARS ? raw.slice(0, MAX_DOC_CHARS) : raw);
    } catch {
      // The check itself failed: nothing of it goes in.
      this.insert.run(base + doc.seq, '', doc.ts, 'withheld:the secret check failed', doc.tool ?? null, off);
      return;
    }
    this.insert.run(base + doc.seq, body, doc.ts, doc.kind, doc.tool ?? null, off);
  }

  // A cut tool result's whole text, from this thread's own blobs/ only: a
  // thread moved here names the other runner's path, and an event's path is
  // never followed anywhere else.
  private blobText(id: string, blob: string): string | undefined {
    const file = path.join(this.threadsDir, id, 'blobs', path.basename(blob));
    let fd: number | undefined;
    try {
      fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
      const st = fs.fstatSync(fd);
      if (!st.isFile()) return undefined;
      const buf = Buffer.alloc(Math.min(st.size, MAX_DOC_CHARS));
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      return buf.subarray(0, n).toString('utf8');
    } catch {
      return undefined;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  private n(id: string): number | undefined {
    return this.row(id)?.n;
  }

  // since and until are a read of a row's stored columns for every match,
  // but reading only the best and filtering after needed up to five times
  // as many reads again when most were outside the dates.
  private filters(o: SearchOptions, params: (number | string)[]): string {
    let sql = '';
    if (o.since !== undefined) {
      sql += ' AND ts >= ?';
      params.push(o.since);
    }
    if (o.until !== undefined) {
      sql += ' AND ts < ?';
      params.push(o.until);
    }
    const nums = (ids: string[]) => ids.map((id) => this.n(id)).filter((n): n is number => n !== undefined);
    if (o.only) sql += ` AND (rowid >> 32) IN (${[-1, ...nums(o.only)].join(',')})`;
    const ex = o.exclude ? nums(o.exclude) : [];
    if (ex.length) sql += ` AND (rowid >> 32) NOT IN (${ex.join(',')})`;
    return sql;
  }

  private idOf(): (n: number) => string | undefined {
    const ids = new Map<number, string>();
    const get = this.db.prepare('SELECT id FROM threads WHERE n = ?');
    return (n) => {
      if (!ids.has(n)) ids.set(n, (get.get(n) as { id?: string } | undefined)?.id ?? '');
      return ids.get(n) || undefined;
    };
  }

  search(o: SearchOptions): SearchAnswer {
    return o.mode === 'exact' ? this.exact(o) : this.ranked(o);
  }

  private ranked(o: SearchOptions): SearchAnswer {
    const q = rankedMatch(o.query);
    if (!q) return { threads: [], words: [] };
    const limit = o.limit ?? 10;
    const skip = Math.max(0, Number.parseInt(o.cursor ?? '0', 10) || 0);
    const per = o.hitsPerThread ?? 3;
    const now = o.now ?? Date.now();
    const idOf = this.idOf();
    // Events by BM25 first (FTS5 reads no stored column for that), then each
    // one's time, kind and tool by its rowid, in that order, only as far as
    // needed. The lean to recent events is at most RECENCY_BOOST, so once
    // the events read reach BM25 b, nothing further can lean past b with the
    // whole lean: everything read that scores better than that is in its
    // final place. When scores are close that can mean reading very many,
    // so past EXACT_READS the rest go in as read. More are asked for only
    // when those aren't enough threads.
    const cols = this.db.prepare('SELECT ts, kind, tool, off FROM docs WHERE rowid = ?');
    const boost = 1 + RECENCY_BOOST;
    for (let rows = FIRST_ROWS; ; rows *= 10) {
      const params: (number | string)[] = [q.match];
      const where = this.filters(o, params);
      params.push(rows);
      const found = this.db.prepare(`SELECT rowid, bm25(docs) AS b FROM docs WHERE docs MATCH ?${where} ORDER BY b LIMIT ?`).all(...params) as { rowid: number; b: number }[];
      const all = found.length < rows || rows >= MAX_ROWS;
      const order: number[] = [];
      const byThread = new Map<number, DocRow[]>();
      const place = (d: DocRow) => {
        const n = Math.floor(d.rowid / THREAD);
        let list = byThread.get(n);
        if (!list) {
          list = [];
          byThread.set(n, list);
          order.push(n);
        }
        if (list.length < per) list.push(d);
      };
      const enough = () => order.length >= skip + limit + 1;
      // Read but not yet placed, best (lowest) score first.
      const held = new MinHeap<DocRow>();
      for (let i = 0; i < found.length && !enough(); i++) {
        const f = found[i];
        const c = cols.get(f.rowid) as Omit<DocRow, 'rowid'> | undefined;
        if (c) held.push(f.b * recencyFactor(now - c.ts), { rowid: f.rowid, ...c });
        const bar = i >= EXACT_READS || (all && i + 1 === found.length) ? Infinity : i + 1 < found.length ? found[i + 1].b * boost : f.b * boost;
        while (held.size && held.min() < bar && !enough()) place(held.pop()!);
      }
      while (held.size && !enough()) place(held.pop()!);
      if (!enough() && !all) continue;
      const page = order.slice(skip, skip + limit);
      const threads = page.flatMap((n) => {
        const id = idOf(n);
        return id ? [{ threadId: id, hits: byThread.get(n)!.map((d) => this.hit(id, d, q.words)) }] : [];
      });
      return { threads, words: q.words, ...(order.length > skip + limit ? { next: String(skip + limit) } : {}) };
    }
  }

  private exact(o: SearchOptions): SearchAnswer {
    const q = exactMatch(o.query);
    if (!q) return { threads: [], words: [] };
    const limit = o.limit ?? 20;
    const params: (number | string)[] = [q.match];
    let where = this.filters(o, params);
    const at = /^(-?\d+)\.(\d+)$/.exec(o.cursor ?? '');
    if (at) {
      where += ' AND (ts < ? OR (ts = ? AND rowid < ?))';
      params.push(Number(at[1]), Number(at[1]), Number(at[2]));
    }
    params.push(limit + 1);
    const found = this.db.prepare(`SELECT rowid, ts, kind, tool, off FROM docs WHERE docs MATCH ?${where} ORDER BY ts DESC, rowid DESC LIMIT ?`).all(...params) as DocRow[];
    const idOf = this.idOf();
    const threads: ThreadHits[] = [];
    for (const d of found.slice(0, limit)) {
      const id = idOf(Math.floor(d.rowid / THREAD));
      if (!id) continue;
      const hit = this.hit(id, d, q.words);
      const lastThread = threads.at(-1);
      if (lastThread?.threadId === id) lastThread.hits.push(hit);
      else threads.push({ threadId: id, hits: [hit] });
    }
    const last = found[limit - 1];
    return { threads, words: q.words, ...(found.length > limit && last ? { next: `${last.ts}.${last.rowid}` } : {}) };
  }

  private hit(id: string, d: DocRow, want: string[]): Hit {
    const raw = this.rawAt(id, d);
    let text: string | undefined;
    if (raw !== undefined) {
      // Only the part around the words is scrubbed again: an 8 MB result
      // took seconds whole.
      const [from, to] = around(raw, want, SNIPPET_SPAN);
      text = this.scrubbed(raw.slice(from, to));
    }
    return { seq: d.rowid % THREAD, ts: d.ts, kind: d.kind, ...(d.tool ? { tool: d.tool } : {}), snippet: text === undefined ? '' : snippet(text, want) };
  }

  // An indexed event's text again, as it was before scrubbing.
  private rawAt(id: string, d: DocRow): string | undefined {
    if (d.kind.startsWith('withheld')) return undefined;
    const e = readLineAt(this.file(id), d.off);
    if (!e) return undefined;
    const raw = e.type === 'tool.result' && e.truncated && e.blobPath ? (this.blobText(id, e.blobPath) ?? e.text ?? '') : eventText(e);
    return raw.length > MAX_DOC_CHARS ? raw.slice(0, MAX_DOC_CHARS) : raw;
  }

  private scrubbed(text: string): string | undefined {
    try {
      return this.scrub(text);
    } catch {
      return undefined;
    }
  }

  /**
   * Events fromSeq..toSeq as indexed (scrubbed, withheld tools named but
   * empty), at most about `maxChars` of text; `charOffset` skips that many
   * characters of the first event (as it is before scrubbing).
   */
  range(id: string, fromSeq: number, toSeq: number, maxChars: number, charOffset = 0): RangeAnswer {
    const r = this.row(id);
    if (!r) return { events: [] };
    const base = r.n * THREAD;
    const rows = this.db.prepare('SELECT rowid, ts, kind, tool, off FROM docs WHERE rowid BETWEEN ? AND ? ORDER BY rowid').all(base + Math.max(0, fromSeq), base + Math.min(THREAD - 1, toSeq)) as DocRow[];
    const out: RangeAnswer['events'] = [];
    let used = 0;
    for (const d of rows) {
      const seq = d.rowid - base;
      const left = maxChars - used;
      if (left <= 0) return { events: out, next: seq };
      const raw = this.rawAt(id, d) ?? '';
      const skip = out.length === 0 ? Math.min(charOffset, raw.length) : 0;
      // Cut where a word ends, so no secret is scrubbed in halves.
      const [from, to] = wordEdges(raw, skip, Math.min(raw.length, skip + left));
      const piece = this.scrubbed(raw.slice(from, to)) ?? '[held back: the secret check failed]';
      out.push({ seq, ts: d.ts, kind: d.kind, ...(d.tool ? { tool: d.tool } : {}), text: piece, ...(from ? { cut: from } : {}) });
      used += piece.length + 80;
      if (to < raw.length) return { events: out, next: seq, nextOffset: to };
    }
    return { events: out };
  }

  /** For tb status and the replay: threads and documents in, and the file's size. */
  stats(): { threads: number; bytes: number } {
    const threads = (this.db.prepare('SELECT count(*) AS c FROM threads').get() as { c: number }).c;
    const page = this.db.prepare('PRAGMA page_count').get() as { page_count: number };
    const size = this.db.prepare('PRAGMA page_size').get() as { page_size: number };
    return { threads, bytes: page.page_count * size.page_size };
  }

  /** A thread's first and last indexed event times (the replay's since and until). */
  span(id: string): { first?: number; last?: number } {
    const r = this.db.prepare('SELECT first_ts, last_ts FROM threads WHERE id = ?').get(id) as { first_ts: number | null; last_ts: number | null } | undefined;
    return { ...(r?.first_ts != null ? { first: r.first_ts } : {}), ...(r?.last_ts != null ? { last: r.last_ts } : {}) };
  }
}

// Lowest score first.
class MinHeap<T> {
  private items: { s: number; v: T }[] = [];
  get size(): number {
    return this.items.length;
  }
  min(): number {
    return this.items[0].s;
  }
  push(s: number, v: T): void {
    const a = this.items;
    a.push({ s, v });
    for (let i = a.length - 1; i > 0; ) {
      const p = (i - 1) >> 1;
      if (a[p].s <= a[i].s) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop(): T | undefined {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    if (a.length && last) {
      a[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l].s < a[m].s) m = l;
        if (r < a.length && a[r].s < a[m].s) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top?.v;
  }
}

// Where around `want` a snippet comes from: the first place any of them is,
// with room either side, on word edges.
function around(text: string, want: string[], span: number): [number, number] {
  if (text.length <= span) return [0, text.length];
  const lower = text.toLowerCase();
  let at = -1;
  for (const w of want) {
    const i = lower.indexOf(w);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  const start = Math.max(0, (at < 0 ? 0 : at) - span / 2);
  return wordEdges(text, start, Math.min(text.length, start + span));
}

// [from, to) moved out to the nearest whitespace (up to 16 KB each way), so
// scrubbing a piece never sees half a value: a run longer than that is cut.
export function wordEdges(text: string, from: number, to: number): [number, number] {
  const reach = 16 * 1024;
  let a = from;
  if (a > 0) {
    const lo = Math.max(0, a - reach);
    const back = text.slice(lo, a).search(/\s\S*$/);
    a = back >= 0 ? lo + back + 1 : lo;
  }
  let b = to;
  if (b < text.length) {
    const fwd = text.slice(b, b + reach).search(/\s/);
    b = fwd >= 0 ? b + fwd : Math.min(text.length, b + reach);
  }
  return [a, b];
}

/**
 * Reads whole lines of events.ndjson from `from` up to `to`, handing each
 * event and its line's offset to `each`, until `stop` says so (checked
 * between lines). Returns where it got to: never into a line not yet whole.
 */
export function readLines(fd: number, from: number, to: number, each: (e: PersistedEvent, at: number) => void, stop: () => boolean = () => false): number {
  let at = from;
  let buf = Buffer.allocUnsafe(READ_CHUNK);
  while (at < to) {
    const want = Math.min(buf.length, to - at);
    const n = fs.readSync(fd, buf, 0, want, at);
    if (n <= 0) break;
    let start = 0;
    let nl = buf.indexOf(0x0a, 0);
    if (nl < 0 || nl >= n) {
      // A line longer than the buffer: a bigger one, unless it's the end and not whole yet.
      if (at + n >= to) break;
      buf = Buffer.allocUnsafe(buf.length * 2);
      continue;
    }
    while (nl >= 0 && nl < n) {
      const line = buf.toString('utf8', start, nl);
      const lineAt = at + start;
      start = nl + 1;
      if (line) {
        let e: PersistedEvent | undefined;
        try {
          e = JSON.parse(line) as PersistedEvent;
        } catch {
          e = undefined;
        }
        if (e) each(e, lineAt);
      }
      if (stop()) return at + start;
      nl = buf.indexOf(0x0a, start);
    }
    at += start;
  }
  return at;
}

// The one event on the line at `off`.
function readLineAt(file: string, off: number): PersistedEvent | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    let size = 64 * 1024;
    for (;;) {
      const buf = Buffer.allocUnsafe(size);
      const n = fs.readSync(fd, buf, 0, size, off);
      const nl = buf.subarray(0, n).indexOf(0x0a);
      if (nl >= 0) return JSON.parse(buf.toString('utf8', 0, nl)) as PersistedEvent;
      if (n < size) return undefined;
      size *= 4;
    }
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
