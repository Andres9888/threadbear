// A thread's move between two runners, as they drive it on the in-memory
// backend, up to and with the switch (moves.ts moveClaim).
import assert from 'node:assert/strict';
import { call, claimAndFinish, load, memoryBackend } from './convex-memory.ts';

const OWNER = 'owner-key';
const SEAL = 'A'.repeat(43) + '=';
const moves = load('moves');
const sync = load('sync');

export async function claimMove(b: ReturnType<typeof memoryBackend>, threadId: string, to: string, o: { fromKey?: string; toKey?: string; private?: true } = {}): Promise<string> {
  const fn = (f: unknown, args: Record<string, unknown>) => call(b.ctx, f as never, args);
  const fromKey = o.fromKey ?? OWNER;
  const toKey = o.toKey ?? OWNER;
  const { moveId } = await fn(moves.startMove, { key: OWNER, threadId, to });
  await fn(moves.moveInfo, { key: fromKey, moveId, info: { cwd: '/x' } });
  await fn(moves.moveReady, { key: toKey, moveId, plan: { cwd: '/x' }, sealKey: SEAL });
  await fn(moves.moveFrozen, { key: fromKey, moveId });
  const ticket = new URL(await fn(moves.moveChunkUrl, { key: fromKey, moveId })).searchParams.get('ticket');
  const id = b.file(`chunk-${moveId}`);
  if (ticket) assert.equal(await claimAndFinish(b.ctx, sync.claimUpload, sync.finishUpload, { ticket, storageId: id, bytes: 1000 }), true);
  await fn(moves.movePacked, { key: fromKey, moveId, chunks: [id], sha256: 'a'.repeat(64), bytes: 1000 });
  await fn(moves.moveClaim, { key: toKey, moveId, ...(o.private ? { private: true } : {}) });
  return moveId;
}
