// Runs a Convex action against the in-memory backend (convex-memory.ts):
// with a ctx that has no database, its runQuery and runMutation calling the
// real functions, as Convex runs it.
import { call, load, type memoryBackend } from './convex-memory.ts';

export const OWNER = 'owner-key';
export const SEAL_KEY = Buffer.alloc(32, 7).toString('base64');

type Backend = ReturnType<typeof memoryBackend>;

/** What an action's ctx has: no db, and runQuery/runMutation that run the functions they name. */
export function actionCtx(b: Backend) {
  const fn = (ref: unknown) => {
    const [, mod, name] = String(ref).split('.');
    const f = load(mod!)[name!];
    if (!f) throw new Error(`action-backend: no function ${String(ref)}`);
    return f;
  };
  return {
    runQuery: (ref: unknown, args: Record<string, unknown>) => call(b.ctx, fn(ref), args),
    runMutation: (ref: unknown, args: Record<string, unknown>) => call(b.ctx, fn(ref), args),
    storage: b.ctx.storage,
    scheduler: b.ctx.scheduler,
  };
}

/** Runs `f` with the clock `ms` on. */
export async function later<T>(ms: number, f: () => Promise<T>): Promise<T> {
  const realNow = Date.now;
  Date.now = () => realNow() + ms;
  try {
    return await f();
  } finally {
    Date.now = realNow;
  }
}
