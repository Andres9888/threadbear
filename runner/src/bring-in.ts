// Starting a thread that brings Mike's releases into someone's fork
// (docs/setup-and-updates.md section 2.3, "Bringing them in by itself").
//
// Mike, 6 Nov 2026: rather than a banner or a nag, a fork's runner starts a
// thread every so often (every 5 days unless runner.json's
// `releases.bringIn` says otherwise) when there's a release main doesn't
// have. The thread does the merge in its own worktree and runs the checks
// (docs/bringing-in-updates.md), so it reaches the inbox with one question:
// land it? Asking before landing stays the rule.
//
// What keeps it from being annoying:
// - only when a release is waiting, so a quiet week starts nothing;
// - never more than one: while the last one is still open (not archived),
//   a newer release goes to that thread as a message, on the same timer,
//   rather than starting another;
// - a release with a commit Mike marked `Important:` doesn't wait for the
//   timer (unless it's off).
//
// One thread per release (22 Dec 2026: a fork had nine for one release, one
// from the timer and one for each press of Bring Them In while it waited
// for its checks). Whoever starts it, the timer or a press, it's kept in
// bring-in.json, and the next press for that release opens it, archived or
// not: what the owner already said there, a yes to landing too, still stands.
//
// The timer starts the first time this runs, so turning it on (or bringing
// in the release that has it) doesn't start a thread straight away.
import fs from 'node:fs';
import path from 'node:path';
import type { Clock } from './clock.ts';
import type { Logger } from './log.ts';
import type { UpstreamRelease, UpstreamStatus } from './upstream.ts';
import type { Runner } from './runner.ts';
import type { ThreadSummary } from './protocol.ts';
import { ErrorCode, RpcError } from './protocol.ts';
import { atomicWriteFileSync } from './fsutil.ts';

export const DEFAULT_BRING_IN_DAYS = 5;
const DAY_MS = 24 * 60 * 60_000;

// runner.json `releases.bringIn`: every so many days, only for important
// releases, or never.
export type BringInSetting = number | 'important' | 'off';

export function parseBringIn(v: unknown): BringInSetting | undefined {
  if (v === 'important' || v === 'off') return v;
  if (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 365) return v;
  return undefined;
}

type State = {
  // When the clock last started: a thread started or messaged, or this
  // first ran.
  since: string;
  threadId?: string;
  // The release that thread was last asked to bring in.
  tag?: string;
  // It was only asked to talk that release through (Let's Discuss).
  discuss?: true;
  // The threads on releases asked for before that one, by tag.
  earlier?: Record<string, OnRelease>;
  // Important commits already acted on, so each starts at most one thread.
  important?: string[];
};

type OnRelease = { threadId: string; discuss?: true };

// moving: a draining runner still has it, or died with it, so it's here in
// a moment.
type ThreadPlace = 'open' | 'archived' | 'moving';

export type ReleaseAsk = { tag: string; discuss: boolean };

// The release a new thread's first message asks for, when it's the words
// Bring Them In or Let's Discuss sends (desktop/core/src/updates.rs,
// bring_in_prompt and discuss_prompt). Read from the words, not a field, so
// it holds for an app from before this too.
export function releaseAsked(text: string): ReleaseAsk | undefined {
  const bring = /^Bring in Mike's release (release\/\d{4}-\d{2}-\d{2}) \(\d+ new changes?\) to this copy of Threadbear\./.exec(text);
  if (bring) return { tag: bring[1], discuss: false };
  const discuss = /^Mike's release (release\/\d{4}-\d{2}-\d{2}) has \d+ new changes? for this copy of Threadbear\. Before bringing any of it in/.exec(text);
  return discuss ? { tag: discuss[1], discuss: true } : undefined;
}

