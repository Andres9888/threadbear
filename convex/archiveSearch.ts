// The archive's search (archive:search, API 178; docs/archive-search-plan.md,
// stage 3, piece C; docs/protocol/keys.md, "Searching the archive"). An
// action in the default runtime: the live segments' rows in one query, the
// search over their files (runner/src/archive-find.ts), and each place shown
// only by what Convex's text of it holds now (runner/src/archive-texts.ts,
// archiveGuard.ts).
//
// What a search may read is counted before it reads anything, and what it did
// read after (searchStart, searchEnd). Its log line has who, when, how much
// and how long: never a word of the query, a title or a snippet.
import { ConvexError, v, type Infer, type ObjectType } from 'convex/values';
import { internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from './_generated/server';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { actAs, runnerAuth } from './lib';
import { isThreadId, validRunnerId } from './runnerAccess';
import { archiveReport } from './archiveFiles';
import { placesShown, sharingOf } from './archiveGuard';
import { FIND_LIMITS, type FindSegment } from '../runner/src/archive-find';
import { computerOf, type Computer } from '../runner/src/archive-said';
import { SEG_MAX_PARTS, SLOT_BYTES } from '../runner/src/archive-segment';
import { searchText, TEXT_LIMITS } from '../runner/src/archive-texts';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const MIB = 1024 * 1024;

// The most one search reads, counted before it starts.
const MOST = { reads: FIND_LIMITS.reads + TEXT_LIMITS.reads, bytes: FIND_LIMITS.bytes + TEXT_LIMITS.bytes };
// Counted for one that read next to nothing, for its queries.
const LEAST_READS = 50;
/**
 * What searches may read, by hour and by day: of one key, and all together.
 * From the first Mac's own use to Dec 2026: 30 searches a day, 103 in the
 * busiest day and 24 in the busiest hour, each 235 reads and 1 MB in the
 * middle; and three computers with a year of history, 1,000 reads and 5 MB.
 * So the busiest hour ever, with all that history, is 24,000 reads and 120
 * MB, and the busiest day 103,000 and 500 MB: a key may do over twice that
 * (four times, in bytes, as some 20 searches at once each count the most
 * they may read till they're done). All together, twice one key. An agent
 * searching in a loop is stopped after some 250 usual searches in an hour.
 */
export const SEARCH_BUDGET = {
  key: { hour: { reads: 60_000, bytes: 512 * MIB }, day: { reads: 240_000, bytes: 2048 * MIB } },
  all: { hour: { reads: 120_000, bytes: 1024 * MIB }, day: { reads: 480_000, bytes: 4096 * MIB } },
};

// One that runs longer reads no more: what it lists stays readable for 30 s
// after a put replaces it (archive.ts RETIRE_MS).
const SEARCH_MS = 20_000;
const READ_MS = 8_000;
const MAX_QUERY = 4000;
// Segments whose files' links are asked for in one query, and the most of one
// runner's asked for: more than a search has reads to look anything up in, so
// any past them are said as further back than it got.
const LINKS_PAGE = 100;
const MOST_LIVE = 512;
// More computers than anyone has.
const MOST_RUNNERS = 50;
const MOST_EXCLUDED = 100;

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
};
type Args = ObjectType<typeof searchArgs>;
const spanOut = v.object({ from: v.number(), to: v.number() });
const computerOut = v.object({
  runnerId: v.string(),
  name: v.string(),
  heard: v.optional(v.number()),
  off: v.optional(v.literal(true)),
  cant: v.optional(v.union(v.literal('reading'), v.literal('unsure'))),
  again: v.optional(v.literal(true)),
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
  unread: v.array(v.string()),
  leftOut: v.array(v.string()),
  more: v.boolean(),
  unsure: v.number(),
  capped: v.optional(v.union(v.literal('time'), v.literal('text'))),
  cost: v.object({ reads: v.number(), bytes: v.number(), ms: v.number() }),
});
type Answer = Infer<typeof searchAnswer>;

const bad = (message: string) => new ConvexError({ kind: 'badArgs', message });

// ---- Counting

