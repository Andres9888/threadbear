// Runner screens, step 2 (experiment runnerScreens, src/screen.ts): Voxl's
// state from its log, the LaunchAgent it runs from, setting it up and taking
// it down with every process started from an argument list, and its
// password going to the main Mac only sealed to that runner's key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers/tmp.ts';
import { FakeClock } from '../../src/clock.ts';
import { nullLogger } from '../../src/log.ts';
import { SecretStore } from '../../src/secrets.ts';
import { approvePrompt, launchAgentPlist, SCREEN_SH, ScreenManager, ScreenRpc, screenInfoOf, screenSealInfo, stateFromLog, START_MARK, type Exec } from '../../src/screen.ts';

const RUNNING = `${START_MARK} 2026-12-08T10:00:00.000Z ---
[2026-12-08T10:00:01Z INFO  voxl::mac] capturing display 1 with ScreenCaptureKit at 3024x1964
[2026-12-08T10:00:01Z INFO  voxl] listening on http://127.0.0.1:6901
[2026-12-08T10:00:01Z INFO  voxl] login on: sign in at http://127.0.0.1:6901/ with the password, or open http://127.0.0.1:6901/?token=<password>
`;
const DECLINED = '[2026-12-08T10:00:01Z ERROR voxl] video init failed: The user declined TCCs for application, window, display capture\n';
const NO_INPUT = '[2026-12-08T10:00:01Z WARN  voxl::mac] Accessibility permission is missing, so input is ignored: allow voxl (or the terminal running it)\n';

test("Voxl's state comes from its log since the runner last started it", () => {
  assert.deepEqual(stateFromLog(''), { state: 'starting' });
  assert.deepEqual(stateFromLog(RUNNING), { state: 'on' });
  assert.deepEqual(stateFromLog(`${START_MARK} x ---\n${NO_INPUT}${DECLINED}`), { state: 'needs-permission', needs: ['screen', 'input'] });
  assert.deepEqual(stateFromLog(`${START_MARK} x ---\n${DECLINED}`), { state: 'needs-permission', needs: ['screen'] });
  // launchd started it again after the grant: the last run is the one that counts.
  assert.deepEqual(stateFromLog(`${START_MARK} x ---\n${NO_INPUT}${DECLINED}${NO_INPUT}${DECLINED}${RUNNING.split('\n').slice(1).join('\n')}`), { state: 'on' });
  assert.deepEqual(stateFromLog(`${START_MARK} x ---\n${NO_INPUT}${RUNNING.split('\n').slice(1).join('\n')}`), { state: 'on', needs: ['input'] });
  // A failure from before the runner's last start doesn't count.
  assert.deepEqual(stateFromLog(`${DECLINED}${START_MARK} y ---\n`), { state: 'starting' });
  // Capturing, not yet listening: still starting.
  assert.deepEqual(stateFromLog(`${START_MARK} x ---\n[t INFO voxl::mac] capturing display 1 with ScreenCaptureKit at 10x10\n`), { state: 'starting' });
});

test('the LaunchAgent runs Voxl through a fixed /bin/sh line, everything else its positional arguments', () => {
  const plist = launchAgentPlist({ bin: '/Users/me/Applications/Threadbear Screen.app/Contents/MacOS/voxl', pwFile: '/data/screen/password', port: 6901, host: 'studio.example.ts.net', title: 'Mike\'s "studio" & <co>', logFile: '/Users/me/Library/Logs/Threadbear/screen.log' });
  assert.match(plist, /<key>Label<\/key>\s*<string>com\.mikerosoft\.threadbear\.screen<\/string>/);
  const args = [...plist.match(/<array>([\s\S]*?)<\/array>/)![1].matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]);
  assert.deepEqual(args, [
    '/bin/sh',
    '-c',
    SCREEN_SH.replace(/&/g, '&amp;').replace(/"/g, '&quot;'),
    'sh',
    '/data/screen/password',
    '/Users/me/Applications/Threadbear Screen.app/Contents/MacOS/voxl',
    '6901',
    'studio.example.ts.net',
    'Mike\'s &quot;studio&quot; &amp; &lt;co&gt;',
  ]);
  assert.equal(SCREEN_SH, 'VOXL_PASSWORD=$(cat "$1") exec "$2" --addr 127.0.0.1 --port "$3" --allowed-hosts "$4" --title "$5"');
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(plist, /<key>KeepAlive<\/key>\s*<true\/>/);
  assert.match(plist, /<key>ThrottleInterval<\/key>\s*<integer>30<\/integer>/);
  assert.match(plist, /<key>StandardOutPath<\/key>\s*<string>\/Users\/me\/Library\/Logs\/Threadbear\/screen\.log<\/string>/);
  assert.match(plist, /<key>StandardErrorPath<\/key>\s*<string>\/Users\/me\/Library\/Logs\/Threadbear\/screen\.log<\/string>/);
  assert.ok(!plist.includes('VOXL_PASSWORD='.repeat(2)), 'no password in it');
});

