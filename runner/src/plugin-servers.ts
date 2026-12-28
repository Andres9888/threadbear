// The servers plugins' panels show (docs/protocol/plugins.md, "A panel with a
// server"): a dev server or a Storybook, one for each checkout. The runner
// picks the port, starts it, knows when it's up and ends it. It outlives the
// runner, which restarts itself for every update, so what's running is written
// down: a file for each, `<home>/plugin-servers/<name>.json`, with what it
// prints beside it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { atomicWriteFileSync } from './fsutil.ts';
import type { Logger } from './log.ts';
import { realpath, repoTop } from './module-scan.ts';
import type { CommandOutcome } from './patches.ts';
import { groupAlive, killGroup, processInfo, sameGroup, sameStart, startOf, type Started } from './proc.ts';
import { LIMITS } from './protocol.ts';
import { safeEndOfPartial } from './safe-cut.ts';
import { trustBoundEnv } from './script-trust.ts';

/** How long one has to answer on its port: a big project's first build takes a minute or more. */
const UP_WITHIN_MS = 3 * 60_000;
const LOOK_EVERY_MS = 250;
/** What one gets to end by itself before it's made to. */
const GRACE_MS = 3_000;
/** How long one that was made to end is waited for: one stuck on a disk may never go. */
const KILLED_MS = 5_000;
/**
 * Where a checkout's port comes from: its own each time, so a link to a page
 * in it still works tomorrow. Up here, as lower down are the ones other
 * programs expect (8080, 8081) and some no browser will open (6667).
 */
const FIRST_PORT = 21_000;
const PORTS = 3000;
const PORTS_TRIED = 40;
/** How long past that one a runner left half started is given. */
const LATE_MS = 10_000;

/** Which server: a panel of a plugin's, and the top of the checkout it's for. */
export type ServerOf = { plugin: string; panel: string; cwd: string };
/** One that's running, or about to be, with what started it. */
export type RunningServer = ServerOf & { words: string[] };
type Kept = RunningServer & { port: number; pid: number; lstart: string; startedAt: string; up: boolean } & Started;
type Server = Kept & {
  /** This runner started it, so it hears when it ends and its number is still its own. */
  mine?: boolean;
  /** Its end, once it's under way: until all of it has gone. */
  ending?: Promise<void>;
  /** It was stopped on purpose, so its end isn't a failure. */
  asked?: boolean;
  /** Its first program has ended. Only ever set for one this runner started. */
  quit?: { code: number | null };
};

export type PluginServersDeps = {
  home: string;
  log: Logger;
  /** One came up or went: its checkout's threads have a panel more or less. */
  changed: (cwd: string) => void;
  upWithinMs?: number;
  graceMs?: number;
};

/** One that's on its way: `off` once it isn't wanted after all. */
type Starting = RunningServer & { outcome?: Promise<CommandOutcome>; port?: number; off?: boolean };

