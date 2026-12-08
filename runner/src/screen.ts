// Runner screens, step 2 (experiment runnerScreens): this Mac's own screen,
// shared to Threadbear without setting anything up by hand. The Runners
// panel's Screen switch for a runner (`screen.set`, here or relayed as a
// `screen.set` call) turns it on, and ScreenManager then:
//
//   1. downloads Voxl (github.com/tembo/voxl, built for Apple silicon by
//      runner/scripts/build-voxl.sh) from this repo's releases and checks it
//      against VOXL_BUILD's SHA-256;
//   2. puts it in `~/Applications/Threadbear Screen.app`, signed so macOS's
//      Screen Recording and Accessibility grants survive a new Voxl (as
//      runner/launcher/build-launcher.sh signs the launcher). It's replaced
//      only when the Voxl version changes;
//   3. makes the screen's password once, `<data dir>/screen/password` (0600);
//   4. runs it from a LaunchAgent (`com.mikerosoft.threadbear.screen`), so
//      launchd starts it, never the runner: agents are the runner's
//      children and must not inherit Screen Recording;
//   5. puts it on the tailnet with `tailscale serve` (Voxl needs HTTPS).
//
// Its state comes from Voxl's own log. Off takes it off launchd and the
// tailnet and keeps the app and the password, so macOS's grant stays.
// Every process is started with execFile and an argument list; the
// LaunchAgent's `/bin/sh -c` line is fixed text, with the password file,
// the binary, the port, the host and the title as its positional arguments.
//
// The `screen.*` RPCs (screenMethods, below) are the app's: open the screen
// with its sign-in (`screen.open`; another runner's password comes sealed to
// this runner's key) and get macOS's permission given (`screen.approve`: the
// System Settings pane here, a thread doing it over VNC for another Mac).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { readRunnerJson, peekRunnerJson, writeRunnerJson } from './config.ts';
import { experimentOn } from './experiments.ts';
import { sealBytes } from './secrets.ts';
import { ErrorCode, RpcError } from './protocol.ts';
import type { Clock, TimerHandle } from './clock.ts';
import type { Logger } from './log.ts';

export const SCREEN_EXPERIMENT = 'runnerScreens';

// The Voxl every runner screen runs. A new one: run build-voxl.sh, put the
// tarball in a GitHub release named voxl/<version>, and set these.
export const VOXL_VERSION = '0.4.1';
// Setup refuses a build whose SHA-256 is 'PENDING' (not built yet).
export const VOXL_SHA256 = 'f6ce1e0a35af682ff89ee6807ebdc1c9b6e0d27617e37913068fc27ae6934682';
export const VOXL_BUILD = {
  version: VOXL_VERSION,
  url: `https://github.com/mikecann/threadbear/releases/download/voxl%2F${VOXL_VERSION}/voxl-${VOXL_VERSION}-macos-arm64.tar.gz`,
  // The folder the tarball holds, with `voxl` in it.
  dir: `voxl-${VOXL_VERSION}-macos-arm64`,
  sha256: VOXL_SHA256,
};
const VOXL_MOST_BYTES = 200 * 1024 * 1024;

export const SCREEN_LABEL = 'com.mikerosoft.threadbear.screen';
export const SCREEN_APP = 'Threadbear Screen.app';
export const SCREEN_PORT = 6901;
// Where the Mac you're at shows Screen Recording's switches.
export const SCREEN_RECORDING_PANE = 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_ScreenCapture';
const ACCESSIBILITY_PANE = 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Accessibility';
// The LaunchAgent's command: fixed text, the rest positional (launchAgentPlist).
export const SCREEN_SH = 'VOXL_PASSWORD=$(cat "$1") exec "$2" --addr 127.0.0.1 --port "$3" --allowed-hosts "$4" --title "$5"';
// Written to the log before each start the runner makes, so the state is
// read from what came after.
export const START_MARK = '--- threadbear: starting the screen';
// The log is trimmed to its last LOG_KEEP bytes once it's past LOG_MOST.
const LOG_MOST = 1024 * 1024;
const LOG_KEEP = 256 * 1024;
const LOG_READ = 64 * 1024;
// Started, and not a word from Voxl for this long: failed, saying where to look.
const STARTING_MS = 3 * 60_000;
// How often the log is looked at while it's on (about a heartbeat).
const CHECK_MS = 60_000;
// What a screen.token call's box is sealed for.
export const screenSealInfo = (runnerId: string): string => `threadbear screen v1 ${runnerId}`;

export type ScreenState = 'off' | 'starting' | 'needs-permission' | 'on' | 'failed';
export type ScreenNeed = 'screen' | 'input';
// RunnerInfo.screen (docs/protocol/types.md, RunnerScreen).
export type ScreenInfo = { state: ScreenState; needs?: ScreenNeed[]; message?: string; host?: string };

