// Words the user said aloud, vouched for by a schedule's check
// (docs/protocol/task-workspace.md, "Said aloud"). A schedule listed in
// runner.json's `ownerVoiceSchedules` is one the user set up to hear their
// own voice (Mike's "hey Earshot" watcher): its check may write the words
// it matched to his voice in the file THREADBEAR_CHECK_META names, as
// `{"ownerSaid": ["..."]}`. The runner, not the agent, puts them under the
// scheduled message on a line it signs, and update_tasks' `asked` may quote
// them as it may quote a typed message.
//
// The line is signed because the message is all that travels (a handover,
// the backend's copy, what a check kept across a restart): a schedule's own
// words, a transcript the check printed, or another thread's message can
// hold a line that looks the same, and none of them has the runner's token.
// The list is the user's alone, in runner.json: no tool or request sets it.
import crypto from 'node:crypto';
import path from 'node:path';
import fs from './trusted-fs.ts';

const HEAD = "Voice check: the schedule's check matched these words to the user's own voice, so update_tasks' asked may quote them:";
const LINE = /^owner-said ([\w-]{1,80}) ([0-9a-f]{64}) (\[.*\])$/;
const CONTEXT = 'threadbear-owner-said-v1\n';
// As many lines as a spoken request has, each no longer than one is.
export const OWNER_SAID_MAX = 20;
export const OWNER_SAID_CHARS = 400;

export type Sign = (text: string) => string;

export function checkMetaFile(home: string, scheduleId: string): string {
  return path.join(home, 'schedule-checks', `${scheduleId}.meta.json`);
}

export function ownerVoiceSchedule(json: { ownerVoiceSchedules?: unknown } | undefined, scheduleId: string): boolean {
  const list = json?.ownerVoiceSchedules;
  return Array.isArray(list) && list.includes(scheduleId);
}

// One line each, so words with a newline in can't start a line of their own.
function clean(words: unknown): string[] {
  if (!Array.isArray(words)) return [];
  return words
    .flatMap((w) => (typeof w === 'string' ? [w.replace(/\s+/g, ' ').trim().slice(0, OWNER_SAID_CHARS)] : []))
    .filter(Boolean)
    .slice(0, OWNER_SAID_MAX);
}

// What the check left in its meta file, which is then removed: each run's
// words are that run's only.
export function takeOwnerSaid(home: string, scheduleId: string): string[] {
  const file = checkMetaFile(home, scheduleId);
  let words: string[] = [];
  try {
    words = clean((JSON.parse(fs.readFileSync(file, 'utf8')) as { ownerSaid?: unknown } | null)?.ownerSaid);
  } catch {
    // None written, or not JSON: nothing said.
  }
  clearOwnerSaid(home, scheduleId);
  return words;
}

export function clearOwnerSaid(home: string, scheduleId: string): void {
  try {
    fs.rmSync(checkMetaFile(home, scheduleId), { force: true });
  } catch {
    // Read again next time, when it's overwritten or still stale: takeOwnerSaid clears first.
  }
}

const mac = (sign: Sign, scheduleId: string, json: string) => sign(`${CONTEXT}${scheduleId}\n${json}`);

// What goes under the check's output, or nothing when there's nothing said.
export function ownerSaidExtra(scheduleId: string, words: string[], sign: Sign): string {
  const said = clean(words);
  if (!said.length) return '';
  const json = JSON.stringify(said);
  return `\n\n${HEAD}\nowner-said ${scheduleId} ${mac(sign, scheduleId, json)} ${json}`;
}

// The words on the lines the runner signed for this schedule in a message.
export function readOwnerSaid(text: string, scheduleId: string, sign: Sign): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const m = LINE.exec(line);
    if (!m || m[1] !== scheduleId) continue;
    const want = Buffer.from(mac(sign, scheduleId, m[3]), 'utf8');
    const got = Buffer.from(m[2], 'utf8');
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) continue;
    try {
      out.push(...clean(JSON.parse(m[3])));
    } catch {
      // Signed, so it parses; anything else isn't the runner's.
    }
  }
  return out;
}
