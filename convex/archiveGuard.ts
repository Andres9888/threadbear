// Whether a place an index segment names may still be shown (stage 3, piece
// C's rule 1; docs/archive-search-plan.md, guard 8). A segment is a copy of
// text made some time ago, so nothing in it is ever shown on its own word:
// what Convex holds of the thread now decides, asked before its text is read
// and again after. Every way of taking text out does so in its first
// mutation, however many more the rest of it takes:
// - a drop lowers the thread's mark first (archive.ts dropText, whichever
//   version its runner is);
// - a clear writes the thread's `threadClears` row first (sync.ts clearThread);
// - a purge of a runner ends its segments first (sync.ts purgeRunnerRows);
// - a move to a folder that isn't shared drops in the switch (moves.ts moveClaim).
import type { MutationCtx, QueryCtx } from './_generated/server';
import type { Doc, Id } from './_generated/dataModel';
import { hasAllowance } from './lib';
import { archiveUsageRow } from './archiveFiles';
import { MAX_PARTS } from '../runner/src/archive-format';

export type Place = { segment: Id<'archiveSegments'>; num: number; seq: number };
// Whose text it is, and the stretch's files in order: the event is in one of them.
export type Shown = { threadId: string; fromSeq: number; files: Doc<'archiveText'>[] };

/** For each place, what may be read and shown of it now, or null. */
export async function placesShown(ctx: QueryCtx | MutationCtx, places: Place[], now: number): Promise<(Shown | null)[]> {
  const segments = new Map<string, Doc<'archiveSegments'> | null>();
  const threads = new Map<number, OpenThread | null>();
  const shares = new Map<string, boolean>();
  const out: (Shown | null)[] = [];
  for (const p of places) {
    if (!segments.has(p.segment)) segments.set(p.segment, await liveSegment(ctx, p.segment, now));
    const seg = segments.get(p.segment);
    if (seg && !threads.has(p.num)) threads.set(p.num, await openThread(ctx, p.num, shares));
    const t = seg ? threads.get(p.num) : null;
    // Past the mark: dropped, or being dropped (a drop lowers it first).
    if (!seg || !t || p.seq > t.throughSeq) {
      out.push(null);
      continue;
    }
    const files = await stretchOf(ctx, t.threadId, p.seq);
    out.push(files.length && sameText(files[0]!, seg) ? { threadId: t.threadId, fromSeq: files[0]!.fromSeq, files } : null);
  }
  return out;
}

// One a put replaced is read for its 30 s more (archive.ts RETIRE_MS); one
// a purge ended has no time left.
async function liveSegment(ctx: QueryCtx | MutationCtx, id: Id<'archiveSegments'>, now: number): Promise<Doc<'archiveSegments'> | null> {
  const seg = await ctx.db.get('archiveSegments', id);
  return seg && (seg.retireAt === undefined || seg.retireAt > now) ? seg : null;
}

type OpenThread = { threadId: string; throughSeq: number };

// The thread of a number, if any of it may be shown: there, not being
// cleared, with a mark, and with a runner that shares its archive.
async function openThread(ctx: QueryCtx | MutationCtx, num: number, shares: Map<string, boolean>): Promise<OpenThread | null> {
  const row = await ctx.db.query('archiveNums').withIndex('by_num', (q) => q.eq('num', num)).unique();
  if (!row) return null;
  const { threadId } = row;
  if (await ctx.db.query('threadClears').withIndex('by_threadId', (q) => q.eq('threadId', threadId)).first()) return null;
  const mark = await ctx.db.query('archiveMarks').withIndex('by_threadId', (q) => q.eq('threadId', threadId)).first();
  const t = await ctx.db.query('threads').withIndex('by_threadId', (q) => q.eq('threadId', threadId)).unique();
  if (!mark || !t?.runnerId) return null;
  if (!shares.has(t.runnerId)) shares.set(t.runnerId, await sharesArchive(ctx, t.runnerId));
  return shares.get(t.runnerId) ? { threadId, throughSeq: mark.throughSeq } : null;
}

// A runner on a key of its own shares only while the owner lets it; the owner's always do.
async function sharesArchive(ctx: QueryCtx | MutationCtx, runnerId: string): Promise<boolean> {
  return !(await hasAllowance(ctx, runnerId)) || (await archiveUsageRow(ctx, runnerId))?.allowed === true;
}

// The files of the stored stretch that holds a seq, in order; none if none does.
async function stretchOf(ctx: QueryCtx | MutationCtx, threadId: string, seq: number): Promise<Doc<'archiveText'>[]> {
  const last = await ctx.db.query('archiveText').withIndex('by_thread_seq', (q) => q.eq('threadId', threadId).lte('fromSeq', seq)).order('desc').first();
  if (!last || last.toSeq < seq) return [];
  if (last.parts === 1) return [last];
  return ctx.db.query('archiveText').withIndex('by_thread_seq', (q) => q.eq('threadId', threadId).eq('fromSeq', last.fromSeq)).take(MAX_PARTS);
}

// Whether the segment was built from this very text: its runner uploaded it,
// no later than the build. 947 rows of 18 Dec 2026 have neither field (from
// before rev and uploadedBy): all of one runner's, so its `runnerId` stands
// in. One since moved can't match wrongly: a runner never indexes the text
// from before its move-in note.
function sameText(row: Doc<'archiveText'>, seg: Doc<'archiveSegments'>): boolean {
  return (row.uploadedBy ?? row.runnerId) === seg.runnerId && (row.rev ?? 0) <= seg.builtRev;
}
