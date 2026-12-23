// Setting up the owner's cloud runner from the app (src/cloud-runner.ts):
// what's asked of Fly and the backend, and in which order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CloudRunner, setSealKey, type CloudRunnerDeps } from '../../src/cloud-runner.ts';
import type { FlyConnect } from '../../src/fly-connect.ts';

function make(over: { on?: boolean; canSeal?: boolean; state?: string; published?: boolean; full?: boolean; refuse?: boolean; url?: string; kept?: boolean } = {}) {
  const did: string[] = [];
  let sent: Record<string, unknown> = {};
  const deps: CloudRunnerDeps = {
    on: () => over.on ?? true,
    call: async (_kind, fn, args) => {
      did.push(fn);
      if (fn === 'cloudHost:cloud') return { canSeal: over.canSeal ?? true, full: over.full ?? false, ...(over.state ? { runner: { runnerId: 'cloud-1', state: over.state } } : {}) };
      if (fn === 'cloudHost:removeCloud') return args.runnerId === 'cloud-1';
      sent = args;
      if (over.refuse) throw new Error('no');
      return null;
    },
    fly: {
      state: () => ({ step: 'idle' }),
      start: async () => ({ url: 'https://fly.io/x' }),
      cancel: async () => (did.push('cancel'), true),
      createApp: async (orgId: string) => (did.push('createApp ' + orgId), { app: 'threadbear-x', org: { id: orgId, name: 'Personal' }, region: 'syd', key: 'FlyV1 fm2_k', keyExpiresAt: 9, revoked: !over.kept }),
    } as unknown as FlyConnect,
    runnerId: 'm5', url: over.url ?? 'https://x.convex.cloud', commit: () => 'a'.repeat(40),
    setSealKey: async () => void did.push('setSealKey'),
    fetch: (async () => new Response(null, { status: over.published === false ? 404 : 200 })) as typeof fetch,
  };
  return { cloud: new CloudRunner(deps), did, sent: () => sent };
}

test('makes the app, then asks the backend for a machine in it', async () => {
  const s = make({ canSeal: false });
  assert.deepEqual(await s.cloud.create('o1'), { flySignedOut: true });
  assert.deepEqual(s.did, ['cloudHost:cloud', 'setSealKey', 'createApp o1', 'cloudHost:setUpCloud']);
  const { runnerId, ...rest } = s.sent();
  assert.match(String(runnerId), /^cloud-[0-9a-f]{8}$/);
  assert.deepEqual(rest, { flyKey: 'FlyV1 fm2_k', keyExpiresAt: 9, app: 'threadbear-x', org: 'Personal', region: 'syd', commit: 'a'.repeat(40), name: 'Cloud', ownerRunnerId: 'm5' });
});

test('what would fail is found before the Fly sign-in is spent, and a failed one can be made again', async () => {
  for (const over of [{ state: 'ready' }, { state: 'removing' }, { published: false }, { full: true }, { url: 'http://127.0.0.1:3210' }]) {
    const s = make(over);
    await assert.rejects(s.cloud.create('o1'));
    assert.deepEqual(s.did, ['cloudHost:cloud']);
  }
  await make({ state: 'failed' }).cloud.create('o1');
  const again = make({ refuse: true });
  await assert.rejects(again.cloud.create('o1'), /^Error: no$/);
  await assert.rejects(again.cloud.create('o1'), /^Error: no$/, 'not left as being set up');
  await assert.rejects(make({ refuse: true, kept: true }).cloud.create('o1'), /remove it in your Fly account/);
});

test('refused with the experiment off; only the runner named is deleted', async () => {
  const off = make({ on: false }).cloud;
  for (const f of [() => off.state(), () => off.connect(), () => off.cancel(), () => off.create('o1')]) await assert.rejects(f(), /experiment on/);
  await off.remove('cloud-1');
  await assert.rejects(make().cloud.remove('other'), /gone already/);
});

test('a runner that stops ends a Fly sign-in left part way, even with the experiment since turned off', async () => {
  const s = make({ on: false });
  await s.cloud.stop();
  assert.deepEqual(s.did, ['cancel']);
});

test("a seal key only goes to the backend this Mac syncs with, and never over one that's there", async () => {
  const url = 'https://x.convex.cloud';
  for (const [at, set] of [[{ url, canSeal: false }, true], [{ url, canSeal: true }, false], [{ url: 'https://other.convex.cloud', canSeal: false }, false]] as const) {
    const asked: string[][] = [];
    const done = setSealKey('/nowhere', url + '/', async (args, input) => {
      asked.push(args);
      if (args[0] === 'env') assert.equal(Buffer.from(input!, 'base64').length, 32);
      return JSON.stringify(at);
    });
    await (at.url === url ? done : assert.rejects(done, /different backend/));
    assert.equal(asked.some((a) => a[0] === 'env'), set);
  }
});