// BringIn's reach into the runner's threads, and a draining runner's.
export function releaseThreads(
  runner: Pick<Runner, 'has' | 'get' | 'update' | 'send'>,
  peers?: { owns(threadId: string): boolean; isArriving(threadId: string): boolean; notHereYet(threadId: string): RpcError | undefined; summaries(include: ('inbox' | 'snoozed' | 'archived')[]): ThreadSummary[] },
): Pick<BringInDeps, 'place' | 'notHereYet' | 'show' | 'send'> {
  return {
    notHereYet: (id) => peers?.notHereYet(id),
    place: (id) => {
      if (runner.has(id)) return runner.get(id).archivedAt ? 'archived' : 'open';
      return peers?.owns(id) || peers?.isArriving(id) ? 'moving' : undefined;
    },
    show: (id) => {
      if (!runner.has(id)) return peers?.summaries(['inbox', 'snoozed', 'archived']).find((t) => t.id === id);
      if (runner.get(id).archivedAt) runner.update({ threadId: id, archived: false });
      return runner.get(id);
    },
    // The runner's, though shown as typed: it doesn't lift outside content's
    // hold (runner/outside.ts). The owner's own press is his.
    send: (id, text, asOwner) => void runner.send(id, text, [], asOwner ? { queue: true } : { queue: true, notOwner: true, mikesAct: true }),
  };
}

export type BringInDeps = {
  home: string;
  clock: Clock;
  log: Logger;
  setting: () => BringInSetting;
  // Starts the thread; returns its id.
  start: (r: { text: string; title: string; why: string }) => string;
  // Where a thread is now; undefined once it's deleted.
  place: (threadId: string) => ThreadPlace | undefined;
  // Why a moving one can't be reached: soon here, or only after a restart.
  notHereYet?: (threadId: string) => RpcError | undefined;
  // Its summary for the app to open, taken out of the archive first.
  show: (threadId: string) => ThreadSummary | undefined;
  // Queues a message to it: the runner's own, or the owner's with `asOwner`.
  send: (threadId: string, text: string, asOwner?: boolean) => void;
  // A Bring Them In or Let's Discuss thread someone started themselves
  // that's still open, so the timer doesn't start a second one beside it.
  openByHand?: () => string | undefined;
};

export class BringIn {
  private readonly deps: BringInDeps;
  // The last press still being answered, by release: the next one waits for it.
  private readonly starting = new Map<string, Promise<{ thread: ThreadSummary }>>();

  // What couldn't be saved yet: a full disk mustn't make a second thread or
  // send a go-ahead twice.
  private unsaved?: State;

  constructor(deps: BringInDeps) {
    this.deps = deps;
  }

  private file(): string {
    return path.join(this.deps.home, 'runner', 'bring-in.json');
  }

  private read(): State | undefined {
    if (this.unsaved) return this.unsaved;
    try {
      const s = JSON.parse(fs.readFileSync(this.file(), 'utf8')) as State;
      return typeof s.since === 'string' ? s : undefined;
    } catch {
      return undefined;
    }
  }

  private write(s: State): void {
    this.unsaved = s;
    this.save();
  }

  private save(): void {
    if (!this.unsaved) return;
    try {
      atomicWriteFileSync(this.file(), JSON.stringify(this.unsaved, null, 2) + '\n');
      this.unsaved = undefined;
    } catch (e) {
      this.deps.log.error("couldn't save which thread is on a release", { error: String(e) });
    }
  }

  private threadOn(s: State | undefined, tag: string): OnRelease | undefined {
    if (s?.threadId && s.tag === tag) return { threadId: s.threadId, ...(s.discuss ? { discuss: true as const } : {}) };
    return s?.earlier?.[tag];
  }

  // `earlier` for a state about to name `tag`: the one it names now joins it,
  // and deleted threads leave.
  private earlierThan(s: State | undefined, tag: string): Pick<State, 'earlier'> {
    const all = { ...s?.earlier };
    const now = s?.tag ? this.threadOn(s, s.tag) : undefined;
    if (s?.tag && now) all[s.tag] = now;
    delete all[tag];
    const kept = Object.entries(all).filter(([, t]) => this.deps.place(t.threadId));
    return { earlier: kept.length ? Object.fromEntries(kept) : undefined };
  }

  // Bring Them In or Let's Discuss was pressed: the thread already on that
  // release, or else the one `make` starts.
  pressed(ask: ReleaseAsk, text: string, make: () => Promise<{ thread: ThreadSummary }>): Promise<{ thread: ThreadSummary }> {
    // In turn, not sharing the first one's answer: a Bring Them In behind a
    // Let's Discuss still has its go-ahead to give, and one behind a press
    // that failed makes the thread itself.
    const before = this.starting.get(ask.tag)?.catch(() => undefined);
    const made = (before ? before.then(() => this.openOrMake(ask, text, make)) : this.openOrMake(ask, text, make)).finally(() => {
      if (this.starting.get(ask.tag) === made) this.starting.delete(ask.tag);
    });
    this.starting.set(ask.tag, made);
    return made;
  }

