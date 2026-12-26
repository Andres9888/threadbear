// The switch for sending this computer's threads to the user's Convex, so
// agents on their other computers can search them: apart from thread search
// itself (the archiveSearch experiment), which needs no Convex. Until 24 Dec
// 2026 the one switch did both, so what a runner did then is carried over
// once, as a true or a false of its own in runner.json: with the key
// there, turning search on later never starts sending by itself.
//
// An older runner knows only archiveSearch, and leaves this key be: rolled
// back to one, it sends as it did, and the key still says what the user
// chose when this one is back.
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from './fsutil.ts';
import { peekRunnerJson, readRunnerJson, writeRunnerJson, type RunnerJson } from './config.ts';
import { openSqlite } from './sqlite.ts';

export const ARCHIVE_SHARE_EXPERIMENT = 'archiveShare';
const SEARCH = 'archiveSearch';
// As the experiment is named (experiments/archiveShare.md).
export const SHARE_NAME = "Share this computer's threads for search";
export const SHARE_REFUSED = `Sharing this computer's threads for search is the user's to switch, in Settings > Advanced > Experiments ("${SHARE_NAME}").`;
export const SHARE_OFF = `"${SHARE_NAME}" is off here (Settings > Advanced > Experiments)`;

/** The experiments with this switch said, if it isn't there: as search is on in them. Settings.update's too, so search is never turned on with it unsaid. One there that isn't true, whatever it is, is off. */
export function withShareSaid(experiments: RunnerJson['experiments']): NonNullable<RunnerJson['experiments']> {
  return experiments && Object.hasOwn(experiments, ARCHIVE_SHARE_EXPERIMENT) ? experiments : { ...experiments, [ARCHIVE_SHARE_EXPERIMENT]: experiments?.[SEARCH] === true };
}

/**
 * At a start: the switch written down, if it isn't yet. What it answers says
 * whether this computer sends, asked each time: by runner.json, or while the
 * key can't be written there (tried again at the next start), as it was at this start.
 */
export function carryShare(home: string, failed: (e: unknown) => void = () => undefined): () => boolean {
  const said = () => peekRunnerJson(home).experiments;
  const was = withShareSaid(said())[ARCHIVE_SHARE_EXPERIMENT] === true;
  if (!Object.hasOwn(said() ?? {}, ARCHIVE_SHARE_EXPERIMENT)) {
    try {
      // It has shared all along. First, so runner.json failing for a moment leaves only the switch to write at the next start.
      if (was) new ShareNote(home).tell();
      const json = readRunnerJson(home);
      writeRunnerJson(home, { ...json, experiments: withShareSaid(json.experiments) });
    } catch (e) {
      failed(e);
    }
  }
  return () => {
    const now = said();
    return now && Object.hasOwn(now, ARCHIVE_SHARE_EXPERIMENT) ? now[ARCHIVE_SHARE_EXPERIMENT] === true : was;
  };
}

/** Who asks for something only the user may: they do, by the app or a terminal of their own, and nothing a thread or the runner itself started. */
// `conn`: the connection it's asked over.
export type AskedBy = { user: boolean; conn?: number };

// `off`: the `at` Convex gave as it was told this computer doesn't share (null: it has nothing of it).
type Noted = 'none' | 'on' | 'held' | 'telling' | { off: number | null };

/**
 * What Convex was last told of whether this computer shares its threads: a
 * file beside the index, over however many restarts.
 * - none: nothing was ever sent, so Convex is never asked anything;
 * - held: sharing is on, from before the first of it is sent, and it hasn't
 *   been said yet, as a secret learned while it was off may still be there;
 * - on: said, so Convex must be told once it's off;
 * - telling: switched off, and Convex hasn't answered that it knows;
 * - off: it was told. An older runner, gone back to, sends without knowing
 *   of this file, but what it says moves Convex's `at` on from the one here.
 */
export class ShareNote {
  private file: string;
  private noted: Noted;

  constructor(home: string) {
    this.file = path.join(home, 'archive-search', 'shared');
    this.noted = this.read();
  }

  private read(): Noted {
    let text: string;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'none' : 'on';
    }
    if (text === 'held' || text === 'telling') return text;
    const at = /^off (\d+|-)$/.exec(text)?.[1];
    return at === undefined ? 'on' : { off: at === '-' ? null : Number(at) };
  }

  private write(noted: 'on' | 'held' | 'telling' | { off: number | null }): void {
    if (JSON.stringify(noted) === JSON.stringify(this.noted)) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    atomicWriteFileSync(this.file, typeof noted === 'string' ? noted : `off ${noted.off ?? '-'}`);
    this.noted = noted;
  }

  /** Whether Convex may let others find text of this computer's. */
  has(): boolean {
    return typeof this.noted === 'string' && this.noted !== 'none';
  }

  /** Whether it was ever written. */
  none(): boolean {
    return this.noted === 'none';
  }

  /** The `at` of the word that it's off, if that was the last. */
  offAt(): number | undefined {
    return typeof this.noted === 'object' ? (this.noted.off ?? undefined) : undefined;
  }

  /** Whether nothing may be said of what it holds before all of it was looked at. */
  held(): boolean {
    return this.noted === 'held';
  }

  // Sharing is on, before anything is sent: held, unless it has been on all
  // along (`on`, or still held). Any switch off seen since noted something
  // else (leave, off), or `again` says so, if that couldn't be. Throws when it can't be kept: nothing is sent then.
  add(again = false): void {
    if (again || this.noted !== 'on') this.write('held');
  }

  /** It's said to be shared: after a look that found all of it made sure of, or where it always was (carryShare). */
  tell(): void {
    this.write('on');
  }

  /** It's switched off, and Convex may still have it as shared. */
  leave(): void {
    this.write('telling');
  }

  // One that can't be written is told of again at the next start.
  off(at: number | undefined): void {
    this.write({ off: at ?? null });
  }
}

/**
 * Whether anything of this computer's was ever sent, by its index, when
 * nothing else says: an older runner notes nothing. Read here, as with
 * search off no worker has it open. One that can't be read may have: Convex
 * says so itself, and writes nothing down if it has nothing.
 */
export function sentBefore(dbFile: string): boolean {
  if (!fs.existsSync(dbFile)) return false;
  let db: ReturnType<typeof openSqlite> | undefined;
  try {
    db = openSqlite(dbFile, { readOnly: true });
    return db.prepare('SELECT 1 AS x FROM threads WHERE sent >= 0 LIMIT 1').get() !== undefined || db.prepare('SELECT 1 AS x FROM confirmed WHERE through >= 0 LIMIT 1').get() !== undefined;
  } catch {
    return true;
  } finally {
    db?.close();
  }
}