const keyOf = (s: ServerOf) => JSON.stringify([s.plugin, s.panel, s.cwd]);
const nameOf = (s: ServerOf) => crypto.createHash('sha256').update(keyOf(s)).digest('hex').slice(0, 24);
const sameWords = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify(b);
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class PluginServers {
  private readonly deps: PluginServersDeps;
  private readonly servers = new Map<string, Server>();
  private readonly starting = new Map<string, Starting>();

  constructor(deps: PluginServersDeps) {
    this.deps = deps;
    this.load();
  }

  /** The port it's answering on, if it's up and these words started it: not the ones its panel had before an update. */
  port(of: ServerOf, words: string[]): number | undefined {
    const s = this.live(of);
    return s?.up && !s.ending && sameWords(s.words, words) ? s.port : undefined;
  }

  running(): ServerOf[] {
    return [...this.servers.values()].map(({ plugin, panel, cwd }) => ({ plugin, panel, cwd }));
  }

  /**
   * Starts it and comes back once it answers, or with why it didn't. Two asks
   * for the same one share a start. `may` says whether these words, with the
   * port in them, can still be run: asked just before they are.
   */
  start(of: ServerOf, words: string[], may: (said: string[]) => boolean = () => true): Promise<CommandOutcome> {
    const key = keyOf(of);
    const going = this.starting.get(key);
    if (going) return going.off ? going.outcome!.then(() => this.start(of, words, may)) : going.outcome!;
    const start: Starting = { plugin: of.plugin, panel: of.panel, cwd: of.cwd, words };
    this.starting.set(key, start);
    start.outcome = this.startNow(start, may).finally(() => {
      this.starting.delete(key);
      this.deps.changed(of.cwd);
    });
    return start.outcome;
  }

  async stop(of: ServerOf): Promise<void> {
    const start = this.starting.get(keyOf(of));
    if (start) start.off = true;
    const s = this.live(of);
    if (s) await this.end(s);
  }

  /** Ends the ones `wanted` no longer says yes to: its plugin's off or starts something else now, or nobody has a thread there. */
  async sweep(wanted: (of: RunningServer) => boolean): Promise<void> {
    // One from before a restart, whose number another program has now.
    for (const s of this.servers.values()) if (!s.mine && !s.ending && !isStill(s)) {
      this.forget(s);
      this.deps.changed(s.cwd);
    }
    // One cut off as it started that isn't wanted is ended, not waited for.
    for (const k of await this.look()) if (!this.servers.has(keyOf(k)) && !wanted(k)) this.servers.set(keyOf(k), k);
    const all = new Map<string, RunningServer>([...this.starting, ...this.servers]);
    await Promise.all([...all.values()].map(async (s) => {
      if (!this.starting.has(keyOf(s)) && !this.live(s)) return this.deps.changed(s.cwd);
      if (!wanted(s)) await this.stop(s);
    }));
  }

  private async startNow(start: Starting, may: (said: string[]) => boolean): Promise<CommandOutcome> {
    const started = Date.now();
    const outcome = (ok: boolean, text: string, more: Partial<CommandOutcome> = {}): CommandOutcome => ({ ok, text, truncated: false, durationMs: Date.now() - started, ...more });
    if (process.platform === 'win32') return outcome(false, "A plugin can't start a server on Windows yet.");
    // The runner before this one may have started it, if it's still busy.
    const waiting = await this.look();
    let half = waiting.find((k) => keyOf(k) === keyOf(start));
    // One its panel started before an update goes first: it isn't what was asked for.
    const old = half ?? this.live(start);
    if (old && !sameWords(old.words, start.words)) {
      this.servers.set(keyOf(old), old);
      await this.end(old);
      half = undefined;
    }
    await this.live(start)?.ending;
    const already = this.live(start);
    if (start.off) {
      if (already) await this.end(already);
      return outcome(true, 'Stopped before it was up.');
    }
    if (already?.up) return outcome(true, `It's already on port ${already.port}.`);
    // One a restart cut off as it started is still on its way: that's the one to wait for.
    if (half && !already) this.servers.set(keyOf(half), half);
    const port = half?.port ?? (await this.freePort(start, waiting));
    if (port === undefined) return outcome(false, `The ${PORTS_TRIED} ports it could have used are all taken.`);
    if (start.off) return outcome(true, 'Stopped before it was up.');
    const said = start.words.map((w) => w.replaceAll('{port}', String(port)));
    if (!may(said)) return outcome(false, "Didn't start it: its plugin has just changed or been turned off, or it runs one of the plugin's own files.");
    const log = this.file(start, 'log');
    const failed = (why: string, code?: number | null) => {
      const { text, truncated } = printed(log);
      return outcome(false, [text.trimEnd(), why].filter(Boolean).join('\n'), { truncated, ...(typeof code === 'number' ? { exitCode: code } : {}) });
    };
    let s: Server;
    try {
      s = half ?? this.spawn(start, said, port, log);
    } catch (e) {
      return outcome(false, (e as Error).message);
    }
    const within = this.deps.upWithinMs ?? UP_WITHIN_MS;
    while (!s.quit && !s.ending && (s.mine || this.live(s)) && Date.now() < started + within) {
      if (await answers(port)) {
        // Not if it ended as we asked: something else has the port.
        if (s.quit || s.ending) break;
        s.up = true;
        this.save(s);
        return outcome(true, `Running on port ${port}. What it prints goes to ${log}`);
      }
      await wait(LOOK_EVERY_MS);
    }
    if (s.asked) return outcome(true, 'Stopped before it was up.');
    await s.ending;
    if (!s.mine && !this.live(s)) return failed("It ended by itself, so there's nothing to show.");
    if (s.quit) return failed(s.quit.code === 0 ? "It ended by itself, so there's nothing to show." : '', s.quit.code);
    await this.end(s);
    return failed(`Nothing answered on port ${port} within ${Math.round(within / 1000)} seconds, so it was stopped.`);
  }

  private async freePort(start: Starting, waiting: Server[]): Promise<number | undefined> {
    const from = Number.parseInt(nameOf(start).slice(0, 8), 16) % PORTS;
    for (let i = 0; i < PORTS_TRIED; i++) {
      const port = FIRST_PORT + ((from + i) % PORTS);
      if ([...this.servers.values(), ...this.starting.values(), ...waiting].some((s) => s !== start && s.port === port)) continue;
      // Taken before it's looked at: another may be starting beside it, and
      // neither listens yet.
      start.port = port;
      if (!(await answers(port)) && (await canListen(port))) return port;
    }
    return undefined;
  }

  private spawn(of: RunningServer, said: string[], port: number, log: string): Server {
    fs.mkdirSync(path.dirname(log), { recursive: true, mode: 0o700 });
    // A new file each time: a program that got away from the last one keeps writing to its own.
    fs.rmSync(log, { force: true });
    const out = fs.openSync(log, 'wx', 0o600);
    let child;
    try {
      // As a button's command runs: no shell, not the thread's agent, and no
      // program of the project's ahead of your own.
      const env = trustBoundEnv(() => ({}), { home: os.homedir(), top: repoTop(realpath(of.cwd)) });
      child = spawn(said[0]!, said.slice(1), { cwd: of.cwd, env: env as NodeJS.ProcessEnv, stdio: ['ignore', out, out], detached: true });
    } finally {
      fs.closeSync(out);
    }
    // Asked for before anything else happens to it: a name that isn't a program.
    child.on('error', () => {});
    if (child.pid === undefined) throw new Error(`${said[0]} wasn't found`);
    const info = processInfo(child.pid);
    const s: Server = { plugin: of.plugin, panel: of.panel, cwd: of.cwd, words: of.words, port, pid: child.pid, ...(info ? startOf(info) : { lstart: '' }), startedAt: new Date().toISOString(), up: false, mine: true };
    this.servers.set(keyOf(s), s);
    child.on('exit', (code) => {
      s.quit = { code };
      if (s.ending) return;
      // Its group is still its own while anything of it is left.
      s.ending = this.endGroup(s.pid).then(() => {
        this.forget(s);
        this.deps.changed(s.cwd);
      });
      this.deps.log.info('a plugin server ended by itself', { plugin: s.plugin, panel: s.panel, code });
      this.deps.changed(s.cwd);
    });
    child.unref();
    this.save(s);
    return s;
  }

  // Everyone who asks waits for the one end.
  private end(s: Server): Promise<void> {
    if (!s.ending) s.asked = true;
    return (s.ending ??= this.endNow(s));
  }

  private async endNow(s: Server): Promise<void> {
    // One from before a restart may have gone since, and its number be another program's.
    if (s.quit || (!s.mine && !isStill(s))) return this.forget(s);
    await this.endGroup(s.pid);
    this.forget(s);
    this.deps.changed(s.cwd);
  }

  private async endGroup(pgid: number): Promise<void> {
    if (!killGroup(pgid, 'SIGTERM')) return;
    const goneWithin = async (ms: number) => {
      for (const until = Date.now() + ms; groupAlive(pgid) && Date.now() < until; ) await wait(50);
      return !groupAlive(pgid);
    };
    if (await goneWithin(this.deps.graceMs ?? GRACE_MS)) return;
    // Killed isn't gone yet: on Linux it counts until it's been reaped, and its port may still be taken.
    if (killGroup(pgid, 'SIGKILL') && !(await goneWithin(KILLED_MS))) this.deps.log.warn('a plugin server is still there after being killed', { pgid });
  }

  // The one we know of, unless it has gone without our seeing it: one from
  // before a restart isn't our child, so nothing says when it ends.
  private live(of: ServerOf): Server | undefined {
    const s = this.servers.get(keyOf(of));
    if (!s) return undefined;
    if (s.ending || (!s.quit && groupAlive(s.pid))) return s;
    this.forget(s);
    // Its other threads are still showing it. Not from here, as one may be being read.
    setImmediate(() => this.deps.changed(s.cwd));
    return undefined;
  }

  private forget(s: Server): void {
    // Not a newer one of the same, which the runner after this one may have started.
    if (this.servers.get(keyOf(s)) === s) this.servers.delete(keyOf(s));
    if (this.read(this.file(s, 'json'))?.pid === s.pid) this.drop(this.file(s, 'json'));
  }

  // It's shown and can be stopped without this. Only a restart would lose it.
  private save(s: Kept): void {
    const { plugin, panel, cwd, words, port, pid, lstart, started, startedAt, up } = s;
    try {
      atomicWriteFileSync(this.file(s, 'json'), JSON.stringify({ plugin, panel, cwd, words, port, pid, lstart, ...(started ? { started } : {}), startedAt, up }), 0o600);
    } catch (e) {
      this.deps.log.warn("could not write down a plugin's server", { plugin, panel, error: String(e) });
    }
  }

  private drop(file: string): void {
    try {
      fs.rmSync(file, { force: true });
    } catch (e) {
      this.deps.log.warn("could not clear away a plugin's server that has gone", { file, error: String(e) });
    }
  }

  // What's written down, if it says what it should for the file it's in.
  private read(file: string): Kept | undefined {
    try {
      const k = JSON.parse(fs.readFileSync(file, 'utf8')) as Kept;
      const ok = Number.isInteger(k.pid) && k.pid > 1 && Number.isInteger(k.port) && typeof k.cwd === 'string' && Array.isArray(k.words) && file === this.file(k, 'json');
      return ok ? { ...k, up: k.up === true } : undefined;
    } catch {
      return undefined;
    }
  }

  private file(of: ServerOf, ext: 'json' | 'log'): string {
    return path.join(this.deps.home, 'plugin-servers', `${nameOf(of)}.${ext}`);
  }

  // The ones written down that this runner isn't following yet: what the last
  // one left running, or one it has started since, while it finishes its
  // turns. Those that were up are taken on; the others are given back.
  private load(): Kept[] {
    const dir = path.join(this.deps.home, 'plugin-servers');
    let names: string[];
    try {
      names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
    } catch {
      return [];
    }
    const starting: Kept[] = [];
    for (const name of names) {
      const file = path.join(dir, name);
      const k = this.read(file);
      if (k && this.servers.has(keyOf(k))) continue;
      // Its own first program, still going: with that gone, nothing says whose the rest are.
      // Left alone until it's all gone, in case it only couldn't be looked up.
      const info = k && groupAlive(k.pid) ? processInfo(k.pid) : undefined;
      if (info === null) continue;
      if (!k || !info || info.pgid !== k.pid || !sameStart(k, info)) this.drop(file);
      else if (k.up) this.servers.set(keyOf(k), k);
      else starting.push(k);
    }
    return starting;
  }

  /** Takes on what has come up since, and says which are still on their way. */
  private async look(): Promise<Server[]> {
    const waiting: Server[] = [];
    await Promise.all(this.load().map(async (k) => {
      const up = await answers(k.port);
      // Its own runner may still be waiting for it, for as long as it gives it.
      const late = Date.now() - Date.parse(k.startedAt) > (this.deps.upWithinMs ?? UP_WITHIN_MS) + LATE_MS;
      if (this.servers.has(keyOf(k))) return;
      if (!up && !late) return void waiting.push({ ...k });
      const s: Server = { ...k, up };
      this.servers.set(keyOf(s), s);
      if (!up) return this.end(s);
      this.save(s);
      this.deps.changed(s.cwd);
    }));
    return waiting;
  }
}