const STATES: readonly ScreenState[] = ['off', 'starting', 'needs-permission', 'on', 'failed'];
const DNS_NAME = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

export function isDnsName(x: unknown): x is string {
  return typeof x === 'string' && DNS_NAME.test(x);
}

/** A screen as another runner (or the backend) said it, or undefined. */
export function screenInfoOf(raw: unknown): ScreenInfo | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  if (!STATES.includes(o.state as ScreenState)) return undefined;
  const needs = Array.isArray(o.needs) ? [...new Set(o.needs.filter((n): n is ScreenNeed => n === 'screen' || n === 'input'))] : [];
  const message = typeof o.message === 'string' ? o.message.slice(0, 200) : '';
  return {
    state: o.state as ScreenState,
    ...(needs.length ? { needs } : {}),
    ...(message ? { message } : {}),
    ...(isDnsName(o.host) ? { host: o.host } : {}),
  };
}

// ------------------------------------------------------------ Voxl's log

/**
 * The state Voxl's log says, from the last time the runner started it
 * (START_MARK). Each run of Voxl ends its start with one of: `listening on
 * http://127.0.0.1:P` (running), `video init failed: ...` (no Screen
 * Recording: it exits, and launchd starts it again) or `shutting down`. The
 * last run that got that far is the one that counts; Accessibility missing
 * in it means view only. Nothing yet: starting.
 */
export function stateFromLog(text: string): { state: 'starting' | 'needs-permission' | 'on'; needs?: ScreenNeed[] } {
  const mark = text.lastIndexOf(START_MARK);
  const lines = (mark >= 0 ? text.slice(mark) : text).split('\n');
  const ends: { at: number; kind: 'up' | 'failed' | 'down' }[] = [];
  lines.forEach((line, at) => {
    if (/\blistening on https?:\/\/127\.0\.0\.1:\d+/.test(line)) ends.push({ at, kind: 'up' });
    else if (/\bvideo init failed\b/.test(line)) ends.push({ at, kind: 'failed' });
    else if (/\bshutting down\b/.test(line)) ends.push({ at, kind: 'down' });
  });
  const last = ends.at(-1);
  const from = ends.length > 1 ? ends[ends.length - 2].at + 1 : 0;
  const run = lines.slice(from, last ? last.at + 1 : lines.length);
  const noInput = run.some((l) => /Accessibility permission is missing/.test(l));
  if (last?.kind === 'failed') return { state: 'needs-permission', needs: noInput ? ['screen', 'input'] : ['screen'] };
  // Capturing with no "listening" yet is a start under way: it says it's
  // listening a moment later, or fails.
  if (last?.kind === 'up') return { state: 'on', ...(noInput ? { needs: ['input'] } : {}) };
  return { state: 'starting', ...(noInput ? { needs: ['input'] } : {}) };
}

// ------------------------------------------------------------ the files

function xml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The LaunchAgent that runs Voxl (SCREEN_LABEL). */
export function launchAgentPlist(p: { bin: string; pwFile: string; port: number; host: string; title: string; logFile: string }): string {
  const args = ['/bin/sh', '-c', SCREEN_SH, 'sh', p.pwFile, p.bin, String(p.port), p.host, p.title];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${SCREEN_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${xml(a)}</string>`).join('\n')}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>StandardOutPath</key>
  <string>${xml(p.logFile)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(p.logFile)}</string>
</dict>
</plist>
`;
}

/** Threadbear Screen.app's Info.plist: a background app, its version Voxl's. */
export function appInfoPlist(version: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>${SCREEN_LABEL}</string>
  <key>CFBundleName</key>
  <string>Threadbear Screen</string>
  <key>CFBundleDisplayName</key>
  <string>Threadbear Screen</string>
  <key>CFBundleExecutable</key>
  <string>voxl</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${xml(version)}</string>
  <key>CFBundleVersion</key>
  <string>${xml(version)}</string>
  <key>LSUIElement</key>
  <true/>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
</dict>
</plist>
`;
}

/** The screen's address with its sign-in, for the browser. */
export function screenUrl(host: string, port: number, password: string): string {
  return `https://${host}:${port}/?token=${encodeURIComponent(password)}`;
}

/** The password sealed to another runner's key, as a screen.token call answers. */
export function sealPassword(key: string, password: string, runnerId: string): string {
  return sealBytes(key, Buffer.from(password, 'utf8'), screenSealInfo(runnerId)).toString('base64');
}

// ------------------------------------------------------------ the manager

export type Exec = (file: string, args: string[], opts?: { timeoutMs?: number }) => Promise<{ code: number; stdout: string; stderr: string }>;

/** execFile, never through a shell, answering with the exit code rather than throwing. */
export const realExec: Exec = (file, args, opts = {}) =>
  new Promise((resolve) => {
    execFile(file, args, { encoding: 'utf8', timeout: opts.timeoutMs ?? 60_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : -1) : 0;
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') || (err && code === -1 ? err.message : '') });
    });
  });

