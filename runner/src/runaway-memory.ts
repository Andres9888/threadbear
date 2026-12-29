import os from 'node:os';
import { execFile, execFileSync } from 'node:child_process';
import type { Clock, TimerHandle } from './clock.ts';
import type { Logger } from './log.ts';
import { placeOf, type PlaceFields } from './place.ts';

// Programs that run away with a Mac's memory (docs/protocol/updates.md,
// "Runaway memory"): the runawayMemory experiment.

const SWEEP_MS = 15_000;
// top takes a second of CPU, so only a program with this much in RAM is
// measured with it. RAM alone says too little: macOS had squeezed all but
// 9 GB of a 135 GB test (25 Dec 2026).
const WORTH_MEASURING = 1024 ** 3;

export type Proc = { pid: number; ppid: number; rss: number; started: string; name: string };

export interface MemoryProbe {
  processes(): Promise<Proc[]>;
  // What each has asked for in bytes, squeezed and swapped memory included.
  footprints(pids: number[]): Promise<Map<number, number>>;
  kill(proc: Proc): void;
}

type Host = {
  threads: ReadonlyMap<string, { rec: PlaceFields & { status: string } }>;
  send(threadId: string, text: string, images: never[], opts: { origin: 'runner'; queue: boolean; wakeReason: string }): unknown;
};

type Deps = {
  on(): boolean;
  host: Host;
  clis(): { pid: number; threadId?: string }[];
  clock: Clock;
  log: Logger;
  limit?: number;
  probe?: MemoryProbe;
};

export class RunawayMemory {
  private deps: Deps;
  private probe: MemoryProbe;
  private limit: number;
  private timer?: TimerHandle;
  private stopped = false;

  constructor(deps: Deps) {
    this.deps = deps;
    this.probe = deps.probe ?? realProbe();
    this.limit = deps.limit ?? os.totalmem();
  }

  // Linux ends such a program itself, and Windows refuses it the memory.
  start(): void {
    if (process.platform === 'darwin') this.arm();
  }

  // A look under way stops nothing after this: its thread couldn't be told.
  stop(): void {
    this.stopped = true;
    this.timer?.cancel();
    this.timer = undefined;
  }

  private arm(): void {
    this.timer = this.deps.clock.setTimeout(() => {
      void this.sweep().finally(() => this.timer && this.arm());
    }, SWEEP_MS);
  }

  async sweep(): Promise<void> {
    try {
      await this.look();
    } catch (e) {
      this.deps.log.warn('runaway memory check failed', { error: (e as Error).message });
    }
  }

  private async look(): Promise<void> {
    const big = await this.under((p) => p.rss >= WORTH_MEASURING);
    if (!big.size) return;
    const used = await this.probe.footprints([...big.keys()]);
    const over = [...big].filter(([pid]) => (used.get(pid) ?? 0) > this.limit);
    if (!over.length) return;
    // Measuring takes seconds: what has ended, let go of its memory or
    // changed hands since is left alone.
    const now = await this.under((p) => p.rss >= WORTH_MEASURING && big.get(p.pid)?.proc.started === p.started);
    for (const [pid, { proc }] of over) {
      const threadId = now.get(pid)?.threadId;
      if (threadId) this.end(proc, threadId, used.get(pid)!);
    }
  }

  // The programs under open threads' CLIs that match, by pid.
  private async under(match: (p: Proc) => boolean): Promise<Map<number, { proc: Proc; threadId: string }>> {
    const out = new Map<number, { proc: Proc; threadId: string }>();
    if (!this.roots().length) return out;
    const kids = new Map<number, Proc[]>();
    for (const p of await this.probe.processes()) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p]);
    for (const { pid, threadId } of this.roots()) {
      const stack = [...(kids.get(pid) ?? [])];
      while (stack.length) {
        const proc = stack.pop()!;
        if (match(proc)) out.set(proc.pid, { proc, threadId });
        stack.push(...(kids.get(proc.pid) ?? []));
      }
    }
    return out;
  }

  private roots(): { pid: number; threadId: string }[] {
    const { on, host, clis } = this.deps;
    if (this.stopped || !on()) return [];
    return clis().flatMap(({ pid, threadId }) => {
      const thread = threadId ? host.threads.get(threadId) : undefined;
      // A hibernated thread's CLI is closing, and a message would wake it.
      return thread && placeOf(thread.rec).kind === 'inbox' ? [{ pid, threadId: threadId! }] : [];
    });
  }

  private end(proc: Proc, threadId: string, bytes: number): void {
    const { host, log } = this.deps;
    const what = { threadId, pid: proc.pid, gb: gb(bytes) };
    try {
      this.probe.kill(proc);
      log.warn('stopped a program that ran away with memory', what);
      // Behind a card waiting on the user: some agents drop it for a message.
      const queue = host.threads.get(threadId)?.rec.status === 'waiting';
      host.send(threadId, message(proc, bytes, this.limit), [], { origin: 'runner', queue, wakeReason: 'A program used too much memory' });
    } catch (e) {
      log.warn('could not stop a program that ran away with memory, or tell its thread', { ...what, error: (e as Error).message });
    }
  }
}

const gb = (bytes: number): number => Math.round(bytes / 1024 ** 3);

function message(proc: Proc, bytes: number, limit: number): string {
  return [
    `Threadbear stopped a program this thread or one of its sub-agents started: it was using ${gb(bytes)} GB of memory and this computer has ${gb(limit)} GB. Nothing else was stopped.`,
    '',
    `- ${proc.name}, process ${proc.pid}, started ${proc.started}`,
    '',
    "Find what made it grow before running it again. In a Node test the usual cause is a failed assert.equal or assert.deepEqual on a page element or another very large value: Node's description of the difference needs memory by the square of its length. Compare something small instead, such as assert.ok(!element) or the element's text.",
  ].join('\n');
}

export function parseTop(text: string): Map<number, number> {
  const units = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };
  const out = new Map<number, number>();
  for (const m of text.matchAll(/^\s*(\d+)\s+(\d+)([BKMGT])[+-]?\s*$/gm)) out.set(Number(m[1]), Number(m[2]) * units[m[3] as keyof typeof units]);
  return out;
}

export function realProbe(): MemoryProbe {
  return {
    // ucomm, as comm is what a program calls itself: npm puts its arguments there.
    async processes() {
      const text = await run('/bin/ps', ['-axo', 'pid=,ppid=,rss=,lstart=,ucomm=']);
      return [...text.matchAll(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.*?)\s*$/gm)].map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), rss: Number(m[3]) * 1024, started: m[4], name: m[5] }));
    },
    async footprints(pids) {
      return parseTop(await run('/usr/bin/top', ['-l', '1', ...pids.flatMap((p) => ['-pid', String(p)]), '-stats', 'pid,mem']));
    },
    // Looked at once more, straight before the signal: a runner held up since
    // it listed them could find the pid gone to someone else's program.
    kill({ pid, started }) {
      const now = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'lstart='], { env: plainEnv(), encoding: 'utf8', timeout: 5_000 }).trim();
      if (now !== started) throw new Error('no longer the program that was measured');
      process.kill(pid, 'SIGKILL');
    },
  };
}

const plainEnv = (): NodeJS.ProcessEnv => ({ ...process.env, LC_ALL: 'C' });

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { env: plainEnv(), maxBuffer: 32 * 1024 * 1024, timeout: 30_000 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}
