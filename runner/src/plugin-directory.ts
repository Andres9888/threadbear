// Other people's plugins (docs/protocol/plugins.md, "Other people's, from the
// directory"): the list, kept and asked for again now and then, looking at one,
// adding it, and newer versions of the ones you have. Nobody checks what's in
// the list, so nothing here says or suggests that anybody has.
import fs from 'node:fs';
import path from 'node:path';
import type { AgentPluginsStore, PluginFrom, PluginsListResponse, SuggestedPlugin } from './agent-plugins.ts';
import { addsOf } from './agent-plugins.ts';
import { atomicWriteFileSync } from './fsutil.ts';
import type { Logger } from './log.ts';
import { PluginDownloads, fetchBytes, type FetchBytes } from './plugin-downloads.ts';
import { listingUrl, readBlocked, readIndex, type Blocked, type Listing } from './plugin-listing.ts';
import { needsProject } from './plugin-ui.ts';
import { ErrorCode, RpcError } from './protocol.ts';

const LIST_REPO = 'mikecann/threadbear-plugins/main';
const INDEX_MAX_BYTES = 8 * 1024 * 1024;
const BLOCKED_MAX_BYTES = 1024 * 1024;
const INDEX_TIMEOUT_MS = 20_000;
/** How long the list is used before the page asks for it again. */
const FRESH_MS = 10 * 60_000;
/** The same for one that couldn't be had: a computer just woken is offline for a moment. */
const RETRY_MS = 60_000;
/** How often it's asked for with the page shut, while you have one from it. */
const CHECK_MS = 6 * 60 * 60_000;
/** A version hijacked by somebody is usually found within hours, so a new one waits this long. */
const WAIT_MS = 3 * 24 * 60 * 60_000;
const LISTED_MAX = 200;

/**
 * Where the list and the plugins' files are fetched from. Nowhere yet: the
 * list's repo isn't there, and it'll be GitHub's own host for files. `tried`
 * is for trying it out, and only ever this computer.
 */
export function directoryBase(tried: string | undefined): string | undefined {
  return tried && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(tried) ? tried : undefined;
}

export type ListedPlugin = {
  id: string;
  by: string;
  name: string;
  title?: string;
  version?: string;
  description?: string;
  adds: SuggestedPlugin['adds'];
  needsProject?: true;
  page?: Listing['page'];
  listedAt: number;
  url: string;
};

export type PluginDirectoryDeps = {
  home: string;
  log: Logger;
  store: Pick<AgentPluginsStore, 'describeListed' | 'addListed' | 'offer' | 'fromDirectory' | 'heard'>;
  /** Whether plugins may add things you see here (the `plugins` experiment). */
  on: () => boolean;
  /** Where files are fetched from, or nothing while there's no directory. */
  base: string | undefined;
  now: () => number;
  get?: FetchBytes;
  /** Whether a newer runner has these plugins now, so what this one was still fetching is dropped. */
  handedOver?: () => boolean;
};

const CHANGED = 'It changed on the list since it was shown. Look at it again.';

export function listedPlugin(p: Listing): ListedPlugin {
  return {
    id: p.id,
    by: p.by,
    name: p.name,
    ...(p.title ? { title: p.title } : {}),
    ...(p.version ? { version: p.version } : {}),
    ...(p.description ? { description: p.description } : {}),
    adds: addsOf(p.ui),
    ...(needsProject(p.ui) ? { needsProject: true as const } : {}),
    ...(p.page ? { page: p.page } : {}),
    listedAt: p.listedAt,
    url: listingUrl(p),
  };
}

export class PluginDirectory {
  private readonly d: PluginDirectoryDeps;
  private readonly get: FetchBytes;
  private readonly downloads: PluginDownloads;
  private readonly file: string;
  private readonly blockedFile: string;
  /** What was last heard: read from the disk only once something asks. */
  private kept?: Listing[];
  private blockedBy: Blocked = new Map();
  /** When what's blocked was last heard, this time round. */
  private blockedAt = -Infinity;
  /** When a newer version couldn't be had, by what names it. */
  private readonly failed = new Map<string, number>();
  private askedAt = -Infinity;
  private problem?: string;
  private asking?: Promise<void>;
  private settling?: Promise<void>;

  constructor(deps: PluginDirectoryDeps) {
    this.d = deps;
    this.get = deps.get ?? fetchBytes;
    this.downloads = new PluginDownloads(path.join(deps.home, 'plugin-downloads'), this.get);
    this.file = path.join(deps.home, 'plugin-directory.json');
    this.blockedFile = path.join(deps.home, 'plugin-blocked.json');
    // From the start, so one that's blocked is.
    this.blockedBy = this.last(this.blockedFile, readBlocked) ?? new Map();
  }

