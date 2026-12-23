// Whether a place an index segment names may still be shown (stage 3, piece
// C's rule 1; docs/archive-search-plan.md, guard 8). A segment is a copy of
// text made some time ago, so nothing in it is ever shown on its own word:
// what Convex holds of the thread now decides, asked before its text is read
// and again after. Every way of taking text out does so in its first
// mutation, however many more the rest of it takes:
// - a drop lowers the thread's mark first (archive.ts dropText, whichever
//   version its runner is);
// - a clear writes the thread's `threadClears` row first (sync.ts clearThread);
// - a purge of a runner says it shares nothing first, then ends its segments (sync.ts purgeRunnerRows);
// - a move to a folder that isn't shared drops in the switch (moves.ts moveClaim).
import type { MutationCtx, QueryCtx } from './_generated/server';
import type { Doc, Id } from './_generated/dataModel';
import { hasAllowance } from './lib';
import { archiveReport, archiveUsageRow } from './archiveFiles';
import { MAX_PARTS } from '../runner/src/archive-format';

export type Place = { segment: Id<'archiveSegments'>; num: number; seq: number };
// Whose text it is, and the stretch's files in order: the event is in one of them.
export type Shown = { threadId: string; title: string; fromSeq: number; files: Doc<'archiveText'>[] };

/** For each place, what may be read and shown of it now, or null. */
export async function placesShown(ctx: QueryCtx | MutationCtx, places: Place[], now: number): Promise<(Shown | null)[]> {
  const segments = new Map<string, Doc<'archiveSegments'> | null>();
  const threads = new Map<number, OpenThread | null>();
  const sharing = new Map<string, Sharing>();
  const out: (Shown | null)[] = [];
  for (const p of places) {
    if (!segments.has(p.segment)) segments.set(p.segment, await liveSegment(ctx, p.segment, now));
    const seg = segments.get(p.segment);
    if (seg && !threads.has(p.num)) threads.set(p.num, await openThread(ctx, p.num, sharing));
    const t = seg ? threads.get(p.num) : null;
    // Past the mark: dropped, or being dropped (a drop lowers it first).
    if (!seg || !t || p.seq > t.throughSeq || !shares(t, seg)) {
      out.push(null);
      continue;
    }
    const files = await stretchOf(ctx, t.threadId, p.seq);
    out.push(files.length && sameText(files[0]!, seg) ? { threadId: t.threadId, title: t.title, fromSeq: files[0]!.fromSeq, files } : null);
  }
  return out;
}

// One a put replaced is read for its 30 s more (archive.ts RETIRE_MS); one
// a purge ended has no time left.
async function liveSegment(ctx: QueryCtx | MutationCtx, id: Id<'archiveSegments'>, now: number): Promise<Doc<'archiveSegments'> | null> {
  const seg = await ctx.db.get('archiveSegments', id);
  return seg && (seg.retireAt === undefined || seg.retireAt > now) ? seg : null;
}

type OpenThread = { threadId: string; title: string; throughSeq: number; runnerId: string; sharing: Sharing };

// The thread of a number, if any of it may be shown: there, not being
// cleared, with a mark.
async function openThread(ctx: QueryCtx | MutationCtx, num: number, sharing: Map<string, Sharing>): Promise<OpenThread | null> {
  const row = await ctx.db.query('archiveNums').withIndex('by_num', (q) => q.eq('num', num)).unique();
  if (!row) return null;
  const { threadId } = row;
  if (await ctx.db.query('threadClears').withIndex('by_threadId', (q) => q.eq('threadId', threadId)).first()) return null;
  const mark = await ctx.db.query('archiveMarks').withIndex('by_threadId', (q) => q.eq('threadId', threadId)).first();
  const t = await ctx.db.query('threads').withIndex('by_threadId', (q) => q.eq('threadId', threadId)).unique();
  if (!mark || !t?.runnerId) return null;
  if (!sharing.has(t.runnerId)) sharing.set(t.runnerId, await sharingOf(ctx, t.runnerId));
  return { threadId, title: t.title, throughSeq: mark.throughSeq, runnerId: t.runnerId, sharing: sharing.get(t.runnerId)! };
}

// Whether a runner shares its archive: by its own word, and the owner's too
// for one on a key of its own; or it has said nothing yet.
export type Sharing = 'yes' | 'no' | 'unsaid';
export async function sharingOf(ctx: QueryCtx | MutationCtx, runnerId: string): Promise<Sharing> {
  const report = await archiveReport(ctx, runnerId);
  if (report?.off) return 'no';
  if ((await ownKeyed(ctx, runnerId)) && (await archiveUsageRow(ctx, runnerId))?.allowed !== true) return 'no';
  return report ? 'yes' : 'unsaid';
}

// Whether the runner has a key of its own or ever had (a box's is its boxes
// row): revoking one takes the owner's leave with it, so it shares no more
// than before.
async function ownKeyed(ctx: QueryCtx | MutationCtx, runnerId: string): Promise<boolean> {
  if (await ctx.db.query('runnerKeys').withIndex('by_runnerId', (q) => q.eq('runnerId', runnerId)).first()) return true;
  return hasAllowance(ctx, runnerId);
}

// By the runner the thread is with now. One that has said nothing (from
// before API 178, or its search never on) shares what its own segments
// hold, as it put them there; not a thread that came from another, as only
// it knows whether the folder that went into is private, and one from before
// 178 didn't say so as it took it.
function shares(t: OpenThread, seg: Doc<'archiveSegments'>): boolean {
  return t.sharing === 'yes' || (t.sharing === 'unsaid' && t.runnerId === seg.runnerId);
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