type Use = { reads: number; bytes: number };
const windowsAt = (now: number) => ({ hour: now - (now % HOUR_MS), day: now - (now % DAY_MS) });
const useRow = (ctx: MutationCtx, key: string) => ctx.db.query('archiveSearchUse').withIndex('by_key', (q) => q.eq('key', key)).unique();

// Counts the most a search may read against its key and the deployment, or refuses it with nothing counted.
async function count(ctx: MutationCtx, who: string, now: number): Promise<void> {
  const at = windowsAt(now);
  const rows = [];
  for (const [key, most] of [[who, SEARCH_BUDGET.key], ['all', SEARCH_BUDGET.all]] as const) {
    const row = await useRow(ctx, key);
    const next = { key, hour: { from: at.hour, reads: 0, bytes: 0 }, day: { from: at.day, reads: 0, bytes: 0 } };
    for (const w of ['hour', 'day'] as const) {
      if (row?.[w].from === at[w]) next[w] = { ...row[w] };
      next[w].reads += MOST.reads;
      next[w].bytes += MOST.bytes;
      if (next[w].reads <= most[w].reads && next[w].bytes <= most[w].bytes) continue;
      const again = new Date(at[w] + (w === 'hour' ? HOUR_MS : DAY_MS)).toISOString().slice(0, 16).replace('T', ' ');
      throw new ConvexError({ kind: 'rateLimited', message: `Searches of the archive have read all they may this ${w}${key === 'all' ? ', all together' : ''}; again from ${again}Z.` });
    }
    rows.push({ row, next });
  }
  for (const { row, next } of rows) {
    if (row) await ctx.db.replace('archiveSearchUse', row._id, next);
    else await ctx.db.insert('archiveSearchUse', next);
  }
}

/** What a search counted at `at` really read, in place of the most it could. A window over since keeps nothing of it. */
export const searchEnd = internalMutation({
  args: { who: v.string(), at: v.number(), reads: v.number(), bytes: v.number() },
  returns: v.null(),
  handler: async (ctx, { who, at, reads, bytes }) => {
    const was = windowsAt(at);
    const less = (u: Use) => ({ reads: Math.max(0, u.reads - MOST.reads + Math.max(LEAST_READS, reads)), bytes: Math.max(0, u.bytes - MOST.bytes + bytes) });
    for (const key of [who, 'all']) {
      const row = await useRow(ctx, key);
      if (!row) continue;
      const patch = Object.fromEntries((['hour', 'day'] as const).flatMap((w) => (row[w].from === was[w] ? [[w, { from: was[w], ...less(row[w]) }]] : [])));
      if (Object.keys(patch).length) await ctx.db.patch('archiveSearchUse', row._id, patch);
    }
    return null;
  },
});

// ---- What there is to search

// Every runner with anything of the archive here: a segment, a word of its own, or a mark of text. One read each.
async function runnersHere(ctx: QueryCtx | MutationCtx): Promise<string[]> {
  const ids = new Set<string>();
  for (const after of [
    (last: string) => ctx.db.query('archiveSegments').withIndex('by_runner_retire_t0', (q) => q.gt('runnerId', last)).first(),
    (last: string) => ctx.db.query('archiveReports').withIndex('by_runnerId', (q) => q.gt('runnerId', last)).first(),
    (last: string) => ctx.db.query('archiveMarks').withIndex('by_runner_thread', (q) => q.gt('runnerId', last)).first(),
  ]) {
    for (let last = '', n = 0; n < MOST_RUNNERS; n++) {
      const row = await after(last);
      if (!row) break;
      last = row.runnerId;
      ids.add(last);
    }
  }
  return [...ids].sort();
}

const headerOf = (s: Doc<'archiveSegments'>): FindSegment['header'] => ({ ...s.front, runnerId: s.runnerId, t0: s.t0, t1: s.t1, builtRev: s.builtRev, buildSeq: s.buildSeq, dictStart: SLOT_BYTES });

type Start = {
  who: string;
  at: number;
  exclude: number[];
  segments: { id: Id<'archiveSegments'>; at: number; header: FindSegment['header'] }[];
  // `off`: it shares nothing. `named`: the threads its report names that are still there and its, with their titles.
  computers: { runnerId: string; name: string; off: boolean; report: Omit<Doc<'archiveReports'>, '_id' | '_creationTime' | 'runnerId'> | null; named: { id: string; title: string }[] }[];
};

