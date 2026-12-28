// Whose Threadbear this is: the name and picture the phones show at the top of
// the Inbox (API 193). A backend is one person's, so it's one row, and a
// picture set on one device shows on the rest.
//
// The apps have no sign-in to take a picture from, so the main Mac's runner
// looks once for one (runner/src/profile-find.ts) and a phone can choose one.
// `picture` says which it is, and these are its only moves:
//
//   none ──found──▶ found ──choose──▶ chosen
//     └────────────choose────────────▶ chosen
//   found, chosen ──remove──▶ removed ──choose──▶ chosen
//
// `removed` isn't `none`: the runner fills only `none`, or a picture taken away
// would be back the next time the Mac restarts.
import { ConvexError, v } from 'convex/values';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx, QueryCtx } from './_generated/server';

export type ProfilePicture = Doc<'profile'>['picture'];

// What a phone gets: the picture as an address, never which file it is.
export const phoneProfile = v.object({ name: v.optional(v.string()), picture: v.optional(v.string()) });

const MAX_NAME = 80;

/** A name fit to show on one line, or nothing. */
function cleanName(raw: string | undefined): string | undefined {
  const name = [...(raw ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim()].slice(0, MAX_NAME).join('').trim();
  return name || undefined;
}

export const fileOf = (picture: ProfilePicture | undefined): Id<'_storage'> | undefined =>
  picture?.state === 'found' || picture?.state === 'chosen' ? picture.storageId : undefined;

export async function readProfile(ctx: QueryCtx | MutationCtx): Promise<Doc<'profile'> | null> {
  return ctx.db.query('profile').first();
}

export async function readPhoneProfile(ctx: QueryCtx | MutationCtx): Promise<{ name?: string; picture?: string }> {
  const row = await readProfile(ctx);
  const file = fileOf(row?.picture);
  const url = file && (await ctx.storage.getUrl(file));
  return { ...(row?.name ? { name: row.name } : {}), ...(url ? { picture: url } : {}) };
}

/** Whether anything is still for the main Mac to look for. */
export async function readMissing(ctx: QueryCtx): Promise<{ name: boolean; picture: boolean }> {
  const row = await readProfile(ctx);
  return { name: !row?.name, picture: (row?.picture ?? { state: 'none' }).state === 'none' };
}

/**
 * What the main Mac found, into whatever is still empty. True when its picture
 * was kept: otherwise the file is the caller's to delete.
 */
export async function fillProfile(ctx: MutationCtx, found: { name?: string; storageId?: Id<'_storage'> }): Promise<boolean> {
  const row = await readProfile(ctx);
  const name = row?.name ?? cleanName(found.name);
  const keep = found.storageId !== undefined && (row?.picture.state ?? 'none') === 'none';
  const picture: ProfilePicture = keep ? { state: 'found', storageId: found.storageId! } : (row?.picture ?? { state: 'none' });
  if (row) await ctx.db.patch('profile', row._id, { ...(name ? { name } : {}), picture });
  else if (name || keep) await ctx.db.insert('profile', { ...(name ? { name } : {}), picture });
  return keep;
}

/**
 * The picture chosen on a phone, or none to take it away. Answers the file
 * it replaced, the caller's to delete.
 */
export async function setPicture(ctx: MutationCtx, storageId: Id<'_storage'> | null): Promise<Id<'_storage'> | undefined> {
  if (storageId) {
    const file = await ctx.db.system.get('_storage', storageId);
    if (!file) throw new ConvexError({ kind: 'notFound', message: 'that photo has gone' });
    if (!file.contentType?.startsWith('image/')) throw new ConvexError({ kind: 'invalid', message: "that isn't a picture" });
  }
  const row = await readProfile(ctx);
  const old = fileOf(row?.picture);
  const picture: ProfilePicture = storageId ? { state: 'chosen', storageId } : { state: 'removed' };
  if (row) await ctx.db.patch('profile', row._id, { picture });
  else await ctx.db.insert('profile', { picture });
  return old === storageId ? undefined : old;
}
