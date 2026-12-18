// The archive's text (API 151; docs/archive-search-plan.md stage 2, and
// docs/protocol/archive.md): each runner uploads its threads' scrubbed
// events as files (runner/src/archive-format.ts), with a row a file here and
// a mark of how far each thread is uploaded. Only runners with the
// archiveSearch experiment on call any of it; with none, its tables stay
// empty and the reads other paths make of them (a thread cleared or moved,
// a file's check) find nothing.
//
// Uploads go through their own route (convex/http.ts /archive/upload) for
// every key, the owner's too, so each is recorded (archiveUploads), counted
// at its real size against the archive's own allowance and the deployment's
// cap (archiveFiles.ts), and deleted if nothing names it within a day. A
// box key calls none of it (runnerAccess.ts BOX_CALLS), and a runner key
// uploads only once the owner allows it (allowTextUploads).
//
// The files are never handed out by link: nothing here returns one.
import { ConvexError, v } from 'convex/values';
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from './_generated/server';
import type { Doc } from './_generated/dataModel';
import { actAs, checkRunnerId, forbidden, hasAllowance, isSeq, runnerAuth, sha256 } from './lib';
import { closedId, MAX_RUNNER_UPLOAD_BYTES, ownThread } from './sync';
import { newClaim, UPLOAD_CLAIM_MS } from './uploads';
import { ARCHIVE_CAP_BYTES, archiveRoom, archiveTotal, archiveUsageRow, countArchive, discardTextUpload, dropTextFile, RUNNER_ARCHIVE_BYTES, TEXT_TICKET_MS } from './archiveFiles';
import { ARCHIVE_FORMAT } from '../runner/src/archive-format';

// A runner's upload URLs an hour (a file is about a megabyte of text, so
// this is far past a busy hour, and a backfill's pace).
const TEXT_UPLOADS_PER_HOUR = 600;
// Files in one stretch (one event's text can be bigger than one file), and events.
const MAX_PARTS = 16;
const MAX_EVENTS = 100_000;
const MARKS_PAGE = 500;
const DROP_ROWS = 200;

const later = (message: string) => new ConvexError({ kind: 'retryLater', message });

const usageOut = v.object({ bytes: v.number(), files: v.number(), total: v.number(), cap: v.number(), allowance: v.number() });

async function usageOf(ctx: QueryCtx | MutationCtx, runnerId: string) {
  const row = await archiveUsageRow(ctx, runnerId);
  const charged = await hasAllowance(ctx, runnerId);
  return { bytes: row?.bytes ?? 0, files: row?.files ?? 0, total: await archiveTotal(ctx), cap: ARCHIVE_CAP_BYTES, allowance: !charged ? ARCHIVE_CAP_BYTES : row?.allowed ? RUNNER_ARCHIVE_BYTES : 0 };
}

// A one-use URL on the archive's own route for one file.
export const textUploadUrl = mutation({
  args: { key: v.string(), runnerId: v.string() },
  returns: v.string(),
  handler: async (ctx, { key, runnerId }) => {
    const caller = await runnerAuth(ctx, key, 'textUploadUrl');
    await actAs(ctx, caller, runnerId);
    const charged = !caller.owner || (await hasAllowance(ctx, runnerId));
    if (charged && (await archiveUsageRow(ctx, runnerId))?.allowed !== true) throw forbidden('upload archive text until the main Mac allows it for this runner');
    if (!(await archiveRoom(ctx, runnerId, 0, charged))) throw later("The archive is at its cap (or this runner's allowance); nothing more uploads for now.");
    const now = Date.now();
    const recent = await ctx.db.query('archiveUploads').withIndex('by_runner_issued', (q) => q.eq('runnerId', runnerId).gte('issuedAt', now - TEXT_TICKET_MS)).take(TEXT_UPLOADS_PER_HOUR);
    if (recent.length >= TEXT_UPLOADS_PER_HOUR) throw new ConvexError({ kind: 'rateLimited', message: `This runner has had ${TEXT_UPLOADS_PER_HOUR} archive upload URLs in the last hour; try again later.` });
    const site = process.env.CONVEX_SITE_URL;
    if (!site) throw new ConvexError({ kind: 'config', message: 'CONVEX_SITE_URL is not set' });
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    const ticket = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    await ctx.db.insert('archiveUploads', { ticketHash: await sha256(ticket), runnerId, ...(!caller.owner && caller.keyId ? { keyId: caller.keyId as Doc<'archiveUploads'>['keyId'] } : {}), issuedAt: now });
    return `${site.replace(/\/+$/, '')}/archive/upload?ticket=${ticket}`;
  },
});

