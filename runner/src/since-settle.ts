// Following rows written since a time (sync:schedulesSince,
// sync:threadIndexSince, sync:projectTasksSince). A row's time is Date.now()
// as its mutation started, so one that started first can commit second:
// asking from just past the newest row the moment it's heard could skip a row
// still on its way. So a follow keeps asking from where it is until `ms` after
// it heard a row, by when anything stamped before that row has landed, then
// asks from just past it (the times are whole milliseconds). A change on its
// own then costs one read of its row. Asking again at once from a margin
// before it read that row again, and again on the next change: about three
// reads a change.
//
// `heard(key, t)`: the newest time heard for one cursor (a runner's, for
// threadIndexSince; one key for the others). `move` gets, for each key, just
// past the newest it had heard `ms` before, and is called again for anything
// heard since. `forget` drops a key, `reset` all of them (a stop).
export const SINCE_SETTLE_MS = 10_000;

export type SinceWait = (run: () => void, ms: number) => () => void;

export type SinceSettle = {
  heard(key: string, t: number): void;
  forget(key: string): void;
  reset(): void;
};

export function settleSince(wait: SinceWait, ms: number, move: (past: Map<string, number>) => void): SinceSettle {
  const newest = new Map<string, number>();
  let cancel: (() => void) | undefined;
  const arm = () => {
    const then = new Map(newest);
    cancel = wait(() => {
      cancel = undefined;
      move(new Map([...then].map(([key, t]) => [key, t + 1])));
      // Heard meanwhile (and not already waited for by an ask `move` made).
      if (!cancel && [...newest].some(([key, t]) => t > (then.get(key) ?? -Infinity))) arm();
    }, ms);
  };
  return {
    heard(key, t) {
      if (!Number.isFinite(t) || t <= (newest.get(key) ?? -Infinity)) return;
      newest.set(key, t);
      if (!cancel) arm();
    },
    forget(key) {
      newest.delete(key);
    },
    reset() {
      cancel?.();
      cancel = undefined;
      newest.clear();
    },
  };
}