  private last<T>(file: string, read: (text: string) => T): T | undefined {
    try {
      return this.d.base === undefined ? undefined : read(fs.readFileSync(file, 'utf8'));
    } catch {
      // Never asked for, or not whole: it's asked for again.
      return undefined;
    }
  }

  private get plugins(): Listing[] {
    return (this.kept ??= this.last(this.file, readIndex) ?? []);
  }

  // ---- What the store asks (AgentPluginsDeps.directory) ----

  blocked(files: string, ownerId: number): string | undefined {
    return this.blockedBy.get(files) ?? this.blockedBy.get(ownerId);
  }

  standing(from: PluginFrom): { withdrawn?: string; moved?: true } {
    const p = this.plugins.find((x) => x.id === from.listing);
    if (!p) return {};
    return { ...(p.withdrawn ? { withdrawn: p.withdrawn } : {}), ...(sameHands(p, from) ? {} : { moved: true as const }) };
  }

  // ---- The list ----

  /** Those you could add, newest first. */
  listings(): Listing[] {
    if (!this.d.on()) return [];
    const have = new Set(this.d.store.fromDirectory().map((p) => p.from.listing));
    return this.plugins.filter((p) => !p.withdrawn && !this.blocked(p.key, p.ownerId) && !have.has(p.id)).sort((a, b) => b.listedAt - a.listedAt || (a.id < b.id ? -1 : 1));
  }

  /** plugins.directory: what the page shows of other people's. */
  async list(): Promise<{ listed: ListedPlugin[]; problem?: string }> {
    await this.refresh(FRESH_MS);
    return { listed: this.listings().slice(0, LISTED_MAX).map(listedPlugin), ...(this.problem ? { problem: this.problem } : {}) };
  }

  /** Every few hours while you have one from it. The runner calls this often. */
  async check(): Promise<void> {
    if (this.d.store.fromDirectory().length) await this.refresh(CHECK_MS);
    this.tidy();
  }

  private async refresh(after: number): Promise<void> {
    const { base } = this.d;
    if (base === undefined || !this.d.on() || this.over()) return;
    if (!this.asking && this.d.now() - this.askedAt >= (this.problem ? RETRY_MS : after)) this.asking = this.ask(base).finally(() => (this.asking = undefined));
    await this.asking;
    // By itself, as fetching a newer version needn't hold the page up.
    this.settling ??= this.settle(base).finally(() => (this.settling = undefined));
  }

  private async ask(base: string): Promise<void> {
    const file = (name: string, most: number) => this.get(`${base}/${LIST_REPO}/${name}`, most, AbortSignal.timeout(INDEX_TIMEOUT_MS));
    const heard = (take: () => void) => {
      const before = this.said();
      take();
      this.d.store.heard(this.said() !== before);
    };
    try {
      // First and by itself, so nothing in a list strangers fill can hold a block up.
      const blocked = await file('blocked.json', BLOCKED_MAX_BYTES);
      if (this.over()) return;
      const blockedBy = readBlocked(blocked.toString('utf8'));
      heard(() => (this.blockedBy = blockedBy));
      this.blockedAt = this.d.now();
      this.keep(this.blockedFile, blocked);
      const index = await file('index.json', INDEX_MAX_BYTES);
      if (this.over()) return;
      const plugins = readIndex(index.toString('utf8'));
      heard(() => (this.kept = plugins));
      this.keep(this.file, index);
      this.problem = undefined;
    } catch (e) {
      this.problem = `The list of other people's plugins couldn't be read: ${(e as Error).message}`;
      this.d.log.warn('plugin directory: could not ask for the list', { error: (e as Error).message });
    }
    this.askedAt = this.d.now();
  }

  // For the next start. A full disk is no reason not to use what was heard now.
  private keep(file: string, bytes: Buffer): void {
    try {
      atomicWriteFileSync(file, bytes, 0o600);
    } catch (e) {
      this.d.log.warn('plugin directory: could not keep the list', { error: (e as Error).message });
    }
  }

  // What the list says of the ones you have, to tell when that changes.
  private said(): string {
    return JSON.stringify([[...this.blockedBy], this.d.store.fromDirectory().map((p) => [p.id, this.standing(p.from)])]);
  }

  /** Fetches the newer versions that have waited long enough. Which go in is the store's to say (offer). */
  async settle(base = this.d.base): Promise<void> {
    if (base === undefined || this.over()) return;
    for (const { id, from } of this.d.store.fromDirectory()) {
      const p = this.due(id, from.files);
      if (!p) continue;
      try {
        const dir = await this.downloads.fetch(p, base);
        if (this.over()) return;
        // It may have been removed, added again, blocked or listed anew meanwhile.
        if (this.due(id, from.files)?.key === p.key) this.d.store.offer(id, dir, fromOf(p));
      } catch (e) {
        this.failed.set(p.key, this.d.now());
        this.d.log.warn('plugin directory: could not fetch a newer version', { id, error: (e as Error).message });
      }
    }
    this.tidy();
  }