  // Why a moving thread can't be shown or told now. One given up on says so:
  // only a restart brings it here.
  private notHere(threadId: string): RpcError {
    return this.deps.notHereYet?.(threadId) ?? new RpcError(ErrorCode.busy, 'The thread on this release is moving to the updated runner. Try again in a moment.');
  }

  private async openOrMake(ask: ReleaseAsk, text: string, make: () => Promise<{ thread: ThreadSummary }>): Promise<{ thread: ThreadSummary }> {
    this.save();
    const s = this.read();
    const on = this.threadOn(s, ask.tag);
    const place = on && this.deps.place(on.threadId);
    if (s && on && place) {
      const goAhead = on.discuss === true && !ask.discuss;
      // One that's moving can't be told anything yet.
      if (goAhead && place === 'moving') throw this.notHere(on.threadId);
      if (goAhead) {
        // It only talked the release through: this press is the go-ahead to work on it.
        this.deps.send(on.threadId, text, true);
        if (s.tag === ask.tag) this.write({ ...s, discuss: undefined });
        else this.write({ ...s, earlier: { ...s.earlier, [ask.tag]: { threadId: on.threadId } } });
      }
      const thread = this.deps.show(on.threadId);
      if (!thread) throw this.notHere(on.threadId);
      this.deps.log.info('opened the thread already on a release', { threadId: on.threadId, tag: ask.tag });
      return { thread };
    }
    const made = await make();
    // Read again: a press for another release may have finished meanwhile.
    const now = this.read();
    this.write({ ...now, ...this.earlierThan(now, ask.tag), since: new Date(this.deps.clock.now()).toISOString(), threadId: made.thread.id, tag: ask.tag, discuss: ask.discuss ? true : undefined });
    return made;
  }

