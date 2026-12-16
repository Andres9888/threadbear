// Personal Fly runner, independent of the single-thread boxes. Shared with
// the provisioning CLI. Only the deployment secret contains the grant.
import type { QueryCtx } from './_generated/server';

export type CloudTarget = { app: string; runnerId: string; url: string; machineId: string; volumeId: string; disk: string; keyId: string };
export type CloudGrant = CloudTarget & { token: string; expiresAt: number };

export function readGrant(raw = process.env.CLOUD_RUNNER_FLY, url = process.env.CONVEX_CLOUD_URL): CloudGrant | null {
  if (!raw || !url) return null;
  let g: CloudGrant;
  try {
    g = JSON.parse(raw);
  } catch {
    return null;
  }
  const name = (s: string) => typeof s === 'string' && /^[a-z][a-z0-9-]{1,61}[a-z0-9]$/.test(s);
  return g && g.url === url && name(g.app) && name(g.runnerId) && g.runnerId !== 'any'
    && typeof g.machineId === 'string' && /^[0-9a-f]{12,20}$/.test(g.machineId)
    && typeof g.volumeId === 'string' && /^vol_[a-z0-9]+$/.test(g.volumeId)
    && typeof g.disk === 'string' && /^tb_[0-9a-f]{20}$/.test(g.disk)
    && typeof g.keyId === 'string' && g.keyId.length > 0 && Number.isSafeInteger(g.expiresAt)
    && typeof g.token === 'string' && /^FlyV1 fm2_\S+$/.test(g.token) ? g : null;
}

export function requestsCompute(kind: string, args: unknown): boolean {
  return ['create', 'send', 'respond', 'press', 'respondReview'].includes(kind) && (args as { by?: unknown } | null)?.by !== 'runner';
}

export async function canWake(ctx: QueryCtx, grant: CloudGrant): Promise<boolean> {
  if (grant.expiresAt <= Date.now()) return false;
  const id = ctx.db.normalizeId('runnerKeys', grant.keyId);
  const key = id ? await ctx.db.get('runnerKeys', id) : null;
  return key?.runnerId === grant.runnerId && key.revokedAt === undefined;
}

type Machine = {
  name: string; id: string; state: string;
  config?: { metadata?: Record<string, string>; env?: Record<string, string>; mounts?: { volume: string; path: string }[]; services?: unknown[] };
};

export function matchesMachine(g: CloudTarget, m: Machine): boolean {
  const config = m?.config;
  return m?.id === g.machineId && m.name === g.runnerId && config?.metadata?.tb_runner === g.disk
    && config?.env?.RUNNER_ID === g.runnerId && config.env.SYNC_URL === g.url && !config.services?.length
    && config.mounts?.length === 1 && config.mounts[0]?.volume === g.volumeId && config.mounts[0].path === '/data';
}

export function machineUrl(g: CloudTarget): string {
  return 'https://api.machines.dev/v1/apps/' + g.app + '/machines/' + g.machineId;
}

// A start is never a delivery receipt. Check the command again while the
// runner is booting and during the race between the final idle check and exit.
export async function startIfNeeded(g: CloudGrant, pending: () => Promise<boolean>, request = fetch): Promise<'skip' | 'wait' | 'refused'> {
  if (g.expiresAt <= Date.now()) return 'refused';
  const url = machineUrl(g);
  const options = { headers: { Authorization: 'Bearer ' + g.token, 'Content-Type': 'application/json' }, redirect: 'error' as const };
  const retry = (r: Response) => [401, 403, 404].includes(r.status) ? 'refused' : 'wait';
  try {
    const read = await request(url, { ...options, signal: AbortSignal.timeout(6_000) });
    if (!read.ok) return retry(read);
    const m = await read.json() as Machine;
    if (!matchesMachine(g, m)) return 'refused';
    if (m.state !== 'stopped') return 'wait';
    if (!(await pending()) || g.expiresAt <= Date.now()) return 'skip';
    return retry(await request(url + '/start', { ...options, method: 'POST', body: '{}', signal: AbortSignal.timeout(8_000) }));
  } catch {
    // A timeout can mean Fly took the request. The next attempt reads first.
    return 'wait';
  }
}