  // The newer version to fetch for one you have, whose folder holds `files`.
  private due(id: string, files: string): Listing | undefined {
    const had = this.d.store.fromDirectory().find((x) => x.id === id);
    const p = had && this.plugins.find((x) => x.id === had.from.listing);
    if (!p || had.blocked || had.from.files !== files || p.key === files || p.withdrawn || this.blocked(p.key, p.ownerId) || !sameHands(p, had.from)) return undefined;
    // One this disk can't hold isn't fetched again and again.
    if (this.d.now() - (this.failed.get(p.key) ?? -Infinity) < CHECK_MS) return undefined;
    // The wait is for it to be found out, so it's over only once what's blocked
    // has been heard since: not on waking with no network.
    return this.blockedAt < p.listedAt + WAIT_MS ? undefined : p;
  }

  private over(): boolean {
    return this.d.handedOver?.() ?? false;
  }

  private tidy(): void {
    // It may have added some since that this one knows nothing of.
    if (this.over()) return;
    this.downloads.tidy(this.d.store.fromDirectory().map(({ from }) => ({ id: from.listing, key: from.files })), this.d.now());
  }

  // ---- One of them ----

  private async fetch(id: string, which?: string): Promise<{ p: Listing; dir: string }> {
    const { base } = this.d;
    if (!this.d.on() || base === undefined) throw new RpcError(ErrorCode.badParams, "There's no list of other people's plugins here.");
    const listed = () => {
      const p = this.listings().find((x) => x.id === id);
      if (!p) throw new RpcError(ErrorCode.badParams, "That plugin isn't on the list any more.");
      return p;
    };
    const p = listed();
    if (which !== undefined && which !== whichOne(p)) throw new RpcError(ErrorCode.badParams, CHANGED);
    let dir: string;
    try {
      dir = await this.downloads.fetch(p, base);
    } catch (e) {
      throw new RpcError(ErrorCode.other, `It couldn't be fetched from GitHub: ${(e as Error).message}`);
    }
    if (whichOne(listed()) !== whichOne(p)) throw new RpcError(ErrorCode.badParams, CHANGED);
    return { p, dir };
  }

  /** plugins.look: what it holds, read from its files and not from the list. */
  async look(id: string): Promise<{ found: SuggestedPlugin & { listing: ListedPlugin }; which: string }> {
    const { p, dir } = await this.fetch(id);
    return { found: { ...this.d.store.describeListed(dir), listing: listedPlugin(p) }, which: whichOne(p) };
  }

  /** plugins.addListed. */
  async add(id: string, which: string, digest: string, reach: string[], where: { projects?: string[]; everywhere?: boolean }): Promise<PluginsListResponse> {
    const { p, dir } = await this.fetch(id, which);
    return this.d.store.addListed(dir, fromOf(p), digest, reach, where);
  }
}

// The same repo with the same owner, by GitHub's own numbers: names change hands.
function sameHands(p: Listing, from: PluginFrom): boolean {
  return p.repoId === from.repoId && p.ownerId === from.ownerId;
}

// The very one that was looked at, so a yes is to nobody else's of the same name or with the same files.
const whichOne = (p: Listing) => [p.repoId, p.ownerId, p.commit, p.key].join(' ');

function fromOf(p: Listing): PluginFrom {
  return { listing: p.id, repo: p.repo, repoId: p.repoId, ownerId: p.ownerId, path: p.path, commit: p.commit, files: p.key, listedAt: p.listedAt };
}

export function pluginDirectoryMethods(d: Pick<PluginDirectory, 'list' | 'look' | 'add'>): Record<string, (p: Record<string, unknown>) => unknown> {
  const str = (p: Record<string, unknown>, key: string): string => {
    const v = p[key];
    if (typeof v !== 'string' || !v) throw new RpcError(ErrorCode.badParams, `${key} is required`);
    return v;
  };
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
  return {
    'plugins.directory': () => d.list(),
    'plugins.look': (p) => d.look(str(p, 'listing')),
    'plugins.addListed': (p) =>
      d.add(str(p, 'listing'), str(p, 'which'), str(p, 'digest'), strings(p.reach) ? p.reach : [], {
        ...(strings(p.projects) ? { projects: p.projects } : {}),
        ...(typeof p.everywhere === 'boolean' ? { everywhere: p.everywhere } : {}),
      }),
  };
}