// A Mac with Tailscale, launchd and codesign, all faked: what ran, and the
// files the manager wrote.
function fakeMac(opts: { sha?: string; tailscale?: 'running' | 'stopped' } = {}) {
  const dir = tmpDir('tb-screen-');
  const home = path.join(dir, 'data');
  const userHome = path.join(dir, 'user');
  fs.mkdirSync(home, { recursive: true });
  const tsCli = path.join(dir, 'tailscale');
  fs.writeFileSync(tsCli, '');
  const tarball = Buffer.from('a voxl tarball');
  const calls: string[][] = [];
  let loaded = false;
  let serving: Record<string, unknown> = {};
  const exec: Exec = async (file, args) => {
    calls.push([file, ...args]);
    const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
    if (file === tsCli && args[0] === 'status') return opts.tailscale === 'stopped' ? { code: 1, stdout: '', stderr: 'stopped' } : ok(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'studio.example.ts.net.' } }));
    if (file === tsCli && args[0] === 'serve' && args[1] === 'status') return ok(JSON.stringify(serving));
    if (file === tsCli && args[0] === 'serve' && args[1] === '--bg') {
      serving = { Web: { 'studio.example.ts.net:6901': { Handlers: { '/': { Proxy: args[3] } } } } };
      return ok();
    }
    if (file === tsCli && args[0] === 'serve' && args[2] === 'off') {
      serving = {};
      return ok();
    }
    if (file === '/usr/bin/tar') {
      const into = args[args.indexOf('-C') + 1];
      fs.mkdirSync(path.join(into, 'voxl-9.9.9-macos-arm64'), { recursive: true });
      fs.writeFileSync(path.join(into, 'voxl-9.9.9-macos-arm64', 'voxl'), '#!voxl');
      return ok();
    }
    if (file === '/usr/bin/security') return ok('  0 valid identities found\n');
    if (file === '/usr/bin/codesign') return ok();
    if (file === '/bin/launchctl' && args[0] === 'print') return loaded ? ok() : { code: 113, stdout: '', stderr: 'not found' };
    if (file === '/bin/launchctl' && args[0] === 'bootstrap') {
      loaded = true;
      return ok();
    }
    if (file === '/bin/launchctl' && args[0] === 'bootout') {
      loaded = false;
      return ok();
    }
    return { code: 1, stdout: '', stderr: `unexpected ${file}` };
  };
  const fetched: string[] = [];
  const clock = new FakeClock();
  let changes = 0;
  const manager = new ScreenManager({
    home,
    userHome,
    platform: 'darwin',
    arch: 'arm64',
    uid: 501,
    exec,
    fetch: async (url) => {
      fetched.push(url);
      return { ok: true, status: 200, arrayBuffer: async () => tarball.buffer.slice(tarball.byteOffset, tarball.byteOffset + tarball.length) as ArrayBuffer };
    },
    tailscale: [tsCli],
    build: { version: '9.9.9', url: 'https://example.com/voxl.tar.gz', dir: 'voxl-9.9.9-macos-arm64', sha256: opts.sha ?? crypto.createHash('sha256').update(tarball).digest('hex') },
    name: () => 'studio',
    onChange: () => changes++,
    clock,
    log: nullLogger,
  });
  const settle = async () => {
    for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
  };
  return { dir, home, userHome, tsCli, calls, fetched, manager, clock, settle, changes: () => changes, isLoaded: () => loaded };
}

