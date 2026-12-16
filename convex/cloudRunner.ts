// Wake one ordinary runner on a private Fly Machine (docs/cloud-runner.md).
// Queued commands are the source of truth. Neither an external request nor
// the scheduled job alone can start a machine.
import { v } from 'convex/values';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { internalAction, internalQuery, type QueryCtx } from './_generated/server';
import { canWake, readGrant, requestsCompute, startIfNeeded } from './cloudControl';
import { senderGone } from './commandSender';
import { machines } from './machines';
import { failUntaken } from './sync';

const work = { commandId: v.id('commands'), keyId: v.string(), machineId: v.string() };
type Work = { commandId: Id<'commands'>; keyId: string; machineId: string };
const delays = [3_000, 5_000, 7_000, 9_000, 12_000, 15_000, 15_000, 14_000];
const failed = 'The cloud runner could not be reached. Check its connection and try again.';

// Only for the owner's setup CLI. Never return the grant, even to the CLI.
export const enrollment = internalQuery({
  args: { runnerId: v.string() },
  returns: v.object({ url: v.string(), keyId: v.union(v.string(), v.null()), configured: v.boolean(), current: v.union(v.null(), v.object({ runnerId: v.string(), keyId: v.string(), machineId: v.string(), volumeId: v.string(), app: v.string(), expiresAt: v.number() })) }),
  handler: async (ctx, { runnerId }) => {
    const grant = readGrant();
    const runner = await ctx.db.query('runners').withIndex('by_runnerId', (q) => q.eq('runnerId', runnerId)).unique();
    const key = runner && !runner.box && !runner.byOwner ? await ctx.db.query('runnerKeys').withIndex('by_runnerId', (q) => q.eq('runnerId', runnerId)).order('desc').first() : null;
    return {
      url: process.env.CONVEX_CLOUD_URL ?? '', keyId: key && key.revokedAt === undefined ? key._id : null, configured: !!process.env.CLOUD_RUNNER_FLY,
      current: grant ? { runnerId: grant.runnerId, keyId: grant.keyId, machineId: grant.machineId, volumeId: grant.volumeId, app: grant.app, expiresAt: grant.expiresAt } : null,
    };
  },
});

async function problem(ctx: QueryCtx, c: Doc<'commands'>, job: Work) {
  const gone = await senderGone(ctx, c);
  if (gone) return { type: 'SENDER_GONE', note: gone } as const;
  if (c.threadId) {
    const thread = await ctx.db.query('threads').withIndex('by_threadId', (q) => q.eq('threadId', c.threadId!)).unique();
    if (thread?.runnerId !== c.runnerId) return { type: 'THREAD_ELSEWHERE', note: thread ? 'That thread is on another runner now.' : 'That thread has gone.' } as const;
  }
  const g = readGrant();
  if (!g || g.runnerId !== c.runnerId || g.machineId !== job.machineId || g.keyId !== job.keyId || !await canWake(ctx, g)) {
    return { type: 'WAKE_FAILED', note: failed } as const;
  }
  return null;
}

export const pending = internalQuery({
  args: work,
  returns: v.boolean(),
  handler: async (ctx, job) => {
    const c = await ctx.db.get('commands', job.commandId);
    return !!c && c.state === 'pending' && requestsCompute(c.kind, c.args) && !(await problem(ctx, c, job));
  },
});

// Arm the next check in the same transaction as each attempt. If an action
// drops out after asking Fly to start, the command still has its next check.
export const dispatch = machines.internalMutation({
  args: { ...work, attempt: v.number(), refusedUntil: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { attempt, refusedUntil, ...job }) => {
    const c = await ctx.db.get('commands', job.commandId);
    if (!c || c.state !== 'pending' || !requestsCompute(c.kind, c.args)) return null;
    if (refusedUntil !== undefined && readGrant()?.expiresAt !== refusedUntil) return null; // replaced while in flight
    const why = await problem(ctx, c, job);
    const delay = delays[attempt];
    if (why || refusedUntil !== undefined || delay === undefined || Date.now() - c.createdAt > 90_000) {
      await failUntaken(ctx, c, why?.type ?? 'WAKE_FAILED', why?.note ?? failed);
    } else {
      await ctx.scheduler.runAfter(delay, internal.cloudRunner.dispatch, { ...job, attempt: attempt + 1 });
      await ctx.scheduler.runAfter(0, internal.cloudRunner.wake, job);
    }
    return null;
  },
});

export const wake = internalAction({
  args: work,
  returns: v.null(),
  handler: async (ctx, job) => {
    const grant = readGrant();
    if (!grant || grant.machineId !== job.machineId || grant.keyId !== job.keyId) return null;
    const needed = async (): Promise<boolean> => ctx.runQuery(internal.cloudRunner.pending, job);
    if (await needed() && await startIfNeeded(grant, needed) === 'refused') {
      await ctx.runMutation(internal.cloudRunner.dispatch, { ...job, attempt: 0, refusedUntil: grant.expiresAt });
    }
    return null;
  },
});
