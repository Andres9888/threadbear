import fs from 'node:fs';
import path from 'node:path';
import type { Clock, TimerHandle } from './clock.ts';
import type { Logger } from './log.ts';
import type { BackgroundTask } from './adapters/types.ts';
import type { BackgroundState } from './protocol.ts';
import { IS_WINDOWS } from './platform.ts';
import { readLanding, type Landing } from './land-queue.ts';
import {
  QUIET_MS,
  SWEEP_MS,
  cpuLook,
  isLanding,
  landingStarted,
  realProbe,
  waitDeadline,
  worked,
  type BackgroundShell,
  type CpuLook,
  type Probe,
  type TaskFile,
} from './stuck-jobs.ts';

// What each job a thread left running is really doing: waiting in line for a
// machine, working, or gone quiet (docs/protocol/updates.md, "What a
// background job is doing"). The Running list said "1 job" for all three, and
// on 28 Dec 2026 seven of ten such threads were only queueing, one for 57
// minutes, which Mike couldn't tell from a hung one.
//
// It never guesses. A job is in line only while the newest thing it wrote
// says so, working only once it has written or computed something, and quiet
// only after half an hour of neither where we could have seen it. Anything
// else has no state, and the app says "1 job" as it did. What a job wrote is
// read here and goes no further: only the state and a time leave.
//
// Claude only, as in stuck-jobs.ts, whose look at the Mac this shares. That
// one messages the agent about a stuck job; this only says what's so.

export const LOOK_MS = 30_000;
// How much of the end of an output is read.
const TAIL_BYTES = 4096;
// Logs read per job: a check writes to a file per half, not dozens.
const MAX_LOGS = 8;
// Total CPU that shows a job younger than QUIET_MS has done something.
const STARTED_CPU_SECONDS = 2;

export type Output = { text: string; writtenAt: number };

export interface JobProbe extends Probe {
  // The end of what a job wrote to its own output file, and to a log.
  output(sessionId: string, taskId: string): Promise<Output | undefined>;
  log(file: string): Promise<Output | undefined>;
  landing(cwd: string): Promise<Landing | undefined>;
}

const SEC = 1000;
const MIN = 60 * SEC;

