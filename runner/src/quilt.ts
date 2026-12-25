// The quilt: squares the user earns as they go (docs/protocol/quilt.md, which
// lists them). This works out which are earned and keeps them for good in
// quilt.json; the desktop app draws them.
//
// Two halves:
//   - workOut, a pure reading of the threads' records, run again whenever one
//     begins or a turn ends. It says what they earn now, never what's lost.
//   - Quilt, the ledger, where a square only moves on (moveSquare). The
//     squares records can't show (the Inbox emptied, a week's allowance gone)
//     are earned here as they happen.
// There are two quilts of 16. The second counts from the day it's first worked
// out (Ledger.second), so it starts empty however long the history is.
// Everything is a no-op while the experiment is off, and nothing here may
// throw into the runner: it's called from the middle of its work.
import fs from 'node:fs';
import type { Clock, TimerHandle } from './clock.ts';
import type { Logger } from './log.ts';
import type { Notification, ThreadActivity } from './runner.ts';
import type { RemoteThreads } from './thread-index.ts';
import type { ThreadRecord } from './store.ts';
import { ErrorCode, RpcError, type Account } from './protocol.ts';
import { fromMike } from './runner/messages.ts';
import { atomicWriteFileSync } from './fsutil.ts';
import { inboxStep, NEW_WATCH } from './inbox-empty.ts';
import { findFirsts, fromAway, writesPlugin } from './quilt-scan.ts';

const DAY_MS = 86_400_000;
const MONTH_MS = 30 * DAY_MS;
const UNTOUCHED_MS = 2 * 3_600_000;
const NIGHT_ENDS = 6;
const LONG_TURN_MS = 3 * 3_600_000;
const YEAR_DAYS = 365;
const WORK_AFTER_MS = 2_000;
const INBOX_LOOK_AFTER_MS = 1_000;
// A start is busy enough without a look through every old event.
const SCAN_AFTER_START_MS = 60_000;

const FIRST_COUNTS = [100, 1_000, 5_000, 10_000];
const LAST_COUNT = 25_000;
const THREAD_COUNTS = [...FIRST_COUNTS, LAST_COUNT];
const DAY_RUNS = [30, 100];
const BUSY_DAY = 100;
const AGENTS = 5;
const AT_ONCE = 10;
const HUNDRED = 100;

const own = (name: string) => `threadbear.${name}`;
const threadSquare = (n: number) => own(`threads-${n}`);

// Every square, in the quilts' order: 16 on the first, then the second's.
const SQUARES: readonly string[] = [
  ...FIRST_COUNTS.map(threadSquare),
  ...DAY_RUNS.map((n) => own(`days-${n}`)),
  ...['day-100', 'agents-5', 'night', 'away', 'month', 'max', 'allowance', 'plugin', 'asleep', 'inbox'].map(own),
  ...['council', 'schedules-100', 'two-computers', 'moved', 'shared', 'tasks-100', 'long-turn', 'at-once-10'].map(own),
  ...['messages-100', 'merged', 'dawn', 'day-off', 'revived', 'year', 'lab-review'].map(own),
  threadSquare(LAST_COUNT),
];

// ---- what the records earn ---------------------------------------------------

export type QuiltThread = Pick<ThreadRecord, 'id' | 'provider' | 'createdAt' | 'lastActivityAt'> & Partial<Pick<ThreadRecord, 'startedBy' | 'sample' | 'effort' | 'effortInUse' | 'status' | 'council' | 'reviewOf' | 'reviewVerdict'>>;
type Progress = { have: number; of: number };
type QuiltStats = { threads: number; daysInARow: number; mostInADay: number; agents: number };

export type Facts = {
  threads: readonly QuiltThread[];
  now: number;
  // The most threads this runner has been given or counted before.
  countGiven: number;
  // Threads the user started on each day, as last kept: a deleted thread's
  // day still counts.
  days: Readonly<Record<string, number>>;
  // What the second quilt has counted since it opened.
  second?: SecondFacts;
};

type SecondFacts = {
  since: string;
  scheduleRuns: number;
  // The most messages the user has sent in one thread.
  messages: number;
  // When each finished task was.
  tasksDone: readonly string[];
};