  // After each release check (upstream.ts onChecked). Returns what it did,
  // for the tests and the log.
  consider(up: UpstreamStatus): 'off' | 'nothing' | 'waiting' | 'started' | 'sent' {
    const setting = this.deps.setting();
    if (setting === 'off') return 'off';
    const now = this.deps.clock.now();
    this.save();
    let s = this.read();
    if (!s) {
      // The first time: the timer starts now. An important release that's
      // already waiting still goes ahead below.
      s = { since: new Date(now).toISOString() };
      this.write(s);
    }
    const r = up.state === 'available' ? up.release : undefined;
    if (!r || r.changes <= 0) return 'nothing';
    // A press is starting one now.
    if (this.starting.size) return 'waiting';
    const seen = new Set(s.important ?? []);
    const fresh = (r.important ?? []).filter((i) => !seen.has(i.commit));
    const due = fresh.length > 0 || (typeof setting === 'number' && now - Date.parse(s.since) >= setting * DAY_MS);
    if (!due) return 'waiting';

    const important = [...seen, ...fresh.map((i) => i.commit)];
    let place = s.threadId ? this.deps.place(s.threadId) : undefined;
    if (place === 'moving') return 'waiting';
    if (s.threadId && place === 'archived' && s.tag === r.tag) {
      // Put away with the release still not in: a reminder there, which
      // brings it back, not another thread.
      this.deps.send(s.threadId, reminder(r, fresh));
      this.write({ ...s, since: new Date(now).toISOString(), important });
      this.deps.log.info('reminded the thread on a release', { threadId: s.threadId, tag: r.tag });
      return 'sent';
    }
    if (place !== 'open') {
      const byHand = this.deps.openByHand?.();
      if (byHand) {
        s = { ...s, ...this.earlierThan(s, r.tag), threadId: byHand, tag: undefined, discuss: undefined };
        place = this.deps.place(byHand);
      }
    }
    if (s.threadId && place === 'open') {
      // Already asked about this release: nothing new to say.
      if (s.tag === r.tag && !fresh.length) return 'waiting';
      this.deps.send(s.threadId, followUp(r, fresh));
      // Still only discussing it: this message is no go-ahead.
      this.write({ ...s, ...this.earlierThan(s, r.tag), since: new Date(now).toISOString(), tag: r.tag, important });
      this.deps.log.info('told the bring-in thread about a newer release', { threadId: s.threadId, tag: r.tag });
      return 'sent';
    }
    const threadId = this.deps.start({ text: firstMessage(r, fresh, setting), title: title(r, fresh), why: fresh.length ? "an important release from Mike" : "Mike's new releases" });
    this.write({ ...this.earlierThan(s, r.tag), since: new Date(now).toISOString(), threadId, tag: r.tag, important });
    this.deps.log.info('started a thread to bring in a release', { threadId, tag: r.tag, important: fresh.length });
    return 'started';
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// A release's day on this Mac, "6 Nov": from when it was tagged. The tag's
// name is the day on Mike's runner in Perth, which was "tomorrow" all
// afternoon in California (Wayne, 14 Nov 2026), so the name is only the
// fallback, for a release with no date.
export function releaseDay(tag: string, date?: string): string {
  const at = date ? new Date(date) : undefined;
  if (at && !Number.isNaN(at.getTime())) return `${at.getDate()} ${MONTHS[at.getMonth()]}`;
  const m = /(\d{4})-(\d{2})-(\d{2})$/.exec(tag);
  return m && Number(m[2]) >= 1 && Number(m[2]) <= 12 ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}` : tag;
}

function title(r: UpstreamRelease, fresh: { why: string }[]): string {
  const day = releaseDay(r.tag, r.date);
  return fresh.length ? `Important update from Mike (${day})` : `Bring in Mike's release of ${day}`;
}

function importantLines(fresh: { why: string }[]): string {
  // The same words on several commits (a fix and its follow-ups) once.
  return [...new Set(fresh.map((i) => i.why))].map((w) => `- ${w}`).join('\n');
}

function changes(r: UpstreamRelease): string {
  return `${r.changes} change${r.changes === 1 ? '' : 's'}`;
}

function firstMessage(r: UpstreamRelease, fresh: { why: string }[], setting: BringInSetting): string {
  const why = fresh.length
    ? `Mike marked part of it important, so this didn't wait for the usual timer:\n${importantLines(fresh)}\n\n`
    : '';
  const how = setting === 'important'
    ? 'This runner only starts these for releases Mike marks important'
    : `This runner starts one of these every ${setting} day${setting === 1 ? '' : 's'} when there's a release waiting`;
  return `Mike's release ${r.tag} has ${changes(r)} this copy doesn't have yet. ${why}Bring it in: follow docs/bringing-in-updates.md. Work out the merge of its commit ${r.commit} (the one its signature was checked for) with scripts/merge-preview.sh, without checking anything out, then tell me in a few lines what it brings and how you'd settle anything that clashes with my changes, and ask. Run nothing from it until I say go: don't check it out, install, build or run its checks or tests (no ./check.sh, no npm ci). Once I say go, merge it in this thread's worktree, run the checks and land. This thread runs on this install's default mode, so a step that mode asks about waits for my yes on a card. If it clashes in a way you can't settle, ask me which I'd rather have.

${how} (runner.json \`releases.bringIn\`, or Settings › General › Updates from Mike). If I say I don't want these, change that setting for me.`;
}

function followUp(r: UpstreamRelease, fresh: { why: string }[]): string {
  const why = fresh.length ? ` Mike marked part of it important:\n${importantLines(fresh)}\n` : '';
  return `Mike has a newer release, ${r.tag} (${changes(r)} this copy doesn't have).${why} It includes everything in the one this thread started with. Bring in this one instead, the same way (docs/bringing-in-updates.md): work out the merge of its commit ${r.commit} without checking anything out, tell me what it brings, and run nothing from it until I say go.`;
}

function reminder(r: UpstreamRelease, fresh: { why: string }[]): string {
  const why = fresh.length ? ` Mike marked part of it important:\n${importantLines(fresh)}\n` : '';
  return `Mike's release ${r.tag} (${changes(r)}) still isn't in this copy, and this is the thread for it.${why} Carry on from where this thread got to (docs/bringing-in-updates.md, commit ${r.commit}). If I already said go for this release here, that still stands, so don't ask me again. If I haven't, run nothing from it until I do. If I said I don't want it, leave it and archive this thread.`;
}