test('switched on, it sets the screen up once: the app, a 0600 password, the LaunchAgent and tailscale serve', async () => {
  const m = fakeMac();
  try {
    assert.deepEqual(m.manager.info(), { state: 'off' });
    assert.deepEqual(await m.manager.set(true), { state: 'starting' });
    await m.settle();
    assert.equal(JSON.parse(fs.readFileSync(path.join(m.home, 'runner.json'), 'utf8')).screen.on, true);
    // The app, signed ad hoc pinned to its bundle id with no Apple Development identity.
    const app = path.join(m.userHome, 'Applications', 'Threadbear Screen.app');
    assert.equal(fs.readFileSync(path.join(app, 'Contents', 'MacOS', 'voxl'), 'utf8'), '#!voxl');
    assert.match(fs.readFileSync(path.join(app, 'Contents', 'Info.plist'), 'utf8'), /com\.mikerosoft\.threadbear\.screen[\s\S]*LSUIElement/);
    const sign = m.calls.find((c) => c[0] === '/usr/bin/codesign')!;
    assert.deepEqual(sign.slice(1, 7), ['--force', '--timestamp=none', '--sign', '-', '--requirements', '=designated => identifier "com.mikerosoft.threadbear.screen"']);
    const pw = path.join(m.home, 'screen', 'password');
    assert.match(fs.readFileSync(pw, 'utf8').trim(), /^[A-Za-z0-9_-]{32}$/);
    assert.equal(fs.statSync(pw).mode & 0o777, 0o600);
    const plist = fs.readFileSync(path.join(m.userHome, 'Library', 'LaunchAgents', 'com.mikerosoft.threadbear.screen.plist'), 'utf8');
    assert.ok(plist.includes(`<string>${pw}</string>`) && plist.includes('<string>studio.example.ts.net</string>'));
    assert.ok(m.calls.some((c) => c.join(' ') === `/bin/launchctl bootstrap gui/501 ${path.join(m.userHome, 'Library', 'LaunchAgents', 'com.mikerosoft.threadbear.screen.plist')}`));
    assert.ok(m.calls.some((c) => c.join(' ') === `${m.tsCli} serve --bg --https=6901 http://127.0.0.1:6901`));
    // No password on any command line.
    const secret = fs.readFileSync(pw, 'utf8').trim();
    assert.ok(!m.calls.flat().some((a) => a.includes(secret)));
    // Started, nothing from Voxl yet, with its tailnet name.
    assert.deepEqual(m.manager.info(), { state: 'starting', host: 'studio.example.ts.net' });
    const log = path.join(m.userHome, 'Library', 'Logs', 'Threadbear', 'screen.log');
    fs.appendFileSync(log, DECLINED);
    assert.deepEqual(m.manager.info(), { state: 'needs-permission', needs: ['screen'], host: 'studio.example.ts.net' });
    fs.appendFileSync(log, RUNNING.split('\n').slice(1).join('\n'));
    assert.deepEqual(m.manager.info(), { state: 'on', host: 'studio.example.ts.net' });
    assert.equal(m.manager.url(), `https://studio.example.ts.net:6901/?token=${encodeURIComponent(secret)}`);
    // Again (the runner's next start): nothing downloaded, signed or restarted.
    const before = m.calls.length;
    m.manager.start();
    await m.settle();
    const again = m.calls.slice(before).map((c) => `${path.basename(c[0])} ${c[1]}`);
    assert.ok(!again.some((c) => /codesign|bootstrap|bootout|tar /.test(c)), again.join(', '));
    assert.equal(m.fetched.length, 1);
    m.manager.stop();
    // Off: off launchd and the tailnet, keeping the app and the password.
    assert.deepEqual(await m.manager.set(false), { state: 'off' });
    assert.equal(m.isLoaded(), false);
    assert.ok(m.calls.some((c) => c.join(' ') === `${m.tsCli} serve --https=6901 off`));
    assert.ok(!fs.existsSync(path.join(m.userHome, 'Library', 'LaunchAgents', 'com.mikerosoft.threadbear.screen.plist')));
    assert.ok(fs.existsSync(app) && fs.existsSync(pw));
    assert.ok(m.changes() > 0);
  } finally {
    fs.rmSync(m.dir, { recursive: true, force: true });
  }
});

test("it refuses a Voxl that isn't pinned or doesn't match, and says when Tailscale isn't running", async () => {
  for (const [opts, said] of [
    [{ sha: 'PENDING' }, "This runner's Voxl build isn't pinned yet."],
    [{ sha: '0'.repeat(64) }, "The Voxl download didn't match its pinned SHA-256, so it wasn't used."],
    [{ tailscale: 'stopped' as const }, "Tailscale isn't running on this Mac."],
  ] as const) {
    const m = fakeMac(opts);
    try {
      await m.manager.set(true);
      await m.settle();
      assert.equal(m.manager.info()?.state, 'failed');
      assert.equal(m.manager.info()?.message, said);
      assert.ok(!m.calls.some((c) => c[0] === '/bin/launchctl' && c[1] === 'bootstrap'));
      assert.ok(!fs.existsSync(path.join(m.userHome, 'Applications', 'Threadbear Screen.app')));
    } finally {
      fs.rmSync(m.dir, { recursive: true, force: true });
    }
  }
});

