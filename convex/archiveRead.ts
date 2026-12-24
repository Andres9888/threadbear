// A thread's own text read from the archive (archive:readText, API 181;
// docs/archive-search-plan.md, stage 4, piece 4): what an agent opens a hit
// on another computer with, the other asleep or not. Held to the rules a hit
// is (archiveGuard.ts threadShown), asked before anything is read and again,
// all at one moment, just before it's given. Counted against what searches
// may read (archiveSearch.ts). Never gives a link to a file, and never logs
// a word of a thread, or which one it was.
import { ConvexError, v, type Infer, type ObjectType } from 'convex/values';
import { internalMutation, internalQuery, type ActionCtx, type QueryCtx } from './_generated/server';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { askerArg, byArg, countAnswer, countFor, failure, isSeqArg, READ_COST, readRange, searchGate, type Count } from './archiveSearch';
import { fileShown, threadShown } from './archiveGuard';
import { isThreadId } from './runnerAccess';
import { MAX_PARTS } from '../runner/src/archive-format';
import { readEvents } from '../runner/src/archive-texts';

/** The most characters a read answers. */
const READ_CHARS = 24_000;
const LEAST_CHARS = 100;
// It ends with what it has by then.
const READ_WITHIN_MS = 8_000;
// Files looked at in one read: as many as it has reads for.
const MOST_FILES = READ_COST.reads;
const MOST_ROWS = MOST_FILES + MAX_PARTS;
// The newest of a computer's segments looked at for when the last was built (fileShown).
const MOST_SEGMENTS = 200;

export const readArgs = {
  key: v.string(),
  // Who asks. A thread of its own isn't read here: it has that one's text itself.
  runnerId: v.string(),
  asker: askerArg,
  threadId: v.string(),
  // Seqs, both included; `charOffset`, characters of the first event to pass over.
  fromSeq: v.number(),
  toSeq: v.optional(v.number()),
  charOffset: v.optional(v.number()),
  // At most READ_CHARS, which it is when it's left out.
  maxChars: v.optional(v.number()),
};
type Args = ObjectType<typeof readArgs>;
const holeOut = v.object({ from: v.number(), to: v.number(), some: v.optional(v.literal(true)) });
/**
 * Null: nothing of that thread may be read here, whyever (none has the id, or
 * its computer doesn't share). `next`: where to go on, `nextOffset`
 * characters into it. `holes`: events Convex holds no text for, of those
 * asked for up to there (`some`: of some of them). `through`: the last event
 * it holds. `stopped`: why it ended short of what fits. `big`: an event with more text than one read takes.
 */
export const readAnswer = v.union(
  v.null(),
  v.object({
    computer: v.string(),
    title: v.string(),
    events: v.array(v.object({ seq: v.number(), ts: v.number(), kind: v.string(), tool: v.optional(v.string()), text: v.string(), from: v.optional(v.number()), big: v.optional(v.literal(true)) })),
    next: v.optional(v.number()),
    nextOffset: v.optional(v.number()),
    holes: v.array(holeOut),
    through: v.number(),
    stopped: v.optional(v.union(v.literal('time'), v.literal('text'), v.literal('fault'), v.literal('changing'))),
  }),
);
type Answer = Infer<typeof readAnswer>;

/** The key's gate, the agent's, and the most it may read counted. */
export const readCount = internalMutation({
  args: readArgs,
  returns: countAnswer,
  handler: (ctx, a) =>
    countFor(ctx, a, 'readText', READ_COST, () => {
      if (!isThreadId(a.threadId)) throw new ConvexError({ kind: 'badArgs', message: 'threadId must be a thread id' });
      if (![a.fromSeq, a.toSeq, a.charOffset, a.maxChars].every((n) => n === undefined || isSeqArg(n))) throw new ConvexError({ kind: 'badArgs', message: 'fromSeq, toSeq, charOffset and maxChars are whole numbers' });
    }),
});

type Open = { runnerId: string; title: string; through: number; holes: { from: number; to: number; some?: true }[]; may: (f: Doc<'archiveText'>) => boolean };

