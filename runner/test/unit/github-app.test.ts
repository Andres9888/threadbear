// A box's GitHub token (convex/githubApp.ts; docs/virtual-runners.md,
// decision 11): the App's JWT, the two GitHub calls with a fake fetch, and
// which origins count as a GitHub repo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { load } from '../helpers/convex-memory.ts';

const gh = load('githubApp');

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PKCS8 = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
const PKCS1 = privateKey.export({ type: 'pkcs1', format: 'pem' }) as string;
const NOW = 1_800_000_000;

const part = (s: string) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

function checkJwt(jwt: string, appId: string, form = ''): void {
  const [h, p, sig] = jwt.split('.');
  assert.deepEqual(part(h!), { alg: 'RS256', typ: 'JWT' }, form);
  assert.deepEqual(part(p!), { iat: NOW - 60, exp: NOW + 540, iss: appId }, form);
  assert.equal(createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, Buffer.from(sig!, 'base64url')), true, `signed by the App key ${form}`);
}

const kindOf = (e: unknown) => (e as { data?: { kind?: string } }).data?.kind;
const messageOf = (e: unknown) => (e as { data?: { message?: string } }).data?.message ?? '';

test("the App's JWT is RS256 from a minute ago for nine minutes, from any form the key is pasted in", async () => {
  const forms = {
    'PKCS#8': PKCS8,
    'PKCS#1 (as GitHub gives it)': PKCS1,
    '\\n written out': PKCS1.trim().replace(/\n/g, '\\n'),
    'base64 of the PEM': Buffer.from(PKCS1).toString('base64'),
    'base64 of a PKCS#8 PEM': Buffer.from(PKCS8).toString('base64'),
    'with CRLF and spaces round it': `  ${PKCS1.replace(/\n/g, '\r\n')}  `,
  };
  for (const [form, pem] of Object.entries(forms)) checkJwt(await gh.appJwt('123456', pem, NOW), '123456', form);
});

test("a key that isn't one is refused as not configured", async () => {
  for (const pem of ['nope', '-----BEGIN RSA PRIVATE KEY-----\n!!!\n-----END RSA PRIVATE KEY-----', '-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----']) {
    await assert.rejects(gh.appJwt('1', pem, NOW), (e) => kindOf(e) === 'notConfigured', pem);
  }
});

test('the App id and key come from the environment, and a missing one is named', () => {
  assert.deepEqual(gh.appCredentials({ GITHUB_APP_ID: ' 42 ', GITHUB_APP_PRIVATE_KEY: PKCS1 }), { appId: '42', pem: PKCS1.trim() });
  const refusal = (env: Record<string, string>) => {
    try {
      gh.appCredentials(env);
    } catch (e) {
      return [kindOf(e), messageOf(e)];
    }
    return ['none', ''];
  };
  const [k1, m1] = refusal({ GITHUB_APP_PRIVATE_KEY: PKCS1 });
  assert.equal(k1, 'notConfigured');
  assert.match(m1!, /^GITHUB_APP_ID must be set/);
  assert.match(refusal({ GITHUB_APP_ID: '42' })[1]!, /^GITHUB_APP_PRIVATE_KEY must be set/);
  assert.match(refusal({ GITHUB_APP_ID: ' ' })[1]!, /^GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY must be set/);
});