export type WorkedOut = { earned: Map<string, string>; progress: Map<string, Progress>; stats: QuiltStats; days: Record<string, number> };

export function workOut(f: Facts): WorkedOut {
  const real = f.threads
    .filter((t) => !t.sample)
    .map((t) => ({ t, at: Date.parse(t.createdAt) }))
    .filter((x) => Number.isFinite(x.at))
    .sort((a, b) => a.at - b.at);
  const mine = real.filter((x) => !x.t.startedBy);
  const now = new Date(f.now).toISOString();
  const earned = new Map<string, string>();
  const progress = new Map<string, Progress>();
  const earn = (id: string, at: string | undefined) => {
    if (at !== undefined && !earned.has(id)) earned.set(id, at);
  };
  const countTo = (id: string, have: number, of: number, at: () => string | undefined) => {
    if (have >= of) earn(id, at() ?? now);
    else progress.set(id, { have, of });
  };

  const threads = Math.max(f.countGiven, real.length);
  for (const of of THREAD_COUNTS) countTo(threadSquare(of), threads, of, () => real[of - 1]?.t.createdAt);

  const counted: Record<string, number> = {};
  const firstOn = new Map<string, string>();
  const agents = new Set<string>();
  for (const { t, at } of mine) {
    const day = dayOf(at);
    counted[day] = (counted[day] ?? 0) + 1;
    if (!firstOn.has(day)) firstOn.set(day, t.createdAt);
    if (counted[day] === BUSY_DAY) earn(own('day-100'), t.createdAt);
    agents.add(t.provider);
    if (agents.size === AGENTS) earn(own('agents-5'), t.createdAt);
    if (new Date(at).getHours() === 3) earn(own('night'), t.createdAt);
    if (Date.parse(t.lastActivityAt) - at >= MONTH_MS) earn(own('month'), t.lastActivityAt);
    if ((t.effortInUse ?? t.effort) === 'max') earn(own('max'), t.lastActivityAt);
  }
  const days: Record<string, number> = { ...f.days };
  for (const [day, n] of Object.entries(counted)) days[day] = Math.max(days[day] ?? 0, n);

  const { runs, current } = dayRuns(days, f.now);
  for (const of of DAY_RUNS) {
    const day = runs.get(of);
    if (day) earn(own(`days-${of}`), firstOn.get(day) ?? now);
    else progress.set(own(`days-${of}`), { have: current, of });
  }
  const mostInADay = Math.max(0, ...Object.values(days));
  countTo(own('day-100'), mostInADay, BUSY_DAY, () => undefined);
  countTo(own('agents-5'), agents.size, AGENTS, () => undefined);

  if (f.second) {
    const { since, scheduleRuns, messages, tasksDone } = f.second;
    const providers = new Map(real.map((x) => [x.t.id, x.t.provider]));
    for (const { t, at } of real) {
      if (t.council && t.council.startedAt >= since) earn(own('council'), t.council.startedAt);
      if (t.createdAt < since) continue;
      if (!t.startedBy && new Date(at).getHours() === 5) earn(own('dawn'), t.createdAt);
      if (t.reviewOf && t.reviewVerdict && providers.get(t.reviewOf) !== t.provider) earn(own('lab-review'), t.lastActivityAt);
    }
    const begun = real[0]?.at;
    if (begun !== undefined && f.now - begun >= YEAR_DAYS * DAY_MS) earn(own('year'), new Date(begun + YEAR_DAYS * DAY_MS).toISOString());
    countTo(own('schedules-100'), scheduleRuns, HUNDRED, () => undefined);
    countTo(own('messages-100'), messages, HUNDRED, () => undefined);
    const done = tasksDone.filter((at) => at >= since).sort();
    countTo(own('tasks-100'), done.length, HUNDRED, () => done[HUNDRED - 1]);
  }
  return { earned, progress, stats: { threads, daysInARow: current, mostInADay, agents: agents.size }, days };
}

// The computer's own day, as 2026-12-22.
function dayOf(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const previousDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);