const isStill = (s: Kept) => sameGroup({ pgid: s.pid, lstart: s.lstart, ...(s.started ? { started: s.started } : {}), startedAt: s.startedAt });

/** What it has printed so far, cut where no secret is split. */
function printed(log: string): { text: string; truncated: boolean } {
  let fd: number | undefined;
  try {
    fd = fs.openSync(log, 'r');
    const { size } = fs.fstatSync(fd);
    const bytes = Buffer.alloc(Math.min(size, LIMITS.toolResultText));
    fs.readSync(fd, bytes, 0, bytes.length, 0);
    const text = stripVTControlCharacters(bytes.toString('utf8'));
    const truncated = size > bytes.length;
    return { text: truncated ? text.slice(0, safeEndOfPartial(text, text.length)) : text, truncated };
  } catch {
    return { text: '', truncated: false };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** Whether anything is there, on either of the addresses `localhost` means. */
async function answers(port: number): Promise<boolean> {
  const one = (host: string) =>
    new Promise<boolean>((resolve) => {
      const socket = net.connect({ port, host });
      const done = (yes: boolean) => {
        socket.destroy();
        resolve(yes);
      };
      socket.setTimeout(1_000, () => done(false));
      socket.on('connect', () => done(true));
      socket.on('error', () => done(false));
    });
  return (await Promise.all([one('127.0.0.1'), one('::1')])).includes(true);
}

function canListen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.on('error', () => resolve(false));
    server.listen({ port, host: '127.0.0.1' }, () => server.close(() => resolve(true)));
  });
}
