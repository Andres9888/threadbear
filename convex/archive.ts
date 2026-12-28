// The archive's text (API 151, its limits and re-sends 152; docs/archive-search-plan.md stages 2 and 3, and
// docs/protocol/keys.md, "Archive text"): each runner uploads its threads' scrubbed
// events as files (runner/src/archive-format.ts), with a row a file here and
// a mark of how far each thread is uploaded. Only runners with the
// archiveSearch experiment on call any of it; with none, its tables stay
// empty and the reads other paths make of them (a thread cleared or moved,
// a file's check) find nothing.
//
// Uploads go through their own route (convex/http.ts /archive/upload) for
// every key, the owner's too, so each is recorded (archiveUploads), counted
// at its real size (at least MIN_TEXT_CHARGE) against the archive's own
// allowance and the deployment's cap (archiveFiles.ts), and deleted if
// nothing names it within a day. A
// box key calls none of it (runnerAccess.ts BOX_CALLS), and a runner key
// uploads only once the owner allows it (allowTextUploads).
//
// The files are never handed out by link: nothing here returns one.
import { ConvexError, v, type Infer } from 'convex/values';
import { action, internalMutation, internalQuery, mutation, query, type ActionCtx, type MutationCtx, type QueryCtx } from './_generated/server';
import { components, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { actAs, actionAuth, checkRunnerId, forbidden, hasAllowance, hasLiveKey, isSeq, runnerAuth, sha256 } from './lib';
import { closedId, MAX_RUNNER_UPLOAD_BYTES, ownThread, PURGE_BATCH, purgeBudget } from './sync';
import { isThreadId, type Caller } from './runnerAccess';
import { readAnswer, readArgs, runRead } from './archiveRead';
import { othersAnswer, othersOf, runSearch, searchAnswer, searchArgs, maySearch, usedBy, usedToday } from './archiveSearch';
import { newClaim, UPLOAD_CLAIM_MS } from './uploads';
import { archiveReport, markGone, nameable, neverName, noteTaken, takenSince, archiveRoom, archiveTotal, archiveUsageRow, attachIndexParts, bindingStaging, clearArchive, PURGE_SEGMENTS, purgeRetiredSegments, countArchive, DEFAULT_TEXT_LIMIT, dropStaging, endArchive, expireIndexPart, forgetReport, INDEX_PART_MS, indexRoom, leavingBytes, liveTickets, MAX_REPLACES, PUT_MAX_BYTES, PUT_MAX_PARTS, type Staging, stagingOf, writeStaging, nextCounter, numFor, numOf, discardTextUpload, dropPage, holesThrough, newestText, isResendOf, MAX_TEXT_LIMIT, MIN_TEXT_LIMIT, RUNNER_ARCHIVE_BYTES, TEXT_TICKET_MS, textCharge, textLimit, withHole } from './archiveFiles';
import { ARCHIVE_FORMAT, MAX_PARTS } from '../runner/src/archive-format';
import { REPORT_MOST } from '../runner/src/archive-limits';
import { PART_BYTES, readFront, SLOT_BYTES } from '../runner/src/archive-segment';

// A runner's upload URLs an hour (a file is about a megabyte of text, so
// this is far past a busy hour, and a backfill's pace). Every ticket counts
// for its day, whatever became of its file (archiveFiles.ts). Counted in a
// fixed hour by the artifactData component's counter (writeLimits, as
// phone.ts's limits are), one small row, not by reading back the hour's
// tickets: a backfill asks for hundreds, and each ask read them all.
const TEXT_UPLOADS_PER_HOUR = 600;
const textUploadLimits = (runnerId: string) => [{ key: `archiveText:${TEXT_TICKET_MS}:${runnerId}`, max: TEXT_UPLOADS_PER_HOUR, windowMs: TEXT_TICKET_MS }];
// Files in one stretch (one event's text can be bigger than one file: the
// runner's packFiles makes at most MAX_PARTS, archive-format.ts), and events.
const MAX_EVENTS = 100_000;
const MARKS_PAGE = 500;
// How long the runner has to finish a drop itself, a call after another, before Convex does.
const FINISH_DROP_MS = 60_000;

// What an answer says of a mark beyond throughSeq and rules: its `high`
// (152), and its `holes`, `rev` and the thread's `num` (stage 3), only
// when the mark is the caller's. `rev` and `holes` ([] for none) are always
// there for the caller's own mark, so a runner tells "my mark" from "not
// mine" by `rev` alone (ArchiveIndex.confirm goes by that). Mid-move it's still the other runner's:
// none of that is the caller's to go by (its `high` would make the
// caller take the other's stretch for a re-send).
type MarkExtra = { high?: number; holes?: Doc<'archiveMarks'>['holes']; rev?: number; num?: number };
async function markOut(ctx: QueryCtx | MutationCtx, mark: Doc<'archiveMarks'> | null, runnerId: string): Promise<MarkExtra> {
  if (!mark || mark.runnerId !== runnerId) return {};
  const num = await numOf(ctx, mark.threadId);
  return { ...(mark.high !== undefined ? { high: mark.high } : {}), ...(mark.movedTo === runnerId ? { moved: true as const } : {}), holes: mark.holes ?? [], rev: mark.rev ?? 0, ...(num !== undefined ? { num } : {}) };
}
const holesOut = v.array(v.object({ from: v.number(), to: v.number(), mixed: v.optional(v.boolean()) }));
const markExtra = { high: v.optional(v.number()), holes: v.optional(holesOut), rev: v.optional(v.number()), num: v.optional(v.number()), moved: v.optional(v.literal(true)) };

const later = (message: string) => new ConvexError({ kind: 'retryLater', message });

// `cap` is the limit `L` (API 151's name for it, which older runners read),
// the default to one that may not upload (the owner's setting is the
// owner's to tell); `textTotal` and `limit` (152) say the same for the backfill's
// stop, only to one that may upload, as `total` is.
// `bytes`/`files` are the runner's text; `indexBytes`/`indexFiles` its index.
// `leaving` (textUsage only): what of `total` is on its way out, retired
// segments and this runner's staged parts, which its next put drops.
// `taken` (180): its last taking out, so a runner that hasn't heard of it asks for its marks.
const usageOut = v.object({ bytes: v.number(), files: v.number(), indexBytes: v.optional(v.number()), indexFiles: v.optional(v.number()), total: v.optional(v.number()), textTotal: v.optional(v.number()), limit: v.optional(v.number()), leaving: v.optional(v.number()), cap: v.number(), allowance: v.number(), taken: v.optional(v.number()) });

// Whether the runner pays from an allowance of its own (a runner key's, or
// a runner the owner key acts for that has one), and whether it may.
async function chargedFor(ctx: QueryCtx | MutationCtx, caller: Caller, runnerId: string): Promise<boolean> {
  return !caller.owner || (await hasAllowance(ctx, runnerId));
}

// Its usage; the deployment's total only to one that may upload (it says how much everyone else stores).
async function usageOf(ctx: QueryCtx | MutationCtx, runnerId: string, charged: boolean) {
  const row = await archiveUsageRow(ctx, runnerId);
  const allowed = !charged || row?.allowed === true;
  const limit = await textLimit(ctx);
  const t = allowed ? await archiveTotal(ctx) : undefined;
  const index = row?.indexBytes || row?.indexFiles ? { indexBytes: row.indexBytes ?? 0, indexFiles: row.indexFiles ?? 0 } : {};
  return { bytes: row?.bytes ?? 0, files: row?.files ?? 0, ...index, ...(t ? { total: t.bytes, textTotal: t.textBytes, limit } : {}), cap: allowed ? limit : DEFAULT_TEXT_LIMIT, allowance: !charged ? limit : allowed ? RUNNER_ARCHIVE_BYTES : 0, ...(row?.taken ? { taken: row.taken } : {}) };
}

// Whether a stretch of the thread up to `toSeq` is text Convex held before:
// by the thread's mark (archiveFiles.ts isResendOf), never the caller's word.
async function isResend(ctx: QueryCtx | MutationCtx, runnerId: string, threadId: string, toSeq: number): Promise<boolean> {
  if (!isThreadId(threadId) || !isSeq(toSeq)) return false;
  const mark = await ctx.db.query('archiveMarks').withIndex('by_threadId', (q) => q.eq('threadId', threadId)).first();
  return Boolean(mark && isResendOf(mark, runnerId, toSeq));
}

// A one-use URL on the archive's own route for one file. `resend` (152): a
// file of a stretch the thread's mark says Convex held before, which the
// limit holds back less (up to the re-send ceiling, archiveFiles.ts); not
// so by the mark, it's an ordinary ticket. `bytes` (152): the file's size,
// so one there's no room for is refused here, before its body is sent
// (the route counts what arrives, whatever this said).
export const textUploadUrl = mutation({
  args: { key: v.string(), runnerId: v.string(), resend: v.optional(v.object({ threadId: v.string(), toSeq: v.number() })), bytes: v.optional(v.number()) },
  returns: v.string(),
  handler: async (ctx, { key, runnerId, resend, bytes }) => {
    const caller = await runnerAuth(ctx, key, 'textUploadUrl');
    await actAs(ctx, caller, runnerId);
    if (bytes !== undefined && !(Number.isSafeInteger(bytes) && bytes >= 0 && bytes <= MAX_RUNNER_UPLOAD_BYTES)) throw new ConvexError({ kind: 'badArgs', message: `a file's size, at most ${MAX_RUNNER_UPLOAD_BYTES} bytes` });
    const charged = await chargedFor(ctx, caller, runnerId);
    if (charged && (await archiveUsageRow(ctx, runnerId))?.allowed !== true) throw forbidden('upload archive text until the main Mac allows it for this runner');
    const again = resend !== undefined && (await isResend(ctx, runnerId, resend.threadId, resend.toSeq));
    if (!(await archiveRoom(ctx, runnerId, textCharge(bytes ?? 0), charged, 1, again))) throw later("The archive's text is at its limit (or this runner's allowance); no new text uploads for now.");
    return newTicket(ctx, caller, runnerId, await ticketGate(ctx, runnerId), { kind: 'text', ...(again ? { resend: { threadId: resend.threadId, toSeq: resend.toSeq } } : {}) });
  },
});

type Gate = { site: string; limits: ReturnType<typeof textUploadLimits> };

// Whether the runner may have one more upload URL now: 600 an hour, text
// and index together (one counter row, counted as the ticket is made). A
// refusal throws, so it's asked before a ticket function writes anything.
async function ticketGate(ctx: MutationCtx, runnerId: string): Promise<Gate> {
  const limits = textUploadLimits(runnerId);
  if (!(await ctx.runMutation(components.artifactData.lib.checkWrite, { limits })).ok) throw new ConvexError({ kind: 'rateLimited', message: `This runner has had ${TEXT_UPLOADS_PER_HOUR} archive upload URLs in the last hour; try again later.` });
  const site = process.env.CONVEX_SITE_URL;
  if (!site) throw new ConvexError({ kind: 'config', message: 'CONVEX_SITE_URL is not set' });
  return { site, limits };
}

// A one-use URL on the archive's route, its ticket recorded and counted
// (the gate passed first), whatever becomes of its file. Its row's id too.
async function newTicket(ctx: MutationCtx, caller: Caller, runnerId: string, gate: Gate, fields: Pick<Doc<'archiveUploads'>, 'kind' | 'resend' | 'replaces' | 'put' | 'asked'>, issued?: (id: Id<'archiveUploads'>, at: number) => Promise<void>): Promise<string> {
  const now = Date.now();
  const random = new Uint8Array(24);
  crypto.getRandomValues(random);
  const ticket = Array.from(random, (b) => b.toString(16).padStart(2, '0')).join('');
  const id = await ctx.db.insert('archiveUploads', { ticketHash: await sha256(ticket), runnerId, ...(!caller.owner && caller.keyId ? { keyId: caller.keyId as Doc<'archiveUploads'>['keyId'] } : {}), issuedAt: now, ...fields });
  await issued?.(id, now);
  await ctx.runMutation(components.artifactData.lib.countWrite, { limits: gate.limits });
  return `${gate.site.replace(/\/+$/, '')}/archive/upload?ticket=${ticket}`;
}

const PUT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * A one-use URL on the archive's route for one part of an index segment
 * (stage 3, piece B; its put is S4's), `bytes` long (at most PART_BYTES),
 * for put `put` (the runner's own name for one try at a put), which will
 * replace `replaces`, live segments of this runner's (none: a segment where
 * there's none); every part of a put names the same. A runner key's own
 * runner only, once allowed (API 179). Every check that can refuse comes first, so a refusal
 * writes nothing; then, when the runner's staging record holds another
 * put, that put is dropped (a runner that crashed mid-put starts again at
 * once), and the ticket goes in the record. Refused for now (retryLater)
 * when there's no room by indexRoom's rule: a replacement that doesn't
 * grow always has room.
 */
export const indexUploadUrl = mutation({
  args: { key: v.string(), runnerId: v.string(), bytes: v.number(), replaces: v.array(v.id('archiveSegments')), put: v.string() },
  returns: v.string(),
  handler: async (ctx, { key, runnerId, bytes, replaces, put }) => {
    const caller = await runnerAuth(ctx, key, 'indexUploadUrl');
    await actAs(ctx, caller, runnerId);
    if (!(Number.isSafeInteger(bytes) && bytes > 0 && bytes <= PART_BYTES)) throw new ConvexError({ kind: 'badArgs', message: `an index part's size, 1 to ${PART_BYTES} bytes` });
    if (replaces.length > MAX_REPLACES) throw new ConvexError({ kind: 'badArgs', message: `at most ${MAX_REPLACES} segments replaced` });
    if (!PUT_ID.test(put)) throw new ConvexError({ kind: 'badArgs', message: "a put's name, 1 to 64 letters, digits, - and _" });
    const ids = [...new Set(replaces)].sort();
    const charged = await chargedFor(ctx, caller, runnerId);
    if (charged && (await archiveUsageRow(ctx, runnerId))?.allowed !== true) throw forbidden('upload archive index parts until the main Mac allows it for this runner');
    const gate = await ticketGate(ctx, runnerId);
    const staging = await stagingOf(ctx, runnerId);
    // A record whose tickets have all lapsed, with no part stored, binds
    // nothing: a new ticket rewrites it, whatever it names.
    const bound = bindingStaging(staging, put, Date.now());
    const same = bound !== null;
    if (bound && !sameIds(bound.replaces, ids)) throw new ConvexError({ kind: 'badArgs', message: 'every part of a put names the same segments it replaces' });
    // Room as the record will be: another put's dropped, so none of it counts.
    const room = await indexRoom(ctx, runnerId, bound ?? { tickets: [], parts: [] }, textCharge(bytes), charged, ids, { dropping: same ? null : staging });
    // The same answer for another runner's as for a retired one: nothing of another's is told.
    if (room === 'gone') throw new ConvexError({ kind: 'badArgs', message: "replaces names a segment that isn't a live one of this runner" });
    if (room === 'tooMany') throw new ConvexError({ kind: 'badArgs', message: `a put stages at most ${PUT_MAX_PARTS} parts and ${PUT_MAX_BYTES} bytes` });
    if (room === 'full') throw later('This put has as many parts in flight as it may stage; try again as they arrive or their tickets lapse.');
    if (room === 'later') throw later('No room for the archive index now; a replacement that does not grow always has room.');
    // Nothing below refuses: the drop, then the ticket in the record.
    if (staging && !same) await dropStaging(ctx, staging);
    return newTicket(ctx, caller, runnerId, gate, { kind: 'index', replaces: ids, put, asked: bytes }, async (upload, at) => {
      const cur = await stagingOf(ctx, runnerId);
      const kept = same ? cur : null;
      await writeStaging(ctx, runnerId, cur, { put, replaces: ids, tickets: [...(kept?.tickets ?? []), { upload, asked: bytes, until: at + TEXT_TICKET_MS }], parts: kept?.parts ?? [] });
    });
  },
});

const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

// An index ticket's place in its runner's staging record, while it may
// still be used: none once another put's ticket dropped it, it lapsed, or
// it was refused (its claim and finish are refused then, uncounted).
async function stagedTicket(ctx: MutationCtx, row: Doc<'archiveUploads'>) {
  const staging = await stagingOf(ctx, row.runnerId);
  if (!staging || staging.put !== row.put) return null;
  const entry = liveTickets(staging, Date.now()).find((t) => t.upload === row._id);
  return entry ? { staging, entry } : null;
}

// The ticket out of its runner's staging record: refused, or stored as a part (`part`).
async function unstage(ctx: MutationCtx, row: Doc<'archiveUploads'>, staging: Staging, part?: number): Promise<void> {
  await writeStaging(ctx, row.runnerId, staging, {
    ...staging,
    tickets: staging.tickets.filter((t) => t.upload !== row._id),
    parts: part === undefined ? staging.parts : [...staging.parts, { upload: row._id, bytes: part }],
  });
}

// A part with no room: its put can't be finished, so all it staged goes now, not in an hour.
async function dropPut(ctx: MutationCtx, staging: Staging): Promise<void> {
  await dropStaging(ctx, staging);
  await writeStaging(ctx, staging.runnerId, await stagingOf(ctx, staging.runnerId), { ...staging, tickets: [], parts: [] });
}

// Whether the ticket's file fits: an index part by indexRoom (against its
// staging record), text by archiveRoom. False: never.
async function ticketRoom(ctx: MutationCtx, row: Doc<'archiveUploads'>, staging: Staging | null, charge: number, resend: () => Promise<boolean>): Promise<boolean | 'later'> {
  const charged = await ticketCharged(ctx, row);
  if (staging) {
    const room = await indexRoom(ctx, row.runnerId, staging, charge, charged, staging.replaces, { ticket: row._id });
    return room === 'ok' ? true : room === 'later' || room === 'full' ? 'later' : false;
  }
  return (await archiveRoom(ctx, row.runnerId, charge, charged, 1, await resend())) || 'later';
}

// The ticket's row while it may still be used: its key not revoked since
// (an index one is then out of its runner's staging record too, not left
// there till it lapses).
async function ticketRow(ctx: MutationCtx, ticket: string) {
  if (!/^[0-9a-f]{48}$/.test(ticket)) return null;
  const hash = await sha256(ticket);
  const row = await ctx.db.query('archiveUploads').withIndex('by_hash', (q) => q.eq('ticketHash', hash)).first();
  if (!row) return null;
  if (row.keyId) {
    const k = await ctx.db.get('runnerKeys', row.keyId);
    if (!k || k.revokedAt) {
      const staged = row.kind === 'index' ? await stagedTicket(ctx, row) : null;
      if (staged) await unstage(ctx, row, staged.staging);
      return null;
    }
  }
  return row;
}

// Whether the ticket's runner pays from an allowance of its own (a runner key's).
async function ticketCharged(ctx: MutationCtx, row: Doc<'archiveUploads'>): Promise<boolean> {
  return Boolean(row.keyId) || (await hasAllowance(ctx, row.runnerId));
}

// A re-send's ticket whose thread's mark still says so (a drop and its
// re-send are minutes apart; by the time the file arrives the stretch may
// have gone up already, and then it's new text).
async function ticketResend(ctx: MutationCtx, row: Doc<'archiveUploads'>): Promise<boolean> {
  return row.resend !== undefined && (await isResend(ctx, row.runnerId, row.resend.threadId, row.resend.toSeq));
}

// /archive/upload's first step (uploads.ts takeUpload): the ticket spent
// before a byte is read. "later": already at the cap or the allowance.
// An index part (`raw`) isn't looked at as a picture: its bytes are cut
// anywhere in a segment, so any may begin like one, and it's never served by URL.
export const claimTextUpload = internalMutation({
  args: { ticket: v.string() },
  returns: v.union(v.object({ claim: v.string(), raw: v.optional(v.literal(true)) }), v.literal(false), v.literal('later')),
  handler: async (ctx, { ticket }) => {
    const row = await ticketRow(ctx, ticket);
    const now = Date.now();
    if (!row || row.usedAt || row.issuedAt <= now - TEXT_TICKET_MS) return false;
    const index = row.kind === 'index';
    // An index ticket its runner's staging record no longer holds: refused, nothing written.
    const staged = index ? await stagedTicket(ctx, row) : null;
    if (index && !staged) return false;
    const claim = newClaim();
    await ctx.db.patch('archiveUploads', row._id, { usedAt: now, claim });
    const room = await ticketRoom(ctx, row, staged?.staging ?? null, textCharge(index ? (row.asked ?? 0) : 0), () => ticketResend(ctx, row));
    if (room !== true) {
      await ctx.db.patch('archiveUploads', row._id, { claim: undefined });
      if (staged) await dropPut(ctx, staged.staging);
      return room;
    }
    // Claimed: in flight now until the claim's own time is up.
    if (staged) await writeStaging(ctx, row.runnerId, staged.staging, { ...staged.staging, tickets: staged.staging.tickets.map((t) => (t.upload === row._id ? { ...t, until: now + UPLOAD_CLAIM_MS } : t)) });
    return { claim, ...(index ? { raw: true as const } : {}) };
  },
});

// /archive/upload's last step: the file is the ticket's runner's, counted
// at the size that arrived (at least MIN_TEXT_CHARGE). False (the route
// deletes it): not this request's claim, the key revoked meanwhile, empty,
// too big or no file. "later": it would pass the cap or the allowance
// (429), and the runner tries again.
export const finishTextUpload = internalMutation({
  args: { ticket: v.string(), claim: v.string(), storageId: v.optional(v.id('_storage')), bytes: v.number() },
  returns: v.union(v.boolean(), v.literal('later')),
  handler: async (ctx, { ticket, claim, storageId, bytes }) => {
    const row = await ticketRow(ctx, ticket);
    if (!row || !claim || row.claim !== claim || !row.usedAt || row.usedAt <= Date.now() - UPLOAD_CLAIM_MS) return false;
    await ctx.db.patch('archiveUploads', row._id, { claim: undefined });
    const index = row.kind === 'index';
    // An index part of a ticket its runner's staging record still holds
    // (not dropped by another put's, nor lapsed), no bigger than it asked.
    const staged = index ? await stagedTicket(ctx, row) : null;
    if (index && !staged) return false;
    if (!storageId || !(bytes > 0) || bytes > (index ? Math.min(PART_BYTES, row.asked ?? 0) : MAX_RUNNER_UPLOAD_BYTES)) {
      if (staged) await unstage(ctx, row, staged.staging);
      return false;
    }
    const resend = !index && (await ticketResend(ctx, row));
    const room = await ticketRoom(ctx, row, staged?.staging ?? null, textCharge(bytes), async () => resend);
    if (room !== true) {
      if (staged) await dropPut(ctx, staged.staging);
      return room;
    }
    const now = Date.now();
    await ctx.db.patch('archiveUploads', row._id, { storageId, bytes, ...(index ? { expireAt: now + INDEX_PART_MS } : {}) });
    if (staged) await unstage(ctx, row, staged.staging, textCharge(bytes));
    await countArchive(ctx, row.runnerId, row.kind ?? 'text', textCharge(bytes), 1);
    // Past the limit only to be named at once: never parked there a day.
    if (resend) await ctx.scheduler.runAfter(TEXT_TICKET_MS, internal.archive.expireResend, { id: row._id });
    // An index part not in a segment within the hour goes then (pruneFiles too, if this never runs).
    if (index) await ctx.scheduler.runAfter(INDEX_PART_MS, internal.archive.expireIndexUpload, { id: row._id });
    // The put's hour runs from its newest part: its other stored parts (at
    // most 7) wait as long, so a slow upload of many parts can still be put.
    // Their own scheduled expiry, now early, runs again at the new time.
    if (staged) {
      for (const p of staged.staging.parts) {
        const u = await ctx.db.get('archiveUploads', p.upload);
        if (u?.expireAt !== undefined && u.expireAt < now + INDEX_PART_MS) await ctx.db.patch('archiveUploads', u._id, { expireAt: now + INDEX_PART_MS });
      }
    }
    return true;
  },
});

// A re-send's file still not named an hour after it arrived: deleted and given back.
export const expireResend = internalMutation({
  args: { id: v.id('archiveUploads') },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const u = await ctx.db.get('archiveUploads', id);
    if (u) await discardTextUpload(ctx, u);
    return null;
  },
});

// An index part's hour up: deleted and given back unless a segment names it
// (archiveFiles.ts expireIndexPart). Run a little before its time (the
// scheduler's clock and this one's apart), it runs again at that time
// rather than leave the part to the sweep.
export const expireIndexUpload = internalMutation({
  args: { id: v.id('archiveUploads') },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const u = await ctx.db.get('archiveUploads', id);
    const now = Date.now();
    if (u?.expireAt !== undefined && u.expireAt > now) await ctx.scheduler.runAfter(u.expireAt - now, internal.archive.expireIndexUpload, { id });
    else if (u) await expireIndexPart(ctx, u, now);
    return null;
  },
});

// Retired segments whose 30 s are up, purged whole (archiveFiles.ts
// purgeRetiredSegments), PURGE_SEGMENTS a run: a full run goes again at
// once. Scheduled by each put that retires, for `due`, the time it gave its
// segments; run a little before it (the scheduler's clock and this one's
// apart), it runs again at that time rather than leave them to the sweep,
// as expireIndexUpload does. A run leaves at most one job in its place, and
// a put's job only ever moves to its own `due`: ten puts in a row leave at
// most ten jobs, each gone once its time has passed and no batch is full.
// sync.ts pruneFiles behind it.
export const purgeRetired = internalMutation({
  args: { due: v.number() },
  returns: v.number(),
  handler: async (ctx, { due }) => {
    // One reading of the clock for both what's due and whether this run was early.
    const now = Date.now();
    const n = await purgeRetiredSegments(ctx, PURGE_SEGMENTS, now);
    if (n.full) await ctx.scheduler.runAfter(0, internal.archive.purgeRetired, { due });
    else if (due > now) await ctx.scheduler.runAfter(due - now, internal.archive.purgeRetired, { due });
    return n.segments;
  },
});

// ---- index segments: the live set and the put (stage 3, piece B's S4a;
// docs/archive-search-plan.md). Nothing calls these before the runner's
// build does (S6).

// A replaced segment stays readable this long after its put, for a search
// that read the live set just before; then it's purged (S4p).
export const RETIRE_MS = 30_000;
// The most live segments liveSegments answers with: about 12 periods a year
// and a few, so decades. Past it `more` says so, never a short list.
export const MAX_LIVE = 512;

// How far past now a keyed runner's period may start or end: its clock may be
// a little ahead.
const AHEAD_MS = 60 * 60_000;

// A runner's live segments whose t0 lies in [t0, t1) (t1 null: no end), in t0 order.
function liveIn(ctx: QueryCtx | MutationCtx, runnerId: string, t0: number, t1: number | null) {
  return ctx.db.query('archiveSegments').withIndex('by_runner_retire_t0', (q) => {
    const from = q.eq('runnerId', runnerId).eq('retireAt', undefined).gte('t0', t0);
    return t1 === null ? from : from.lt('t0', t1);
  });
}

const segmentOut = v.object({ id: v.id('archiveSegments'), t0: v.number(), t1: v.union(v.number(), v.null()), builtRev: v.number(), buildSeq: v.number(), parts: v.number(), bytes: v.number(), at: v.number() });

/**
 * The runner's live segments (not retired), in t0 order, at most MAX_LIVE;
 * `more` when there are more: the oldest are given then or, asked for with
 * `newest` (API 184), the newest, and the answer says so. What a put's
 * `replaces` is planned from.
 */
export const liveSegments = query({
  args: { key: v.string(), runnerId: v.string(), newest: v.optional(v.boolean()) },
  returns: v.object({ segments: v.array(segmentOut), more: v.boolean(), newest: v.optional(v.literal(true)) }),
  handler: async (ctx, { key, runnerId, newest }) => {
    const caller = await runnerAuth(ctx, key, 'liveSegments');
    await actAs(ctx, caller, runnerId);
    const all = liveIn(ctx, runnerId, 0, null);
    const rows = await (newest ? all.order('desc') : all).take(MAX_LIVE + 1);
    const given = rows.slice(0, MAX_LIVE);
    if (newest) given.reverse();
    return { ...(newest ? { newest: true as const } : {}), segments: given.map((s) => ({ id: s._id, t0: s.t0, t1: s.t1, builtRev: s.builtRev, buildSeq: s.buildSeq, parts: s.parts, bytes: s.bytes, at: s.at })), more: rows.length > MAX_LIVE };
  },
});

const spanArg = v.object({ t0: v.number(), t1: v.union(v.number(), v.null()) });
const segmentArg = v.object({ builtRev: v.number(), buildSeq: v.number(), parts: v.array(v.id('_storage')) });
const putArgs = { key: v.string(), runnerId: v.string(), put: v.string(), span: spanArg, replaces: v.array(v.id('archiveSegments')), segment: v.optional(segmentArg), lacks: v.optional(v.boolean()) };
const frontArg = v.object({ format: v.number(), tokenizer: v.string(), rules: v.number(), seed: v.number(), docs: v.number(), tokens: v.number(), slots: v.number(), postingsStart: v.number(), bytes: v.number() });
type PutArgs = { key: string; runnerId: string; put: string; span: { t0: number; t1: number | null }; replaces: Id<'archiveSegments'>[]; segment?: { builtRev: number; buildSeq: number; parts: Id<'_storage'>[] }; lacks?: boolean };
type PutRefusal = 'stale' | 'gone' | 'front' | 'tooMany' | 'badArgs' | 'forbidden';
const refusedOut = v.object({ refused: v.union(v.literal('stale'), v.literal('gone'), v.literal('front'), v.literal('tooMany'), v.literal('badArgs'), v.literal('forbidden')), message: v.string() });
const checkedOut = v.union(
  refusedOut,
  v.object({ again: v.id('archiveSegments') }),
  // The parts' uploads in part order, part 0's file, and the sum of their sizes as stored.
  v.object({ uploads: v.array(v.id('archiveUploads')), part0: v.optional(v.id('_storage')), raw: v.number(), charge: v.number(), replaces: v.array(v.id('archiveSegments')) }),
);
type Checked = { refused: PutRefusal; message: string } | { again: Id<'archiveSegments'> } | { uploads: Id<'archiveUploads'>[]; part0?: Id<'_storage'>; raw: number; charge: number; replaces: Id<'archiveSegments'>[] };
const whole = (n: number) => Number.isSafeInteger(n) && n >= 0;
const refuse = (refused: PutRefusal, message: string) => ({ refused, message });

/**
 * Every check of a put that Convex can make (putSegment's step 2, run again
 * by its commit): the refusal, the segment again (an answer lost, the same
 * put already in), or what the commit will write. Sizes come from the
 * upload rows, never the call.
 */
async function checkPut(ctx: QueryCtx | MutationCtx, a: PutArgs): Promise<Checked> {
  const caller = await runnerAuth(ctx, a.key, 'putSegment');
  await actAs(ctx, caller, a.runnerId);
  const { runnerId, put, span, segment } = a;
  const ids = [...new Set(a.replaces)].sort();
  if (!PUT_ID.test(put)) return refuse('badArgs', "a put's name, 1 to 64 letters, digits, - and _");
  if (!whole(span.t0) || (span.t1 !== null && !(whole(span.t1) && span.t1 > span.t0))) return refuse('badArgs', 'a span is whole ms, t0 ≥ 0 and t1 after it (or null)');
  if (ids.length !== a.replaces.length || ids.length > MAX_REPLACES) return refuse('badArgs', `at most ${MAX_REPLACES} segments replaced, each once`);
  if (segment && !(whole(segment.builtRev) && whole(segment.buildSeq))) return refuse('badArgs', 'builtRev and buildSeq are whole numbers');
  if (segment && !(segment.parts.length >= 1 && segment.parts.length <= PUT_MAX_PARTS && new Set(segment.parts).size === segment.parts.length)) return refuse('badArgs', `a segment is 1 to ${PUT_MAX_PARTS} parts, each once`);
  // The same put already in (its answer lost): its segment, retired since
  // or not, when everything the call says is what it was put with. Part 0
  // in a segment of this put that differs in anything is no retry: refused.
  // (In another runner's or put's, it's no part of this put: `gone` below.)
  if (segment) {
    const file = await ctx.db.query('archiveSegmentFiles').withIndex('by_storageId', (q) => q.eq('storageId', segment.parts[0]!)).first();
    const seg = file && file.part === 0 ? await ctx.db.get('archiveSegments', file.segmentId) : null;
    if (seg && seg.runnerId === runnerId && seg.put === put) {
      const files = await ctx.db.query('archiveSegmentFiles').withIndex('by_segment', (q) => q.eq('segmentId', seg._id)).take(PUT_MAX_PARTS + 1);
      const same = sameIds(seg.replaces, ids) && seg.t0 === span.t0 && seg.t1 === span.t1 && seg.builtRev === segment.builtRev && seg.buildSeq === segment.buildSeq && seg.parts === segment.parts.length && files.length === segment.parts.length && files.every((f, i) => f.part === i && f.storageId === segment.parts[i]);
      if (!same) return refuse('badArgs', 'this put is already in, with other parts, span, build or replaces');
      return { again: seg._id };
    }
  }
  // The parts: all of the put's stored parts in the runner's staging record
  // (one that binds the name: a record of lapsed tickets alone binds nothing).
  const mine = bindingStaging(await stagingOf(ctx, runnerId), put, Date.now());
  if (mine && !sameIds(mine.replaces, ids)) return refuse('badArgs', 'a put replaces the segments its parts named');
  const stored = new Map<string, Doc<'archiveUploads'>>();
  for (const p of mine?.parts ?? []) {
    const u = await ctx.db.get('archiveUploads', p.upload);
    if (u?.storageId && !u.attachedAt) stored.set(u.storageId, u);
  }
  const uploads: Doc<'archiveUploads'>[] = [];
  for (const sid of segment?.parts ?? []) {
    const u = stored.get(sid);
    if (!u) return refuse('gone', 'a part is not one of this put’s stored parts (another’s, dropped, expired or attached)');
    uploads.push(u);
  }
  // A stored part not named: an upload whose answer was lost, then sent
  // again. Nothing here can tell which copy is the one to keep, so the put
  // goes and the runner starts afresh (keys.md). A put that only retires
  // stores nothing: parts under it are a runner breaking the contract, to be
  // stopped, not sent round a replan.
  if (uploads.length !== (mine?.parts.length ?? 0)) {
    if (!segment) return refuse('badArgs', 'a put with no segment stores no parts');
    return refuse('gone', 'a part this put stored is not named (an upload whose answer was lost?): put again under a new name');
  }
  let raw = 0;
  for (const [i, u] of uploads.entries()) {
    const bytes = u.bytes ?? 0;
    const last = i === uploads.length - 1;
    if (last ? !(bytes >= 1 && bytes <= PART_BYTES) : bytes !== PART_BYTES) return refuse('badArgs', `every part but the last is ${PART_BYTES} bytes, in order`);
    raw += bytes;
  }
  if (raw > PUT_MAX_BYTES) return refuse('badArgs', `a segment is at most ${PUT_MAX_BYTES} bytes`);
  // Part 0 holds the front whole: a shorter one is no segment's, whatever a read of it says.
  if (uploads.length && (uploads[0]!.bytes ?? 0) < SLOT_BYTES) return refuse('front', `part 0 is under ${SLOT_BYTES} bytes, too short to hold a segment's front`);
  // The compare-and-swap: replaces is exactly the live segments starting in the span.
  const live = await liveIn(ctx, runnerId, span.t0, span.t1).take(MAX_REPLACES + 1);
  if (live.length > MAX_REPLACES) return refuse('tooMany', `more than ${MAX_REPLACES} live segments start in the span`);
  if (!sameIds(live.map((s) => s._id).sort(), ids)) return refuse('stale', 'replaces is not the live segments starting in the span now');
  if (await chargedFor(ctx, caller, runnerId)) {
    if ((await archiveUsageRow(ctx, runnerId))?.allowed !== true) return refuse('forbidden', 'put archive index segments until the main Mac allows it for this runner');
    if (Math.max(span.t0, span.t1 ?? 0) > Date.now() + AHEAD_MS) return refuse('badArgs', 'the span is in the future');
  }
  if (segment) {
    const rev = await ctx.db.query('archiveCounters').withIndex('by_name', (q) => q.eq('name', 'rev')).unique();
    if (segment.builtRev > (rev?.value ?? 0)) return refuse('badArgs', 'builtRev is past the archive’s revision');
  }
  return { uploads: uploads.map((u) => u._id), ...(segment ? { part0: segment.parts[0]! } : {}), raw, charge: uploads.reduce((n, u) => n + textCharge(u.bytes ?? 0), 0), replaces: ids };
}

// A refused put's stored parts deleted and given back, and its record gone (nothing, once another put holds the record).
async function discardPut(ctx: MutationCtx, runnerId: string, put: string): Promise<void> {
  const staging = await stagingOf(ctx, runnerId);
  if (staging?.put !== put) return;
  await dropStaging(ctx, staging);
  const left = await stagingOf(ctx, runnerId);
  if (left) await ctx.db.delete('archiveStaging', left._id);
}

export const putCheck = internalQuery({ args: putArgs, returns: checkedOut, handler: (ctx, a) => checkPut(ctx, a) });

export const putDiscard = internalMutation({
  args: { runnerId: v.string(), put: v.string() },
  returns: v.null(),
  handler: async (ctx, { runnerId, put }) => {
    await discardPut(ctx, runnerId, put);
    return null;
  },
});

const putDone = { ok: v.literal(true), id: v.optional(v.id('archiveSegments')), taken: v.optional(v.number()) };
const putOut = v.union(v.object(putDone), refusedOut);
type PutDone = { ok: true; id?: Id<'archiveSegments'>; taken?: number };

/**
 * The put's commit: every check again (the action is no transaction), then
 * the segment, its parts attached (archiveFiles.ts attachIndexParts: the
 * staging record goes with them), and what it replaces retired, RETIRE_MS
 * on. No room check: the parts were counted as they were stored, and a
 * retired segment stays counted until it's purged. A refusal discards the
 * put in the same mutation.
 */
export const putCommit = internalMutation({
  args: { ...putArgs, front: v.optional(frontArg), raw: v.number() },
  returns: putOut,
  handler: async (ctx, { front, raw, ...a }) => {
    const c = await checkPut(ctx, a);
    if ('again' in c) return { ok: true as const, id: c.again };
    const refused = 'refused' in c ? c : raw !== c.raw || Boolean(a.segment) !== Boolean(front) ? refuse('front', 'the parts changed since the front was read') : null;
    if (refused) {
      await discardPut(ctx, a.runnerId, a.put);
      return refused;
    }
    const ok = c as Exclude<Checked, { refused: PutRefusal } | { again: Id<'archiveSegments'> }>;
    const now = Date.now();
    let id: Id<'archiveSegments'> | undefined;
    if (a.segment && front) {
      id = await ctx.db.insert('archiveSegments', { runnerId: a.runnerId, put: a.put, replaces: ok.replaces, t0: a.span.t0, t1: a.span.t1, builtRev: a.segment.builtRev, buildSeq: a.segment.buildSeq, parts: ok.uploads.length, bytes: ok.charge, at: now, front });
      await attachIndexParts(ctx, a.runnerId, a.put, ok.uploads, id);
    }
    // How far what it replaces reached: one laid out before the hour turned goes past this one's end.
    let end = a.span.t1 ?? now;
    for (const r of ok.replaces) {
      const was = await ctx.db.get('archiveSegments', r);
      end = Math.max(end, was?.t1 ?? now);
      await ctx.db.patch('archiveSegments', r, { retireAt: now + RETIRE_MS });
    }
    if (ok.replaces.length) await ctx.scheduler.runAfter(RETIRE_MS, internal.archive.purgeRetired, { due: now + RETIRE_MS });
    // A retire-only put's tickets (none should be): gone with it.
    const left = await stagingOf(ctx, a.runnerId);
    if (left?.put === a.put) await ctx.db.delete('archiveStaging', left._id);
    // Some of what was to be found may be in none now, or not once a put after this one replaces what has it: the runner's word for the span goes in the same moment.
    const taken = a.lacks ? await noteTaken(ctx, a.runnerId, { from: a.span.t0, to: end }) : undefined;
    return { ok: true as const, ...(id ? { id } : {}), ...(taken === undefined ? {} : { taken }) };
  },
});

// Part 0's front, or why not. One ranged read of its first SLOT_BYTES, its
// header read as a segment's (archive-segment.ts readFront) and held to what
// Convex knows.
// - `transient`: the read itself failed (the fetch threw, 5xx, 429, any
//   status but 200, 206, 404 and 410, or fewer than SLOT_BYTES came: the
//   check knows part 0 holds that many, so it's a bad transfer). Nothing is
//   known of the bytes: the same put may be tried again as it is.
// - `missing`: no file (no URL, 404 or 410). The check just saw it stored,
//   so something took it since: putSegment asks the check again.
// - Otherwise the bytes aren't a segment's, or aren't this put's.
type Front = { front: Infer<typeof frontArg> } | { why: string; transient?: true; missing?: true };
async function frontOf(ctx: ActionCtx, a: PutArgs, part0: Id<'_storage'>, raw: number): Promise<Front> {
  const url = await ctx.storage.getUrl(part0);
  if (!url) return { why: 'part 0 is gone', missing: true };
  let body: Uint8Array;
  try {
    const res = await fetch(url, { headers: { Range: `bytes=0-${SLOT_BYTES - 1}` } });
    try {
      if (res.status === 404 || res.status === 410) return { why: `part 0's read answered ${res.status}`, missing: true };
      if (res.status !== 206 && res.status !== 200) return { why: `part 0's read answered ${res.status}`, transient: true };
      // The first SLOT_BYTES, whatever the body (a 200 is the whole part; a
      // 206 a backend sends a little long is read the same).
      body = await firstBytes(res, SLOT_BYTES);
      if (body.length < SLOT_BYTES) return { why: `part 0's read gave ${body.length} bytes`, transient: true };
    } finally {
      // Never left open, whichever way it ends (cancelling a read one is a no-op).
      await res.body?.cancel().catch(() => undefined);
    }
  } catch (e) {
    return { why: `part 0's read failed: ${e instanceof Error ? e.message : String(e)}`, transient: true };
  }
  let h: ReturnType<typeof readFront>;
  try {
    h = readFront(body);
  } catch (e) {
    return { why: e instanceof Error ? e.message : String(e) };
  }
  const seg = a.segment!;
  if (h.runnerId !== a.runnerId) return { why: "the front is another runner's" };
  if (h.t0 !== a.span.t0 || h.t1 !== a.span.t1) return { why: "the front's period isn't the span" };
  if (h.builtRev !== seg.builtRev || h.buildSeq !== seg.buildSeq) return { why: "the front's builtRev or buildSeq isn't the put's" };
  // An event has a word at least, 4 bytes in the index (archive-segment.ts): more of them than fit would make any word look rare.
  if (h.docs * 4 > h.bytes) return { why: "the front has more events than the segment has room for" };
  if (h.bytes !== raw || Math.ceil(h.bytes / PART_BYTES) !== seg.parts.length) return { why: "the front's size isn't its parts'" };
  return { front: { format: h.format, tokenizer: h.tokenizer, rules: h.rules, seed: h.seed, docs: h.docs, tokens: h.tokens, slots: h.slots, postingsStart: h.postingsStart, bytes: h.bytes } };
}

// A response body's first `max` bytes (fewer if it ends first), the rest
// never read: the stream is cancelled. A runtime that gives no stream: the
// whole body, cut.
async function firstBytes(res: Response, max: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array(await res.arrayBuffer()).subarray(0, max);
  const out = new Uint8Array(max);
  let n = 0;
  const reader = res.body.getReader();
  try {
    while (n < max) {
      const { done, value } = await reader.read();
      if (done) break;
      const take = Math.min(value.length, max - n);
      out.set(value.subarray(0, take), n);
      n += take;
    }
  } finally {
    // Let go of the stream too, so the caller's res.body.cancel() works on it.
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  return out.subarray(0, n);
}

/**
 * One put of the runner's index (stage 3, piece B): at most one segment,
 * `segment`'s parts (all of put `put`'s stored parts, in order) covering
 * `span`, replacing `replaces`, which must be exactly the runner's live
 * segments whose t0 lies in the span (a compare-and-swap: otherwise
 * `stale`). With no `segment` it only retires. `lacks` (178): it was built
 * without some text those may have, which its report then says of the span
 * (archiveFiles.ts noteTaken; the answer's `taken`). Checked (putCheck), part 0's
 * front read and held to the call, then committed (putCommit), which
 * checks everything again. `{ ok, id }`, the same again for a put already
 * in; or refused, the put's parts discarded: `stale`, `gone` (a part no
 * longer the put's), `front`, `tooMany` (over MAX_REPLACES live in the
 * span), `badArgs`. A charged runner not allowed is thrown `forbidden`, as
 * indexUploadUrl does. Thrown `retryLater` (or anything else thrown, a
 * timeout too): nothing of the put was discarded, so the same put is tried
 * again. A runner key's own runner only, once allowed (API 179;
 * docs/protocol/keys.md says what each answer asks of the runner).
 */
export const putSegment = action({
  args: putArgs,
  returns: v.union(v.object(putDone), v.object({ refused: v.union(v.literal('stale'), v.literal('gone'), v.literal('front'), v.literal('tooMany'), v.literal('badArgs')), message: v.string() })),
  handler: async (ctx, a): Promise<PutDone | { refused: Exclude<PutRefusal, 'forbidden'>; message: string }> => {
    const { key } = a;
    await actionAuth(ctx, key, 'putSegment');
    const out = async (r: { refused: PutRefusal; message: string } | PutDone) => {
      if ('refused' in r && r.refused === 'forbidden') throw forbidden(r.message);
      return r as PutDone | { refused: Exclude<PutRefusal, 'forbidden'>; message: string };
    };
    const c: Checked = await ctx.runQuery(internal.archive.putCheck, a);
    if ('again' in c) return { ok: true as const, id: c.again };
    if ('refused' in c) {
      await ctx.runMutation(internal.archive.putDiscard, { runnerId: a.runnerId, put: a.put });
      return out(c);
    }
    let front: Infer<typeof frontArg> | undefined;
    if (c.part0) {
      const f = await frontOf(ctx, a, c.part0, c.raw);
      // A read that failed says nothing of the parts: kept as they are (their
      // hour still runs), for the same put to be tried again.
      if ('why' in f && f.transient) throw later(`Part 0's front couldn't be read (${f.why}); call putSegment again with the same put.`);
      // Its file gone since the check (expired, dropped by another put, or
      // the same put committed by another call): what the check says now,
      // and `gone` if it still sees nothing wrong. Never `front`.
      if ('why' in f && f.missing) {
        const now: Checked = await ctx.runQuery(internal.archive.putCheck, a);
        if ('again' in now) return { ok: true as const, id: now.again };
        await ctx.runMutation(internal.archive.putDiscard, { runnerId: a.runnerId, put: a.put });
        return out('refused' in now ? now : { refused: 'gone', message: `part 0 is gone (${f.why})` });
      }
      if ('why' in f) {
        await ctx.runMutation(internal.archive.putDiscard, { runnerId: a.runnerId, put: a.put });
        return { refused: 'front' as const, message: f.why };
      }
      front = f.front;
    }
    return out(await ctx.runMutation(internal.archive.putCommit, { ...a, raw: c.raw, ...(front ? { front } : {}) }));
  },
});

const reportArg = v.object({ to: v.number(), gaps: v.array(v.object({ from: v.number(), to: v.number() })), threads: v.array(v.object({ why: v.string(), n: v.number(), from: v.number(), some: v.array(v.object({ id: v.string(), from: v.number() })) })), lost: v.optional(v.number()) });
const cantArg = v.object({ cant: v.union(v.literal('reading'), v.literal('unsure')) });

/**
 * What a runner says of its part of the index (schema.ts archiveReports),
 * in place of what it said last: a report, `cant` while it can't make one,
 * or null once its search is switched off. `taken`: the last taking out
 * (archiveFiles.ts noteTaken) it knew of as it made the report; those since
 * still stand. `after`: the `at` of what it said last, so words come in the
 * order they were said: one that isn't next (its answer was lost, or it came
 * late) changes nothing and is answered `stale`, with the `at` to say it
 * after. Null: nothing to say, or it isn't let share. A runner key says its own runner's alone.
 */
export const indexReport = mutation({
  args: { key: v.string(), runnerId: v.string(), report: v.union(reportArg, cantArg, v.null()), taken: v.optional(v.number()), after: v.optional(v.number()) },
  returns: v.union(v.null(), v.object({ at: v.number() }), v.object({ stale: v.union(v.number(), v.null()) })),
  handler: async (ctx, { key, runnerId, report, taken, after }) => {
    const caller = await runnerAuth(ctx, key, 'indexReport');
    await actAs(ctx, caller, runnerId);
    // One the owner hasn't let share says nothing (forgetReport), but that its search is off, which it couldn't know to say later.
    if (report && (await chargedFor(ctx, caller, runnerId)) && (await archiveUsageRow(ctx, runnerId))?.allowed !== true) return null;
    const row = await archiveReport(ctx, runnerId);
    if (row?.at !== after) return { stale: row?.at ?? null };
    if (!report || 'cant' in report) {
      // Nothing to say of a runner with nothing here.
      const any = row ?? (await ctx.db.query('archiveSegments').withIndex('by_runner_retire_t0', (q) => q.eq('runnerId', runnerId)).first()) ?? (await ctx.db.query('archiveMarks').withIndex('by_runner_thread', (q) => q.eq('runnerId', runnerId)).first());
      if (!any) return null;
      if (!report && row?.off) return { at: row.at };
    } else {
      const some = report.threads.flatMap((t) => t.some);
      const times = [report.to, report.lost ?? 0, taken ?? 0, ...report.gaps.flatMap((g) => [g.from, g.to]), ...report.threads.flatMap((t) => [t.from, t.n]), ...some.map((t) => t.from)];
      if (report.gaps.length > REPORT_MOST || report.threads.length > REPORT_MOST || some.length > REPORT_MOST || !times.every((n) => Number.isFinite(n) && n >= 0) || !report.threads.every((t) => /^[a-zA-Z]{1,20}$/.test(t.why)) || !some.every((t) => isThreadId(t.id))) throw new ConvexError({ kind: 'badArgs', message: 'a report of the index out of bounds' });
    }
    // From before the last one it said, whatever it's after: another of this runner's has said more since.
    if (report && 'to' in report && (taken ?? 0) < ((await archiveUsageRow(ctx, runnerId))?.said ?? 0)) return { stale: row?.at ?? null };
    const at = Math.max(Date.now(), (row?.at ?? 0) + 1);
    const again = report && 'to' in report ? await takenSince(ctx, runnerId, taken ?? 0) : undefined;
    const threads = report && 'to' in report ? { threads: await nameable(ctx, runnerId, report.threads, taken ?? 0) } : {};
    const said = { runnerId, at, ...(report ?? { off: true as const }), ...threads, ...(again ? { again } : {}) };
    if (row) await ctx.db.replace('archiveReports', row._id, said);
    else await ctx.db.insert('archiveReports', said);
    return { at };
  },
});

/**
 * Searches the archive's text over the computers asked for: the likeliest
 * events (30 at most), each as Convex holds it now, and what it may have
 * missed (docs/protocol/keys.md, "Searching the archive"). The owner's; and,
 * for its agents, a runner key's that the owner lets search (API 182,
 * allowSearch), else `searchOff`. Thrown: `rateLimited`, when searches have read all they may this
 * hour or day (archiveSearch.ts SEARCH_BUDGET); `badArgs`.
 */
export const search = action({
  args: searchArgs,
  returns: searchAnswer,
  handler: async (ctx, a): Promise<Infer<typeof searchAnswer>> => {
    const { key } = a;
    await actionAuth(ctx, key, 'search');
    return runSearch(ctx, a);
  },
});

/**
 * A thread's text as the archive holds it, from `fromSeq` on, for an agent
 * that opens a hit on another computer (API 181; docs/protocol/keys.md,
 * "Reading a hit"). Held to what a search shows (archiveGuard.ts). Whose it
 * is, as `search`. Thrown: `searchOff`, `outside`, `rateLimited`, `badArgs`, `failed`.
 */
export const readText = action({
  args: readArgs,
  returns: readAnswer,
  handler: async (ctx, a): Promise<Infer<typeof readAnswer>> => {
    const { key } = a;
    await actionAuth(ctx, key, 'readText');
    return runRead(ctx, a);
  },
});

/**
 * The other active computers, and which of them share anything to search
 * (API 181): what a runner whose agents may search asks now and then, so a
 * search made while none does makes no call. Names and that, and no more;
 * `notLet` alone to one the owner hasn't let search.
 */
export const others = query({
  args: { key: v.string(), runnerId: v.string() },
  returns: othersAnswer,
  handler: async (ctx, { key, runnerId }) => {
    const caller = await runnerAuth(ctx, key, 'others');
    await actAs(ctx, caller, runnerId);
    // Said, not thrown: a runner asks this every few minutes while it's so.
    if (!(await maySearch(ctx, caller, runnerId))) return { computers: [], notLet: true as const };
    return othersOf(ctx, runnerId);
  },
});

// `first` and `last` (178): the first and last seq the file has anything of,
// so a search reads the one of a stretch's files that has an event.
const fileArg = v.object({ storageId: v.id('_storage'), sha256: v.string(), first: v.optional(v.number()), last: v.optional(v.number()) });
// Both or neither, and in the stretch.
const rangeFits = (f: Infer<typeof fileArg>, s: { fromSeq: number; toSeq: number }) => (f.first === undefined || f.last === undefined ? f.first === f.last : isSeq(f.first) && isSeq(f.last) && s.fromSeq <= f.first && f.first <= f.last && f.last <= s.toSeq);
const addAnswer = v.union(
  v.object({ ok: v.literal(true), throughSeq: v.number(), ...markExtra, usage: usageOut }),
  v.object({ closed: v.literal(true) }),
  v.object({ stale: v.literal(true), throughSeq: v.number(), going: v.optional(v.literal(true)), ...markExtra }),
  v.object({ refused: v.string() }),
  v.object({ notAllowed: v.literal(true) }),
  v.object({ over: v.literal(true) }),
);

/**
 * One stretch of a thread, fromSeq..toSeq, in `files` (in order; none when
 * nothing in it is kept): each must be an upload of this runner's through
 * /archive/upload not yet named. The thread must be the runner's, and the
 * stretch must start just past its mark, or past it with `gap` (a stretch
 * another runner had, before a move), which the mark records as a hole.
 * The same stretch again (an answer lost) is answered ok and its new files
 * deleted. Every answer but a throw deletes whatever it doesn't keep: a
 * stretch it can't take is `refused`, not an error, so its files go too.
 */
export const addText = mutation({
  args: { key: v.string(), runnerId: v.string(), threadId: v.string(), fromSeq: v.number(), toSeq: v.number(), rules: v.number(), format: v.number(), events: v.number(), files: v.array(fileArg), gap: v.optional(v.boolean()) },
  returns: addAnswer,
  handler: async (ctx, { key, ...a }) => {
    const caller = await runnerAuth(ctx, key, 'addText');
    await actAs(ctx, caller, a.runnerId);
    // Past this many it's no runner of ours: refused, and pruneTextUploads has its files in a day.
    if (a.files.length > 4 * MAX_PARTS) throw new ConvexError({ kind: 'badArgs', message: 'too many files for one stretch' });
    // Only this runner's own unnamed uploads are its to name, or to delete.
    const uploads: Doc<'archiveUploads'>[] = [];
    for (const f of a.files) {
      const u = await ctx.db.query('archiveUploads').withIndex('by_storageId', (q) => q.eq('storageId', f.storageId)).first();
      if (!u || u.runnerId !== a.runnerId || u.attachedAt || uploads.some((x) => x._id === u._id)) throw forbidden('name a file it didn\'t upload to the archive');
      // Only text uploads are a stretch's files (an index ticket's part never
      // is): refused before any exit below deletes it.
      if ((u.kind ?? 'text') !== 'text') throw forbidden("name an index upload as a stretch's text");
      uploads.push(u);
    }
    const discard = async () => {
      for (const u of uploads) await discardTextUpload(ctx, u);
    };
    if (!isThreadId(a.threadId) || !isSeq(a.fromSeq) || !isSeq(a.toSeq) || a.fromSeq > a.toSeq || !isSeq(a.rules) || !isSeq(a.events) || a.events > MAX_EVENTS || a.files.length > MAX_PARTS || a.files.some((f) => !/^[0-9a-f]{64}$/.test(f.sha256) || !rangeFits(f, a))) {
      await discard();
      return { refused: 'a stretch of archive text out of bounds' };
    }
    if (a.format !== ARCHIVE_FORMAT) {
      await discard();
      return { refused: `archive text format ${a.format} isn't known to this backend` };
    }
    const charged = await chargedFor(ctx, caller, a.runnerId);
    const usage = await archiveUsageRow(ctx, a.runnerId);
    if (charged && usage?.allowed !== true) {
      await discard();
      return { notAllowed: true as const };
    }
    // A thread that's there, and this runner's (the owner key too: no text
    // for an id with no thread); asked first, so whether some other thread
    // is closed is never told.
    const row = await ctx.db.query('threads').withIndex('by_threadId', (q) => q.eq('threadId', a.threadId)).unique();
    if (!row || !(await hasThread(ctx, caller, a.runnerId, row, a.threadId))) {
      await discard();
      return { refused: "not this runner's thread" };
    }
    if (await closedId(ctx, a.threadId)) {
      await discard();
      return { closed: true as const };
    }
    const mark = await ctx.db.query('archiveMarks').withIndex('by_threadId', (q) => q.eq('threadId', a.threadId)).first();
    const expected = (mark?.throughSeq ?? -1) + 1;
    // A drop not finished: nothing is recorded until the rest of it is gone,
    // or the mark, raised past it, would have it shown again. The runner
    // finishes it, or this does (one that lost its index no longer knows).
    // `going` (178): it may take a while, so the same again at once is no use.
    if (await textPastMark(ctx, a.threadId, mark)) {
      await discard();
      await finishFrom(ctx, a.threadId, mark, Date.now());
      return { stale: true as const, going: true as const, throughSeq: mark?.throughSeq ?? -1, ...(await markOut(ctx, mark, a.runnerId)) };
    }
    if (mark && a.fromSeq < expected) {
      // The file that starts last at or before this stretch's end: one reaching into the stretch overlaps it.
      const before = await ctx.db
        .query('archiveText')
        .withIndex('by_thread_seq', (q) => q.eq('threadId', a.threadId).lte('fromSeq', a.toSeq))
        .order('desc')
        .first();
      // An answer lost: the same files at the same place, or nothing where nothing is.
      const had = a.files.length ? await ctx.db.query('archiveText').withIndex('by_thread_seq', (q) => q.eq('threadId', a.threadId).eq('fromSeq', a.fromSeq)).take(MAX_PARTS + 1) : [];
      const same = a.files.length
        ? had.length === a.files.length && had.every((r, i) => r.toSeq === a.toSeq && r.sha256 === a.files[i]!.sha256)
        : mark.throughSeq >= a.toSeq && (!before || before.toSeq < a.fromSeq);
      await discard();
      if (same) return { ok: true as const, throughSeq: mark.throughSeq, ...(await markOut(ctx, mark, a.runnerId)), usage: await usageOf(ctx, a.runnerId, charged) };
      return { stale: true as const, throughSeq: mark.throughSeq, ...(await markOut(ctx, mark, a.runnerId)) };
    }
    // Past the mark only by saying so.
    if (a.fromSeq > expected && !a.gap) {
      await discard();
      return { stale: true as const, throughSeq: mark?.throughSeq ?? -1, ...(await markOut(ctx, mark, a.runnerId)) };
    }
    // Each file at its size as stored, never the runner's word, charged again for any difference.
    const sizes: number[] = [];
    for (const u of uploads) {
      const size = (await ctx.db.system.get('_storage', u.storageId!))?.size ?? u.bytes ?? 0;
      sizes.push(size);
      const diff = textCharge(size) - textCharge(u.bytes ?? 0);
      if (diff) await countArchive(ctx, a.runnerId, u.kind ?? 'text', diff, 0);
    }
    // The limit and the allowance again, now: an upload made long ago counts
    // as it is. Text Convex held before (by its mark, this runner's, up to
    // `high`) may go to the re-send ceiling; anything past `high` is new
    // text, whatever its tickets said.
    const resend = mark !== null && isResendOf(mark, a.runnerId, a.toSeq);
    if (uploads.length && !(await archiveRoom(ctx, a.runnerId, 0, charged, 0, resend))) {
      for (const [i, u] of uploads.entries()) await discardTextUpload(ctx, { ...u, bytes: sizes[i] });
      return { over: true as const };
    }
    const now = Date.now();
    // The deployment's next revision, on its rows and its mark (inv 1, 3):
    // the index learns from it what changed since it last looked. Every
    // stretch recorded takes one, files or none (the mark moved).
    const rev = await nextCounter(ctx, 'rev');
    const num = await numFor(ctx, a.threadId);
    for (const [part, u] of uploads.entries()) {
      await ctx.db.insert('archiveText', { threadId: a.threadId, runnerId: a.runnerId, uploadedBy: a.runnerId, rev, fromSeq: a.fromSeq, toSeq: a.toSeq, part, parts: uploads.length, storageId: u.storageId!, bytes: sizes[part]!, events: a.events, sha256: a.files[part]!.sha256, ...(a.files[part]!.first === undefined ? {} : { first: a.files[part]!.first, last: a.files[part]!.last }), rules: a.rules, format: a.format, at: now });
      await ctx.db.patch('archiveUploads', u._id, { attachedAt: now, bytes: sizes[part]! });
    }
    const holes = a.fromSeq > expected ? withHole(mark?.holes, expected, a.fromSeq - 1) : mark?.holes;
    // Only files stored raise `high`: a stretch with nothing in it isn't
    // text Convex held. Another runner's `high` (mid-move, before the move
    // reaches the mark) is never carried over to this one.
    const prevHigh = mark?.runnerId === a.runnerId ? mark.high : undefined;
    const high = uploads.length ? Math.max(prevHigh ?? -1, a.toSeq) : prevHigh;
    if (mark && mark.runnerId !== a.runnerId) await markGone(ctx, mark.runnerId);
    if (mark) await ctx.db.patch('archiveMarks', mark._id, { runnerId: a.runnerId, throughSeq: a.toSeq, rules: a.rules, holes, high, rev, updatedAt: now });
    else await ctx.db.insert('archiveMarks', { threadId: a.threadId, runnerId: a.runnerId, throughSeq: a.toSeq, rules: a.rules, ...(holes ? { holes } : {}), ...(high !== undefined ? { high } : {}), rev, updatedAt: now });
    return { ok: true as const, throughSeq: a.toSeq, ...(high !== undefined ? { high } : {}), holes: holes ?? [], rev, num, usage: await usageOf(ctx, a.runnerId, charged) };
  },
});

/**
 * Takes out the thread's text from `fromSeq` on (every file that reaches
 * it, whichever runner's it still is mid-move), so the runner can upload it
 * again: a rewind, a tool withheld after it went up, older scrub rules, a
 * secret learned since, or (from 0) a thread made private. Answers the
 * mark after it, and `more` while there's more to take out, in another
 * call; the mark is lowered in the first, so nothing past it is shown or
 * recorded meanwhile, and finishDrop ends one whose runner doesn't. `refused`: the thread isn't the caller's. Never checked against
 * any limit. The mark's `high` takes in the caller's files dropped (the
 * text it held, so what goes up again is a re-send). With `keep` (152; a
 * runner that will upload it again) the mark stays when nothing's left,
 * at -1 with that `high`; without (a thread made private, or a runner
 * older than 152, which deletes its own copy), or with no `high`, it's
 * deleted, as in 151.
 */
export const dropText = mutation({
  args: { key: v.string(), runnerId: v.string(), threadId: v.string(), fromSeq: v.number(), keep: v.optional(v.boolean()) },
  returns: v.union(v.object({ throughSeq: v.number(), more: v.boolean(), taken: v.optional(v.number()), ...markExtra }), v.object({ refused: v.string() })),
  handler: async (ctx, { key, runnerId, threadId, fromSeq, keep }) => {
    const caller = await runnerAuth(ctx, key, 'dropText');
    await actAs(ctx, caller, runnerId);
    if (!isSeq(fromSeq) || !isThreadId(threadId)) throw new ConvexError({ kind: 'badArgs', message: 'a thread id and a seq' });
    // By who has the thread now, not whose the mark is: mid-move, the
    // files and mark are still the other runner's until rehomeRows moves them.
    const row = await ctx.db.query('threads').withIndex('by_threadId', (q) => q.eq('threadId', threadId)).unique();
    if (!(await hasThread(ctx, caller, runnerId, row, threadId))) return { refused: "not this runner's thread" };
    const mark = await ctx.db.query('archiveMarks').withIndex('by_threadId', (q) => q.eq('threadId', threadId)).first();
    // From where that one starts, if it's sooner: this finishes both.
    const { low, top, more } = await dropPage(ctx, threadId, Math.min(fromSeq, mark ? mark.throughSeq + 1 : fromSeq), runnerId);
    if (more) await finishFrom(ctx, threadId, mark, Date.now() + FINISH_DROP_MS);
    const private_ = keep ? undefined : await neverName(ctx, runnerId, threadId);
    if (!mark) return { throughSeq: -1, more, ...(private_ === undefined ? {} : { taken: private_ }) };
    // Down to where the drop starts at once, whatever is left of it: from
    // here on nothing past it is shown (archiveGuard.ts), nor is anything
    // recorded over it (addText).
    const through = Math.max(-1, Math.min(mark.throughSeq, low - 1, fromSeq - 1));
    const high = mark.runnerId === runnerId ? Math.max(mark.high ?? -1, top) : (mark.high ?? -1);
    // The runner's word that this could be found goes in the same moment (one for a private thread is never named).
    const taken = keep && through < mark.throughSeq ? await noteTaken(ctx, runnerId, { id: threadId }) : private_;
    if (!more && through < 0 && (!keep || high < 0)) {
      await ctx.db.delete('archiveMarks', mark._id);
      if (mark.runnerId !== runnerId) await markGone(ctx, mark.runnerId);
      return { throughSeq: -1, more, ...(taken === undefined ? {} : { taken }) };
    }
    // `rev` stays (inv 3: the drop is seen by what goes up again, which takes a new one).
    await ctx.db.patch('archiveMarks', mark._id, { throughSeq: through, holes: holesThrough(mark.holes, through), ...(high >= 0 ? { high } : {}), ...(keep ? {} : { movedTo: undefined, movedAt: undefined, movedRev: undefined, movedSeq: undefined }), updatedAt: Date.now() });
    return { throughSeq: through, more, ...(taken === undefined ? {} : { taken }), ...(await markOut(ctx, await ctx.db.get('archiveMarks', mark._id), runnerId)) };
  },
});

// Whether a thread's text is this runner's to add to or take out: its key may
// touch it (ownThread), and it's on this runner now. The owner key is several
// computers' at once, so one a thread has moved off must be told by the row,
// or what it sent late would pass for the new one's (24 Dec 2026).
async function hasThread(ctx: QueryCtx | MutationCtx, caller: Caller, runnerId: string, row: Doc<'threads'> | null, threadId: string): Promise<boolean> {
  return (!row || row.runnerId === runnerId) && (await ownThread(ctx, caller, threadId)) === 'yes';
}

// Whether files past the thread's mark are still stored (no mark: any): a
// drop not finished, as nothing else leaves any there. So the mark is all a
// drop half way needs to say, and one an older runner starts says it too.
async function textPastMark(ctx: QueryCtx | MutationCtx, threadId: string, mark: Doc<'archiveMarks'> | null): Promise<boolean> {
  const last = await newestText(ctx, threadId);
  return last !== null && last.toSeq > (mark?.throughSeq ?? -1);
}

/**
 * Has the rest of a drop go on by `due` at the latest, one run at a time:
 * none is added when one is due as soon. One long past due (its run
 * failed) is taken as never to come.
 */
export async function finishFrom(ctx: MutationCtx, threadId: string, mark: Pick<Doc<'archiveMarks'>, '_id' | 'finishAt'> | null, due: number): Promise<void> {
  const now = Date.now();
  if (mark?.finishAt !== undefined && mark.finishAt <= due && mark.finishAt > now - FINISH_DROP_MS) return;
  if (mark) await ctx.db.patch('archiveMarks', mark._id, { finishAt: due });
  await ctx.scheduler.runAfter(due - now, internal.archive.finishDrop, { threadId, ...(mark ? { due } : {}) });
}

/**
 * The rest of a drop, whoever started it: every file past the thread's
 * mark, a page a run. A minute after a drop's first call if it left any (by
 * then the runner has usually done it, and this finds nothing), at once from
 * addText and from a move into a private folder (moves.ts). It goes by the
 * mark alone, so text sent again since is never past it. `due`: the time it
 * was asked for (finishFrom); not the mark's now, another run has the rest.
 */
export const finishDrop = internalMutation({
  args: { threadId: v.string(), due: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { threadId, due }) => {
    const mark = await ctx.db.query('archiveMarks').withIndex('by_threadId', (q) => q.eq('threadId', threadId)).first();
    if (mark && due !== undefined && mark.finishAt !== due) return null;
    const { low, top, more } = await dropPage(ctx, threadId, (mark?.throughSeq ?? -1) + 1, mark?.runnerId);
    const next = more ? Date.now() : undefined;
    if (more) await ctx.scheduler.runAfter(0, internal.archive.finishDrop, { threadId, ...(mark ? { due: next } : {}) });
    if (!mark) return null;
    const through = Math.min(mark.throughSeq, low - 1);
    // One with a `high` is kept for it, as a drop that sends its text again
    // needs it. A drop without `keep` writes one too with its first page, so
    // a private thread's drop finished here leaves its mark at -1, showing
    // nothing, until the runner's next drop of it deletes that.
    const high = mark.high !== undefined || through >= 0 ? Math.max(mark.high ?? -1, top) : -1;
    if (!more && through < 0 && high < 0) {
      await ctx.db.delete('archiveMarks', mark._id);
      await markGone(ctx, mark.runnerId);
    } else if (low !== Infinity) await ctx.db.patch('archiveMarks', mark._id, { throughSeq: through, holes: holesThrough(mark.holes, through), ...(high >= 0 ? { high } : {}), finishAt: next, updatedAt: Date.now() });
    else if (mark.finishAt !== undefined) await ctx.db.patch('archiveMarks', mark._id, { finishAt: undefined });
    return null;
  },
});

/**
 * Whether the runner may upload this thread's text, and its mark if it has
 * one (-1 for none): asked before anything of a thread with no mark goes,
 * so nothing is uploaded for one it won't take. `refused`: not the
 * runner's thread (or no such thread); `closed`: a closed id.
 */
export const textThread = query({
  args: { key: v.string(), runnerId: v.string(), threadId: v.string() },
  returns: v.union(v.object({ throughSeq: v.number(), rules: v.optional(v.number()), ...markExtra }), v.object({ refused: v.string() }), v.object({ closed: v.literal(true) })),
  handler: async (ctx, { key, runnerId, threadId }) => {
    const caller = await runnerAuth(ctx, key, 'textThread');
    await actAs(ctx, caller, runnerId);
    if (!isThreadId(threadId)) return { refused: 'not a thread id' };
    // Its own thread first: whether another's is closed is never told.
    const row = await ctx.db.query('threads').withIndex('by_threadId', (q) => q.eq('threadId', threadId)).unique();
    if (!row || !(await hasThread(ctx, caller, runnerId, row, threadId))) return { refused: "not this runner's thread" };
    if (await closedId(ctx, threadId)) return { closed: true as const };
    const mark = await ctx.db.query('archiveMarks').withIndex('by_threadId', (q) => q.eq('threadId', threadId)).first();
    return { throughSeq: mark?.throughSeq ?? -1, ...(mark?.rules !== undefined ? { rules: mark.rules } : {}), ...(await markOut(ctx, mark, runnerId)) };
  },
});

/**
 * Uploads of the runner's own that no stretch names, deleted now and given
 * back (a stretch whose other files didn't all go up), rather than in a
 * day. One a stretch names, or another runner's, is left as it is.
 */
export const discardText = mutation({
  args: { key: v.string(), runnerId: v.string(), storageIds: v.array(v.id('_storage')) },
  returns: v.null(),
  handler: async (ctx, { key, runnerId, storageIds }) => {
    const caller = await runnerAuth(ctx, key, 'discardText');
    await actAs(ctx, caller, runnerId);
    if (storageIds.length > 4 * MAX_PARTS) throw new ConvexError({ kind: 'badArgs', message: 'too many files' });
    for (const storageId of storageIds) {
      const u = await ctx.db.query('archiveUploads').withIndex('by_storageId', (q) => q.eq('storageId', storageId)).first();
      if (u && u.runnerId === runnerId) await discardTextUpload(ctx, u);
    }
    return null;
  },
});

/**
 * This runner's marks, a page at a time, and its archive usage. `taken`
 * (178): its last taking out (archiveFiles.ts noteTaken) as this page has it.
 * With `since` (192), only the marks changed from then on: one deleted, or
 * now another runner's, isn't said, so the runner still reads all of them
 * once a day, after a taking out it hadn't heard of and when `gone`
 * (archiveFiles.ts markGone) has moved. `at`: Convex's time.
 */
export const textMarks = query({
  args: { key: v.string(), runnerId: v.string(), cursor: v.optional(v.string()), since: v.optional(v.number()) },
  returns: v.object({ at: v.number(), gone: v.number(), marks: v.array(v.object({ threadId: v.string(), throughSeq: v.number(), rules: v.optional(v.number()), ...markExtra })), next: v.optional(v.string()), usage: usageOut, taken: v.number() }),
  handler: async (ctx, { key, runnerId, cursor, since }) => {
    const caller = await runnerAuth(ctx, key, 'textMarks');
    await actAs(ctx, caller, runnerId);
    const at = Date.now();
    const marks = ctx.db.query('archiveMarks');
    const page = await (since === undefined
      ? marks.withIndex('by_runner_thread', (q) => q.eq('runnerId', runnerId))
      : marks.withIndex('by_runner_updated', (q) => q.eq('runnerId', runnerId).gte('updatedAt', since))
    ).paginate({ numItems: MARKS_PAGE, cursor: cursor ?? null });
    const row = await archiveUsageRow(ctx, runnerId);
    return {
      at,
      marks: await Promise.all(page.page.map(async (m) => ({ threadId: m.threadId, throughSeq: m.throughSeq, ...(m.rules !== undefined ? { rules: m.rules } : {}), ...(await markOut(ctx, m, runnerId)) }))),
      ...(page.isDone ? {} : { next: page.continueCursor }),
      taken: row?.taken ?? 0,
      gone: row?.gone ?? 0,
      usage: await usageOf(ctx, runnerId, await chargedFor(ctx, caller, runnerId)),
    };
  },
});

// Thread ids a nums call may ask about.
const MAX_NUMS = 200;

/**
 * The numbers of the runner's threads (stage 3; the index names threads by
 * them): each given once, here or by addText, and never again. Only for a
 * thread with a mark of this runner's and not being cleared (a clear
 * deletes its number with its rows); others are left out, unanswered.
 */
export const nums = mutation({
  args: { key: v.string(), runnerId: v.string(), threadIds: v.array(v.string()) },
  returns: v.array(v.object({ threadId: v.string(), num: v.number() })),
  handler: async (ctx, { key, runnerId, threadIds }) => {
    const caller = await runnerAuth(ctx, key, 'nums');
    await actAs(ctx, caller, runnerId);
    if (threadIds.length > MAX_NUMS) throw new ConvexError({ kind: 'badArgs', message: `at most ${MAX_NUMS} thread ids` });
    const out: { threadId: string; num: number }[] = [];
    for (const threadId of new Set(threadIds)) {
      if (!isThreadId(threadId)) continue;
      const mark = await ctx.db.query('archiveMarks').withIndex('by_threadId', (q) => q.eq('threadId', threadId)).first();
      if (!mark || mark.runnerId !== runnerId || (await closedId(ctx, threadId))) continue;
      // The marks say it too, so one given now is a change to its mark (textMarks' `since`).
      if ((await numOf(ctx, threadId)) === undefined) await ctx.db.patch('archiveMarks', mark._id, { updatedAt: Date.now() });
      out.push({ threadId, num: await numFor(ctx, threadId) });
    }
    return out;
  },
});

/**
 * Threads that came to this runner in a move, and when (178): for those whose
 * mark doesn't say (`moved` in textMarks), from a move before 178 or one that
 * brought no text. What they had before it can't be found for long
 * (archiveSearch.ts), and a search says so.
 */
export const movedIn = mutation({
  args: { key: v.string(), runnerId: v.string(), threads: v.array(v.object({ threadId: v.string(), at: v.number() })) },
  returns: v.null(),
  handler: async (ctx, { key, runnerId, threads }) => {
    const caller = await runnerAuth(ctx, key, 'movedIn');
    await actAs(ctx, caller, runnerId);
    if (threads.length > MAX_NUMS || !threads.every((t) => Number.isFinite(t.at))) throw new ConvexError({ kind: 'badArgs', message: `at most ${MAX_NUMS} threads, each with a time` });
    for (const { threadId, at } of threads) {
      if (!isThreadId(threadId) || (await ownThread(ctx, caller, threadId)) !== 'yes') continue;
      const mark = await ctx.db.query('archiveMarks').withIndex('by_threadId', (q) => q.eq('threadId', threadId)).first();
      if (mark?.runnerId === runnerId && mark.movedTo !== runnerId) await ctx.db.patch('archiveMarks', mark._id, { movedTo: runnerId, movedAt: Math.min(Math.max(0, at), Date.now()), movedRev: undefined, movedSeq: undefined, updatedAt: Date.now() });
    }
    return null;
  },
});

/** This runner's archive usage alone (152): what the runner reads while it waits on the limit, not every mark. */
export const textUsage = query({
  args: { key: v.string(), runnerId: v.string() },
  returns: usageOut,
  handler: async (ctx, { key, runnerId }) => {
    const caller = await runnerAuth(ctx, key, 'textUsage');
    await actAs(ctx, caller, runnerId);
    const usage = await usageOf(ctx, runnerId, await chargedFor(ctx, caller, runnerId));
    if (usage.total === undefined) return usage;
    const staged = (await stagingOf(ctx, runnerId))?.parts ?? [];
    return { ...usage, leaving: (await leavingBytes(ctx)) + staged.reduce((n, p) => n + p.bytes, 0) };
  },
});

/** The owner lets a runner on a key of its own upload archive text (up to RUNNER_ARCHIVE_BYTES), or stops it. */
export const allowTextUploads = mutation({
  args: { key: v.string(), runnerId: v.string(), allowed: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { key, runnerId, allowed }) => {
    await runnerAuth(ctx, key, 'allowTextUploads');
    checkRunnerId(runnerId);
    const row = await archiveUsageRow(ctx, runnerId);
    if (row) await ctx.db.patch('archiveUsage', row._id, { allowed });
    else await ctx.db.insert('archiveUsage', { runnerId, bytes: 0, files: 0, allowed });
    if (!allowed) await forgetReport(ctx, runnerId);
    return null;
  },
});

/**
 * The owner lets another runner's agents search and read what every other
 * computer shares (API 182), or stops them, whether it shares its own or not.
 * Its key's: gone once that's replaced or revoked (clearArchiveAllowed).
 */
export const allowSearch = mutation({
  args: { key: v.string(), runnerId: v.string(), allowed: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { key, runnerId, allowed }) => {
    await runnerAuth(ctx, key, 'allowSearch');
    checkRunnerId(runnerId);
    const state = await sharesByLeave(ctx, runnerId);
    if (!state) throw new ConvexError({ kind: 'badArgs', message: `Runner ${runnerId} isn't another runner with a key of its own (tb runner list shows them), so it has no such switch.` });
    // Never left waiting there for a later key.
    if (allowed && state !== 'live') throw new ConvexError({ kind: 'badArgs', message: `Runner ${runnerId}'s key is revoked: give it a new one first.` });
    const row = await archiveUsageRow(ctx, runnerId);
    if (row) await ctx.db.patch('archiveUsage', row._id, { searches: allowed });
    else if (allowed) await ctx.db.insert('archiveUsage', { runnerId, bytes: 0, files: 0, searches: true });
    return null;
  },
});

const archiveSaid = v.object({ at: v.number(), says: v.union(v.literal('off'), v.literal('reading'), v.literal('unsure'), v.literal('all'), v.literal('some')), threads: v.number(), gaps: v.number(), more: v.optional(v.literal(true)) });

// What a runner last said of its part of the index, in a word and counts: never a thread's id or name.
function saidOf(r: Doc<'archiveReports'> | null): Infer<typeof archiveSaid> | null {
  if (!r) return null;
  if (r.off || r.cant) return { at: r.at, says: r.off ? 'off' : r.cant!, threads: 0, gaps: 0 };
  const threads = (r.threads ?? []).reduce((n, t) => n + t.n, 0) + (r.again?.threads.length ?? 0);
  const gaps = (r.gaps?.length ?? 0) + (r.again?.spans.length ?? 0);
  // Something it lacks that isn't in the counts.
  const more = r.lost || r.again?.many ? { more: true as const } : {};
  return { at: r.at, says: threads || gaps || more.more ? 'some' : 'all', threads, gaps, ...more };
}

// The runners the owner's switch is for: on a key of their own, or on one
// once and still holding something. Not the main Mac's own, nor a box.
async function sharesByLeave(ctx: QueryCtx | MutationCtx, runnerId: string): Promise<'live' | 'revoked' | null> {
  if (await ctx.db.query('ownerRunnerIds').withIndex('by_runnerId', (q) => q.eq('runnerId', runnerId)).first()) return null;
  if ((await ctx.db.query('runners').withIndex('by_runnerId', (q) => q.eq('runnerId', runnerId)).unique())?.box) return null;
  if (await hasLiveKey(ctx, runnerId)) return 'live';
  return (await ctx.db.query('runnerKeys').withIndex('by_runnerId', (q) => q.eq('runnerId', runnerId)).first()) ? 'revoked' : null;
}

/**
 * Each other runner's switch to share its archive (allowTextUploads), what
 * it holds here of its allowance, what it last said of it, and how many
 * threads came to it in a move (`movedIn`, up to 21), as what those had before
 * may not be found (API 180): of those Convex has a mark of, so not one it has
 * sent nothing of since. `searches`: whether its agents may search the
 * others (allowSearch, API 182); `used`: what its key has searched and read
 * today. One whose key is revoked is listed while it
 * still holds something, to be cleared.
 */
export const listRunnerArchives = query({
  args: { key: v.string() },
  returns: v.array(v.object({ runnerId: v.string(), name: v.string(), live: v.boolean(), shares: v.boolean(), searches: v.boolean(), used: usedToday, textBytes: v.number(), indexBytes: v.number(), files: v.number(), allowance: v.number(), movedIn: v.number(), said: v.union(v.null(), archiveSaid), there: v.optional(v.union(v.literal('off'), v.literal('here'), v.literal('shared'))) })),
  handler: async (ctx, { key }) => {
    await runnerAuth(ctx, key, 'listRunnerArchives');
    const names = new Map<string, string>();
    const keyOf = new Map<string, string>();
    for await (const k of ctx.db.query('runnerKeys')) {
      names.set(k.runnerId, k.name);
      if (!k.revokedAt) keyOf.set(k.runnerId, k._id);
    }
    const out = [];
    for (const [runnerId, given] of names) {
      const state = await sharesByLeave(ctx, runnerId);
      if (!state) continue;
      const usage = await archiveUsageRow(ctx, runnerId);
      const held = { textBytes: usage?.bytes ?? 0, indexBytes: usage?.indexBytes ?? 0, files: (usage?.files ?? 0) + (usage?.indexFiles ?? 0) };
      if (state === 'revoked' && !held.files) continue;
      const row = await ctx.db.query('runners').withIndex('by_runnerId', (q) => q.eq('runnerId', runnerId)).unique();
      const movedIn = (await ctx.db.query('archiveMarks').withIndex('by_moved', (q) => q.eq('movedTo', runnerId)).take(21)).length;
      out.push({ runnerId, name: row?.name ?? given, live: state === 'live', shares: state === 'live' && usage?.allowed === true, searches: state === 'live' && usage?.searches === true, used: await usedBy(ctx, keyOf.get(runnerId) ?? '', Date.now()), ...held, allowance: RUNNER_ARCHIVE_BYTES, movedIn, said: saidOf(await archiveReport(ctx, runnerId)), ...(row?.threadSearch ? { there: row.threadSearch } : {}) });
    }
    return out;
  },
});

/**
 * Takes out one runner's archive and nothing else (API 180): its text, index,
 * marks, upload tickets and report. Its threads, messages, schedules and key
 * stay. A batch a call, till `done`; each switches its sharing off first, so
 * nothing of it is shown or added meanwhile, however long until the next.
 * Text of threads that are another runner's by now stays, that runner's.
 * Shared again, its runner sends its threads from the start, but for what one
 * moved to it had before: that's never its to send (archiveFiles.ts rehomeText).
 */
export const clearRunnerArchive = mutation({
  args: { key: v.string(), runnerId: v.string() },
  returns: v.object({ done: v.boolean() }),
  handler: async (ctx, { key, runnerId }) => {
    await runnerAuth(ctx, key, 'clearRunnerArchive');
    checkRunnerId(runnerId);
    if (!(await sharesByLeave(ctx, runnerId))) throw new ConvexError({ kind: 'badArgs', message: `Runner ${runnerId} isn't another runner with a key of its own (tb runner list shows them), so its archive isn't cleared on its own.` });
    const was = await archiveUsageRow(ctx, runnerId);
    // Each call takes something its runner may think is here still: said each
    // time (`taken`), so one cut off half way and shared again is asked about
    // before anything goes, and a report made on what it knew before says so
    // and names no thread made private (`all`), without this keeping any
    // thread's id.
    if (was) {
      const taken = (was.taken ?? 0) + 1;
      await ctx.db.patch('archiveUsage', was._id, { allowed: false, taken, unnamed: { ids: [], all: taken } });
    }
    await forgetReport(ctx, runnerId);
    if (!(await endArchive(ctx, runnerId, Date.now(), PURGE_BATCH, true))) return { done: false };
    if (!(await clearArchive(ctx, runnerId, await purgeBudget(ctx)))) return { done: false };
    // Its row stays, with nothing counted.
    const usage = await archiveUsageRow(ctx, runnerId);
    if (usage) await ctx.db.patch('archiveUsage', usage._id, { bytes: 0, files: 0, indexBytes: undefined, indexFiles: undefined });
    return { done: true };
  },
});

const limitsOut = v.object({ text: v.number(), isDefault: v.boolean(), textTotal: v.number(), indexTotal: v.optional(v.number()), min: v.number(), max: v.number() });

async function limitsOf(ctx: QueryCtx | MutationCtx) {
  const row = await ctx.db.query('archiveSettings').first();
  const t = await archiveTotal(ctx);
  return { text: row?.textLimit ?? DEFAULT_TEXT_LIMIT, isDefault: !row, textTotal: t.textBytes, indexTotal: t.bytes - t.textBytes, min: MIN_TEXT_LIMIT, max: MAX_TEXT_LIMIT };
}

/** The archive's limits (API 152), and how much text and index it holds: the owner's to see (`tb archive limits`). */
export const textLimits = query({
  args: { key: v.string() },
  returns: limitsOut,
  handler: async (ctx, { key }) => {
    await runnerAuth(ctx, key, 'textLimits');
    return limitsOf(ctx);
  },
});

/**
 * The owner sets the limit `L` on the archive's text, in bytes (API 152;
 * `tb archive limits 10G`), or with null puts back the default. Within
 * MIN_TEXT_LIMIT..MAX_TEXT_LIMIT. Lowering it under what's stored deletes
 * nothing and holds back no drop: new text waits until there's room.
 */
export const setLimits = mutation({
  args: { key: v.string(), text: v.union(v.number(), v.null()) },
  returns: limitsOut,
  handler: async (ctx, { key, text }) => {
    await runnerAuth(ctx, key, 'setLimits');
    const row = await ctx.db.query('archiveSettings').first();
    if (text === null) {
      if (row) await ctx.db.delete('archiveSettings', row._id);
      return limitsOf(ctx);
    }
    if (!Number.isSafeInteger(text) || text < MIN_TEXT_LIMIT || text > MAX_TEXT_LIMIT) throw new ConvexError({ kind: 'badArgs', message: `the archive's text limit is a whole number of bytes from ${MIN_TEXT_LIMIT} to ${MAX_TEXT_LIMIT}` });
    if (row) await ctx.db.patch('archiveSettings', row._id, { textLimit: text, updatedAt: Date.now() });
    else await ctx.db.insert('archiveSettings', { textLimit: text, updatedAt: Date.now() });
    return limitsOf(ctx);
  },
});
