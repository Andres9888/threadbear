// The archive's text files' place in the file lifecycle (archive.ts has the
// functions runners call; docs/archive-search-plan.md stage 2): what
// sync.ts (a thread cleared, pruneFiles) and moves.ts (a thread moved) do
// with them, kept here so neither imports archive.ts, which imports sync.ts.
//
// Every archive byte is counted in archiveUsage at its real size, from the
// moment it's stored until the file is deleted, for every key, the owner's
// too; never in runnerStorage, the pictures' allowance.
import type { Doc } from './_generated/dataModel';
import type { MutationCtx, QueryCtx } from './_generated/server';

// What the archive may store in the whole deployment, to start: the older
// plan's figure for Free, whose file storage is 1 GB for everything
// (docs/convex-archive-plan.md, "What happens when it's full"). Past it
// nothing more uploads until stage 6 makes room.
export const ARCHIVE_CAP_BYTES = 700 * 1024 * 1024;
// What a runner key may store, once the owner allows it at all.
export const RUNNER_ARCHIVE_BYTES = 300 * 1024 * 1024;
// A ticket's life, and an upload never attached in this long is deleted.
export const TEXT_TICKET_MS = 60 * 60_000;
export const TEXT_ORPHAN_MS = 24 * 60 * 60_000;

export async function archiveUsageRow(ctx: QueryCtx | MutationCtx, runnerId: string) {
  return ctx.db.query('archiveUsage').withIndex('by_runnerId', (q) => q.eq('runnerId', runnerId)).unique();
}

/** Adds to (or takes from) a runner's archive bytes and files. */
export async function countArchive(ctx: MutationCtx, runnerId: string, bytes: number, files: number): Promise<void> {
  const row = await archiveUsageRow(ctx, runnerId);
  if (row) await ctx.db.patch('archiveUsage', row._id, { bytes: Math.max(0, row.bytes + bytes), files: Math.max(0, row.files + files) });
  else if (bytes > 0 || files > 0) await ctx.db.insert('archiveUsage', { runnerId, bytes: Math.max(0, bytes), files: Math.max(0, files) });
}

/** The deployment's archive bytes: a row a runner, a handful. */
export async function archiveTotal(ctx: QueryCtx | MutationCtx): Promise<number> {
  let total = 0;
  for await (const row of ctx.db.query('archiveUsage')) total += row.bytes;
  return total;
}

/**
 * Whether `runnerId` may store `bytes` more: within the deployment's cap,
 * and for a runner on a key of its own (`charged`), within its allowance,
 * which is nothing until the owner allows it.
 */
export async function archiveRoom(ctx: QueryCtx | MutationCtx, runnerId: string, bytes: number, charged: boolean): Promise<boolean> {
  // At least a byte: one exactly at a limit has no room for a file.
  bytes = Math.max(1, bytes);
  if ((await archiveTotal(ctx)) + bytes > ARCHIVE_CAP_BYTES) return false;
  if (!charged) return true;
  const row = await archiveUsageRow(ctx, runnerId);
  return row?.allowed === true && row.bytes + bytes <= RUNNER_ARCHIVE_BYTES;
}

/** A text file's row gone (a thread cleared, a move with no room): its file and its bytes go too. */
export async function dropTextFile(ctx: MutationCtx, row: Doc<'archiveText'>): Promise<void> {
  await ctx.db.delete('archiveText', row._id);
  for (const u of await ctx.db.query('archiveUploads').withIndex('by_storageId', (q) => q.eq('storageId', row.storageId)).take(4)) await ctx.db.delete('archiveUploads', u._id);
  if (await ctx.db.system.get('_storage', row.storageId)) await ctx.storage.delete(row.storageId);
  await countArchive(ctx, row.runnerId, -row.bytes, -1);
}

/** An upload no row will name (refused, a repeat, or never attached): deleted and given back. */
export async function discardTextUpload(ctx: MutationCtx, u: Doc<'archiveUploads'>): Promise<void> {
  await ctx.db.delete('archiveUploads', u._id);
  if (!u.storageId || u.attachedAt) return;
  if (await ctx.db.system.get('_storage', u.storageId)) await ctx.storage.delete(u.storageId);
  await countArchive(ctx, u.runnerId, -(u.bytes ?? 0), -1);
}

/**
 * Upload tickets a day old (sync.ts pruneFiles): one whose file was never
 * attached is deleted with it, so a failed addText, a runner that slept
 * through one or a crash mid-upload leaves nothing behind, whichever key
 * uploaded it. An attached one's row only goes (its archiveText row names
 * the file). At most `max`; how many it did.
 */
export async function pruneTextUploads(ctx: MutationCtx, max: number): Promise<number> {
  const cutoff = Date.now() - TEXT_ORPHAN_MS;
  let n = 0;
  for (const u of await ctx.db.query('archiveUploads').withIndex('by_issued', (q) => q.lt('issuedAt', cutoff)).take(max)) {
    await discardTextUpload(ctx, u);
    n++;
  }
  return n;
}