// The ticket's row while it may still be used: its key not revoked since.
async function ticketRow(ctx: MutationCtx, ticket: string) {
  if (!/^[0-9a-f]{48}$/.test(ticket)) return null;
  const hash = await sha256(ticket);
  const row = await ctx.db.query('archiveUploads').withIndex('by_hash', (q) => q.eq('ticketHash', hash)).first();
  if (!row) return null;
  if (row.keyId) {
    const k = await ctx.db.get('runnerKeys', row.keyId);
    if (!k || k.revokedAt) return null;
  }
  return row;
}

// Whether the ticket's runner pays from an allowance of its own (a runner key's).
async function chargedFor(ctx: MutationCtx, row: Doc<'archiveUploads'>): Promise<boolean> {
  return Boolean(row.keyId) || (await hasAllowance(ctx, row.runnerId));
}

// /archive/upload's first step (uploads.ts takeUpload): the ticket spent
// before a byte is read. "later": already at the cap or the allowance.
export const claimTextUpload = internalMutation({
  args: { ticket: v.string() },
  returns: v.union(v.object({ claim: v.string() }), v.literal(false), v.literal('later')),
  handler: async (ctx, { ticket }) => {
    const row = await ticketRow(ctx, ticket);
    const now = Date.now();
    if (!row || row.usedAt || row.issuedAt <= now - TEXT_TICKET_MS) return false;
    const claim = newClaim();
    await ctx.db.patch('archiveUploads', row._id, { usedAt: now, claim });
    if (!(await archiveRoom(ctx, row.runnerId, 0, await chargedFor(ctx, row)))) {
      await ctx.db.patch('archiveUploads', row._id, { claim: undefined });
      return 'later';
    }
    return { claim };
  },
});

// /archive/upload's last step: the file is the ticket's runner's, counted
// at the size that arrived. False (the route deletes it): not this
// request's claim, the key revoked meanwhile, too big or no file. "later":
// it would pass the cap or the allowance (429), and the runner tries again.
export const finishTextUpload = internalMutation({
  args: { ticket: v.string(), claim: v.string(), storageId: v.optional(v.id('_storage')), bytes: v.number() },
  returns: v.union(v.boolean(), v.literal('later')),
  handler: async (ctx, { ticket, claim, storageId, bytes }) => {
    const row = await ticketRow(ctx, ticket);
    if (!row || !claim || row.claim !== claim || !row.usedAt || row.usedAt <= Date.now() - UPLOAD_CLAIM_MS) return false;
    await ctx.db.patch('archiveUploads', row._id, { claim: undefined });
    if (!storageId || !(bytes >= 0) || bytes > MAX_RUNNER_UPLOAD_BYTES) return false;
    if (!(await archiveRoom(ctx, row.runnerId, bytes, await chargedFor(ctx, row)))) return 'later';
    await ctx.db.patch('archiveUploads', row._id, { storageId, bytes });
    await countArchive(ctx, row.runnerId, bytes, 1);
    return true;
  },
});

const fileArg = v.object({ storageId: v.id('_storage'), sha256: v.string() });
const addAnswer = v.union(
  v.object({ ok: v.literal(true), throughSeq: v.number(), usage: usageOut }),
  v.object({ closed: v.literal(true) }),
  v.object({ stale: v.literal(true), throughSeq: v.number() }),
  v.object({ refused: v.string() }),
);

