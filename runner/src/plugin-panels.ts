// The buttons and panels a thread gets from plugins (docs/protocol/plugins.md):
// what's on for its project, a panel's rows from the plugin's script, and
// the badge, summary and showing that come with them. They go in the thread's
// summary as Actions and Panels like a patch's, so every app draws them
// already (runner/patches.ts adds them).
import fs from 'node:fs';
import path from 'node:path';
import type { ActivePluginUi } from './agent-plugins.ts';
import type { Logger } from './log.ts';
import { realpath, repoTop } from './module-scan.ts';
import { badgeCount, isInside, panelItem, summaryText, type PanelRender } from './patches.ts';
import { isLocalPath } from './platform.ts';
import { PluginReadError, type PluginEngine } from './plugin-engine.ts';
import { gitAnswer, runWords } from './plugin-host.ts';
import { projectHas, repoCheckouts } from './plugin-projects.ts';
import { commandLine, namesOwnFile, needsProject, PLUGIN_FEATURES, shownLine, type PluginContribution } from './plugin-ui.ts';
import type { Action, Panel, PanelItem } from './protocol.ts';
import { untrustedGit } from './safe-git.ts';
import { globMatch } from './plugin-words.ts';

const LIVE_MIN_MS = 20_000;
const ITEMS_KEPT = 200;
const ANSWERS_KEPT = 500;
// A read that failed isn't tried again by itself for this long at least.
const FAILED_MS = 60_000;
// Live reads going at once: threads in a hundred worktrees each have their own.
const LIVE_AT_ONCE = 2;
// How long after a button becomes something else a press of it is taken for
// one of what it was: a press says only which button, and an app on a slow
// line may not have drawn the new one.
const JUST_CHANGED_MS = 5_000;

export type PluginThread = { id: string; cwd: string; title: string; projects: string[]; /** In the inbox: live panels are read by themselves. */ live: boolean };
type Answer = { at: number; items: PanelItem[]; badge?: number; summary?: string; show: boolean; error?: string };

export type PluginPanelsDeps = {
  plugins: { activeUi(): ActivePluginUi[]; stillOn(id: string, digest: string, cwd: string): boolean; noteRead(id: string, problem: string | undefined): void };
  engine: Pick<PluginEngine, 'read' | 'stop'>;
  log: Logger;
  /** What a live read changed shows in this folder's threads. */
  changed: (cwd: string) => void;
  now?: () => number;
  platform?: NodeJS.Platform;
};

const patchOf = (p: ActivePluginUi) => `plugin:${p.id}`;
const itemId = (p: ActivePluginUi, c: PluginContribution) => `plugin.${p.id}.${c.id}`;

export class PluginPanels {
  private readonly deps: PluginPanelsDeps;
  private answers = new Map<string, Answer>();
  private reading = new Map<string, Promise<Answer>>();
  private liveNow = 0;
  private buttons = new Map<string, { does: string; since: number }>();