// What may be read of a thread now. Never one the runner that asks has.
async function open(ctx: QueryCtx, threadId: string, but: string): Promise<Open | null> {
  const t = await threadShown(ctx, threadId);
  if (!t || t.runnerId === but || t.throughSeq < 0) return null;
  let builtRev: number | undefined;
  if (t.sharing === 'unsaid') {
    const its = await ctx.db.query('archiveSegments').withIndex('by_runner_retire_t0', (q) => q.eq('runnerId', t.runnerId).eq('retireAt', undefined)).order('desc').take(MOST_SEGMENTS);
    if (its.length) builtRev = Math.max(...its.map((s) => s.builtRev));
  }
  const may = (f: Doc<'archiveText'>) => fileShown(t, f, builtRev);
  // Of a computer that has yet to say what it shares, and nothing of it is: as if it weren't there.
  if (t.sharing === 'unsaid') {
    let some = false;
    for await (const f of ctx.db.query('archiveText').withIndex('by_thread_seq', (q) => q.eq('threadId', threadId).lte('fromSeq', t.throughSeq))) if ((some = may(f))) break;
    if (!some) return null;
  }
  return { runnerId: t.runnerId, title: t.title, through: t.throughSeq, holes: (t.mark.holes ?? []).map(({ from, to, mixed }) => ({ from, to, ...(mixed ? { some: true as const } : {}) })), may };
}

// The rows of the stretch that has a seq and of those after it, in order, up to `to`.
async function filesFrom(ctx: QueryCtx, threadId: string, seq: number, to: number): Promise<Doc<'archiveText'>[]> {
  const at = await ctx.db.query('archiveText').withIndex('by_thread_seq', (q) => q.eq('threadId', threadId).lte('fromSeq', seq)).order('desc').first();
  const from = at && at.toSeq >= seq ? at.fromSeq : seq;
  return ctx.db.query('archiveText').withIndex('by_thread_seq', (q) => q.eq('threadId', threadId).gte('fromSeq', from).lte('fromSeq', to)).take(MOST_ROWS);
}

type Linked = { id: Id<'_storage'>; bytes: number; url: string; first: number };
type Start = { files: Linked[]; past?: number } | null;

/** The files to read, in order, with links to them for the action alone. `past`: where the first file it has no room for starts. */
export const readStart = internalQuery({
  args: { threadId: v.string(), but: v.string(), fromSeq: v.number(), toSeq: v.number() },
  // For the action below alone (Start).
  returns: v.any(),
  handler: async (ctx, { threadId, but, fromSeq, toSeq }): Promise<Start> => {
    const t = await open(ctx, threadId, but);
    if (!t) return null;
    const rows = await filesFrom(ctx, threadId, fromSeq, Math.min(toSeq, t.through));
    const want = rows.filter((f) => t.may(f) && (f.last ?? f.toSeq) >= fromSeq && (f.first ?? f.fromSeq) <= toSeq);
    const files: Linked[] = [];
    for (const f of want.slice(0, MOST_FILES)) {
      // None: a read of it fails, and that's said.
      files.push({ id: f.storageId, bytes: f.bytes, first: f.first ?? f.fromSeq, url: (await ctx.storage.getUrl(f.storageId)) ?? '' });
    }
    const [next, end] = [want[MOST_FILES], rows.length === MOST_ROWS ? rows.at(-1)! : undefined];
    const past = next ? (next.first ?? next.fromSeq) : end && (end.last ?? end.fromSeq);
    return { files, ...(past === undefined ? {} : { past }) };
  },
});

type Last = { computer: string; title: string; through: number; holes: Open['holes']; there: boolean[] } | null;