// The day each of DAY_RUNS was first reached, and the run still going: up to
// today, or to yesterday until today's first thread.
function dayRuns(days: Readonly<Record<string, number>>, now: number): { runs: Map<number, string>; current: number } {
  const runs = new Map<number, string>();
  const lengths = new Map<string, number>();
  for (const day of Object.keys(days).sort()) {
    const n = (lengths.get(previousDay(day)) ?? 0) + 1;
    lengths.set(day, n);
    if (DAY_RUNS.includes(n) && !runs.has(n)) runs.set(n, day);
  }
  const today = dayOf(now);
  return { runs, current: lengths.get(today) ?? lengths.get(previousDay(today)) ?? 0 };
}

// ---- a square's life -----------------------------------------------------------

// No square: not earned. Then earned, shown and seen, each with its time.
export type Square = { at: string; shownAt?: string; seenAt?: string };
export type Move = 'earn' | 'earnQuietly' | 'show' | 'see';

/** The square after a move, or undefined when it changes nothing. It never goes back. */
export function moveSquare(was: Square | undefined, move: Move, at: string, now = at): Square | undefined {
  switch (move) {
    case 'earn':
      return was ? undefined : { at };
    case 'earnQuietly':
      return was ? undefined : { at, shownAt: now, seenAt: now };
    case 'show':
      return was && !was.shownAt ? { ...was, shownAt: at } : undefined;
    case 'see':
      return was && !was.seenAt ? { ...was, shownAt: was.shownAt ?? at, seenAt: at } : undefined;
  }
}

// ---- the ledger ------------------------------------------------------------------

export type QuiltAnswer =
  | { on: false }
  | { on: true; squares: ({ id: string; progress?: Progress } & Partial<Square>)[]; stats: QuiltStats };

// What only the code doing it knows of: a thread moved to or from another
// computer, a page shared, a pull request merged with the app's button, a
// thread the user brought back from the archive.
export type QuiltMoment = 'moved' | 'shared' | 'merged' | 'revived';

export type QuiltDeps = {
  file: string;
  clock: Clock;
  log: Logger;
  on: () => boolean;
  threads: () => readonly QuiltThread[];
  eventsFile: (threadId: string) => string;
  // How many threads the Inbox has, or undefined when that can't be told yet
  // (Runner.inboxCount, which "or if inbox empties" goes by too).
  inboxCount: () => number | undefined;
  // Since the last key press or mouse move (presence.ts), if it can be read.
  idleMs: () => Promise<number | undefined>;
  // When each finished task was closed.
  tasksDone: () => readonly string[];
  publish: (n: Notification) => void;
};

// quilt.json. A newer runner's keeps whatever this one doesn't know, and so
// does a square of someone else's.
type Ledger = { version: number; threads: number; days: Record<string, number>; scanned?: true; second?: Second; squares: Record<string, unknown> };

// The second quilt's own counts, all from `since`, when it opened.
type Second = {
  since: string;
  scheduleRuns: number;
  // Each thread's messages from the user, until one has a hundred.
  messages: Record<string, number>;
  // The last day the user did anything here: a whole one missed is a day off.
  lastActive: string;
};

const INBOX_SLEEPER = 'quilt';

export class Quilt {
  private deps: QuiltDeps;
  // Undefined until the app first asks: only it knows how many threads there
  // are across every runner, and what's earned by then is past.
  private ledger?: Ledger;
  private countGiven = 0;
  private wasOn: boolean;
  private known = new Set<string>();
  private inboxWatch = NEW_WATCH;
  private workTimer?: TimerHandle;
  private inboxTimer?: TimerHandle;
  private scanTimer?: TimerHandle;
  private scan?: Promise<void>;
  private stopped = false;
  // A count went up since the ledger was last saved.
  private unsaved = false;
  // The last day the user started a thread on another computer.
  private elsewhere?: string;
  // `gh pr merge`s an agent has under way, by thread and call.
  private merging = new Set<string>();

  constructor(deps: QuiltDeps) {
    this.deps = deps;
    this.wasOn = deps.on();
    this.ledger = this.read();
  }

  // Once the runner is up: finishes a look through old events that was cut short.
  start(): void {
    this.scanTimer = this.deps.clock.setTimeout(() => this.startScan(), SCAN_AFTER_START_MS);
  }