test("another runner's screen password comes sealed to this runner's key, and opens only here", async () => {
  const target = fakeMac();
  const store = new SecretStore(path.join(target.dir, 'main-secrets'));
  const other = new SecretStore(path.join(target.dir, 'other-secrets'));
  try {
    await target.manager.set(true);
    await target.settle();
    // Not on yet: nothing to seal.
    assert.throws(() => target.manager.token(store.publicKey(), 'r-studio'), /isn't on/);
    fs.appendFileSync(path.join(target.userHome, 'Library', 'Logs', 'Threadbear', 'screen.log'), RUNNING.split('\n').slice(1).join('\n'));
    const secret = fs.readFileSync(path.join(target.home, 'screen', 'password'), 'utf8').trim();
    const answer = target.manager.token(store.publicKey(), 'r-studio');
    assert.equal(answer.host, 'studio.example.ts.net');
    assert.equal(answer.port, 6901);
    assert.ok(!JSON.stringify(answer).includes(secret), 'never in the clear');
    assert.equal(store.openBytes(Buffer.from(answer.box, 'base64'), screenSealInfo('r-studio')).toString('utf8'), secret);
    assert.throws(() => other.openBytes(Buffer.from(answer.box, 'base64'), screenSealInfo('r-studio')));
    assert.throws(() => store.openBytes(Buffer.from(answer.box, 'base64'), screenSealInfo('r-other')));

    // The main Mac's screen.open: asks once, keeps it in memory.
    const home = path.join(target.dir, 'main');
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'runner.json'), JSON.stringify({ experiments: { runnerScreens: true } }));
    let asked = 0;
    const threads: { text: string; title: string }[] = [];
    const rpc = new ScreenRpc({
      home,
      selfId: () => 'r-main',
      manager: new ScreenManager({ home, platform: 'darwin', name: () => 'main', clock: target.clock, log: nullLogger }),
      remoteBlocked: () => undefined,
      relay: {
        set: async () => ({ screen: { state: 'starting' } }),
        token: async (_id, key) => {
          asked++;
          return target.manager.token(key, 'r-studio');
        },
      },
      runner: async (id) => (id === 'r-studio' ? { name: 'studio', screen: { state: 'on', host: 'studio.example.ts.net' } } : undefined),
      sealKey: () => store.publicKey(),
      openBox: (box, info) => store.openBytes(box, info),
      startThread: (p) => {
        threads.push(p);
        return 't-approve';
      },
      openSettings: async () => {},
      clock: target.clock,
      log: nullLogger,
    });
    const url = `https://studio.example.ts.net:6901/?token=${encodeURIComponent(secret)}`;
    assert.deepEqual(await rpc.open({ runnerId: 'r-studio' }), { url });
    assert.deepEqual(await rpc.open({ runnerId: 'r-studio' }), { url });
    assert.equal(asked, 1);
    await assert.rejects(rpc.open({ runnerId: 'r-nope' }), /No runner/);
    // A relayed switch's answer stands until that runner's next heartbeat.
    assert.deepEqual(await rpc.set({ runnerId: 'r-studio', on: true }), { screen: { state: 'starting' } });
    assert.deepEqual(rpc.other('r-studio', { state: 'off' }, target.clock.now() - 1), { state: 'starting' });
    assert.deepEqual(rpc.other('r-studio', { state: 'off' }, target.clock.now() + 1), { state: 'off' });
    // Approving another Mac starts a thread here, naming it and its host.
    assert.deepEqual(await rpc.approve({ runnerId: 'r-studio' }), { threadId: 't-approve' });
    assert.match(threads[0].text, /studio\.example\.ts\.net/);
    assert.match(threads[0].text, /ask_secret/);
    assert.equal(threads[0].text, approvePrompt({ name: 'studio', host: 'studio.example.ts.net' }));
    // The experiment off: none of it.
    fs.writeFileSync(path.join(home, 'runner.json'), JSON.stringify({}));
    await assert.rejects(rpc.open({ runnerId: 'r-studio' }), /experiment/);
  } finally {
    fs.rmSync(target.dir, { recursive: true, force: true });
  }
});

test("another runner's screen is taken only in the shape the app reads", () => {
  assert.deepEqual(screenInfoOf({ state: 'on', needs: ['input', 'x', 'input'], host: 'a.example.ts.net', extra: 1 }), { state: 'on', needs: ['input'], host: 'a.example.ts.net' });
  assert.deepEqual(screenInfoOf({ state: 'failed', message: 'x'.repeat(500), host: 'not a host' }), { state: 'failed', message: 'x'.repeat(200) });
  assert.equal(screenInfoOf({ state: 'sideways' }), undefined);
  assert.equal(screenInfoOf(null), undefined);
});

test('nothing happens where there can be no screen', async () => {
  const dir = tmpDir('tb-screen-');
  try {
    const off = new ScreenManager({ home: dir, platform: 'linux', name: () => 'x', clock: new FakeClock(), log: nullLogger });
    assert.equal(off.info(), undefined);
    await assert.rejects(off.set(true), /Only a Mac/);
    const box = new ScreenManager({ home: dir, platform: 'darwin', off: true, name: () => 'x', clock: new FakeClock(), log: nullLogger });
    assert.equal(box.supported, false);
    assert.ok(!fs.existsSync(path.join(dir, 'runner.json')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