/** All that the answer is to say, asked at one moment just before it's given: which of the files read may still be shown, and how far. */
export const readLast = internalQuery({
  // `by`: who asks, who must still be let.
  args: { by: byArg, threadId: v.string(), files: v.array(v.id('_storage')), fromSeq: v.number(), toSeq: v.number() },
  // For the action below alone (Last).
  returns: v.any(),
  handler: async (ctx, { by, threadId, files, fromSeq, toSeq }): Promise<Last> => {
    await searchGate(ctx, by, 'readText');
    const t = await open(ctx, threadId, by.runnerId);
    if (!t) return null;
    const there = [];
    for (const id of files) {
      const f = await ctx.db.query('archiveText').withIndex('by_storageId', (q) => q.eq('storageId', id)).first();
      there.push(f?.threadId === threadId && t.may(f));
    }
    // What's there and may not be shown is as good as not there.
    const kept = await filesFrom(ctx, threadId, fromSeq, Math.min(toSeq, t.through));
    const holes = [...t.holes, ...kept.filter((f) => !t.may(f)).map((f) => ({ from: f.fromSeq, to: f.toSeq }))].filter((h) => h.from <= toSeq && h.to >= fromSeq && h.from <= t.through).sort((x, y) => x.from - y.from);
    const row = await ctx.db.query('runners').withIndex('by_runnerId', (q) => q.eq('runnerId', t.runnerId)).first();
    return { computer: row?.name ?? t.runnerId, title: t.title, through: t.through, holes, there };
  },
});

export async function runRead(ctx: ActionCtx, a: Args): Promise<Answer> {
  const began = Date.now();
  const counted: Count = await ctx.runMutation(internal.archiveRead.readCount, a);
  const { who, at } = counted;
  const left = () => READ_WITHIN_MS - (Date.now() - began);
  const cost = { reads: 0, bytes: 0 };
  let how = 'failed';
  let fault: string | undefined;
  const toSeq = Math.max(a.fromSeq, a.toSeq ?? Number.MAX_SAFE_INTEGER);
  try {
    const start: Start = await ctx.runQuery(internal.archiveRead.readStart, { threadId: a.threadId, but: a.runnerId, fromSeq: a.fromSeq, toSeq });
    if (!start) {
      how = 'none';
      return null;
    }
    const got = await readEvents(start.files, { fromSeq: a.fromSeq, toSeq, charOffset: a.charOffset ?? 0, maxChars: Math.max(LEAST_CHARS, Math.min(READ_CHARS, a.maxChars ?? READ_CHARS)), reads: READ_COST.reads, bytes: READ_COST.bytes, ...(start.past === undefined ? {} : { past: start.past }) }, {
      late: () => left() <= 0,
      read: (f, from, to) => {
        cost.reads++;
        cost.bytes += to - from;
        return readRange(f.url, from, to, () => left() <= 0, left);
      },
    });
    fault = got.fault;
    // However late it is: nothing is shown on an older word than this.
    const last: Last = await ctx.runQuery(internal.archiveRead.readLast, { by: { key: a.key, runnerId: a.runnerId, asker: a.asker }, threadId: a.threadId, files: start.files.map((f) => f.id), fromSeq: a.fromSeq, toSeq });
    if (!last) {
      how = 'none';
      return null;
    }
    // From the first event that may not be shown any more on, none is: it's being sent again, or was taken out.
    const gone = got.events.findIndex((e) => e.seq > last.through || e.files.some((i) => !last.there[i]));
    const events = gone < 0 ? got.events : got.events.slice(0, gone);
    const on = gone < 0 ? { next: got.next, nextOffset: got.nextOffset, stopped: got.stopped } : { next: got.events[gone]!.seq, nextOffset: got.events[gone]!.from, stopped: 'changing' as const };
    // Past the end of what's there now, there's nowhere to go on to.
    const more = on.next !== undefined && on.next <= last.through;
    const to = more ? on.next! : toSeq;
    how = String(events.length);
    return {
      computer: last.computer,
      title: last.title,
      events: events.map(({ files: _, ...e }) => e),
      ...(more ? { next: on.next!, ...(on.nextOffset ? { nextOffset: on.nextOffset } : {}) } : {}),
      holes: last.holes.filter((h) => h.from <= to),
      through: last.through,
      ...(on.stopped ? { stopped: on.stopped } : {}),
    };
  } catch (e) {
    throw failure(e);
  } finally {
    console.log(JSON.stringify({ archiveRead: { who, runnerId: a.runnerId, at, ...cost, ms: Date.now() - began, events: how, ...(fault === undefined ? {} : { unread: fault }) } }));
    // Not put right, it's counted at the most it might have read till the window is over; the answer stands.
    await ctx.runMutation(internal.archiveSearch.searchEnd, { ...counted, ...cost }).catch((e) => console.log(JSON.stringify({ archiveSearchUncounted: { who, at, why: e instanceof Error ? e.name : 'failed' } })));
  }
}