  constructor(deps: PluginPanelsDeps) {
    this.deps = deps;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  // The plugins on where the thread is, with what each gives there.
  private here(cwd: string): { plugin: ActivePluginUi; gives: PluginContribution[] }[] {
    const active = this.deps.plugins.activeUi();
    if (!active.length) return [];
    let names: string[] | undefined;
    const atTop = () => {
      if (names) return names;
      try {
        names = fs.readdirSync(repoTop(realpath(cwd)));
      } catch {
        names = [];
      }
      return names;
    };
    const platform = this.deps.platform ?? process.platform;
    return active
      .filter((p) => (p.everywhere ? !needsProject(p.ui) : projectHas(p.projects, cwd)))
      .map((plugin) => ({
        plugin,
        gives: plugin.ui.contributions.filter((c) => !c.off && (!c.platform || c.platform.includes(platform)) && (!c.files || atTop().some((n) => c.files!.some((g) => globMatch(g, n))))),
      }));
  }

  /** What the thread gets now. A live panel's badge and the rest are from its last read, and a new one starts when that's old. */
  forThread(t: PluginThread): { panels: Panel[]; actions: Action[]; live: boolean } {
    const panels: Panel[] = [];
    const actions: Action[] = [];
    let live = false;
    for (const { plugin, gives } of this.here(t.cwd)) {
      for (const c of gives) {
        const base = { id: itemId(plugin, c), title: c.title, patch: patchOf(plugin), ...(c.icon ? { icon: c.icon } : {}), ...(c.note ? { note: c.note } : {}) };
        if (c.kind === 'button') {
          this.noteButton(base.id, c);
          if (c.prompt !== undefined) actions.push({ ...base, kind: 'prompt', prompt: c.prompt });
          else if (c.url !== undefined) actions.push({ ...base, kind: 'url', url: c.url });
          else if (c.run) actions.push({ ...base, kind: 'command', command: commandLine(c.run) });
        } else if (c.url !== undefined) {
          panels.push({ ...base, kind: 'url', url: c.url.replaceAll('{threadId}', encodeURIComponent(t.id)) });
        } else if (c.read) {
          const key = this.key(plugin, c, t);
          const had = this.answers.get(key);
          if (c.read.live) {
            live = true;
            const every = Math.max(LIVE_MIN_MS, c.read.cacheMs, had?.error ? FAILED_MS : 0);
            if (t.live && this.liveNow < LIVE_AT_ONCE && (!had || this.now() - had.at >= every) && !this.reading.has(key)) {
              this.liveNow++;
              // readNow answers with its error, so this never fails.
              void this.read(plugin, c, t).then((a) => {
                this.liveNow--;
                const shows = (x?: Answer) => JSON.stringify([x?.badge, x?.summary, x?.show ?? true]);
                if (shows(a) !== shows(had)) this.deps.changed(t.cwd);
              });
            }
          }
          if (had && !had.show) continue;
          panels.push({ ...base, kind: 'list', ...(had?.badge ? { badge: had.badge } : {}), ...(had?.summary ? { summary: had.summary } : {}) });
        }
      }
    }
    return { panels, actions, live };
  }

  private noteButton(id: string, c: PluginContribution): { since: number } {
    const does = JSON.stringify([c.title, c.prompt, c.url, c.run]);
    let had = this.buttons.get(id);
    if (had?.does !== does) this.buttons.set(id, (had = { does, since: had ? this.now() : -Infinity }));
    return had;
  }

  has(panelId: string): boolean {
    return panelId.startsWith('plugin.');
  }

  /** Whether an action it gave still stands, as its thread's list can be some seconds old when it's pressed. */
  gives(t: Omit<PluginThread, 'live'>, action: Action): boolean {
    const found = this.here(t.cwd).flatMap(({ plugin, gives }) => gives.map((c) => ({ plugin, c }))).find(({ plugin, c }) => itemId(plugin, c) === action.id);
    if (!found) return false;
    const { plugin, c } = found;
    if (this.now() - this.noteButton(action.id, c).since < JUST_CHANGED_MS) return false;
    if (action.kind === 'command') return c.run !== undefined && commandLine(c.run) === action.command && !this.ownFile(plugin, c.run, t.cwd);
    return action.kind === 'prompt' ? c.prompt === action.prompt : c.url === action.url;
  }

  /** A panel opened: its rows, read now unless there's a fresh answer. */
  async render(t: Omit<PluginThread, 'live'>, panelId: string): Promise<PanelRender | undefined> {
    const found = this.here(t.cwd).flatMap(({ plugin, gives }) => gives.map((c) => ({ plugin, c }))).find(({ plugin, c }) => itemId(plugin, c) === panelId);
    if (!found?.c.read) return undefined;
    const had = this.answers.get(this.key(found.plugin, found.c, t));
    const fresh = had && !had.error && this.now() - had.at < found.c.read.cacheMs;
    const a = fresh ? { ...had, items: had.items.map(stillThere) } : await this.read(found.plugin, found.c, t);
    // Turned off, or changed, while it was being read.
    if (!this.deps.plugins.stillOn(found.plugin.id, found.plugin.digest, t.cwd)) return { note: 'This plugin was turned off or updated. Open the panel again.' };
    return a.error ? { note: `Couldn't fill this panel: ${a.error}` } : { items: a.items, ...(a.items.length ? {} : { note: 'Nothing to show just now.' }) };
  }

  // One answer per version, panel and folder, and per thread only for a
  // script that's told something about the thread.
  private key(p: ActivePluginUi, c: PluginContribution, t: Omit<PluginThread, 'live'>): string {
    return JSON.stringify([p.id, p.digest, c.id, t.cwd, ...(p.ui.thread.length ? [t.id, t.title, t.projects] : [])]);
  }

  private read(p: ActivePluginUi, c: PluginContribution, t: Omit<PluginThread, 'live'>): Promise<Answer> {
    const key = this.key(p, c, t);
    const going = this.reading.get(key);
    if (going) return going;
    const read = this.readNow(p, c, t).then((a) => {
      this.reading.delete(key);
      // Turned off meanwhile: that isn't a read that failed.
      if (!this.deps.plugins.stillOn(p.id, p.digest, t.cwd)) return a;
      this.answers.delete(key);
      this.answers.set(key, a);
      for (const k of this.answers.keys()) {
        if (this.answers.size <= ANSWERS_KEPT) break;
        this.answers.delete(k);
      }
      this.deps.plugins.noteRead(p.id, a.error);
      return a;
    });
    this.reading.set(key, read);
    return read;
  }

  private async readNow(p: ActivePluginUi, c: PluginContribution, t: Omit<PluginThread, 'live'>): Promise<Answer> {
    try {
      const script = p.scripts.get(c.read!.script);
      if (script === undefined) throw new PluginReadError('its script is missing');
      const thread: Record<string, unknown> = {};
      if (p.ui.thread.includes('title')) thread.title = t.title;
      if (p.ui.thread.includes('projects')) thread.projects = t.projects;
      const { value } = await this.deps.engine.read({
        owner: `${p.id}@${p.digest}`,
        script,
        ctx: { panel: c.id, thread, features: PLUGIN_FEATURES },
        still: () => this.deps.plugins.stillOn(p.id, p.digest, t.cwd),
        host: async (kind, arg, signal) => {
          const got = await this.answer(p, t.cwd, kind, arg, signal);
          // Turned off while that ran: what it found isn't the script's to have.
          if (!this.deps.plugins.stillOn(p.id, p.digest, t.cwd)) throw new Error('it was turned off');
          return got;
        },
      });
      return { at: this.now(), ...(await readAnswer(value, p.ui.links, t.cwd)) };
    } catch (e) {
      const error = shownLine((e as Error)?.message, 300) ?? 'it failed';
      this.deps.log.info('a plugin panel could not be read', { plugin: p.id, panel: c.id, error });
      return { at: this.now(), items: [], show: true, error };
    }
  }

  // The gate: what a script asks for is looked up in the list you allowed,
  // here and now, never taken from what it says.
  private async answer(p: ActivePluginUi, cwd: string, kind: 'run' | 'git', arg: string, signal: AbortSignal): Promise<unknown> {
    if (!this.deps.plugins.stillOn(p.id, p.digest, cwd)) throw new Error('it was turned off');
    if (kind === 'git') {
      if (!p.ui.git) throw new Error("reading git isn't in its reach");
      return gitAnswer(arg, { cwd, signal });
    }
    const words = Object.hasOwn(p.ui.run, arg) ? p.ui.run[arg] : undefined;
    if (!words) throw new Error(`"${shownLine(arg, 40) ?? ''}" isn't a command in its reach`);
    const own = this.ownFile(p, words, cwd);
    if (own) throw new Error(`it runs ${own}, one of the plugin's own files`);
    return runWords(words, { cwd, signal });
  }

  // From here too, not only from where the plugin was added: a worktree has
  // the plugin's folder at a path of its own.
  private ownFile(p: ActivePluginUi, words: string[], cwd: string): string | undefined {
    const top = repoTop(realpath(cwd));
    const from = repoTop(realpath(p.dir));
    const rel = path.relative(from, realpath(p.dir));
    return namesOwnFile(words, cwd, [p.dir, p.root, ...(rel && !rel.startsWith('..') ? [path.join(top, rel)] : [])]);
  }
}

// As the disk spells it, links and capitals followed: nothing if it isn't there.
function trueName(file: string): string | undefined {
  try {
    return fs.realpathSync.native(file);
  } catch {
    return undefined;
  }
}

// A row kept from before: a folder on the way to its file could be a link out by now.
function stillThere(item: PanelItem): PanelItem {
  if (item.path === undefined || trueName(item.path) === item.path) return item;
  const { path: _gone, ...rest } = item;
  return rest;
}

/** A script's answer, held to what a panel can have: every part of it is a stranger's. */
export async function readAnswer(value: unknown, links: string[], cwd: string): Promise<Omit<Answer, 'at'>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new PluginReadError("its answer isn't an object with items");
  const v = value as Record<string, unknown>;
  if (v.items !== undefined && !Array.isArray(v.items)) throw new PluginReadError("its items aren't a list");
  let folders: string[] | undefined;
  const items: PanelItem[] = [];
  for (const raw of ((v.items as unknown[] | undefined) ?? []).slice(0, ITEMS_KEPT)) {
    const read = panelItem(raw);
    if (!read) continue;
    const { toggle: _toggle, url, path: file, icon, ...rest } = read;
    const item: PanelItem = { ...rest, title: shownLine(rest.title, 300) ?? '' };
    if (!item.title) continue;
    for (const [k, max] of [['detail', 2000], ['section', 80], ['trailing', 24]] as const) {
      const s = shownLine(item[k], max);
      if (s) item[k] = s;
      else delete item[k];
    }
    if (icon && /^[a-z0-9][a-z0-9.]{0,79}$/i.test(icon)) item.icon = icon;
    const page = url && allowedLink(url, links);
    if (page) item.url = page;
    // On Windows only looking at a network path sends that computer your login.
    if (file && path.isAbsolute(file) && isLocalPath(file)) {
      if (!folders) {
        const listed = await untrustedGit(cwd, ['worktree', 'list', '--porcelain'], { timeoutMs: 10_000 });
        folders = [repoTop(realpath(cwd)), ...repoCheckouts(cwd, listed.stdout).map((c) => c.path)].flatMap((f) => trueName(f) ?? []);
      }
      // One that's there: a link to nothing yet, or to what can't be read,
      // can't be told to stay inside.
      const real = trueName(file);
      if (real && shownLine(real, 4096) === real && folders.some((f) => isInside(real, f))) item.path = real;
    }
    items.push(item);
  }
  const badge = badgeCount(v.badge);
  const summary = summaryText(v.summary)?.split('\n').map((l) => shownLine(l, 120)).filter(Boolean).join('\n');
  return { items, ...(badge ? { badge } : {}), ...(summary ? { summary } : {}), show: v.show !== false };
}

/** The link as it may be opened, or nothing: https to an allowed host, or http to this computer if "localhost" is. */
export function allowedLink(url: string, links: string[]): string | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  if (u.username || u.password) return undefined;
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (local) return (u.protocol === 'http:' || u.protocol === 'https:') && links.includes('localhost') ? u.href : undefined;
  return u.protocol === 'https:' && !u.port && links.includes(u.hostname.toLowerCase()) ? u.href : undefined;
}
