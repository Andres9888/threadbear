// Before handing out or taking a pending command, check the key or token
// that queued it. Cloud wake and archive checks use the same decision.
import { listOwnerKeys, sha256 } from './lib';
import type { QueryCtx } from './_generated/server';
import type { Doc } from './_generated/dataModel';

// A command a runner or the backend queued (relay.ts queueCommand and
// boxes.ts mark theirs from: 'mac'; a box's save is the backend's own), so
// no phone or browser token stands behind it. A phone's args never carry
// `from` (phone.ts's validators), and every phone or browser command keeps
// its token (issuerTokenId): one with neither is a phone's from before that
// (7 Dec 2026), whose sender can't be checked.
export function queuedByBackend(c: { kind: string; args?: unknown }): boolean {
  return (c.args as { from?: unknown } | undefined)?.from === 'mac' || c.kind === 'save';
}

export const SENDER_GONE_NOTE = 'The phone or browser that sent it was signed out before its runner took it.';
export const SENDER_UNKNOWN_NOTE = "It was sent before Threadbear kept which phone or browser sent what, so it can't be checked: send it again.";

const OWNER_GONE_NOTE = 'The owner key that sent this command is no longer active. Send it again.';
const OWNER_UNKNOWN_NOTE = 'This command predates owner key tracking. Send it again.';

export async function isActiveOwnerHash(hash: string): Promise<boolean> {
  for (const key of listOwnerKeys()) {
    if (key && (await sha256(key)) === hash) return true;
  }
  return false;
}

// A box's own save is the only command without a sender. Never attribute
// an old row to whichever key happens to be current at upgrade time.
export async function senderGone(ctx: Pick<QueryCtx, 'db'>, c: Doc<'commands'>): Promise<string | undefined> {
  if (c.issuerTokenId === undefined) {
    if (c.kind === 'save') return undefined;
    if (!queuedByBackend(c)) return SENDER_UNKNOWN_NOTE;
    if (!c.issuerOwnerHash) return OWNER_UNKNOWN_NOTE;
    return (await isActiveOwnerHash(c.issuerOwnerHash)) ? undefined : OWNER_GONE_NOTE;
  }
  const id = ctx.db.normalizeId('tokens', c.issuerTokenId);
  const t = id ? await ctx.db.get('tokens', id) : null;
  // As lib.ts checkPhoneToken: good until the moment after it expires.
  return t && !t.revokedAt && t.expiresAt >= Date.now() ? undefined : SENDER_GONE_NOTE;
}