export type ScreenDeps = {
  // The runner's data folder (runner.json, screen/password).
  home: string;
  // The user's home: ~/Applications, ~/Library/LaunchAgents, ~/Library/Logs.
  userHome?: string;
  platform?: NodeJS.Platform;
  // A box, or a runner on a copy of the real data: no screen of its own.
  off?: boolean;
  arch?: string;
  uid?: number;
  exec?: Exec;
  fetch?: (url: string) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>;
  // Where to look for the tailscale CLI, first that's there.
  tailscale?: string[];
  // The Voxl build to set up (tests pass their own).
  build?: { version: string; url: string; dir: string; sha256: string };
  // The runner's name: the screen's title.
  name: () => string;
  // Called when what info() says has changed (the heartbeat goes now).
  onChange?: () => void;
  clock: Clock;
  log: Logger;
};

class SetupError extends Error {}

type Phase = { kind: 'idle' } | { kind: 'setting-up' } | { kind: 'running'; since: number } | { kind: 'failed'; message: string };

const TAILSCALE_PATHS = ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale', '/usr/bin/tailscale'];

export class ScreenManager {
  private deps: ScreenDeps;
  private exec: Exec;
  private userHome: string;
  private phase: Phase = { kind: 'idle' };
  private host?: string;
  // One setup or take-down at a time, in the order asked.
  private queue: Promise<void> = Promise.resolve();
  private timer?: TimerHandle;
  private said = '';
  private logCache?: { size: number; mtimeMs: number; text: string };
  private stopped = false;

  constructor(deps: ScreenDeps) {
    this.deps = deps;
    this.exec = deps.exec ?? realExec;
    this.userHome = deps.userHome ?? os.homedir();
  }

  /** Whether this machine can have a screen at all (a Mac). */
  get supported(): boolean {
    return !this.deps.off && (this.deps.platform ?? process.platform) === 'darwin';
  }

  get port(): number {
    const p = peekRunnerJson(this.deps.home).screen?.port;
    return typeof p === 'number' && Number.isInteger(p) && p > 0 && p < 65536 ? p : SCREEN_PORT;
  }

  private wanted(): boolean {
    return peekRunnerJson(this.deps.home).screen?.on === true;
  }

  get appDir(): string {
    return path.join(this.userHome, 'Applications', SCREEN_APP);
  }
  get plistFile(): string {
    return path.join(this.userHome, 'Library', 'LaunchAgents', `${SCREEN_LABEL}.plist`);
  }
  get logFile(): string {
    return path.join(this.userHome, 'Library', 'Logs', 'Threadbear', 'screen.log');
  }
  get passwordFile(): string {
    return path.join(this.deps.home, 'screen', 'password');
  }
  private get target(): string {
    return `gui/${this.deps.uid ?? process.getuid?.() ?? 501}`;
  }

  /** At the runner's start: set up again if it's on (nothing is redone that's in place). */
  start(): void {
    if (!this.supported || this.stopped) return;
    // setUp catches its own failures and says them as the state.
    if (this.wanted()) void this.enqueue(() => this.setUp());
    this.tick();
  }

  stop(): void {
    this.stopped = true;
    this.timer?.cancel();
  }

  private tick(): void {
    this.timer?.cancel();
    if (this.stopped) return;
    this.timer = this.deps.clock.setTimeout(() => {
      this.check();
      this.tick();
    }, CHECK_MS);
  }

  /** Looks at the log (trimming it when big) and says if the state moved. */
  check(): void {
    if (!this.supported) return;
    if (this.wanted()) this.trimLog();
    this.changed();
  }

  private changed(): void {
    const now = JSON.stringify(this.info() ?? null);
    if (now === this.said) return;
    this.said = now;
    this.deps.onChange?.();
  }

  /** RunnerInfo.screen for this Mac; undefined where there can't be one. */
  info(): ScreenInfo | undefined {
    if (!this.supported) return undefined;
    if (!this.wanted()) return { state: 'off' };
    const host = this.host ? { host: this.host } : {};
    const p = this.phase;
    if (p.kind === 'failed') return { state: 'failed', message: p.message, ...host };
    if (p.kind !== 'running') return { state: 'starting', ...host };
    const s = stateFromLog(this.readLog());
    if (s.state === 'starting' && this.deps.clock.now() - p.since > STARTING_MS) {
      return { state: 'failed', message: "Voxl hasn't said it started: its log is ~/Library/Logs/Threadbear/screen.log.", ...host };
    }
    return { ...s, ...host };
  }