/**
 * One stretch of a thread, fromSeq..toSeq, in `files` (in order; none when
 * nothing in it is kept): each must be an upload of this runner's through
 * /archive/upload not yet named. The thread must be the runner's, and the
 * stretch must start past its mark (a gap is a stretch another runner had,
 * before a move). The same stretch again (an answer lost) is answered ok
 * and its new files deleted. Whatever isn't kept is deleted.
 */
export const addText = mutation({
  args: { key: v.string(), runnerId: v.string(), threadId: v.string(), fromSeq: v.number(), toSeq: v.number(), rules: v.number(), format: v.number(), events: v.number(), files: v.array(fileArg) },
  returns: addAnswer,
  handler: async (ctx, { key, ...a }) => {
    const caller = await runnerAuth(ctx, key, 'addText');
    await actAs(ctx, caller, a.runnerId);
    if (!isSeq(a.fromSeq) || !isSeq(a.toSeq) || a.fromSeq > a.toSeq || !isSeq(a.rules) || !isSeq(a.events) || a.events > MAX_EVENTS || a.files.length > MAX_PARTS || a.files.some((f) => !/^[0-9a-f]{64}$/.test(f.sha256))) {
      throw new ConvexError({ kind: 'badArgs', message: 'a stretch of archive text out of bounds' });
    }
    if (a.format !== ARCHIVE_FORMAT) throw new ConvexError({ kind: 'badArgs', message: `archive text format ${a.format} isn't known to this backend` });
    // Only this runner's own unnamed uploads are its to name, or to delete.
    const uploads: Doc<'archiveUploads'>[] = [];
    for (const f of a.files) {
      const u = await ctx.db.query('archiveUploads').withIndex('by_storageId', (q) => q.eq('storageId', f.storageId)).first();
      if (!u || u.runnerId !== a.runnerId || u.attachedAt || uploads.some((x) => x._id === u._id)) throw forbidden('name a file it didn\'t upload to the archive');
      uploads.push(u);
    }
    const discard = async () => {
      for (const u of uploads) await discardTextUpload(ctx, u);
    };
    if (await closedId(ctx, a.threadId)) {
      await discard();
      return { closed: true as const };
    }
    if ((await ownThread(ctx, caller, a.threadId)) !== 'yes') {
      await discard();
      return { refused: "not this runner's thread" };
    }
    const mark = await ctx.db.query('archiveMarks').withIndex('by_threadId', (q) => q.eq('threadId', a.threadId)).first();
    if (mark && a.fromSeq <= mark.throughSeq) {
      const had = await ctx.db.query('archiveText').withIndex('by_thread_seq', (q) => q.eq('threadId', a.threadId).eq('fromSeq', a.fromSeq)).take(MAX_PARTS + 1);
      const same = had.length === a.files.length && had.every((r, i) => r.toSeq === a.toSeq && r.sha256 === a.files[i]!.sha256);
      await discard();
      if (same || (!had.length && !a.files.length && mark.throughSeq >= a.toSeq)) return { ok: true as const, throughSeq: mark.throughSeq, usage: await usageOf(ctx, a.runnerId) };
      return { stale: true as const, throughSeq: mark.throughSeq };
    }
    const now = Date.now();
    for (const [part, u] of uploads.entries()) {
      // Its size as stored, never the runner's word.
      const size = (await ctx.db.system.get('_storage', u.storageId!))?.size ?? u.bytes ?? 0;
      if (size !== (u.bytes ?? 0)) await countArchive(ctx, a.runnerId, size - (u.bytes ?? 0), 0);
      await ctx.db.insert('archiveText', { threadId: a.threadId, runnerId: a.runnerId, fromSeq: a.fromSeq, toSeq: a.toSeq, part, parts: uploads.length, storageId: u.storageId!, bytes: size, events: a.events, sha256: a.files[part]!.sha256, rules: a.rules, format: a.format, at: now });
      await ctx.db.patch('archiveUploads', u._id, { attachedAt: now, bytes: size });
    }
    if (mark) await ctx.db.patch('archiveMarks', mark._id, { runnerId: a.runnerId, throughSeq: a.toSeq, rules: a.rules, updatedAt: now });
    else await ctx.db.insert('archiveMarks', { threadId: a.threadId, runnerId: a.runnerId, throughSeq: a.toSeq, rules: a.rules, updatedAt: now });
    return { ok: true as const, throughSeq: a.toSeq, usage: await usageOf(ctx, a.runnerId) };
  },
});

