// The hourly token totals that have left token-tally.json, kept for good in
// <data dir>/token-history.json (Mike, 28 Dec 2026: "can't we just keep them
// forever?"). They're small, about 1 MB for a year of his.
//
// A file of its own, as token-tally.json is only a cache: lost or out of
// date, it's read again from the CLIs' transcripts, and a runner from before
// this drops its old hours. By the time an hour is this old its transcript
// may be gone, so this can be the only copy.
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from './fsutil.ts';
import type { Logger } from './log.ts';
import type { HourRow, SpendRow } from './token-tally.ts';

type HistoryFile = { version: 1; hours: Record<string, HourRow[]>; spend: Record<string, SpendRow[]> };
type ByLogin<R> = Map<string, Map<string, R>>;

const isHour = (r: unknown): r is HourRow => Array.isArray(r) && r.length === 5 && r.every((n) => typeof n === 'number');
const isSpend = (r: unknown): r is SpendRow => Array.isArray(r) && r.length === 5 && [0, 3, 4].every((i) => typeof r[i] === 'number') && typeof r[1] === 'string' && typeof r[2] === 'string';
const hourKey = (r: HourRow): string => String(r[0]);
const spendKey = (r: SpendRow): string => JSON.stringify(r.slice(0, 3));
const hourTokens = (r: HourRow): number => r[1] + r[2] + r[3] + r[4];

function put<R>(to: ByLogin<R>, id: string, key: string, row: R, size: (r: R) => number): boolean {
  let m = to.get(id);
  if (!m) to.set(id, (m = new Map()));
  const have = m.get(key);
  // One that's here already came from a tally that was then lost or put
  // back: the same hour counted twice over, not more of it.
  if (have !== undefined && size(have) >= size(row)) return false;
  m.set(key, row);
  return true;
}

export class TokenHistory {
  private readonly file: string;
  private readonly log: Logger;
  private readonly hours: ByLogin<HourRow> = new Map();
  private readonly spend: ByLogin<SpendRow> = new Map();
  // Set when what's there can't be read: it's never written over, so the
  // tally keeps its old hours itself.
  private broken = false;
  // Kept here but not on disk yet: the last write failed.
  private unsaved = false;

  constructor(dataDir: string, log: Logger) {
    this.file = path.join(dataDir, 'token-history.json');
    this.log = log;
    let text: string;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.fail(e);
      return;
    }
    try {
      const saved = JSON.parse(text) as HistoryFile;
      if (saved?.version !== 1) throw new Error(`version ${String(saved?.version)}`);
      for (const [id, rows] of Object.entries(saved.hours)) for (const r of rows) if (isHour(r)) put(this.hours, id, hourKey(r), r, hourTokens);
      for (const [id, rows] of Object.entries(saved.spend)) for (const r of rows) if (isSpend(r)) put(this.spend, id, spendKey(r), r, (s) => s[4]);
    } catch (e) {
      this.fail(e);
    }
  }

  private fail(e: unknown): void {
    this.broken = true;
    this.log.error('token history: could not read token-history.json, so it is left alone', { error: String(e) });
  }

  // Keeps these rows. False when they aren't safely on disk, so the caller
  // holds on to them.
  keep(hours: Map<string, HourRow[]>, spend: Map<string, SpendRow[]>): boolean {
    if (this.broken) return false;
    let changed = false;
    for (const [id, rows] of hours) for (const r of rows) changed = put(this.hours, id, hourKey(r), r, hourTokens) || changed;
    for (const [id, rows] of spend) for (const r of rows) changed = put(this.spend, id, spendKey(r), r, (s) => s[4]) || changed;
    if (!changed && !this.unsaved) return true;
    this.unsaved = true;
    const plain = <R extends HourRow | SpendRow>(m: ByLogin<R>): Record<string, R[]> => Object.fromEntries([...m].map(([id, rows]) => [id, [...rows.values()].sort((a, b) => a[0] - b[0])]));
    try {
      atomicWriteFileSync(this.file, JSON.stringify({ version: 1, hours: plain(this.hours), spend: plain(this.spend) } satisfies HistoryFile) + '\n');
    } catch (e) {
      this.log.warn('token history: could not write token-history.json', { error: String(e) });
      return false;
    }
    this.unsaved = false;
    return true;
  }

  hourRows(): Iterable<[string, Iterable<HourRow>]> {
    return [...this.hours].map(([id, m]) => [id, m.values()]);
  }

  spendRows(): Iterable<[string, Iterable<SpendRow>]> {
    return [...this.spend].map(([id, m]) => [id, m.values()]);
  }
}