// The lines a script prints while it waits its turn. `everyMs` is how often it
// says so again: one it should have repeated by now is over, as perf-lock.pl
// prints nothing when its turn comes. `forMs` is how long one said only once
// is believed, where what follows can be silent.
type QueueLine = { is: RegExp; everyMs?: number; forMs?: number; waitedMs?: (m: RegExpMatchArray) => number };
const QUEUE_LINES: QueueLine[] = [
  // ~/.local/bin/heavy on Tinker Desk: "17m", "2h50m", "30s".
  {
    is: /^heavy: still waiting, (?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)? so far$/,
    everyMs: 30 * SEC,
    waitedMs: (m) => (Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) * MIN + Number(m[3] ?? 0) * SEC,
  },
  { is: /^heavy: waiting for a turn on /, everyMs: 30 * SEC },
  // scripts/host-turn.sh, and remote.sh's wait for its own checkout. Before
  // perf-lock.pl's, whose words they start with.
  { is: /^Waiting for another check on \S+ to finish\.\.\.$/ },
  { is: /^Waiting for another remote\.sh run from this checkout on \S+ to finish\.\.\.$/, forMs: 10 * MIN },
  // scripts/perf-lock.pl and host-turn.sh, giving way.
  { is: /^Letting a (?:landing's check|measurement from an older checkout)\b.* go first on \S+\.\.\.$/ },
  // scripts/perf-lock.pl.
  { is: /^(?:Still waiting|Waiting) for (?:another (?:build or measurement|check)|one of the \d+ builds this host runs at once) on /, everyMs: 5 * MIN },
  // tb land (worktrees.ts), where the landing queue can't say.
  { is: /^(?:Waiting for another landing|Still waiting to land)\b(?!.*this landing is being checked)/, everyMs: 3 * MIN },
];
// heavy lists what it's behind under its first line.
const HEAVY_LIST = /^ {2}(?:running|waiting|a Threadbear landing check) /;
// How late a repeated line may be on a busy machine.
const LATE_MS = MIN;

type QueueEnd = { line: QueueLine; match: RegExpMatchArray; repeatedMs: number };

// The queue line an output ends in, with how long the "Still waiting" lines
// at its end add up to, or undefined when it ends in anything else.
function findQueueEnd(text: string): QueueEnd | undefined {
  const lines = text.replace(/\x1b\[[0-9;]*m/g, '').split(/[\r\n]+/).filter((l) => l.trim());
  let last = lines.length - 1;
  while (last >= 0 && HEAVY_LIST.test(lines[last])) last--;
  // heavy's list, only under its own heading.
  if (last < lines.length - 1 && !lines[last]?.startsWith('heavy: waiting for a turn on ')) return undefined;
  const end = matchQueueLine(lines[last] ?? '');
  if (!end) return undefined;
  let repeatedMs = 0;
  for (let i = last; i >= 0; i--) {
    const found = matchQueueLine(lines[i]);
    if (!found) break;
    // Each "Still waiting" comes one interval after the line before it.
    if (lines[i].startsWith('Still ')) repeatedMs += found.line.everyMs ?? 0;
  }
  return { ...end, repeatedMs };
}

// Since when a job has waited in line, if the end of its output says it's
// still there, or undefined. `writtenAt` is when that end was written.
export function queuedSince(text: string, writtenAt: number, now: number): number | undefined {
  const end = findQueueEnd(text);
  if (!end) return undefined;
  const lastsMs = end.line.everyMs ? end.line.everyMs + LATE_MS : end.line.forMs;
  if (lastsMs !== undefined && now - writtenAt > lastsMs) return undefined;
  return writtenAt - (end.line.waitedMs?.(end.match) ?? end.repeatedMs);
}

function matchQueueLine(text: string): { line: QueueLine; match: RegExpMatchArray } | undefined {
  for (const line of QUEUE_LINES) {
    const match = text.match(line.is);
    if (match) return { line, match };
  }
  return undefined;
}

// Whether a process waits on another machine: ssh, or one of the scripts that
// queue for one and run a command there. Its work, and its place in line,
// happen where this Mac's CPU says nothing of them. On 28 Dec 2026 two such
// jobs sat 36 minutes with nothing in their output, behind a landing's check,
// and the stuck-job check took both for stuck. Only a process that is one,
// never a shell whose -c text mentions it.
const SHELL = /(?:^|\/)(?:ba|z|da)?sh$/;
const ELSEWHERE = /(?:^|\/)(?:ssh|heavy|remote\.sh|check-remote\.sh|host-turn\.sh|perf-lock\.pl)$/;
export function worksElsewhere(commandLine: string): boolean {
  const [first = '', second = ''] = commandLine.trim().split(/\s+/);
  return ELSEWHERE.test(first) || ((SHELL.test(first) || /(?:^|\/)perl$/.test(first)) && ELSEWHERE.test(second));
}

// What's remembered of a job between looks.
type Memory = {
  state?: BackgroundState;
  // When it was last seen doing something, and when it began to: at its
  // start, or when its turn came.
  activeAt?: number;
  workSince: number;
  cpu?: { look: CpuLook; at: number };
  // Whether it stayed idle over a whole CPU window (SWEEP_MS).
  idle: boolean;
  // The last look that found it waiting on another machine.
  elsewhereAt?: number;
  handoffUntil?: number;
};

type Look = { now: number; task: BackgroundTask; file: TaskFile; outputs: Output[]; shell?: BackgroundShell; landing?: Landing };

// A job's state after one look, updating what's remembered of it.
export function judgeJob(memory: Memory, look: Look): BackgroundState | undefined {
  const { now, task, file, shell, landing } = look;
  const say = (is: BackgroundState['is'], since: number): BackgroundState => ({ is, since: new Date(since).toISOString() });
  if (landing) return say(landing.is, landing.since);

  const written = look.outputs.filter((o) => o.text.trim());
  const newest = written.reduce<Output | undefined>((a, b) => (a && a.writtenAt >= b.writtenAt ? a : b), undefined);
  const queued = newest && queuedSince(newest.text, newest.writtenAt, now);
  if (queued !== undefined) {
    memory.activeAt = undefined;
    memory.cpu = undefined;
    // Kept from when it was first seen: "17m so far" is rounded, and would
    // move it, and send it again, at every look.
    return memory.state?.is === 'queued' ? memory.state : say('queued', queued);
  }

  // Its turn came since the last look.
  if (memory.state?.is === 'queued') memory.workSince = now;

  // A sub-agent's file is its transcript, so its time is enough.
  const wroteAt = task.kind === 'agent' ? file.lastOutputAt : newest && !findQueueEnd(newest.text) ? newest.writtenAt : undefined;
  if (wroteAt !== undefined) memory.activeAt = Math.max(memory.activeAt ?? 0, wroteAt);
  const processes = shell?.processes ?? [];
  const elsewhere = processes.some((p) => worksElsewhere(p.command));
  if (elsewhere) {
    memory.elsewhereAt = now;
    memory.cpu = undefined;
    memory.idle = false;
  } else if (shell) lookAtCpu(memory, shell, file, now);

  const seenAt = memory.activeAt;
  if (seenAt !== undefined && now - seenAt < QUIET_MS) return say('working', memory.workSince);

  // Quiet: only where output would have shown and nothing means it to be.
  const since = Math.max(seenAt ?? 0, memory.workSince, file.lastOutputAt, memory.elsewhereAt ?? 0);
  if (now - since < QUIET_MS) return undefined;
  if (task.kind === 'agent') return say('quiet', since);
  if (!shell || !memory.idle || landingStarted(processes) !== undefined || processes.some((p) => p.piped)) return undefined;
  // The first wait on Mike sets it, as in stuck-jobs.ts.
  memory.handoffUntil ??= waitDeadline(processes);
  if (memory.handoffUntil !== undefined && now < memory.handoffUntil) return undefined;
  return say('quiet', since);
}

// Two looks SWEEP_MS apart are compared, as stuck-jobs.ts does, or sooner
// once the job has clearly worked.
function lookAtCpu(memory: Memory, shell: BackgroundShell, file: TaskFile, now: number): void {
  const look = cpuLook(shell);
  if (!memory.cpu) {
    if (memory.activeAt === undefined && look.total >= STARTED_CPU_SECONDS && now - file.startedAt < QUIET_MS) memory.activeAt = now;
    memory.cpu = { look, at: now };
    return;
  }
  const did = worked(memory.cpu.look, look);
  if (did) memory.activeAt = now;
  if (did || now - memory.cpu.at >= SWEEP_MS) {
    memory.idle = !did;
    memory.cpu = { look, at: now };
  }
}

type Host = {
  idleBackground(): { threadId: string; sessionId: string; tasks: BackgroundTask[] }[];
  setJobStates(threadId: string, states: Map<string, BackgroundState>): void;
};
type Deps = { host: Host; clock: Clock; log: Logger; probe?: JobProbe };

export class JobStates {
  private deps: Deps;
  private probe: JobProbe;
  private timer?: TimerHandle;
  private looking = false;
  private jobs = new Map<string, Memory>();
  // No ps or lsof on Windows: every job there keeps today's words.
  private readonly off: boolean;

  constructor(deps: Deps) {
    this.deps = deps;
    this.off = IS_WINDOWS && !deps.probe;
    this.probe = deps.probe ?? realJobProbe();
  }

  start(): void {
    if (!this.off) this.arm();
  }

  stop(): void {
    this.timer?.cancel();
    this.timer = undefined;
  }

  private arm(): void {
    this.timer = this.deps.clock.setTimeout(() => {
      void this.look().finally(() => this.timer && this.arm());
    }, LOOK_MS);
  }

  async look(): Promise<void> {
    if (this.off || this.looking) return;
    this.looking = true;
    try {
      await this.lookAtAll();
    } catch (e) {
      this.deps.log.warn("couldn't tell what background jobs are doing", { error: (e as Error).message });
    } finally {
      this.looking = false;
    }
  }

  private async lookAtAll(): Promise<void> {
    const { host, clock } = this.deps;
    const threads = host.idleBackground();
    const live = new Set(threads.flatMap((t) => t.tasks.map((task) => `${t.threadId}/${task.id}`)));
    for (const k of this.jobs.keys()) if (!live.has(k)) this.jobs.delete(k);
    const now = clock.now();

    const looks: { threadId: string; sessionId: string; look: Look }[] = [];
    for (const { threadId, sessionId, tasks } of threads) {
      for (const task of tasks) {
        // Monitors sit quiet by design; other kinds leave no file.
        if (task.kind !== 'shell' && task.kind !== 'agent') continue;
        const file = await this.probe.taskFile(sessionId, task.id);
        if (!file) continue;
        const own = task.kind === 'shell' ? await this.probe.output(sessionId, task.id) : undefined;
        looks.push({ threadId, sessionId, look: { now, task, file, outputs: own ? [own] : [] } });
      }
    }

    // ps and lsof only for shells whose own output doesn't settle it.
    const unsettled = looks.filter(({ look }) => look.task.kind === 'shell' && !isSettled(look));
    const sessions = [...new Set(unsettled.map((l) => l.sessionId))];
    const shells = sessions.length ? await this.probe.shells(sessions) : new Map<string, BackgroundShell[]>();
    for (const { sessionId, look } of unsettled) {
      look.shell = shells.get(sessionId)?.find((s) => s.taskId === look.task.id);
      const processes = look.shell?.processes ?? [];
      const logs = [...new Set(processes.flatMap((p) => p.files ?? []))].slice(0, MAX_LOGS);
      for (const file of logs) {
        const log = await this.probe.log(file);
        if (log) look.outputs.push(log);
      }
      const landing = processes.find((p) => p.cwd && isLanding(p.command));
      if (landing) look.landing = await this.probe.landing(landing.cwd!);
    }

    const states = new Map<string, Map<string, BackgroundState>>(threads.map((t) => [t.threadId, new Map()]));
    for (const { threadId, look } of looks) {
      const k = `${threadId}/${look.task.id}`;
      const memory = this.jobs.get(k) ?? { workSince: look.file.startedAt, idle: false };
      memory.state = judgeJob(memory, look);
      this.jobs.set(k, memory);
      if (memory.state) states.get(threadId)!.set(look.task.id, memory.state);
    }
    for (const [threadId, of] of states) host.setJobStates(threadId, of);
  }
}

// Its own output says enough: it ends in a queue line, or it's still being
// written by a job old enough to have sent its output elsewhere by now.
function isSettled({ outputs: [own], file, now }: Look): boolean {
  if (!own) return false;
  if (queuedSince(own.text, own.writtenAt, now) !== undefined) return true;
  return Boolean(own.text.trim()) && !findQueueEnd(own.text) && now - own.writtenAt < LOOK_MS && now - file.startedAt > 2 * MIN;
}

async function readTail(file: string): Promise<Output | undefined> {
  let handle: fs.promises.FileHandle | undefined;
  try {
    // Never waits on a pipe someone put at that path.
    handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
    const stat = await handle.stat();
    if (!stat.isFile()) return undefined;
    const length = Math.min(stat.size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, stat.size - length);
    return { text: buffer.toString('utf8', 0, bytesRead), writtenAt: stat.mtimeMs };
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => {});
  }
}

// The landing of the worktree `cwd` is in, from the queue's files. A landing
// runs in a process of its own (land-detach.ts), so it's found by its folder.
function findLanding(cwd: string): Landing | undefined {
  const common = commonGitDir(cwd);
  if (!common) return undefined;
  return readLanding(common, cwd);
}

function commonGitDir(cwd: string): string | undefined {
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    const git = path.join(dir, '.git');
    try {
      if (fs.statSync(git).isDirectory()) return git;
      const own = /^gitdir: (.+)$/m.exec(fs.readFileSync(git, 'utf8'))?.[1];
      if (!own) return undefined;
      const gitDir = path.resolve(dir, own);
      return path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim());
    } catch {
      if (path.dirname(dir) === dir) return undefined;
    }
  }
}

function realJobProbe(): JobProbe {
  const probe = realProbe();
  return {
    ...probe,
    shells: (sessionIds) => probe.shells(sessionIds, { where: true }),
    async output(sessionId, taskId) {
      const file = probe.taskPath(sessionId, taskId);
      return file ? readTail(file) : undefined;
    },
    log: readTail,
    async landing(cwd) {
      return findLanding(cwd);
    },
  };
}