/**
 * Takes out the thread's text from `fromSeq` on (every file that reaches
 * it), so the runner can upload it again: a rewind, a tool withheld after
 * it went up, older scrub rules, or (from 0) a thread made private. Answers
 * the mark after it; one still at fromSeq or past means there's more to take
 * out, in another call.
 */
export const dropText = mutation({
  args: { key: v.string(), runnerId: v.string(), threadId: v.string(), fromSeq: v.number() },
  returns: v.object({ throughSeq: v.number() }),
  handler: async (ctx, { key, runnerId, threadId, fromSeq }) => {
    const caller = await runnerAuth(ctx, key, 'dropText');
    await actAs(ctx, caller, runnerId);
    if (!isSeq(fromSeq)) throw new ConvexError({ kind: 'badArgs', message: 'fromSeq must be a seq' });
    const mark = await ctx.db.query('archiveMarks').withIndex('by_threadId', (q) => q.eq('threadId', threadId)).first();
    if ((await ownThread(ctx, caller, threadId)) !== 'yes' || (mark && mark.runnerId !== runnerId)) return { throughSeq: mark?.throughSeq ?? -1 };
    let low = fromSeq;
    let n = 0;
    let more = false;
    for await (const row of ctx.db.query('archiveText').withIndex('by_thread_seq', (q) => q.eq('threadId', threadId)).order('desc')) {
      if (row.toSeq < fromSeq) break;
      if (n >= DROP_ROWS) {
        more = true;
        break;
      }
      await dropTextFile(ctx, row);
      low = Math.min(low, row.fromSeq);
      n++;
    }
    if (!mark) return { throughSeq: -1 };
    // Rows past it went first: what's left before `low` stays uploaded.
    const through = more ? Math.max(fromSeq, low - 1) : Math.min(mark.throughSeq, low - 1);
    if (through < 0) await ctx.db.delete('archiveMarks', mark._id);
    else await ctx.db.patch('archiveMarks', mark._id, { throughSeq: through, updatedAt: Date.now() });
    return { throughSeq: through };
  },
});

/** This runner's marks, a page at a time, and its archive usage. */
export const textMarks = query({
  args: { key: v.string(), runnerId: v.string(), cursor: v.optional(v.string()) },
  returns: v.object({ marks: v.array(v.object({ threadId: v.string(), throughSeq: v.number(), rules: v.optional(v.number()) })), next: v.optional(v.string()), usage: usageOut }),
  handler: async (ctx, { key, runnerId, cursor }) => {
    const caller = await runnerAuth(ctx, key, 'textMarks');
    await actAs(ctx, caller, runnerId);
    const page = await ctx.db
      .query('archiveMarks')
      .withIndex('by_runner_thread', (q) => q.eq('runnerId', runnerId))
      .paginate({ numItems: MARKS_PAGE, cursor: cursor ?? null });
    return {
      marks: page.page.map((m) => ({ threadId: m.threadId, throughSeq: m.throughSeq, ...(m.rules !== undefined ? { rules: m.rules } : {}) })),
      ...(page.isDone ? {} : { next: page.continueCursor }),
      usage: await usageOf(ctx, runnerId),
    };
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
    return null;
  },
});
