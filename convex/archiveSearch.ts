// The archive's search (archive:search, API 178; docs/archive-search-plan.md,
// stage 3, piece C; docs/protocol/keys.md, "Searching the archive"). An
// action in the default runtime: what it may read counted, the live segments'
// rows in one query, the search over their files (runner/src/archive-find.ts),
// and each place shown only by what Convex's text of it holds now
// (runner/src/archive-texts.ts, archiveGuard.ts). Last, one query more over all it's to say (searchLast), so
// that everything in an answer was true at one moment. What a thread had before
// it moved is in no segment, so it's read from its files, last (olderOf).
//
// What a search may read is counted before it reads anything, and what it did
// read after (searchCount, searchEnd). Its log line has who, when, how much,
// how long and why any text couldn't be read (archive-texts.ts faultOf): never
// a word of the query, a title or a snippet.
import { ConvexError, v, type Infer, type ObjectType } from 'convex/values';
import { internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from './_generated/server';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { actAs, forbidden, runnerAuth } from './lib';
import { isThreadId, validRunnerId, type Caller } from './runnerAccess';
import { archiveReport, archiveUsageRow, takenSince, type Again } from './archiveFiles';
import { askerMay, olderShown, placesShown, sharingOf, threadShown, wholeBefore, type Sharing } from './archiveGuard';
import { FIND_LIMITS, fitsWords, type FindSegment } from '../runner/src/archive-find';
import { asOf, computerOf, type Computer } from '../runner/src/archive-said';
import { SEG_MAX_PARTS, SLOT_BYTES } from '../runner/src/archive-segment';
import { TextFault } from '../runner/src/archive-format';
import { OLDER_LIMITS, searchOlder, searchText, TEXT_LIMITS, withOlder } from '../runner/src/archive-texts';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const MIB = 1024 * 1024;

// The most one search reads, counted before it starts; `least`, counted for
// one that read next to nothing, for its queries. A read of a thread's text
// (archiveRead.ts) has less of both, out of the same budget.
export type Counted = { reads: number; bytes: number; least: number };
const SEARCH_COST: Counted = { reads: FIND_LIMITS.reads + TEXT_LIMITS.reads, bytes: FIND_LIMITS.bytes + TEXT_LIMITS.bytes, least: 50 };
export const READ_COST: Counted = { reads: 40, bytes: 8 * MIB, least: 5 };
/**
 * What searches and reads may read, by hour and by day: of one key, and all together.
 * From the first Mac's own use to Dec 2026: 30 searches a day, 103 in the
 * busiest day and 24 in the busiest hour, each 235 reads and 1 MB in the
 * middle; and three computers with a year of history, 1,000 reads and 5 MB.
 * So the busiest hour ever, with all that history, is 24,000 reads and 120
 * MB, and the busiest day 103,000 and 500 MB: the main computer may do over twice that
 * (four times, in bytes, as some 20 searches at once each count the most
 * they may read till they're done). All together, twice one key. An agent
 * searching in a loop is stopped after some 250 usual searches in an hour.
 *
 * Another computer's key (`key`, API 182) has a quarter of the main one's
 * (`owner`): some 60 usual searches an hour. All of those together (`keys`)
 * have what's left of the whole, so however many of them loop, the main
 * computer never goes short, nor waits on a row they write.
 */
export const SEARCH_BUDGET = {
  owner: { hour: { reads: 60_000, bytes: 512 * MIB }, day: { reads: 240_000, bytes: 2048 * MIB } },
  key: { hour: { reads: 15_000, bytes: 128 * MIB }, day: { reads: 60_000, bytes: 512 * MIB } },
  keys: { hour: { reads: 60_000, bytes: 512 * MIB }, day: { reads: 240_000, bytes: 2048 * MIB } },
};

// One that runs longer reads no more: what it lists stays readable for 30 s
// after a put replaces it (archive.ts RETIRE_MS).
const SEARCH_MS = 20_000;
// The least a caller may ask for in place of it (`withinMs`).
const LEAST_MS = 1000;
const READ_MS = 8_000;
const MAX_QUERY = 4000;
// Segments whose files' links are asked for in one query, and the most of one
// runner's asked for: more than a search has reads to look anything up in, so
// any past them are said as further back than it got.
const LINKS_PAGE = 100;
const MOST_LIVE = 512;
// And of all the computers' together, shared between them.
const MOST_LIVE_ALL = 2000;
// Threads that came from another computer named of each.
const MOST_MOVED = OLDER_LIMITS.threads;
// More computers than anyone has.
const MOST_RUNNERS = 50;
// Rows of keys, and of runners that aren't boxes, looked at, revoked ones too: a few dozen at the very most. More of either is said.
const MOST_KEYS = 500;
const MOST_EXCLUDED = 100;

export const askerArg = v.object({ threadId: v.string(), outside: v.optional(v.string()) });
export const searchArgs = {
  key: v.string(),
  // Who asks, for the log.
  runnerId: v.string(),
  query: v.string(),
  mode: v.optional(v.union(v.literal('ranked'), v.literal('exact'))),
  // Event times, ms: from `since`, before `until`.
  since: v.optional(v.number()),
  until: v.optional(v.number()),
  // Only these computers' text; none: every one that has any here.
  runners: v.optional(v.array(v.string())),
  // Never these threads (the one that asks).
  exclude: v.optional(v.array(v.string())),
  // API 181. For an agent, which has its own computer's index: every computer but the one that asks.
  elsewhere: v.optional(v.boolean()),
  // Answers with what it has after this long, ms, if that's sooner than its own limit.
  withinMs: v.optional(v.number()),
  // The agent's thread, which `elsewhere` must name: refused to one held back by outside content (archiveGuard.ts askerMay), and left out of the answer.
  asker: v.optional(askerArg),
};
type Args = ObjectType<typeof searchArgs>;
const placeArg = v.object({ segment: v.id('archiveSegments'), num: v.number(), seq: v.number() });
const spanOut = v.object({ from: v.number(), to: v.number() });
const computerOut = v.object({
  runnerId: v.string(),
  name: v.string(),
  heard: v.optional(v.number()),
  off: v.optional(v.literal(true)),
  cant: v.optional(v.union(v.literal('reading'), v.literal('unsure'))),
  again: v.optional(v.literal(true)),
  over: v.optional(v.literal(true)),
  moved: v.optional(v.object({ n: v.number(), more: v.optional(v.literal(true)), some: v.array(v.object({ id: v.string(), title: v.optional(v.string()), at: v.number() })) })),
  lost: v.optional(v.number()),
  to: v.optional(v.number()),
  gaps: v.array(spanOut),
  missing: v.array(v.object({ why: v.string(), n: v.number(), some: v.array(v.object({ id: v.string(), title: v.optional(v.string()) })) })),
  segments: v.number(),
  searched: v.number(),
  from: v.optional(v.number()),
  none: v.optional(v.literal(true)),
});
export const searchAnswer = v.object({
  hits: v.array(v.object({ runnerId: v.string(), threadId: v.string(), title: v.string(), seq: v.number(), piece: v.number(), ts: v.number(), kind: v.string(), tool: v.optional(v.string()), snippet: v.string(), score: v.number(), old: v.optional(v.literal(true)) })),
  words: v.array(v.string()),
  computers: v.array(computerOut),
  others: v.optional(v.literal(true)),
  unread: v.array(v.string()),
  leftOut: v.array(v.string()),
  leftOutOn: v.optional(v.array(v.object({ runnerId: v.string(), words: v.array(v.string()), big: v.optional(v.literal(true)) }))),
  more: v.boolean(),
  unsure: v.number(),
  capped: v.optional(v.union(v.literal('time'), v.literal('text'))),
  cost: v.object({ reads: v.number(), bytes: v.number(), ms: v.number() }),
});
type Answer = Infer<typeof searchAnswer>;

const bad = (message: string) => new ConvexError({ kind: 'badArgs', message });
export const isSeqArg = (n: number) => Number.isSafeInteger(n) && n >= 0;
// What a search or a read throws when something in it fails: never the
// error's own message, which may quote what was asked for or found.
export const failure = (e: unknown) => (e instanceof ConvexError ? e : new ConvexError({ kind: 'failed', message: `It failed (${e instanceof Error ? e.name : 'no error'}).` }));

// ---- Counting

type Use = { reads: number; bytes: number };
const windowsAt = (now: number) => ({ hour: now - (now % HOUR_MS), day: now - (now % DAY_MS) });
const useRow = (ctx: QueryCtx | MutationCtx, key: string) => ctx.db.query('archiveSearchUse').withIndex('by_key', (q) => q.eq('key', key)).unique();

const OWNER_WHO = 'owner';
const whoOf = (keyId: string) => `key:${keyId}`;
// The rows a search or a read is counted in, and what each may have.
const rowsOf = (who: string) => (who === OWNER_WHO ? ([[who, SEARCH_BUDGET.owner]] as const) : ([[who, SEARCH_BUDGET.key], ['keys', SEARCH_BUDGET.keys]] as const));

/** Counts the most a search or a read may read against its key, or refuses it with nothing counted. */
async function count(ctx: MutationCtx, who: string, fn: 'search' | 'readText', now: number, most: Counted): Promise<void> {
  const at = windowsAt(now);
  const rows = [];
  for (const [key, may] of rowsOf(who)) {
    const row = await useRow(ctx, key);
    const next: Omit<Doc<'archiveSearchUse'>, '_id' | '_creationTime'> = { key, hour: { from: at.hour, reads: 0, bytes: 0 }, day: { from: at.day, reads: 0, bytes: 0 } };
    for (const w of ['hour', 'day'] as const) {
      if (row?.[w].from === at[w]) next[w] = { ...row[w] };
      next[w].reads += most.reads;
      next[w].bytes += most.bytes;
      if (next[w].reads <= may[w].reads && next[w].bytes <= may[w].bytes) continue;
      const again = at[w] + (w === 'hour' ? HOUR_MS : DAY_MS);
      throw new ConvexError({ kind: 'rateLimited', per: w, again, message: `Searches of the archive have read all they may this ${w}${key === 'keys' ? ", all the other computers' together" : ''}; again from ${new Date(again).toISOString().slice(0, 16).replace('T', ' ')}Z.` });
    }
    const n = fn === 'search' ? 'searches' : 'texts';
    next.day[n] = (next.day[n] ?? 0) + 1;
    rows.push({ row, next });
  }
  for (const { row, next } of rows) {
    if (row) await ctx.db.replace('archiveSearchUse', row._id, next);
    else await ctx.db.insert('archiveSearchUse', next);
  }
}

export const usedToday = v.object({ searches: v.number(), texts: v.number(), bytes: v.number(), full: v.optional(v.union(v.literal('hour'), v.literal('day'))) });
/** What a runner's key has searched and read since the day began (UTC), and whether it has no room for another search this hour or day. */
export async function usedBy(ctx: QueryCtx, keyId: string, now: number): Promise<Infer<typeof usedToday>> {
  const at = windowsAt(now);
  const row = await useRow(ctx, whoOf(keyId));
  const day = row?.day.from === at.day ? row.day : undefined;
  const full = (['day', 'hour'] as const).find((w) => row?.[w].from === at[w] && (row[w].reads + SEARCH_COST.reads > SEARCH_BUDGET.key[w].reads || row[w].bytes + SEARCH_COST.bytes > SEARCH_BUDGET.key[w].bytes));
  return { searches: day?.searches ?? 0, texts: day?.texts ?? 0, bytes: day?.bytes ?? 0, ...(full ? { full } : {}) };
}

const countedV = v.object({ reads: v.number(), bytes: v.number(), least: v.number() });
export const countAnswer = v.object({ who: v.string(), at: v.number(), most: countedV });
export type Count = Infer<typeof countAnswer>;

/** The owner, or a runner whose agents the owner lets search (archive:allowSearch). */
export const maySearch = async (ctx: QueryCtx | MutationCtx, caller: Caller, runnerId: string) => caller.owner || (await archiveUsageRow(ctx, runnerId))?.searches === true;

export const byArg = v.object({ key: v.string(), runnerId: v.string(), asker: v.optional(askerArg) });
/**
 * Who asks, and whether they may: the owner; or another computer's runner on
 * its own key, for an agent of its own, while the owner lets that computer
 * search (archive:allowSearch). Whether it shares its own threads is no part
 * of it. Asked before anything is read, and again with the last word on what
 * may be shown (searchLast, readLast): a key revoked, a switch turned off or
 * outside content reaching the thread meanwhile gives nothing.
 */
export async function searchGate(ctx: QueryCtx | MutationCtx, a: Infer<typeof byArg>, fn: 'search' | 'readText'): Promise<Caller> {
  const caller = await runnerAuth(ctx, a.key, fn);
  await actAs(ctx, caller, a.runnerId);
  if (!(await maySearch(ctx, caller, a.runnerId))) throw new ConvexError({ kind: 'searchOff', message: "This computer isn't allowed to search the others: the user allows it on the main computer." });
  if (!a.asker) return caller;
  if (!isThreadId(a.asker.threadId)) throw bad('asker must name its thread');
  if (!caller.owner) {
    const its = await ctx.db.query('threads').withIndex('by_threadId', (q) => q.eq('threadId', a.asker!.threadId)).unique();
    if (its && its.runnerId !== a.runnerId) throw forbidden("ask for another runner's thread");
  }
  if (!(await askerMay(ctx, a.asker))) throw new ConvexError({ kind: 'outside', message: "a thread that outside content holds back can't read other threads' tool calls" });
  return caller;
}

/** The gate, and the most a call may read counted. */
export async function countFor(ctx: MutationCtx, a: Infer<typeof byArg>, fn: 'search' | 'readText', most: Counted, check: (caller: Caller) => void): Promise<Count> {
  const caller = await searchGate(ctx, a, fn);
  check(caller);
  const at = Date.now();
  const who = caller.owner ? OWNER_WHO : whoOf(caller.keyId ?? caller.runnerId);
  await count(ctx, who, fn, at, most);
  return { who, at, most };
}

/** What a search or a read counted at `at` really read, in place of the most it could, which is given back as it was counted (`most`). A window over since keeps nothing of it. */
export const searchEnd = internalMutation({
  args: { who: v.string(), at: v.number(), most: countedV, reads: v.number(), bytes: v.number() },
  returns: v.null(),
  handler: async (ctx, { who, at, most, reads, bytes }) => {
    const was = windowsAt(at);
    const less = (u: Use) => ({ reads: Math.max(0, u.reads - most.reads + Math.max(most.least, reads)), bytes: Math.max(0, u.bytes - most.bytes + bytes) });
    for (const [key] of rowsOf(who)) {
      const row = await useRow(ctx, key);
      if (!row) continue;
      const patch = Object.fromEntries((['hour', 'day'] as const).flatMap((w) => (row[w].from === was[w] ? [[w, { ...row[w], ...less(row[w]) }]] : [])));
      if (Object.keys(patch).length) await ctx.db.patch('archiveSearchUse', row._id, patch);
    }
    return null;
  },
});

// ---- What there is to search

// Every runner with anything of the archive here: a segment, a word of its
// own, a mark of text, or a thread that moved to it (one read each); and the
// other active ones, which have `nothing` of it: with a key that works, or on
// the owner's. Not a box. `names`: as their keys have them. `others`: there
// are more than one search asks.
async function runnersHere(ctx: QueryCtx, but?: string): Promise<{ ids: string[]; nothing: Set<string>; names: Map<string, string>; others: boolean }> {
  const ids = new Set<string>();
  for (const after of [
    (last: string) => ctx.db.query('archiveSegments').withIndex('by_runner_retire_t0', (q) => q.gt('runnerId', last)).first(),
    (last: string) => ctx.db.query('archiveReports').withIndex('by_runnerId', (q) => q.gt('runnerId', last)).first(),
    (last: string) => ctx.db.query('archiveMarks').withIndex('by_runner_thread', (q) => q.gt('runnerId', last)).first(),
    // One a thread has just moved to, its mark still to follow.
    async (last: string) => ((m) => m && { runnerId: m.movedTo! })(await ctx.db.query('archiveMarks').withIndex('by_moved', (q) => q.gt('movedTo', last)).first()),
  ]) {
    for (let last = '', n = 0; n <= MOST_RUNNERS; n++) {
      const row = await after(last);
      if (!row) break;
      last = row.runnerId;
      ids.add(last);
    }
  }
  const held = new Set(ids);
  const names = new Map<string, string>();
  const revoked = new Set<string>();
  // A row a key: a few, and those revoked.
  const keys = await ctx.db.query('runnerKeys').take(MOST_KEYS + 1);
  const runners = await ctx.db.query('runners').withIndex('by_box', (q) => q.eq('box', undefined)).take(MOST_KEYS + 1);
  for (const k of keys) {
    if (k.revokedAt !== undefined) revoked.add(k.runnerId);
    else {
      ids.add(k.runnerId);
      names.set(k.runnerId, k.name);
    }
  }
  // A box's from before `box` was put on them has its row in `boxes`.
  for (const r of runners) if (!ids.has(r.runnerId) && !revoked.has(r.runnerId) && !(await ctx.db.query('boxes').withIndex('by_runnerId', (q) => q.eq('runnerId', r.runnerId)).first())) ids.add(r.runnerId);
  if (but !== undefined) ids.delete(but);
  // Those with something here first: more than are asked is said.
  const list = [...ids].sort((a, b) => Number(held.has(b)) - Number(held.has(a)) || (a < b ? -1 : 1));
  return { ids: list.slice(0, MOST_RUNNERS), nothing: new Set(list.filter((id) => !held.has(id))), names, others: list.length > MOST_RUNNERS || keys.length > MOST_KEYS || runners.length > MOST_KEYS };
}

// Whether there's anything of a computer's to search: it shares, or has yet
// to say and has an index here (archiveGuard.ts shares).
async function searchable(ctx: QueryCtx, runnerId: string): Promise<boolean> {
  const sharing = await sharingOf(ctx, runnerId);
  if (sharing !== 'unsaid') return sharing === 'yes';
  return (await ctx.db.query('archiveSegments').withIndex('by_runner_retire_t0', (q) => q.eq('runnerId', runnerId).eq('retireAt', undefined)).first()) !== null;
}

export const othersAnswer = v.object({ computers: v.array(v.object({ name: v.string(), shares: v.boolean() })), more: v.optional(v.literal(true)), notLet: v.optional(v.literal(true)) });
/** The other active computers, and which of them a search could find anything of: those a search with `elsewhere` names (archive:others). */
export async function othersOf(ctx: QueryCtx, runnerId: string): Promise<Infer<typeof othersAnswer>> {
  const { ids, nothing, names, others } = await runnersHere(ctx, runnerId);
  const computers = [];
  for (const id of ids) computers.push({ name: await nameOf(ctx, id, names), shares: !nothing.has(id) && (await searchable(ctx, id)) });
  return { computers, ...(others ? { more: true as const } : {}) };
}

const nameOf = async (ctx: QueryCtx, runnerId: string, names: ReadonlyMap<string, string>) => (await ctx.db.query('runners').withIndex('by_runnerId', (q) => q.eq('runnerId', runnerId)).first())?.name ?? names.get(runnerId) ?? runnerId;

const headerOf = (s: Doc<'archiveSegments'>): FindSegment['header'] => ({ ...s.front, runnerId: s.runnerId, t0: s.t0, t1: s.t1, builtRev: s.builtRev, buildSeq: s.buildSeq, dictStart: SLOT_BYTES });

// What a computer has said of itself, as its row stands.
type Report = Omit<Doc<'archiveReports'>, '_id' | '_creationTime' | 'runnerId'> | null;
type Start = {
  exclude: number[];
  segments: { id: Id<'archiveSegments'>; at: number; header: FindSegment['header'] }[];
  // `taken`: the last text of its taken out by now (archiveFiles.ts noteTaken). `over`: it has more segments than are here.
  computers: { runnerId: string; name: string; report: Report; taken: number; over: boolean }[];
  others: boolean;
  // Threads that came to one of those from another computer, newest move first, and their files from before (olderOf).
  older: { runnerId: string; mark: Moved; files: { id: Id<'_storage'>; url: string; bytes: number }[]; all: boolean }[];
};
// A thread's move, as its mark has it: another since, and it isn't the same.
const movedV = v.object({ threadId: v.string(), movedAt: v.number(), movedRev: v.number(), movedSeq: v.number() });
type Moved = Infer<typeof movedV>;

const movedTo = (ctx: QueryCtx, runnerId: string, since: number | undefined) => ctx.db.query('archiveMarks').withIndex('by_moved', (q) => q.eq('movedTo', runnerId).gt('movedAt', since ?? -Infinity)).order('desc').take(MOST_MOVED + 1);

/**
 * The files of those threads from before they moved: in no segment, as their
 * computer indexes only its own text of them. By the revision and seq each had
 * at the switch, never by a clock, nor by who sent them, as one that has come
 * back has its own. As many as one search reads (OLDER_LIMITS), a thread's
 * newest first; `all`: that's every one. One from before those were kept has none here.
 */
async function olderOf(ctx: QueryCtx, marks: Doc<'archiveMarks'>[], exclude: ReadonlySet<string>): Promise<Start['older']> {
  const out: Start['older'] = [];
  const left = { files: OLDER_LIMITS.reads, bytes: OLDER_LIMITS.bytes };
  for (const m of marks.sort((a, b) => b.movedAt! - a.movedAt!)) {
    if (m.movedRev === undefined || m.movedSeq === undefined || exclude.has(m.threadId)) continue;
    const t = await threadShown(ctx, m.threadId);
    if (!t || t.runnerId !== m.movedTo) continue;
    const to = Math.min(m.movedSeq, m.throughSeq);
    const rows = await ctx.db.query('archiveText').withIndex('by_thread_seq', (q) => q.eq('threadId', m.threadId).lte('fromSeq', to)).order('desc').take(OLDER_LIMITS.reads + 1);
    const its = rows.filter((f) => f.toSeq <= to && (f.rev ?? 0) <= m.movedRev!);
    const files = [];
    for (const f of its) {
      if (left.files < 1 || f.bytes > left.bytes) continue;
      left.files--;
      left.bytes -= f.bytes;
      files.push({ id: f.storageId, bytes: f.bytes, url: (await ctx.storage.getUrl(f.storageId)) ?? '' });
    }
    out.push({ runnerId: t.runnerId, mark: { threadId: m.threadId, movedAt: m.movedAt!, movedRev: m.movedRev, movedSeq: m.movedSeq }, files, all: files.length === rows.length && rows.length <= OLDER_LIMITS.reads });
  }
  return out;
}

// By a computer's own word, or for want of its owner's leave (archiveGuard.ts).
async function reportOf(ctx: QueryCtx, runnerId: string): Promise<{ sharing: Sharing; report: Report }> {
  const sharing = await sharingOf(ctx, runnerId);
  const { _id, _creationTime, runnerId: _r, ...said } = (await archiveReport(ctx, runnerId)) ?? { at: Date.now() };
  return { sharing, report: sharing === 'no' ? { at: said.at, off: true } : _id === undefined ? null : said };
}

/** The key's gate, and the most it may read counted: a write of its own, and a short one, as every search makes it to the same two rows. */
export const searchCount = internalMutation({
  args: searchArgs,
  returns: countAnswer,
  handler: (ctx, a) =>
    countFor(ctx, a, 'search', SEARCH_COST, (caller) => {
      if (!caller.owner && !a.elsewhere) throw forbidden("search but for an agent, over the other computers' threads");
      if (a.query.length > MAX_QUERY) throw bad(`a query is at most ${MAX_QUERY} characters`);
      if (!fitsWords(a.query, a.mode ?? 'ranked')) throw new ConvexError({ kind: 'tooManyWords', message: 'the query has too many words for one search' });
      if (![a.since, a.until, a.withinMs].every((t) => t === undefined || Number.isFinite(t))) throw bad('since and until are times in ms');
      if ((a.runners?.length ?? 0) > MOST_RUNNERS || a.runners?.some((id) => !validRunnerId(id))) throw bad('runners must be runner ids');
      if ((a.exclude?.length ?? 0) > MOST_EXCLUDED || a.exclude?.some((id) => !isThreadId(id))) throw bad('exclude must be thread ids');
      if (a.elsewhere && !a.asker) throw bad('elsewhere is for an agent, so asker must name its thread');
    }),
});

/** Everything there is to search and what each computer says of it, as one moment has it. */
export const searchStart = internalQuery({
  // `but`: not this computer's.
  args: { since: searchArgs.since, until: searchArgs.until, runners: searchArgs.runners, exclude: searchArgs.exclude, but: v.optional(v.string()) },
  // For the action below alone (Start).
  returns: v.any(),
  handler: async (ctx, a): Promise<Start> => {
    const { ids, nothing, names, others } = a.runners ? { ids: [...new Set(a.runners)].filter((id) => id !== a.but), nothing: new Set<string>(), names: new Map<string, string>(), others: false } : await runnersHere(ctx, a.but);
    const out: Start = { exclude: [], segments: [], computers: [], others, older: [] };
    const moved: Doc<'archiveMarks'>[] = [];
    for (const id of a.exclude ?? []) {
      const row = await ctx.db.query('archiveNums').withIndex('by_threadId', (q) => q.eq('threadId', id)).unique();
      if (row) out.exclude.push(row.num);
    }
    let left = MOST_LIVE_ALL;
    const some = ids.filter((id) => !nothing.has(id)).length;
    for (const [i, runnerId] of ids.entries()) {
      const name = await nameOf(ctx, runnerId, names);
      // Active, and it has never sent or said anything: not searched, as one whose search is off.
      if (nothing.has(runnerId)) {
        out.computers.push({ runnerId, name, report: { at: Date.now(), off: true }, taken: 0, over: false });
        continue;
      }
      const { sharing, report } = await reportOf(ctx, runnerId);
      const most = Math.min(MOST_LIVE, Math.floor(left / (some - i)));
      const live =
        sharing === 'no'
          ? []
          : await ctx.db
              .query('archiveSegments')
              .withIndex('by_runner_retire_t0', (q) => (a.until === undefined ? q.eq('runnerId', runnerId).eq('retireAt', undefined) : q.eq('runnerId', runnerId).eq('retireAt', undefined).lt('t0', a.until)))
              .order('desc')
              .take(most + 1);
      // The ones past it start further back, but may reach as far as any.
      const over = live.length > most;
      left -= Math.min(live.length, most);
      for (const s of live.slice(0, most)) if (s.t1 === null || s.t1 > (a.since ?? -Infinity)) out.segments.push({ id: s._id, at: s.at, header: headerOf(s) });
      out.computers.push({ runnerId, name, report, taken: (await archiveUsageRow(ctx, runnerId))?.taken ?? 0, over });
      if (sharing === 'yes') moved.push(...(await movedTo(ctx, runnerId, a.since)).slice(0, MOST_MOVED));
    }
    if (moved.length) out.older = await olderOf(ctx, moved, new Set(a.exclude));
    return out;
  },
});

// A thread's title, if it's that computer's now and may be named.
async function titleOf(ctx: QueryCtx, threadId: string, runnerId: string): Promise<string | undefined> {
  const t = await ctx.db.query('threads').withIndex('by_threadId', (q) => q.eq('threadId', threadId)).unique();
  return t?.runnerId === runnerId && !(await ctx.db.query('threadClears').withIndex('by_threadId', (q) => q.eq('threadId', threadId)).first()) ? t.title : undefined;
}

type Last = {
  // Each place's thread's title and the computer it's on, or null when it may not be shown.
  shown: ({ title: string; runnerId: string } | null)[];
  // The same of each hit in older text of a thread that moved.
  older: Last['shown'];
  // As its row stands: `since`, what was taken out after `taken`; `named`: the threads it names that are still there and its, with their titles; `moved`: those that came from another computer and may have had more before than was searched.
  computers: { report: Report; since?: Again; named: { id: string; title: string }[]; moved: Named[]; moreMoved: boolean }[];
};
type Named = { id: string; title: string; at: number };

/** All that an answer is to say, asked in one query just before it's given: what was so as the search began may not be now. */
export const searchLast = internalQuery({
  // `by`: who asks, who must still be let. `older`: hits in older text. `whole`: the threads that came from another computer all of whose older files were searched.
  args: { by: byArg, places: v.array(placeArg), computers: v.array(v.object({ runnerId: v.string(), taken: v.number() })), since: v.optional(v.number()), but: v.optional(v.string()), runners: searchArgs.runners, older: v.array(v.object({ threadId: v.string(), seq: v.number(), file: v.id('_storage') })), whole: v.array(movedV) },
  // For the action below alone (Last).
  returns: v.any(),
  handler: async (ctx, { by, places, computers, since, but, runners, older, whole }): Promise<Last> => {
    await searchGate(ctx, by, 'search');
    const out: Last = { shown: (await placesShown(ctx, places, Date.now(), { but, only: runners })).map((s) => s && { title: s.title, runnerId: s.runnerId }), older: await olderShown(ctx, older, { but, only: runners }), computers: [] };
    const was = new Map(whole.map((w) => [w.threadId, w]));
    for (const { runnerId, taken } of computers) {
      const { sharing, report } = await reportOf(ctx, runnerId);
      const c: Last['computers'][number] = { report, named: [], moved: [], moreMoved: false };
      out.computers.push(c);
      // One that hasn't said it shares its threads: none that came to it is named (archiveGuard.ts shares).
      if (sharing !== 'yes') continue;
      const again = await takenSince(ctx, runnerId, taken);
      if (again) c.since = again;
      for (const id of new Set([...(report?.threads ?? []).flatMap((t) => t.some.map((x) => x.id)), ...(report?.again?.threads ?? []).map((t) => t.id)])) {
        const title = await titleOf(ctx, id, runnerId);
        if (title !== undefined) c.named.push({ id, title });
      }
      const moved = await movedTo(ctx, runnerId, since);
      c.moreMoved = moved.length > MOST_MOVED;
      for (const m of moved.slice(0, MOST_MOVED)) {
        // All of it searched, and nothing gone from it, nor moved again, since.
        const w = was.get(m.threadId);
        if (w && w.movedAt === m.movedAt && w.movedRev === m.movedRev && w.movedSeq === m.movedSeq && wholeBefore(m)) continue;
        const title = await titleOf(ctx, m.threadId, runnerId);
        if (title !== undefined) c.moved.push({ id: m.threadId, title, at: m.movedAt! });
      }
    }
    return out;
  },
});

/** Links to some segments' files, in order, for the action alone: none for a file that has gone. */
export const searchLinks = internalQuery({
  args: { segments: v.array(v.id('archiveSegments')) },
  returns: v.array(v.array(v.union(v.string(), v.null()))),
  handler: async (ctx, { segments }) => {
    const out: (string | null)[][] = [];
    for (const id of segments) {
      const files = await ctx.db.query('archiveSegmentFiles').withIndex('by_segment', (q) => q.eq('segmentId', id)).take(SEG_MAX_PARTS);
      out.push(await Promise.all(files.map((f) => ctx.storage.getUrl(f.storageId))));
    }
    return out;
  },
});

/** What may be read of some places now (archiveGuard.ts), with links to their files. */
export const searchCheck = internalQuery({
  // `but` and `runners`: as searchStart's, of the computer a thread is on now.
  args: { places: v.array(placeArg), but: v.optional(v.string()), runners: searchArgs.runners },
  returns: v.array(v.union(v.null(), v.object({ threadId: v.string(), files: v.array(v.object({ id: v.string(), url: v.string(), bytes: v.number(), first: v.optional(v.number()), last: v.optional(v.number()) })) }))),
  handler: async (ctx, { places, but, runners }) => {
    const urls = new Map<string, string | null>();
    const out = [];
    for (const s of await placesShown(ctx, places, Date.now(), { but, only: runners })) {
      const files = [];
      for (const f of s?.files ?? []) {
        if (!urls.has(f.storageId)) urls.set(f.storageId, await ctx.storage.getUrl(f.storageId));
        const url = urls.get(f.storageId);
        if (url) files.push({ id: f.storageId as string, url, bytes: f.bytes, ...(f.first === undefined || f.last === undefined ? {} : { first: f.first, last: f.last }) });
      }
      out.push(s && files.length === s.files.length ? { threadId: s.threadId, files } : null);
    }
    return out;
  },
});

// ---- The search

// A range of a stored file. Tried once more when the network or the storage
// failed, unless it's `late` by then; a file that isn't there any more isn't.
// None goes on past the time there's `left`.
export async function readRange(url: string, start: number, end: number, late: () => boolean, left: () => number): Promise<Uint8Array> {
  for (let tries = 1; ; tries++) {
    let why: string;
    try {
      const res = await fetch(url, { headers: { Range: `bytes=${start}-${end - 1}` }, signal: AbortSignal.timeout(Math.max(1, Math.min(READ_MS, left()))) });
      if (res.status === 206) {
        const got = new Uint8Array(await res.arrayBuffer());
        if (got.length === end - start) return got;
        why = `${got.length} bytes of ${end - start}`;
      } else {
        await res.body?.cancel().catch(() => undefined);
        why = `answered ${res.status}`;
        if (res.status < 500 && res.status !== 429) tries = 2;
      }
    } catch (e) {
      why = e instanceof Error ? e.name : 'failed';
    }
    if (tries >= 2 || late()) throw new TextFault(`a stored file's read ${why}`);
  }
}

const placeOf = (p: { segment: string; num: number; seq: number }) => ({ segment: p.segment as Id<'archiveSegments'>, num: p.num, seq: p.seq });

export async function runSearch(ctx: ActionCtx, a: Args): Promise<Answer> {
  const began = Date.now();
  const counted: Count = await ctx.runMutation(internal.archiveSearch.searchCount, a);
  const { who, at } = counted;
  const within = Math.max(LEAST_MS, Math.min(SEARCH_MS, a.withinMs ?? SEARCH_MS));
  const left = () => within - (Date.now() - began);
  const cost = { reads: 0, bytes: 0 };
  const late = () => left() <= 0;
  let answer: Answer | undefined;
  let segments = 0;
  let faults: Record<string, number> = {};
  // Of older text of threads that moved (searchOlder), when there was any to look in.
  let olderCost: { threads: number; whole: number; reads: number; bytes: number; ms: number } | undefined;
  const but = a.elsewhere ? { but: a.runnerId } : {};
  try {
    const start: Start = await ctx.runQuery(internal.archiveSearch.searchStart, { since: a.since, until: a.until, runners: a.runners, exclude: [...(a.exclude ?? []), ...(a.asker ? [a.asker.threadId] : [])], ...but });
    segments = start.segments.length;
    const links = new Map<string, (string | null)[]>();
    const pages = Array.from({ length: Math.ceil(start.segments.length / LINKS_PAGE) }, (_, i) => start.segments.slice(i * LINKS_PAGE, (i + 1) * LINKS_PAGE).map((s) => s.id));
    await Promise.all(
      pages.map(async (segments) => {
        const got: (string | null)[][] = await ctx.runQuery(internal.archiveSearch.searchLinks, { segments });
        for (const [i, id] of segments.entries()) links.set(id, got[i]!);
      }),
    );
    const read = (url: string | null | undefined, from: number, to: number, gone?: () => boolean, ms = left) => {
      if (!url) return Promise.reject(new Error("a segment's file is gone"));
      cost.reads++;
      cost.bytes += to - from;
      return readRange(url, from, to, () => late() || gone?.() === true, ms);
    };
    const { found, text } = await searchText<{ id: string; url: string; bytes: number; first?: number; last?: number }>(
      start.segments.map((s) => ({ ...s, readPart: (part, from, to, gone) => read(links.get(s.id)?.[part], from, to, gone) })),
      { query: a.query, mode: a.mode ?? 'ranked', now: at, left, exclude: new Set(start.exclude), runners: new Set(start.computers.map((c) => c.runnerId)), ...(a.since === undefined ? {} : { since: a.since }), ...(a.until === undefined ? {} : { until: a.until }) },
      {
        check: async (places) => {
          const got: ({ threadId: string; files: { id: string; url: string; bytes: number; first?: number; last?: number }[] } | null)[] = await ctx.runQuery(internal.archiveSearch.searchCheck, { places: places.map(placeOf), runners: a.runners, ...but });
          return got;
        },
        read: (f, from, to) => read(f.url, from, to),
        late,
      },
    );
    faults = text.faults;
    // The threads that moved, their older text: with what the index's hits left of what text may be read, and half the time.
    let older: Awaited<ReturnType<typeof searchOlder>> = { hits: [], whole: new Set(), more: false, reads: 0, bytes: 0 };
    if (start.older.length) {
      const from = Date.now();
      const until = from + Math.min(OLDER_LIMITS.ms, left() / 2);
      const its = () => until - Date.now();
      const room = { reads: TEXT_LIMITS.reads - text.reads, bytes: TEXT_LIMITS.bytes - text.bytes };
      older = await searchOlder(start.older.map((x) => ({ ...x, threadId: x.mark.threadId })), found, { mode: a.mode ?? 'ranked', now: at, ...room, ...(a.since === undefined ? {} : { since: a.since }), ...(a.until === undefined ? {} : { until: a.until }) }, { read: (f) => read(f.url, 0, f.bytes, () => its() <= 0, its), late: () => its() <= 0 });
      olderCost = { threads: start.older.length, whole: older.whole.size, reads: older.reads, bytes: older.bytes, ms: Date.now() - from };
    }
    const all = withOlder(text, older, a.mode);
    const [places, files] = [all.hits.flatMap((h) => (typeof h.from === 'string' ? [] : [h.from])), all.hits.flatMap((h) => (typeof h.from === 'string' ? [{ threadId: h.threadId, seq: h.seq, file: h.from as Id<'_storage'> }] : []))];
    const reach = new Map(found.reach.map((r) => [r.runnerId, r]));
    // However late it is: nothing is shown on an older word than this.
    const last: Last = await ctx.runQuery(internal.archiveSearch.searchLast, { by: { key: a.key, runnerId: a.runnerId, ...(a.asker ? { asker: a.asker } : {}) }, places: places.map(placeOf), older: files, whole: start.older.flatMap((x) => (older.whole.has(x.mark.threadId) ? [x.mark] : [])), computers: start.computers.map((c) => ({ runnerId: c.runnerId, taken: c.taken })), since: a.since, runners: a.runners, ...but });
    const computers = start.computers.map((c, i): Computer => {
      const now = last.computers[i]!;
      const said = computerOf(c, asOf(c.report, now.report, now.since), reach.get(c.runnerId)!, new Map(now.named.map((t) => [t.id, t.title])), a.since, a.until);
      if (said.off) return said;
      return { ...said, ...(c.over ? { over: true } : {}), ...(now.moved.length || now.moreMoved ? { moved: { n: now.moved.length, ...(now.moreMoved ? { more: true } : {}), some: now.moved } } : {}) };
    });
    answer = {
      // By the computer the thread is on, not the one whose index had it from before a move.
      hits: all.hits.flatMap(({ from, ...h }) => ((s) => (s == null ? [] : [{ ...h, title: s.title, runnerId: s.runnerId }]))((typeof from === 'string' ? last.older : last.shown).shift())),
      words: found.words,
      computers,
      ...(start.others ? { others: true } : {}),
      unread: [...new Set(found.failed.map((f) => f.runnerId))],
      leftOut: found.leftOut,
      ...(found.leftOutOn.length ? { leftOutOn: found.leftOutOn } : {}),
      more: all.more,
      unsure: text.unsure,
      ...(text.capped ? { capped: text.capped } : {}),
      cost: { ...cost, ms: Date.now() - began },
    };
    return answer;
  } catch (e) {
    throw failure(e);
  } finally {
    const cut = answer && (answer.capped ?? (answer.computers.some((c) => c.from !== undefined || (c.none && c.segments)) ? 'reads' : undefined));
    console.log(JSON.stringify({ archiveSearch: { who, runnerId: a.runnerId, at, ...cost, ms: Date.now() - began, segments, capped: answer ? (cut ?? 'no') : 'failed', ...(Object.keys(faults).length ? { unread: faults } : {}), ...(olderCost ? { older: olderCost } : {}) } }));
    // Not put right, it's counted at the most it might have read till the window is over; the answer stands.
    await ctx.runMutation(internal.archiveSearch.searchEnd, { ...counted, ...cost }).catch((e) => console.log(JSON.stringify({ archiveSearchUncounted: { who, at, why: e instanceof Error ? e.name : 'failed' } })));
  }
}
