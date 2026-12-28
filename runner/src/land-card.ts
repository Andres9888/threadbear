// What the card for a landing asked for below Full access says of the branch
// (`threads.land`, docs/thread-worktrees.md "Landing from below Full access").
import { TooManyConfigs } from './format-replay.ts';
import { allEnded, CopyGitError, landingFiles, readCopy, writeAttributes, type LandingFiles } from './land-files.ts';
import { previewFormatChanges, removeSealedCopy, sealedCopy } from './worktrees.ts';

const COMMITS_SHOWN = 10;

type LandingLook = LandingFiles & {
  // The newest COMMITS_SHOWN of what's ahead, a line each (short id and
  // subject).
  commits: string[];
  format: NonNullable<Awaited<ReturnType<typeof previewFormatChanges>>>;
};

// How long a landing's look may take, all of it. A second or two for most
// repos and ten or so for a big one on a busy Mac, so past this something in
// the repo has git stuck (a fifo, say), or was put there to keep it busy.
// Tests shorten it.
export const lookLimit = { ms: 2 * 60_000 };

// The most format-config files looked up for a card, each taking git twice.
const MAX_FORMAT_CONFIGS = 200;

// Reads what landing `commit` on `base` (main) would do. All of it from a copy
// of the two that only holds what their ids mean (sealedCopy): the repo's own
// store is the thread's to write in, so there a benign commit could stand in
// under the real one's id while the card is made, and go before the landing.
// Once this returns, whatever it returns or throws and however it was stopped,
// none of its git is running and the copy is gone. `error` can go to the
// thread; `detail`, git's own words, only to the runner's log.
export async function lookAtLanding(o: {
  mainCheckout: string;
  copies: string;
  base: string;
  commit: string;
  signal?: AbortSignal;
}): Promise<{ ok: true; look: LandingLook } | { ok: false; error: string; detail?: string }> {
  const { base, commit, signal } = o;
  const copy = await sealedCopy(o.mainCheckout, o.copies, [base, commit], signal);
  if (!copy.ok) return copy;
  try {
    await writeAttributes(copy.dir, commit, signal);
    const [files, log, format] = await allEnded([
      landingFiles(copy.dir, base, commit, signal),
      readCopy(copy.dir, signal)(['log', '--oneline', '-n', String(COMMITS_SHOWN), `${base}..${commit}`]),
      previewFormatChanges(copy.dir, base, commit, { signal, maxConfigs: MAX_FORMAT_CONFIGS }),
    ]);
    if (!format) throw new CopyGitError("its format changes couldn't be read");
    return { ok: true, look: { ...files, commits: log.split('\n').filter(Boolean), format } };
  } catch (e) {
    if (e instanceof TooManyConfigs) return { ok: false, error: `${e.message}, and a card is only made for up to ${MAX_FORMAT_CONFIGS}: click Land, or switch this thread to Full access` };
    return e instanceof CopyGitError ? { ok: false, error: e.message, detail: e.detail } : { ok: false, error: "the copy couldn't be read", detail: String(e) };
  } finally {
    await removeSealedCopy(copy.dir);
  }
}

// Repo text (a file's name, a commit's subject) as the card's lists hold it.
// Whatever doesn't draw, or draws as something else, is written by name, as
// the app's own ApprovalText.shown does, and here a line break and a tab too:
// the app leaves those, and each would start what looks like the next entry.
const UNDRAWN = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]|(?! )\p{Zs}/gu;
export const cardText = (s: string): string => s.replace(UNDRAWN, (c) => `\u27e8U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}\u27e9`);

// A name in a list of them: in quotes when it has anything that could read as
// where one name ends and the next, or a "(+3 more)", begins.
export function cardName(name: string): string {
  const shown = cardText(name);
  return shown === name && /^[^\s,"'\\()]+$/.test(name) ? name : JSON.stringify(shown);
}
