// The directory's plugins as fetched (docs/protocol/plugins.md, "Fetching
// one"): each file by itself, checked before it's written, in a folder of the
// version's own that's put in place whole and never written over. Nothing is
// unpacked and nothing is run.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ListedFile, Listing } from './plugin-listing.ts';

const AT_ONCE = 6;
const TIMEOUT_MS = 60_000;
/** How long one that was only looked at is kept. */
const LOOKED_AT_MS = 24 * 60 * 60_000;
/** How long after it's fetched one may still be on its way to being used. */
const IN_USE_MS = 10 * 60_000;

/** What's at `url`, or an error: never more than `max` bytes of it, and never from anywhere else. */
export type FetchBytes = (url: string, max: number, signal: AbortSignal) => Promise<Buffer>;

export const fetchBytes: FetchBytes = async (url, max, signal) => {
  const res = await fetch(url, { redirect: 'error', signal, headers: { 'user-agent': 'threadbear' } });
  if (!res.ok || !res.body) throw new Error(`GitHub answered ${res.status}`);
  const parts: Uint8Array[] = [];
  let got = 0;
  // As it comes out, so a small answer that unpacks to a huge one stops too.
  for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
    if ((got += part.length) > max) throw new Error("it's bigger than it should be");
    parts.push(part);
  }
  return Buffer.concat(parts);
};

const sha256 = (bytes: Buffer) => crypto.createHash('sha256').update(bytes).digest('hex');

/** Whether `dir` holds these files, as listed, and nothing else. */
function holds(dir: string, files: readonly ListedFile[]): boolean {
  const left = new Map(files.map((f) => [f.path, f]));
  const walk = (rel: string): boolean =>
    fs.readdirSync(path.join(dir, rel)).every((name) => {
      const at = rel ? `${rel}/${name}` : name;
      const st = fs.lstatSync(path.join(dir, at));
      if (st.isDirectory()) return files.some((f) => f.path.startsWith(`${at}/`)) && walk(at);
      const f = left.get(at);
      if (!f || !st.isFile() || st.size !== f.size || (process.platform !== 'win32' && Boolean(st.mode & 0o111) !== Boolean(f.exec))) return false;
      left.delete(at);
      return sha256(fs.readFileSync(path.join(dir, at))) === f.sha256;
    });
  try {
    return walk('') && !left.size;
  } catch {
    return false;
  }
}

function namesIn(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

export class PluginDownloads {
  private readonly root: string;
  private readonly get: FetchBytes;
  private readonly going = new Map<string, Promise<string>>();

  constructor(root: string, get: FetchBytes = fetchBytes) {
    this.root = root;
    this.get = get;
  }

  private folder(id: string): string {
    // The owner has no `--` that a name could be taken for: a name never has one.
    return path.join(this.root, id.replace('/', '--'));
  }

  dirOf(p: Pick<Listing, 'id' | 'key'>): string {
    return path.join(this.folder(p.id), p.key);
  }

  /** The folder with this version in it, fetched from `base` unless it's there already. */
  fetch(p: Listing, base: string): Promise<string> {
    const dir = this.dirOf(p);
    const had = this.going.get(dir);
    if (had) return had;
    const going = this.fetchTo(dir, p, base).finally(() => this.going.delete(dir));
    this.going.set(dir, going);
    return going;
  }

  private async fetchTo(dir: string, p: Listing, base: string): Promise<string> {
    if (holds(dir, p.files)) {
      // Wanted again, so tidy leaves it be.
      fs.utimesSync(dir, new Date(), new Date());
      return dir;
    }
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const tmp = fs.mkdtempSync(path.join(this.root, '.new-'));
    const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(TIMEOUT_MS)]);
    const todo = [...p.files];
    const one = async (): Promise<void> => {
      for (let f = todo.shift(); f; f = todo.shift()) {
        const where = [...p.repo.split('/'), p.commit, ...(p.path ? p.path.split('/') : []), ...f.path.split('/')];
        const bytes = await this.get(`${base}/${where.map(encodeURIComponent).join('/')}`, f.size, signal);
        if (bytes.length !== f.size || sha256(bytes) !== f.sha256) throw new Error(`${f.path} isn't what was listed`);
        const at = path.join(tmp, ...f.path.split('/'));
        fs.mkdirSync(path.dirname(at), { recursive: true, mode: 0o700 });
        // Never over another: two names this disk takes for one fail here.
        fs.writeFileSync(at, bytes, { flag: 'wx', mode: f.exec ? 0o700 : 0o600 });
      }
    };
    const all = Array.from({ length: AT_ONCE }, one);
    try {
      await Promise.all(all);
      if (!holds(tmp, p.files)) throw new Error("this disk didn't keep it as it was listed");
      fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
      // One that's no longer what was listed: nothing runs from here, so it can go.
      fs.rmSync(dir, { recursive: true, force: true });
      fs.renameSync(tmp, dir);
      return dir;
    } catch (e) {
      stop.abort();
      // None of them may still be writing as it's deleted.
      await Promise.allSettled(all);
      fs.rmSync(tmp, { recursive: true, force: true });
      throw e;
    }
  }

  /**
   * Deletes all but the versions you have: other versions of those soon, and
   * one only looked at after a day.
   */
  tidy(have: readonly Pick<Listing, 'id' | 'key'>[], now: number): void {
    // By which version it is, as a folder can be reached by more than one path.
    const keep = new Set(have.map((p) => this.dirOf(p)));
    const old = (at: string, ms = LOOKED_AT_MS) => now - fs.statSync(at).mtimeMs > ms;
    for (const name of namesIn(this.root)) {
      const folder = path.join(this.root, name);
      try {
        if (name.startsWith('.new-')) {
          if (old(folder)) fs.rmSync(folder, { recursive: true, force: true });
          continue;
        }
        const versions = namesIn(folder).map((v) => path.join(folder, v));
        const added = versions.some((v) => keep.has(v));
        for (const v of versions) if (!keep.has(v) && old(v, added ? IN_USE_MS : LOOKED_AT_MS)) fs.rmSync(v, { recursive: true, force: true });
        if (!namesIn(folder).length) fs.rmdirSync(folder);
      } catch {
        // Held open, or gone already: the next time does it.
      }
    }
  }
}