  /** screen.set here: saves the switch; on answers starting at once and sets up behind. */
  async set(on: boolean): Promise<ScreenInfo> {
    if (!this.supported) throw new Error('Only a Mac can share its screen.');
    const json = readRunnerJson(this.deps.home);
    json.screen = { ...(json.screen ?? {}), on };
    writeRunnerJson(this.deps.home, json);
    if (on) {
      this.phase = { kind: 'setting-up' };
      // setUp catches its own failures and says them as the state.
      void this.enqueue(() => this.setUp());
    } else {
      this.phase = { kind: 'idle' };
      await this.enqueue(() => this.takeDown());
    }
    this.changed();
    return this.info() ?? { state: 'off' };
  }

  private enqueue(job: () => Promise<void>): Promise<void> {
    const next = this.queue.then(job, job);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** The screen's password, while it's on; never logged. */
  password(): string {
    const info = this.info();
    if (info?.state !== 'on' || !this.host) throw new Error("This Mac's screen isn't on.");
    const pw = fs.readFileSync(this.passwordFile, 'utf8').trim();
    if (!pw) throw new Error("This Mac's screen has no password.");
    return pw;
  }

  /** screen.open here. */
  url(): string {
    const pw = this.password();
    return screenUrl(this.host!, this.port, pw);
  }

  /** A screen.token call: the password sealed to the caller's key, and where the screen is. */
  token(key: string, selfId: string): { box: string; host: string; port: number } {
    if (typeof key !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(key)) throw new Error('That key to seal to isn\'t one.');
    const pw = this.password();
    return { box: sealPassword(key, pw, selfId), host: this.host!, port: this.port };
  }

  // ---------------------------------------------------------- setting up

  private async setUp(): Promise<void> {
    if (!this.wanted() || this.stopped) return;
    if (this.phase.kind !== 'running') this.phase = { kind: 'setting-up' };
    try {
      const build = this.deps.build ?? VOXL_BUILD;
      if ((this.deps.arch ?? process.arch) !== 'arm64') throw new SetupError('Runner screens need an Apple silicon Mac.');
      if (build.sha256 === 'PENDING') throw new SetupError("This runner's Voxl build isn't pinned yet.");
      const ts = await this.tailnet();
      this.host = ts.host;
      const { bin, replaced } = await this.ensureApp(build);
      if (!this.wanted()) return;
      const pwFile = this.ensurePassword();
      const started = await this.ensureAgent({ bin, pwFile, host: ts.host, replaced });
      await this.serve(ts.cli);
      if (!this.wanted()) return;
      this.phase = { kind: 'running', since: started ?? (this.phase.kind === 'running' ? this.phase.since : this.deps.clock.now()) };
      this.deps.log.info('screen set up', { host: ts.host, port: this.port, restarted: started !== undefined });
    } catch (e) {
      const message = e instanceof SetupError ? e.message : `Setting up the screen failed: ${String((e as Error)?.message ?? e).slice(0, 160)}`;
      this.phase = { kind: 'failed', message };
      this.deps.log.warn('screen setup failed', { error: message });
    } finally {
      this.changed();
    }
  }

  private findTailscale(): string | undefined {
    for (const p of this.deps.tailscale ?? TAILSCALE_PATHS) {
      try {
        if (fs.statSync(p).isFile()) return p;
      } catch {
        // not there
      }
    }
    return undefined;
  }

  // This Mac on the tailnet: its CLI and MagicDNS name.
  private async tailnet(): Promise<{ cli: string; host: string }> {
    const cli = this.findTailscale();
    const down = new SetupError("Tailscale isn't running on this Mac.");
    if (!cli) throw down;
    const r = await this.exec(cli, ['status', '--json'], { timeoutMs: 15_000 });
    let st: { BackendState?: unknown; Self?: { DNSName?: unknown } } | undefined;
    try {
      st = JSON.parse(r.stdout);
    } catch {
      st = undefined;
    }
    const host = typeof st?.Self?.DNSName === 'string' ? st.Self.DNSName.replace(/\.$/, '') : '';
    if (r.code !== 0 || st?.BackendState !== 'Running' || !isDnsName(host)) throw down;
    return { cli, host };
  }

  private installedVersion(): string | undefined {
    try {
      const plist = fs.readFileSync(path.join(this.appDir, 'Contents', 'Info.plist'), 'utf8');
      if (!fs.statSync(path.join(this.appDir, 'Contents', 'MacOS', 'voxl')).isFile()) return undefined;
      return plist.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]*)<\/string>/)?.[1];
    } catch {
      return undefined;
    }
  }

  // The app, made again only for another Voxl version.
  private async ensureApp(build: { version: string; url: string; dir: string; sha256: string }): Promise<{ bin: string; replaced: boolean }> {
    const bin = path.join(this.appDir, 'Contents', 'MacOS', 'voxl');
    if (this.installedVersion() === build.version) return { bin, replaced: false };
    const fetcher = this.deps.fetch ?? ((url: string) => fetch(url, { redirect: 'follow' }));
    let res: Awaited<ReturnType<typeof fetcher>>;
    try {
      res = await fetcher(build.url);
    } catch (e) {
      throw new SetupError(`Couldn't download Voxl: ${String((e as Error)?.message ?? e).slice(0, 120)}`);
    }
    if (!res.ok) throw new SetupError(`Couldn't download Voxl (HTTP ${res.status}).`);
    const tarball = Buffer.from(await res.arrayBuffer());
    if (tarball.length > VOXL_MOST_BYTES) throw new SetupError('The Voxl download was far bigger than it should be, so it wasn\'t used.');
    if (crypto.createHash('sha256').update(tarball).digest('hex') !== build.sha256.toLowerCase()) throw new SetupError("The Voxl download didn't match its pinned SHA-256, so it wasn't used.");
    const dir = path.join(this.deps.home, 'screen');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const work = fs.mkdtempSync(path.join(dir, 'voxl-'));
    const apps = path.join(this.userHome, 'Applications');
    const stage = path.join(apps, `.${SCREEN_APP}.${crypto.randomBytes(4).toString('hex')}`);
    try {
      const file = path.join(work, 'voxl.tar.gz');
      fs.writeFileSync(file, tarball);
      const untar = await this.exec('/usr/bin/tar', ['-xzf', file, '-C', work], { timeoutMs: 120_000 });
      if (untar.code !== 0) throw new SetupError("The Voxl download wouldn't unpack.");
      const unpacked = path.join(work, build.dir, 'voxl');
      const st = fs.lstatSync(unpacked, { throwIfNoEntry: false });
      if (!st?.isFile()) throw new SetupError("The Voxl download had no voxl in it.");
      fs.mkdirSync(path.join(stage, 'Contents', 'MacOS'), { recursive: true });
      fs.writeFileSync(path.join(stage, 'Contents', 'Info.plist'), appInfoPlist(build.version));
      fs.copyFileSync(unpacked, path.join(stage, 'Contents', 'MacOS', 'voxl'));
      fs.chmodSync(path.join(stage, 'Contents', 'MacOS', 'voxl'), 0o755);
      await this.sign(stage);
      // Two renames: the old app is gone for an instant, never half there.
      const old = fs.existsSync(this.appDir) ? `${stage}.old` : undefined;
      if (old) fs.renameSync(this.appDir, old);
      fs.renameSync(stage, this.appDir);
      if (old) fs.rmSync(old, { recursive: true, force: true });
      this.deps.log.info('screen app installed', { version: build.version });
      return { bin, replaced: true };
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }

  // Signed as build-launcher.sh signs the launcher: the first Apple
  // Development identity, or ad hoc with the designated requirement pinned
  // to the bundle id, so macOS's grant outlives a new Voxl either way.
  private async sign(app: string): Promise<void> {
    const ids = await this.exec('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], { timeoutMs: 30_000 });
    const line = ids.code === 0 ? ids.stdout.split('\n').find((l) => l.includes('"Apple Development:') && !l.includes('CSSMERR_')) : undefined;
    const identity = line?.trim().split(/\s+/)[1];
    const args = identity
      ? ['--force', '--timestamp=none', '--sign', identity, app]
      : ['--force', '--timestamp=none', '--sign', '-', '--requirements', `=designated => identifier "${SCREEN_LABEL}"`, app];
    const r = await this.exec('/usr/bin/codesign', args, { timeoutMs: 120_000 });
    if (r.code !== 0) throw new SetupError(`Signing Threadbear Screen failed: ${r.stderr.trim().split('\n')[0]?.slice(0, 160) ?? ''}`);
  }

  private ensurePassword(): string {
    const file = this.passwordFile;
    try {
      if (fs.readFileSync(file, 'utf8').trim()) {
        fs.chmodSync(file, 0o600);
        return file;
      }
    } catch {
      // made below
    }
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    // 32 URL-safe characters.
    fs.writeFileSync(file, crypto.randomBytes(24).toString('base64url') + '\n', { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    return file;
  }

  // The LaunchAgent, (re)started only when it isn't loaded, says something
  // else, or the app was replaced. Answers when it was started, if it was.
  private async ensureAgent(p: { bin: string; pwFile: string; host: string; replaced: boolean }): Promise<number | undefined> {
    const text = launchAgentPlist({ bin: p.bin, pwFile: p.pwFile, port: this.port, host: p.host, title: this.deps.name(), logFile: this.logFile });
    const loaded = (await this.exec('/bin/launchctl', ['print', `${this.target}/${SCREEN_LABEL}`], { timeoutMs: 15_000 })).code === 0;
    let same = false;
    try {
      same = fs.readFileSync(this.plistFile, 'utf8') === text;
    } catch {
      same = false;
    }
    if (loaded && same && !p.replaced) return undefined;
    fs.mkdirSync(path.dirname(this.plistFile), { recursive: true });
    fs.mkdirSync(path.dirname(this.logFile), { recursive: true });
    fs.writeFileSync(this.plistFile, text);
    if (loaded) await this.exec('/bin/launchctl', ['bootout', `${this.target}/${SCREEN_LABEL}`], { timeoutMs: 30_000 });
    fs.appendFileSync(this.logFile, `${START_MARK} ${new Date(this.deps.clock.now()).toISOString()} ---\n`);
    // Just after a bootout launchd can still be taking it down: a few tries.
    let r = await this.exec('/bin/launchctl', ['bootstrap', this.target, this.plistFile], { timeoutMs: 30_000 });
    for (let i = 0; r.code !== 0 && i < 3; i++) {
      await new Promise<void>((resolve) => this.deps.clock.setTimeout(resolve, 1000));
      r = await this.exec('/bin/launchctl', ['bootstrap', this.target, this.plistFile], { timeoutMs: 30_000 });
    }
    if (r.code !== 0) throw new SetupError(`launchd wouldn't start the screen: ${r.stderr.trim().split('\n')[0]?.slice(0, 160) ?? ''}`);
    this.logCache = undefined;
    return this.deps.clock.now();
  }

  // What `tailscale serve` has on the screen's port: undefined when it
  // couldn't say, [] for nothing.
  private async served(cli: string): Promise<string[] | undefined> {
    const r = await this.exec(cli, ['serve', 'status', '--json'], { timeoutMs: 15_000 });
    if (r.code !== 0) return undefined;
    let cfg: { Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }> };
    try {
      cfg = JSON.parse(r.stdout.trim() || '{}');
    } catch {
      return undefined;
    }
    const out: string[] = [];
    for (const [hostPort, w] of Object.entries(cfg?.Web ?? {})) {
      if (!hostPort.endsWith(`:${this.port}`)) continue;
      for (const h of Object.values(w?.Handlers ?? {})) out.push(String(h?.Proxy ?? '').replace(/\/$/, ''));
    }
    return out;
  }

  private get local(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  private async serve(cli: string): Promise<void> {
    const there = await this.served(cli);
    if (there?.length) {
      if (there.every((t) => t === this.local)) return;
      throw new SetupError(`Tailscale already serves something else on port ${this.port} of this Mac: give the screen another port (screen.port in runner.json).`);
    }
    const r = await this.exec(cli, ['serve', '--bg', `--https=${this.port}`, this.local], { timeoutMs: 60_000 });
    if (r.code !== 0) throw new SetupError("tailscale serve didn't take the screen. If it asks for HTTPS, turn on HTTPS certificates in the Tailscale admin console (DNS).");
  }

  private async takeDown(): Promise<void> {
    const loaded = (await this.exec('/bin/launchctl', ['print', `${this.target}/${SCREEN_LABEL}`], { timeoutMs: 15_000 })).code === 0;
    if (loaded) await this.exec('/bin/launchctl', ['bootout', `${this.target}/${SCREEN_LABEL}`], { timeoutMs: 30_000 });
    fs.rmSync(this.plistFile, { force: true });
    const cli = this.findTailscale();
    if (cli) {
      // Only the screen's own: anything else on the port is someone else's.
      const there = await this.served(cli);
      if (there?.length && there.every((t) => t === this.local)) {
        const r = await this.exec(cli, ['serve', `--https=${this.port}`, 'off'], { timeoutMs: 30_000 });
        if (r.code !== 0) this.deps.log.warn('screen: tailscale serve off failed', { port: this.port });
      }
    }
    this.deps.log.info('screen taken down', { wasLoaded: loaded });
  }

  // ---------------------------------------------------------- the log

  private readLog(): string {
    let st: fs.Stats;
    try {
      st = fs.statSync(this.logFile);
    } catch {
      return '';
    }
    if (this.logCache && this.logCache.size === st.size && this.logCache.mtimeMs === st.mtimeMs) return this.logCache.text;
    const fd = fs.openSync(this.logFile, 'r');
    try {
      const len = Math.min(st.size, LOG_READ);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, st.size - len);
      const text = buf.toString('utf8');
      this.logCache = { size: st.size, mtimeMs: st.mtimeMs, text };
      return text;
    } finally {
      fs.closeSync(fd);
    }
  }

  // Voxl appends to it (launchd opens it so), so cutting it short in place
  // is safe: it goes on writing at the new end.
  private trimLog(): void {
    try {
      const st = fs.statSync(this.logFile);
      if (st.size <= LOG_MOST) return;
      const fd = fs.openSync(this.logFile, 'r');
      const buf = Buffer.alloc(LOG_KEEP);
      try {
        fs.readSync(fd, buf, 0, LOG_KEEP, st.size - LOG_KEEP);
      } finally {
        fs.closeSync(fd);
      }
      const nl = buf.indexOf(10);
      fs.writeFileSync(this.logFile, nl >= 0 ? buf.subarray(nl + 1) : buf);
      this.logCache = undefined;
    } catch {
      // no log yet
    }
  }
}

// ------------------------------------------------------------ approving

/**
 * The thread screen.approve starts on the main Mac for another runner:
 * its agent turns Screen Recording and Accessibility on for Threadbear
 * Screen over a headless VNC connection, never taking Mike's pointer.
 */
export function approvePrompt(p: { name: string; host: string }): string {
  const { name, host } = p;
  return `Turn on Screen Recording and Accessibility for "Threadbear Screen" on ${name}, another of my Macs (tailnet name ${host}), so its screen works in Threadbear's Runners panel. Threadbear has already set the screen up there; macOS only needs a person to allow it once. On macOS 27 these switches are under Privacy & Security, "Device Control and Data Access".

Don't take my pointer: no Screen Sharing.app, nothing that moves this Mac's mouse or presses its keys. Do it all over ssh and a headless VNC connection from a script.

1. Find that Mac's login user: \`ssh ${host} whoami\` (if ssh doesn't get in, ask me). Check VNC is open there: \`nc -z -G 5 ${host} 5900\`. If it's closed, Screen Sharing is off on ${name}: tell me to turn it on in that Mac's System Settings > General > Sharing, and stop.
2. Ask me for its login password with ask_secret, label "${name}'s Mac login password (user <user>)". Read it from the secret's file in your scripts, never on a command line or in your messages, and delete the file when you're done.
3. In a Python venv in a temp folder, install \`asyncvnc\` and \`pillow\`. Connect with \`asyncvnc.connect('${host}', 5900, username=<user>, password=<password>)\`. Take screenshots to see the screen, click by full-size pixel coordinates, type, and press keys.
4. A sleeping display gives no screenshot: press Shift first. The screen is usually locked: click the password field, type the password, press Return. Reconnecting locks it again.
5. Over ssh, open Screen Recording's pane: \`open "${SCREEN_RECORDING_PANE}"\`, and turn on "Threadbear Screen". The first switch asks for the password (Modify Settings). Then the same in \`open "${ACCESSIBILITY_PANE}"\`. Dismiss any other app's dialog in the way.
6. Restart it over ssh: \`launchctl kickstart -k gui/$(id -u)/${SCREEN_LABEL}\`, then check \`~/Library/Logs/Threadbear/screen.log\` there says "capturing display" and "listening on" after the restart, with no "video init failed" after them, and that the Runners panel here shows ${name}'s screen on.

Delete the venv when you're done, and tell me how it went.`;
}

// ------------------------------------------------------------ the RPCs

export type ScreenRpcDeps = {
  home: string;
  selfId: () => string;
  manager: ScreenManager;
  // Why another runner can't be asked (sync off, a runner key, an older backend), or undefined.
  remoteBlocked: () => string | undefined;
  relay: {
    set(runnerId: string, on: boolean): Promise<unknown>;
    token(runnerId: string, key: string): Promise<unknown>;
  };
  // A runner as runners.list has it (its name, and its screen once known).
  runner: (runnerId: string) => Promise<{ name: string; screen?: ScreenInfo } | undefined>;
  sealKey: () => string;
  openBox: (box: Buffer, info: string) => Buffer;
  startThread: (p: { text: string; title: string; why: string }) => string;
  openSettings: () => Promise<void>;
  clock: Clock;
  log: Logger;
};

// A relayed screen.set's answer stands in runners.list until that runner's
// next heartbeat (or this long), so the switch doesn't flick back.
const SET_STANDS_MS = 2 * 60_000;

export class ScreenRpc {
  private deps: ScreenRpcDeps;
  // Another runner's screen, as its screen.set answered, until its next heartbeat.
  private recent = new Map<string, { screen: ScreenInfo; at: number }>();
  // Another runner's opened password, in memory only.
  private passwords = new Map<string, { password: string; host: string; port: number }>();

  constructor(deps: ScreenRpcDeps) {
    this.deps = deps;
  }

  /** Another runner's screen for runners.list: its backend row's, or a fresher answer of ours. */
  other(runnerId: string, sent: ScreenInfo | undefined, lastSeenAt?: number): ScreenInfo | undefined {
    const r = this.recent.get(runnerId);
    if (r && (lastSeenAt === undefined || lastSeenAt < r.at) && this.deps.clock.now() - r.at < SET_STANDS_MS) return { ...r.screen, ...(sent?.host && !r.screen.host ? { host: sent.host } : {}) };
    if (r) this.recent.delete(runnerId);
    return sent;
  }

  private on(): void {
    if (!experimentOn(this.deps.home, SCREEN_EXPERIMENT)) throw new RpcError(ErrorCode.badParams, 'Runner screens are an experiment, off on this Mac.');
  }

  private runnerId(p: unknown): string {
    const id = (p as { runnerId?: unknown } | undefined)?.runnerId;
    if (typeof id !== 'string' || !id) throw new RpcError(ErrorCode.badParams, 'runnerId, please');
    return id;
  }

  private isSelf(id: string): boolean {
    return id === this.deps.selfId();
  }

  private async other_(id: string): Promise<{ name: string; screen?: ScreenInfo }> {
    const blocked = this.deps.remoteBlocked();
    if (blocked) throw new RpcError(ErrorCode.other, blocked);
    const r = await this.deps.runner(id);
    if (!r) throw new RpcError(ErrorCode.badParams, 'No runner by that id.');
    return r;
  }

  async set(p: unknown): Promise<{ screen: ScreenInfo }> {
    this.on();
    const id = this.runnerId(p);
    const on = (p as { on?: unknown }).on;
    if (typeof on !== 'boolean') throw new RpcError(ErrorCode.badParams, 'on: true or false, please');
    if (this.isSelf(id)) {
      if (!this.deps.manager.supported) throw new RpcError(ErrorCode.badParams, 'Only a Mac can share its screen.');
      return { screen: await this.deps.manager.set(on) };
    }
    const r = await this.other_(id);
    const done = (await this.deps.relay.set(id, on)) as { screen?: unknown } | undefined;
    const screen = screenInfoOf(done?.screen);
    if (!screen) throw new RpcError(ErrorCode.other, `${r.name} didn't say how its screen is.`);
    this.recent.set(id, { screen, at: this.deps.clock.now() });
    if (!on) this.passwords.delete(id);
    return { screen };
  }

  async open(p: unknown): Promise<{ url: string }> {
    this.on();
    const id = this.runnerId(p);
    if (this.isSelf(id)) {
      try {
        return { url: this.deps.manager.url() };
      } catch (e) {
        throw new RpcError(ErrorCode.other, (e as Error).message);
      }
    }
    const r = await this.other_(id);
    if (r.screen && r.screen.state !== 'on') throw new RpcError(ErrorCode.other, `${r.name}'s screen isn't on.`);
    const kept = this.passwords.get(id);
    if (kept && (!r.screen?.host || r.screen.host === kept.host)) return { url: screenUrl(kept.host, kept.port, kept.password) };
    const done = (await this.deps.relay.token(id, this.deps.sealKey())) as { box?: unknown; host?: unknown; port?: unknown } | undefined;
    const port = done?.port;
    if (typeof done?.box !== 'string' || !isDnsName(done.host) || typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new RpcError(ErrorCode.other, `${r.name} didn't give its screen's sign-in.`);
    }
    let password: string;
    try {
      password = this.deps.openBox(Buffer.from(done.box, 'base64'), screenSealInfo(id)).toString('utf8');
    } catch {
      throw new RpcError(ErrorCode.other, `${r.name}'s screen sign-in couldn't be opened.`);
    }
    if (!password || password.length > 200) throw new RpcError(ErrorCode.other, `${r.name}'s screen sign-in couldn't be opened.`);
    this.passwords.set(id, { password, host: done.host, port });
    return { url: screenUrl(done.host, port, password) };
  }

  async approve(p: unknown): Promise<{ threadId?: string; opened?: 'settings' }> {
    this.on();
    const id = this.runnerId(p);
    if (this.isSelf(id)) {
      if (!this.deps.manager.supported) throw new RpcError(ErrorCode.badParams, 'Only a Mac can share its screen.');
      await this.deps.openSettings();
      return { opened: 'settings' };
    }
    const r = await this.other_(id);
    const host = r.screen?.host;
    if (!host) throw new RpcError(ErrorCode.other, `${r.name} hasn't said its tailnet name yet: turn its Screen on first.`);
    const threadId = this.deps.startThread({ text: approvePrompt({ name: r.name, host }), title: `Allow ${r.name}'s screen`, why: `To let ${r.name}'s screen be shared, from the Runners panel` });
    return { threadId };
  }

  methods(): Record<string, (p: Record<string, unknown>) => unknown> {
    return {
      'screen.set': (p) => this.set(p),
      'screen.open': (p) => this.open(p),
      'screen.approve': (p) => this.approve(p),
    };
  }
}

/** Opens System Settings on Screen Recording's pane, on the Mac you're at. */
export async function openScreenRecordingPane(exec: Exec = realExec): Promise<void> {
  const r = await exec('/usr/bin/open', [SCREEN_RECORDING_PANE], { timeoutMs: 15_000 });
  if (r.code !== 0) throw new RpcError(ErrorCode.other, "System Settings didn't open.");
}