test('only an https github.com origin is a GitHub repo', () => {
  const ok: [string, string, string][] = [
    ['https://github.com/mikecann/threadbear', 'mikecann', 'threadbear'],
    ['https://github.com/mikecann/threadbear.git', 'mikecann', 'threadbear'],
    ['https://github.com/mikecann/threadbear/', 'mikecann', 'threadbear'],
    ['https://GitHub.COM/Mike-Cann/Thread.Bear_x', 'Mike-Cann', 'Thread.Bear_x'],
    ['https://github.com/a/b.git.git', 'a', 'b.git'],
  ];
  for (const [origin, owner, repo] of ok) assert.deepEqual(gh.githubRepo(origin), { owner, repo }, origin);
  for (const bad of [
    'http://github.com/a/b',
    'git@github.com:a/b.git',
    'ssh://git@github.com/a/b.git',
    'https://gitlab.com/a/b',
    'https://github.com.evil.example/a/b',
    'https://evil.example/github.com/a/b',
    'https://github.com:443/a/b',
    'https://user:token@github.com/a/b',
    'https://x-access-token@github.com/a/b',
    'https://github.com/a',
    'https://github.com/a/b/c',
    'https://github.com/-a/b',
    'https://github.com/a/..',
    'https://github.com/a/.',
    'https://github.com/a/b?x=1',
    'https://github.com/a/b#frag',
    ' https://github.com/a/b',
    '',
  ]) {
    assert.equal(gh.githubRepo(bad), undefined, bad);
  }
});

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };
function fakeFetch(answers: { status: number; body: unknown }[]) {
  const calls: Call[] = [];
  const fetchFn = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    calls.push({ url, method: init.method, headers: init.headers, ...(init.body ? { body: init.body } : {}) });
    const a = answers.shift();
    if (!a) throw new Error('an unexpected call');
    return new Response(JSON.stringify(a.body), { status: a.status, headers: { 'Content-Type': 'application/json' } });
  };
  return { calls, fetchFn };
}

const REPO = { owner: 'mikecann', repo: 'threadbear' };

test('a token: the installation on the repo, then a token narrowed to that repo and read-only contents', async () => {
  const { calls, fetchFn } = fakeFetch([
    { status: 200, body: { id: 4242, account: { login: 'mikecann' } } },
    { status: 201, body: { token: 'ghs_TOKEN', expires_at: '2027-01-15T09:00:00Z', permissions: { contents: 'read' } } },
  ]);
  const got = await gh.installationToken(fetchFn, '123456', PKCS1, REPO, NOW);
  assert.deepEqual(got, { token: 'ghs_TOKEN', expiresAt: Date.parse('2027-01-15T09:00:00Z') });
  assert.deepEqual(
    calls.map((c) => [c.method, c.url]),
    [
      ['GET', 'https://api.github.com/repos/mikecann/threadbear/installation'],
      ['POST', 'https://api.github.com/app/installations/4242/access_tokens'],
    ],
  );
  for (const c of calls) {
    assert.equal(c.headers.Accept, 'application/vnd.github+json');
    assert.equal(c.headers['X-GitHub-Api-Version'], '2022-11-28');
    assert.equal(c.headers['User-Agent'], 'threadbear');
    const jwt = /^Bearer (.+)$/.exec(c.headers.Authorization!)?.[1];
    checkJwt(jwt!, '123456');
  }
  assert.deepEqual(JSON.parse(calls[1]!.body!), { repositories: ['threadbear'], permissions: { contents: 'read' } });
  assert.equal(calls[0]!.body, undefined);
});

test("an App not installed on the repo says so, with where to add it; GitHub's other refusals carry their status", async () => {
  const notThere = fakeFetch([{ status: 404, body: { message: 'Not Found' } }]);
  await assert.rejects(gh.installationToken(notThere.fetchFn, '1', PKCS1, REPO, NOW), (e) => {
    assert.equal(kindOf(e), 'notInstalled');
    assert.match(messageOf(e), /mikecann\/threadbear/);
    assert.match(messageOf(e), /https:\/\/github\.com\/settings\/installations/);
    return true;
  });
  assert.equal(notThere.calls.length, 1, 'no token asked for');

  const badJwt = fakeFetch([{ status: 401, body: { message: 'A JSON web token could not be decoded' } }]);
  await assert.rejects(gh.installationToken(badJwt.fetchFn, '1', PKCS1, REPO, NOW), (e) => kindOf(e) === 'github' && (e as { data: { status: number } }).data.status === 401 && /could not be decoded/.test(messageOf(e)));

  const refused = fakeFetch([
    { status: 200, body: { id: 7 } },
    { status: 422, body: { message: 'There is at least one repository that does not exist or is not accessible' } },
  ]);
  await assert.rejects(gh.installationToken(refused.fetchFn, '1', PKCS1, REPO, NOW), (e) => kindOf(e) === 'github' && (e as { data: { status: number } }).data.status === 422 && /HTTP 422/.test(messageOf(e)));
});