  stop(): void {
    this.stopped = true;
    this.workTimer?.cancel();
    this.inboxTimer?.cancel();
    this.scanTimer?.cancel();
  }

  // The look through old events under way, for tests.
  async scanned(): Promise<void> {
    await this.scan;
  }

  // ---- what the app asks

  answer(count?: number): QuiltAnswer {
    this.countGiven = Math.max(this.countGiven, count ?? 0);
    this.heedSwitch();
    if (!this.deps.on()) return { on: false };
    const { answer, changed } = this.work();
    if (changed) this.tell(answer);
    return answer;
  }

  mark(move: 'show' | 'see', ids: readonly string[]): QuiltAnswer {
    if (!this.deps.on()) return { on: false };
    const now = this.isoNow();
    const { answer, changed } = this.work(() => ids.filter((id) => SQUARES.includes(id) && this.move(id, move, now)).length > 0);
    if (changed) this.tell(answer);
    return answer;
  }

  // ---- what the runner says

  hear(n: Notification): void {
    this.guard('a change', () => {
      switch (n.method) {
        case 'thread.event': {
          const e = n.params.event as PersistedEventLike;
          if (fromAway(e)) this.earnNow('away');
          else if (writesPlugin(e)) this.earnNow('plugin');
          this.hearForSecond(n.params.threadId, e);
          return;
        }
        case 'thread.updated':
          if (!this.known.has(n.params.thread.id)) this.workSoon();
          this.lookAtInboxSoon();
          return;
        case 'remoteThreads.updated':
          this.lookAtInboxSoon();
          this.lookElsewhere(n.params);
          return;
        case 'tasks.updated':
          if (!this.isEarned('tasks-100')) this.workSoon();
          return;
        case 'artifacts.visibilityChanged':
          if (n.params.visibility === 'public') this.happened('shared');
          return;
        case 'accounts.updated':
          if (!this.isEarned('allowance') && n.params.accounts.some((a) => weekIsGone(a, this.deps.clock.now()))) this.earnNow('allowance');
          return;
        case 'settings.updated':
          this.heedSwitch();
          return;
        default:
      }
    });
  }

  happened(what: QuiltMoment): void {
    this.guard(what, () => this.earnNow(what));
  }

  hearActivity(a: ThreadActivity): void {
    this.guard('a turn', () => {
      if (a.kind === 'turn.start' && !this.isEarned('at-once-10') && this.isLive()) {
        const running = this.deps.threads().filter((t) => t.status === 'running' || t.status === 'starting');
        if (running.length >= AT_ONCE) this.earnNow('at-once-10');
      }
      if (a.kind !== 'turn.end') return;
      this.workSoon();
      if (a.outcome === 'completed') void this.checkAsleep().catch((e: unknown) => this.failed('the hours asleep', e));
    });
  }

  // ---- the second quilt's

  // Every event of every thread comes through, so what it is comes first.
  private hearForSecond(threadId: string, e: PersistedEventLike): void {
    if (e.type === 'user.message') {
      if (e.origin === 'schedule') {
        if (e.scheduleId && !this.isEarned('schedules-100')) this.count((s) => void (s.scheduleRuns += 1));
      } else if (fromMike(e.text, e)) {
        this.noteActive();
        if (!this.isEarned('messages-100')) this.count((s) => void (s.messages[threadId] = (s.messages[threadId] ?? 0) + 1));
      }
    } else if (e.type === 'turn.completed') {
      if (e.outcome === 'completed' && e.durationMs >= LONG_TURN_MS) this.earnNow('long-turn');
    } else if (e.type === 'tool.call') {
      if (!this.isEarned('merged') && mergesPr(e.input.command)) this.merging.add(`${threadId} ${e.itemId}`);
    } else if (e.type === 'tool.result') {
      if (this.merging.delete(`${threadId} ${e.itemId}`) && e.ok) this.earnNow('merged');
    }
  }

  // Lost if the runner stops within the couple of seconds before it's saved.
  private count(add: (second: Second) => void): void {
    if (!this.isLive() || !this.ledger?.second) return;
    add(this.ledger.second);
    this.unsaved = true;
    this.workSoon();
  }

