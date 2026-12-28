// Whose Threadbear it is, for the phones (backend API 193): the main Mac fills
// in what has never been set, a phone's choice wins, and a picture taken away
// stays away.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, load, memoryBackend, outcome } from '../helpers/convex-memory.ts';
import { findProfile } from '../../src/profile-find.ts';
import type { Gh } from '../../src/land-gate.ts';

const OWNER = 'owner-key';
const MINI_KEY = 'tbr_mac-mini';
const { sha256 } = load('lib') as { sha256: (s: string) => Promise<string> };
const syncFn = load('sync');
const phoneFn = load('phone');

async function setup() {
  process.env.RUNNER_KEY = OWNER;
  delete process.env.RUNNER_KEY_NEXT;
  const b = memoryBackend();
  const now = Date.now();
  await b.ctx.db.insert('runnerKeys', { runnerId: 'cb921b2447ea', keyHash: await sha256(MINI_KEY), name: 'mac-mini', createdAt: 1 });
  const phone = async (token: string) => ({ token, id: await b.ctx.db.insert('tokens', { hash: await sha256(token), name: token, expiresAt: now + 100_000, createdAt: now }) });
  const [mine, other] = [await phone('mine'), await phone('other')];
  const file = (type = 'image/jpeg') => b.ctx.storage.store(new Blob(['x'], { type }));
  const photo = async (tokenId: string, type?: string) => {
    const storageId = await file(type);
    await b.ctx.db.insert('phoneUploads', { ticketHash: storageId, tokenId, issuedAt: now, storageId });
    return storageId;
  };
  const exists = async (id: string) => (await b.ctx.storage.getUrl(id)) !== null;
  const shown = () => call(b.ctx, phoneFn.profile, { token: mine.token }) as Promise<{ name?: string; picture?: string }>;
  return { ...b, mine, other, file, photo, exists, shown };
}

test('the main Mac fills in the name and picture once, and only it may', async () => {
  const s = await setup();
  assert.deepEqual(await s.shown(), {});
  assert.deepEqual(await call(s.ctx, syncFn.profileMissing, { key: OWNER }), { name: true, picture: true });
  assert.equal(await outcome(call(s.ctx, syncFn.fillProfile, { key: MINI_KEY, name: 'Mallory' })), 'forbidden');
  assert.equal(await outcome(call(s.ctx, phoneFn.profile, { token: 'bad' })), 'auth');

  const found = await s.file();
  await call(s.ctx, syncFn.fillProfile, { key: OWNER, name: '  Sam\nLee ', storageId: found });
  assert.deepEqual(await s.shown(), { name: 'Sam Lee', picture: await s.ctx.storage.getUrl(found) });
  assert.deepEqual(await call(s.ctx, syncFn.profileMissing, { key: OWNER }), { name: false, picture: false });

  const again = await s.file();
  await call(s.ctx, syncFn.fillProfile, { key: OWNER, name: 'Else', storageId: again });
  assert.equal((await s.shown()).name, 'Sam Lee');
  assert.equal(await s.exists(again), false, "one it didn't keep is deleted");
});

test("a phone's choice replaces the found one, and a removed one isn't found again", async () => {
  const s = await setup();
  const found = await s.file();
  await call(s.ctx, syncFn.fillProfile, { key: OWNER, name: 'Sam', storageId: found });
  const chosen = await s.photo(s.mine.id);
  const after = await call(s.ctx, phoneFn.setProfilePicture, { token: s.mine.token, storageId: chosen });
  assert.deepEqual(after, { name: 'Sam', picture: await s.ctx.storage.getUrl(chosen) });
  assert.equal(await s.exists(found), false);
  // Choosing the one that's there keeps its file, and so does the phone giving it up.
  await call(s.ctx, phoneFn.setProfilePicture, { token: s.mine.token, storageId: chosen });
  await call(s.ctx, phoneFn.discardImage, { token: s.mine.token, storageId: chosen });
  assert.equal(await s.exists(chosen), true);

  assert.deepEqual(await call(s.ctx, phoneFn.setProfilePicture, { token: s.mine.token }), { name: 'Sam' });
  assert.equal(await s.exists(chosen), false);
  assert.deepEqual(await call(s.ctx, syncFn.profileMissing, { key: OWNER }), { name: false, picture: false });
  await call(s.ctx, syncFn.fillProfile, { key: OWNER, storageId: await s.file() });
  assert.deepEqual(await s.shown(), { name: 'Sam' });
});

test('a phone can only use a picture it uploaded itself', async () => {
  const s = await setup();
  for (const storageId of [await s.photo(s.other.id), await s.file(), await s.photo(s.mine.id, 'video/mp4')]) {
    await assert.rejects(call(s.ctx, phoneFn.setProfilePicture, { token: s.mine.token, storageId }) as Promise<unknown>);
    assert.equal(await s.exists(storageId), true);
  }
  assert.deepEqual(await s.shown(), {});
});

// A 1 by 1 PNG.
const PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
const both = { name: true, picture: true };
const answers = (viewer: unknown): Gh => async () => ({ ok: true, stdout: JSON.stringify({ data: { viewer } }), stderr: '' });
const serves = (body: string | Uint8Array<ArrayBuffer>, asked: string[] = []) => (async (url: URL) => (asked.push(String(url)), new Response(body))) as unknown as typeof fetch;
const AVATAR = 'https://avatars.githubusercontent.com/u/1?s=512';

test("the picture is the signed-in GitHub account's, and the name the computer account's", async () => {
  const deps = { gh: answers({ name: 'Sam on GitHub', avatarUrl: AVATAR }), fetch: serves(PNG), login: () => 'sam' };
  const found = await findProfile(both, { ...deps, fullName: () => 'Sam Lee' });
  assert.equal(found.name, 'Sam Lee');
  assert.equal(found.picture?.mediaType, 'image/png');
  // An account with no name says its login, so GitHub's name is better.
  assert.equal((await findProfile(both, { ...deps, fullName: () => 'sam' })).name, 'Sam on GitHub');
  const noGh: Gh = async () => ({ ok: false, stdout: '', stderr: 'spawn gh ENOENT' });
  assert.deepEqual(await findProfile(both, { ...deps, gh: noGh, fullName: () => 'sam' }), { name: 'sam' });
});

test("a picture anywhere but GitHub's own host, or that isn't one, is left", async () => {
  const asked: string[] = [];
  const look = (avatarUrl: string, body: string | Uint8Array<ArrayBuffer>) => findProfile(both, { gh: answers({ avatarUrl }), fetch: serves(body, asked), fullName: () => 'Sam', login: () => 'x' });
  for (const url of ['http://avatars.githubusercontent.com/u/1', 'https://example.com/a.png', 'https://a:b@avatars.githubusercontent.com/u/1', 'https://avatars.githubusercontent.com:8443/u/1', 'nope']) {
    assert.deepEqual(await look(url, PNG), { name: 'Sam' });
  }
  assert.deepEqual(asked, []);
  assert.deepEqual(await look(AVATAR, '<html>'), { name: 'Sam' });
  assert.deepEqual(await look(AVATAR, new Uint8Array(3 * 1024 * 1024)), { name: 'Sam' });
});
