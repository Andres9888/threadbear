import { execFileSync } from 'node:child_process';

// A timeout that counts only the time this process was awake to act.
//
// The auth handshake's timers (client.ts, rpc.ts) are plain deadlines, and
// a stalled process misses them unfairly: on a loaded Mac (a load of 60+
// from other threads' Swift builds, 6 Nov) node can sit unscheduled for
// seconds with the other side's reply already in the socket. When it wakes,
// the event loop runs due timers before it reads the socket, so a plain
// setTimeout fires "too late" even though the answer was there. Here a
// stall doesn't count: the clock ticks in small steps and a tick counts
// for at most one step however late it came, so a process starved bit by
// bit (not just in one long stall) gets its time too. When the time is up
// the callback still waits a turn of the loop (setImmediate runs after the
// socket reads) in case the answer arrived during the last stall.
export type AwakeTimer = { clear(): void };

export function awakeTimeout(ms: number, fn: () => void, now: () => number = () => performance.now()): AwakeTimer {
  const step = Math.max(10, Math.min(100, ms / 4));
  let awake = 0;
  let last = now();
  let done = false;
  let immediate: NodeJS.Immediate | undefined;
  const tick = setInterval(() => {
    const t = now();
    // A tick later than `step` means the process wasn't running for the
    // rest of the gap, so that part doesn't count.
    awake += Math.min(t - last, step);
    last = t;
    if (awake < ms) return;
    clearInterval(tick);
    immediate = setImmediate(() => {
      if (!done) {
        done = true;
        fn();
      }
    });
  }, step);
  tick.unref();
  return {
    clear() {
      done = true;
      clearInterval(tick);
      if (immediate) clearImmediate(immediate);
    },
  };
}

// How long the Mac has slept in all, while this process watched: Node's own
// clock (and so setTimeout) runs on through sleep (THREADBEAR-3S, 6 Dec
// 2026). A gap between ticks counts only when the Mac says it went to sleep
// inside it (kern.sleeptime), so a stalled or starved process stays awake
// time; elsewhere nothing counts (Linux's clock stops in suspend anyway).
// `slept` looks at the clock itself too, so a timer that fires on waking,
// before the next tick, sees the sleep.
export const SLEEP_TICK_MS = 1_000;
const GAP_MS = 5 * SLEEP_TICK_MS;

// When the Mac last went to sleep (ms since the epoch), or undefined.
function lastSleepAt(): number | undefined {
  if (process.platform !== 'darwin') return undefined;
  try {
    const out = execFileSync('/usr/sbin/sysctl', ['-n', 'kern.sleeptime'], { encoding: 'utf8', timeout: 2_000 });
    const m = /sec = (\d+), usec = (\d+)/.exec(out);
    return m ? Number(m[1]) * 1000 + Number(m[2]) / 1000 : undefined;
  } catch {
    return undefined;
  }
}

export type SleepClockDeps = { now?: () => number; wall?: () => number; lastSleepAt?: () => number | undefined };

export class SleepClock {
  private last: number;
  private lastWall: number;
  private paused = 0;
  readonly now: () => number;
  private readonly wall: () => number;
  private readonly lastSleepAt: () => number | undefined;
  constructor(d: SleepClockDeps = {}) {
    this.now = d.now ?? (() => performance.now());
    this.wall = d.wall ?? Date.now;
    this.lastSleepAt = d.lastSleepAt ?? lastSleepAt;
    this.last = this.now();
    this.lastWall = this.wall();
  }

  tick(): void {
    const t = this.now();
    const gap = t - this.last;
    const from = this.lastWall;
    this.last = t;
    this.lastWall = this.wall();
    if (gap <= GAP_MS) return;
    const at = this.lastSleepAt();
    // Up to a tick of the gap may have been awake before the sleep.
    if (at !== undefined && at >= from - SLEEP_TICK_MS) this.paused += gap - SLEEP_TICK_MS;
  }

  slept(): number {
    this.tick();
    return this.paused;
  }
}

let processClock: SleepClock | undefined;

// The process's one sleep clock, ticking from its first use.
export function sleepClock(): SleepClock {
  if (!processClock) {
    const clock = new SleepClock();
    setInterval(() => clock.tick(), SLEEP_TICK_MS).unref();
    processClock = clock;
  }
  return processClock;
}