  // The user did something today, here or on another computer.
  private noteActive(): void {
    const second = this.ledger?.second;
    const today = dayOf(this.deps.clock.now());
    if (!second || second.lastActive === today || !this.isLive()) return;
    const { answer, changed } = this.work(() => {
      const dayOff = second.lastActive < previousDay(today);
      second.lastActive = today;
      return dayOff && this.move(own('day-off'), 'earn', this.isoNow());
    });
    if (changed) this.tell(answer);
  }

  // Threads the user started today on another of their computers, which a
  // cloud box isn't.
  private lookElsewhere(remote: RemoteThreads): void {
    const second = this.ledger?.second;
    const now = this.deps.clock.now();
    const today = dayOf(now);
    if (!second || this.elsewhere === today || !this.isLive()) return;
    const midnight = new Date(new Date(now).setHours(0, 0, 0, 0)).toISOString();
    const from = midnight > second.since ? midnight : second.since;
    const boxes = new Set(remote.runners.filter((r) => r.box).map((r) => r.id));
    if (!remote.threads.some((t) => t.createdAt >= from && !t.startedBy && !boxes.has(t.runnerId))) return;
    this.elsewhere = today;
    this.noteActive();
    this.workSoon();
  }

  // ---- earning

  private isLive(): boolean {
    return !this.stopped && this.ledger !== undefined && this.deps.on();
  }

  private isEarned(name: string): boolean {
    return this.square(own(name)) !== undefined;
  }

  // Cheap checks first: this runs on every event of every thread.
  private earnNow(name: string): void {
    if (this.isEarned(name) || !this.isLive()) return;
    const { answer, changed } = this.work(() => this.move(own(name), 'earn', this.isoNow()));
    if (changed) this.tell(answer);
  }

  private async checkAsleep(): Promise<void> {
    if (this.isEarned('asleep') || new Date(this.deps.clock.now()).getHours() >= NIGHT_ENDS || !this.isLive()) return;
    const idle = await this.deps.idleMs();
    if (idle !== undefined && idle >= UNTOUCHED_MS) this.earnNow('asleep');
  }

  private lookAtInboxSoon(): void {
    if (this.inboxTimer || this.isEarned('inbox') || !this.isLive()) return;
    this.lookAtInboxIn(INBOX_LOOK_AFTER_MS);
  }

  private lookAtInboxIn(ms: number): void {
    this.inboxTimer = this.deps.clock.setTimeout(() => {
      this.inboxTimer = undefined;
      this.guard('the Inbox', () => this.lookAtInbox());
    }, ms);
  }

  // The same steps as "or if inbox empties", with the quilt as the one thing
  // waiting for it.
  private lookAtInbox(): void {
    if (this.isEarned('inbox') || !this.isLive()) return;
    const now = this.deps.clock.now();
    const step = inboxStep(this.inboxWatch, { now, count: this.deps.inboxCount(), sleepers: [{ id: INBOX_SLEEPER }] });
    this.inboxWatch = step.watch;
    if (step.wake) this.earnNow('inbox');
    else if (step.recheckAt !== undefined) this.lookAtInboxIn(Math.max(0, step.recheckAt - now));
  }

  private workSoon(): void {
    if (this.workTimer || !this.isLive()) return;
    this.workTimer = this.deps.clock.setTimeout(() => {
      this.workTimer = undefined;
      this.guard('the squares', () => {
        if (!this.isLive()) return;
        const { answer, changed } = this.work();
        if (changed) this.tell(answer);
      });
    }, WORK_AFTER_MS);
  }

  private heedSwitch(): void {
    const on = this.deps.on();
    if (this.stopped || on === this.wasOn) return;
    this.wasOn = on;
    // Days it was off for weren't days off.
    if (on && this.ledger?.second) this.ledger.second.lastActive = dayOf(this.deps.clock.now());
    if (!on) this.tell({ on: false });
    // Nobody has asked, so there's no app to tell and no count to start from.
    else if (this.ledger || this.countGiven) {
      this.tell(this.work().answer);
      this.startScan();
    }
  }