/** The key's gate and count, then everything there is to search and what each computer says of it, as one moment has it. */
export const searchStart = internalMutation({
  args: searchArgs,
  // For the action below alone (Start).
  returns: v.any(),
  handler: async (ctx, a): Promise<Start> => {
    const caller = await runnerAuth(ctx, a.key, 'search');
    await actAs(ctx, caller, a.runnerId);
    if (a.query.length > MAX_QUERY) throw bad(`a query is at most ${MAX_QUERY} characters`);
    if (![a.since, a.until].every((t) => t === undefined || Number.isFinite(t))) throw bad('since and until are times in ms');
    if ((a.runners?.length ?? 0) > MOST_RUNNERS || a.runners?.some((id) => !validRunnerId(id))) throw bad('runners must be runner ids');
    if ((a.exclude?.length ?? 0) > MOST_EXCLUDED || a.exclude?.some((id) => !isThreadId(id))) throw bad('exclude must be thread ids');
    const now = Date.now();
    const who = caller.owner ? 'owner' : `key:${caller.keyId ?? caller.runnerId}`;
    await count(ctx, who, now);
    const out: Start = { who, at: now, exclude: [], segments: [], computers: [] };
    for (const id of a.exclude ?? []) {
      const row = await ctx.db.query('archiveNums').withIndex('by_threadId', (q) => q.eq('threadId', id)).unique();
      if (row) out.exclude.push(row.num);
    }
    for (const runnerId of a.runners ? [...new Set(a.runners)] : await runnersHere(ctx)) {
      const row = await ctx.db.query('runners').withIndex('by_runnerId', (q) => q.eq('runnerId', runnerId)).first();
      const report = await archiveReport(ctx, runnerId);
      const off = (await sharingOf(ctx, runnerId)) === 'no';
      const live = off
        ? []
        : await ctx.db
            .query('archiveSegments')
            .withIndex('by_runner_retire_t0', (q) => (a.until === undefined ? q.eq('runnerId', runnerId).eq('retireAt', undefined) : q.eq('runnerId', runnerId).eq('retireAt', undefined).lt('t0', a.until)))
            .order('desc')
            .take(MOST_LIVE);
      for (const s of live) if (s.t1 === null || s.t1 > (a.since ?? 0)) out.segments.push({ id: s._id, at: s.at, header: headerOf(s) });
      const named = [];
      for (const id of off ? [] : new Set([...(report?.threads ?? []).flatMap((t) => t.some.map((x) => x.id)), ...(report?.again?.threads ?? []).map((t) => t.id)])) {
        const t = await ctx.db.query('threads').withIndex('by_threadId', (q) => q.eq('threadId', id)).unique();
        if (t?.runnerId === runnerId && !(await ctx.db.query('threadClears').withIndex('by_threadId', (q) => q.eq('threadId', id)).first())) named.push({ id, title: t.title });
      }
      const { _id, _creationTime, runnerId: _r, ...said } = report ?? {};
      out.computers.push({ runnerId, name: row?.name ?? runnerId, off, report: report && (said as Start['computers'][number]['report']), named });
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
  args: { places: v.array(v.object({ segment: v.id('archiveSegments'), num: v.number(), seq: v.number() })) },
  returns: v.array(v.union(v.null(), v.object({ threadId: v.string(), title: v.string(), files: v.array(v.object({ id: v.string(), url: v.string(), bytes: v.number(), first: v.optional(v.number()), last: v.optional(v.number()) })) }))),
  handler: async (ctx, { places }) => {
    const urls = new Map<string, string | null>();
    const out = [];
    for (const s of await placesShown(ctx, places, Date.now())) {
      const files = [];
      for (const f of s?.files ?? []) {
        if (!urls.has(f.storageId)) urls.set(f.storageId, await ctx.storage.getUrl(f.storageId));
        const url = urls.get(f.storageId);
        if (url) files.push({ id: f.storageId as string, url, bytes: f.bytes, ...(f.first === undefined || f.last === undefined ? {} : { first: f.first, last: f.last }) });
      }
      out.push(s && files.length === s.files.length ? { threadId: s.threadId, title: s.title, files } : null);
    }
    return out;
  },
});

// ---- The search

// A range of a stored file. Tried once more when the network or the storage
// failed; a file that isn't there any more isn't.
async function readRange(url: string, start: number, end: number, late: () => boolean): Promise<Uint8Array> {
  for (let tries = 1; ; tries++) {
    let why: string;
    try {
      const res = await fetch(url, { headers: { Range: `bytes=${start}-${end - 1}` }, signal: AbortSignal.timeout(READ_MS) });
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
    if (tries >= 2 || late()) throw new Error(`a stored file's read ${why}`);
  }
}

export async function runSearch(ctx: ActionCtx, a: Args): Promise<Answer> {
  const began = Date.now();
  const start: Start = await ctx.runMutation(internal.archiveSearch.searchStart, a);
  const cost = { reads: 0, bytes: 0 };
  const late = () => Date.now() - began > SEARCH_MS;
  let answer: Answer | undefined;
  try {
    const links = new Map<string, (string | null)[]>();
    const pages = Array.from({ length: Math.ceil(start.segments.length / LINKS_PAGE) }, (_, i) => start.segments.slice(i * LINKS_PAGE, (i + 1) * LINKS_PAGE).map((s) => s.id));
    await Promise.all(
      pages.map(async (segments) => {
        const got: (string | null)[][] = await ctx.runQuery(internal.archiveSearch.searchLinks, { segments });
        for (const [i, id] of segments.entries()) links.set(id, got[i]!);
      }),
    );
    const read = (url: string | null | undefined, from: number, to: number) => {
      if (!url) return Promise.reject(new Error("a segment's file is gone"));
      cost.reads++;
      cost.bytes += to - from;
      return readRange(url, from, to, late);
    };
    const titles = new Map<string, string>();
    const { found, text } = await searchText<{ id: string; url: string; bytes: number; first?: number; last?: number }>(
      start.segments.map((s) => ({ ...s, readPart: (part, from, to) => read(links.get(s.id)?.[part], from, to) })),
      { query: a.query, mode: a.mode ?? 'ranked', now: start.at, exclude: new Set(start.exclude), runners: new Set(start.computers.map((c) => c.runnerId)), ...(a.since === undefined ? {} : { since: a.since }), ...(a.until === undefined ? {} : { until: a.until }) },
      {
        check: async (places) => {
          const got: ({ threadId: string; title: string; files: { id: string; url: string; bytes: number; first?: number; last?: number }[] } | null)[] = await ctx.runQuery(internal.archiveSearch.searchCheck, { places: places.map((p) => ({ segment: p.segment as Id<'archiveSegments'>, num: p.num, seq: p.seq })) });
          for (const s of got) if (s) titles.set(s.threadId, s.title);
          return got;
        },
        read: (f, from, to) => read(f.url, from, to),
        late,
      },
    );
    const reach = new Map(found.reach.map((r) => [r.runnerId, r]));
    const computers = start.computers.map((c): Computer => {
      const r = reach.get(c.runnerId)!;
      return computerOf(c, c.off ? { at: start.at, ...c.report, off: true } : c.report, r, new Map(c.named.map((t) => [t.id, t.title])), a.since, a.until);
    });
    answer = {
      hits: text.hits.map((h) => ({ ...h, title: titles.get(h.threadId) ?? '' })),
      words: found.words,
      computers,
      unread: [...new Set(found.failed.map((f) => f.runnerId))],
      leftOut: found.leftOut,
      more: text.more,
      unsure: text.unsure,
      ...(text.capped ? { capped: text.capped } : {}),
      cost: { ...cost, ms: Date.now() - began },
    };
    return answer;
  } finally {
    const cut = answer && (answer.capped ?? (answer.computers.some((c) => c.from !== undefined || (c.none && c.segments)) ? 'reads' : undefined));
    console.log(JSON.stringify({ archiveSearch: { who: start.who, runnerId: a.runnerId, at: start.at, ...cost, ms: Date.now() - began, segments: start.segments.length, capped: answer ? (cut ?? 'no') : 'failed' } }));
    await ctx.runMutation(internal.archiveSearch.searchEnd, { who: start.who, at: start.at, ...cost });
  }
}
