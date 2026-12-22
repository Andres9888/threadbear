// The archive's text limit in Convex (docs/archive-search-plan.md, stage 3;
// convex/archive.ts setLimits, API 152): the owner sets it with
// `tb archive limits`, and the upload (archive-upload.ts) keeps under it.
// Apart from archive-upload.ts so the tb command needs nothing more.

// Past this share of the limit, threads from before (the backfill) send
// only text Convex held before; live threads go on up to the limit.
// Measured on text bytes.
export const BACKFILL_SHARE = 0.65;
// The search index's own share, whatever the text takes: so text always has
// the other 80%, the last 15% of it for live threads once the backfill has
// stopped. Convex holds the index to it (convex/archiveFiles.ts indexRoom).
export const INDEX_SHARE = 0.2;
// Periods before this week are only added while the index is under this, so
// today and the week have as much again to grow into (archive-schedule.ts roomLeft).
const OLDER_SHARE = 0.1;
export type Free = { recent: number; older: number };
/** The bytes of new index segments there's room for, by the archive's usage (one that doesn't say its limit: any). */
export function indexFree(u: { total?: number; textTotal?: number; limit?: number; leaving?: number } | undefined): Free {
  if (u?.total === undefined || u.textTotal === undefined || u.limit === undefined) return { recent: Infinity, older: Infinity };
  // What's on its way out of Convex already (retired, or staged by a put given up) counts for nothing.
  const total = u.total - (u.leaving ?? 0);
  const free = (share: number) => Math.min(share * u.limit!, u.limit! - u.textTotal!) - (total - u.textTotal!);
  return { recent: free(INDEX_SHARE), older: free(OLDER_SHARE) };
}

// A piece compressed bigger than this goes up as a note, and isn't in a
// segment (archive-index.ts pieceFate, for chunk and the build alike).
export const MAX_BLOCK = 9 * 1024 * 1024;
// What one event may put in Convex, compressed: past it the rest of it is
// a note, and in no segment either. With a stretch closing past
// archive-upload.ts's MAX_FILE bytes, a stretch is at most about three
// files, far under MAX_PARTS (archive-format.ts), which the backend takes.
export const MAX_EVENT = 16 * 1024 * 1024;

// The archive's limits as convex/archive.ts textLimits and setLimits answer, in bytes.
export type ArchiveLimits = { text: number; isDefault: boolean; textTotal: number; min: number; max: number };

/** A size the owner writes: bytes, or with K, M, G or T (powers of 1024, an optional B or iB). Undefined if it isn't one. */
export function parseSize(text: string): number | undefined {
  // A unit is K, M, G or T with an optional B or iB, or B alone: never iB alone.
  const m = /^\s*(\d+(?:\.\d+)?)\s*(?:([kmgt])(?:i?b)?|b)?\s*$/i.exec(text);
  if (!m) return undefined;
  const n = Number(m[1]) * 1024 ** ' kmgt'.indexOf((m[2] || ' ').toLowerCase());
  return Number.isFinite(n) ? Math.round(n) : undefined;
}

/** `tb archive limits`'s answer. */
export function formatArchiveLimits(l: ArchiveLimits): string {
  const size = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(n % 1024 ** 3 ? 2 : 0)} GiB` : `${(n / 1024 ** 2).toFixed(n % 1024 ** 2 ? 1 : 0)} MiB`);
  const pct = Math.round((l.textTotal / l.text) * 100);
  return [
    `archive text limit: ${size(l.text)}${l.isDefault ? ' (the default)' : ''}`,
    `in use: ${size(l.textTotal)} (${pct}%); the backfill stops at ${Math.round(BACKFILL_SHARE * 100)}% (${size(BACKFILL_SHARE * l.text)}), the search index at ${Math.round(INDEX_SHARE * 100)}%, new text pauses at the limit, text sent again goes on up to 64 MiB past it, drops never wait`,
    `set it with tb archive limits <size> (from ${size(l.min)} to ${size(l.max)}, e.g. 10G), or tb archive limits default`,
  ].join('\n');
}