  // Works everything out, keeps it, and says whether a square moved. `also`
  // is a move of its own to make on the way.
  private work(also?: () => boolean): { answer: QuiltAnswer; changed: boolean } {
    const first = this.ledger === undefined;
    const ledger = (this.ledger ??= { version: 1, threads: 0, days: {}, squares: {} });
    const before = JSON.stringify(ledger);
    const second = (ledger.second ??= { since: this.isoNow(), scheduleRuns: 0, messages: {}, lastActive: dayOf(this.deps.clock.now()) });
    const threads = this.deps.threads();
    this.known = new Set(threads.map((t) => t.id));
    const w = workOut({
      threads,
      now: this.deps.clock.now(),
      countGiven: Math.max(ledger.threads, this.countGiven),
      days: ledger.days,
      second: {
        since: second.since,
        scheduleRuns: second.scheduleRuns,
        messages: Math.max(0, ...Object.values(second.messages)),
        tasksDone: this.isEarned('tasks-100') ? [] : this.deps.tasksDone(),
      },
    });
    if (this.elsewhere && w.days[this.elsewhere]) w.earned.set(own('two-computers'), this.isoNow());
    ledger.threads = w.stats.threads;
    ledger.days = w.days;
    const now = this.isoNow();
    const reached = THREAD_COUNTS.map(threadSquare).filter((id) => w.earned.has(id) || this.square(id));
    const top = reached.pop();
    let changed = false;
    for (const [id, at] of w.earned) changed = this.move(id, first && id !== top ? 'earnQuietly' : 'earn', at) || changed;
    // Only the highest count is left to celebrate.
    for (const id of reached) changed = this.move(id, 'see', now) || changed;
    changed = also?.() || changed;
    // Earned, so there's nothing left to count them for.
    if (this.isEarned('messages-100')) second.messages = {};
    if (this.unsaved || JSON.stringify(ledger) !== before) this.save();
    if (first) this.startScan();
    const squares = SQUARES.map((id) => {
      const s = this.square(id);
      const progress = s ? undefined : w.progress.get(id);
      return { id, ...(s ? { at: s.at, ...(s.shownAt ? { shownAt: s.shownAt } : {}), ...(s.seenAt ? { seenAt: s.seenAt } : {}) } : {}), ...(progress ? { progress } : {}) };
    });
    return { answer: { on: true, squares, stats: w.stats }, changed };
  }

  private square(id: string): Square | undefined {
    const s = this.ledger?.squares[id] as Square | undefined;
    return s && typeof s === 'object' && typeof s.at === 'string' ? s : undefined;
  }

  private move(id: string, move: Move, at: string): boolean {
    const next = moveSquare(this.square(id), move, at, this.isoNow());
    if (!next || !this.ledger) return false;
    this.ledger.squares[id] = next;
    return true;
  }

  // ---- old events, once

  private startScan(): void {
    if (this.scan || !this.isLive() || this.ledger?.scanned) return;
    this.scan = this.runScan()
      .catch((e: unknown) => this.failed('old events', e))
      .finally(() => {
        this.scan = undefined;
      });
  }

  private async runScan(): Promise<void> {
    const began = this.deps.clock.now();
    const files = this.deps.threads().filter((t) => !t.sample).map((t) => ({ file: this.deps.eventsFile(t.id), createdAt: t.createdAt }));
    const found = await findFirsts(files, () => !this.isLive());
    if (!found || !this.isLive() || !this.ledger) return;
    this.ledger.scanned = true;
    const { answer, changed } = this.work(() => {
      const away = found.away !== undefined && this.move(own('away'), 'earnQuietly', found.away);
      const plugin = found.plugin !== undefined && this.move(own('plugin'), 'earnQuietly', found.plugin);
      return away || plugin;
    });
    this.save();
    this.deps.log.info('quilt: looked through old events', { threads: files.length, ms: this.deps.clock.now() - began, found: Object.keys(found) });
    if (changed) this.tell(answer);
  }

  // ---- the file, and the rest

  private read(): Ledger | undefined {
    let text: string;
    try {
      text = fs.readFileSync(this.deps.file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.failed('quilt.json', e);
      return undefined;
    }
    try {
      const raw = JSON.parse(text) as Partial<Ledger> | null;
      if (!isMap(raw) || !isMap(raw.squares)) throw new Error('not a ledger');
      const days = Object.entries(isMap(raw.days) ? raw.days : {}).filter((d): d is [string, number] => /^\d{4}-\d{2}-\d{2}$/.test(d[0]) && typeof d[1] === 'number' && d[1] > 0);
      const second = readSecond(raw.second);
      const ledger = { ...raw, version: raw.version ?? 1, threads: typeof raw.threads === 'number' ? raw.threads : 0, days: Object.fromEntries(days), squares: raw.squares };
      if (second) return { ...ledger, second };
      delete ledger.second;
      return ledger;
    } catch (e) {
      // Kept to look at: what was earned may still be read out of it.
      this.failed('quilt.json', e);
      try {
        fs.renameSync(this.deps.file, `${this.deps.file}.unreadable-${this.deps.clock.now()}`);
      } catch (moveError) {
        this.failed('quilt.json', moveError);
      }
      return undefined;
    }
  }

  private save(): void {
    try {
      atomicWriteFileSync(this.deps.file, `${JSON.stringify(this.ledger, null, 1)}\n`);
      this.unsaved = false;
    } catch (e) {
      this.failed('saving quilt.json', e);
    }
  }

  private tell(params: QuiltAnswer): void {
    if (!this.stopped) this.deps.publish({ method: 'quilt.updated', params });
  }

  private isoNow(): string {
    return new Date(this.deps.clock.now()).toISOString();
  }

  private guard(what: string, fn: () => void): void {
    if (this.stopped) return;
    try {
      fn();
    } catch (e) {
      this.failed(what, e);
    }
  }

  private failed(what: string, e: unknown): void {
    this.deps.log.error(`quilt: ${what} failed`, { error: String(e) });
  }
}

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// Undefined for one that can't be read, which opens the second quilt again.
function readSecond(v: unknown): Second | undefined {
  if (!isMap(v) || typeof v.since !== 'string' || !Number.isFinite(Date.parse(v.since))) return undefined;
  const messages = Object.entries(isMap(v.messages) ? v.messages : {}).filter((m): m is [string, number] => typeof m[1] === 'number' && m[1] > 0);
  return {
    ...v,
    since: v.since,
    scheduleRuns: typeof v.scheduleRuns === 'number' ? v.scheduleRuns : 0,
    messages: Object.fromEntries(messages),
    lastActive: typeof v.lastActive === 'string' ? v.lastActive : dayOf(Date.parse(v.since)),
  };
}

// `gh pr merge` run as a command, not quoted in one, and merging now rather
// than once its checks pass.
function mergesPr(command: unknown): boolean {
  if (typeof command !== 'string') return false;
  const run = /(?:^|[;&|(\n])\s*(?:\w+=\S*\s+)*gh\s+pr\s+merge\b([^;&|\n]*)/.exec(command);
  return run !== null && !/--(?:disable-)?auto\b|--help\b/.test(run[1]!);
}

type PersistedEventLike = Parameters<typeof fromAway>[0];

// A login whose weekly allowance reads as gone, in the week it's for.
function weekIsGone(a: Account, now: number): boolean {
  if (!a.usage || a.usage.stale) return false;
  return a.usage.windows.some((w) => w.kind === 'weekly' && w.remainingPercent < 1 && !(w.resetsAt && Date.parse(w.resetsAt) <= now));
}

const bad = (message: string) => new RpcError(ErrorCode.badParams, message);

export function quiltMethods(quilt: Quilt): Record<string, (p: Record<string, unknown>) => QuiltAnswer> {
  const mark = (move: 'show' | 'see') => (p: Record<string, unknown>) => {
    if (!Array.isArray(p.ids)) throw bad('ids is the list of squares.');
    return quilt.mark(move, p.ids.filter((id): id is string => typeof id === 'string'));
  };
  return {
    'quilt.get': (p) => {
      if (p.threads !== undefined && !(Number.isSafeInteger(p.threads) && (p.threads as number) >= 0)) throw bad('threads is how many there are.');
      return quilt.answer(p.threads as number | undefined);
    },
    'quilt.shown': mark('show'),
    'quilt.seen': mark('see'),
  };
}
