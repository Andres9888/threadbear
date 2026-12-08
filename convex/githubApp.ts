// GitHub App installation tokens for a box's repo (docs/virtual-runners.md,
// decision 11; docs/protocol/boxes.md, "Its repo's git token"). The App's
// private key signs a JWT here, GitHub trades it for a token limited to one
// repo's contents, read-only. Nothing is stored. Convex's default runtime:
// WebCrypto, atob and btoa, no Buffer.
import { ConvexError } from 'convex/values';

export type GithubRepo = { owner: string; repo: string };
export type InstallationToken = { token: string; expiresAt: number };

const API = 'https://api.github.com';
const INSTALLATIONS_PAGE = 'https://github.com/settings/installations';

/** `owner` and `repo` from an https GitHub origin, else undefined. */
export function githubRepo(origin: string): GithubRepo | undefined {
  const m = /^https:\/\/[Gg][Ii][Tt][Hh][Uu][Bb]\.[Cc][Oo][Mm]\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100}?)(\.git)?\/?$/.exec(origin);
  // `.` and `..` would walk the API's path somewhere else.
  return m && m[2] !== '.' && m[2] !== '..' ? { owner: m[1]!, repo: m[2]! } : undefined;
}

/**
 * The App's id and private key from the deployment's environment, or a
 * `notConfigured` error naming what's missing.
 */
export function appCredentials(env: Record<string, string | undefined>): { appId: string; pem: string } {
  const appId = env.GITHUB_APP_ID?.trim();
  const pem = env.GITHUB_APP_PRIVATE_KEY?.trim();
  const missing = [!appId && 'GITHUB_APP_ID', !pem && 'GITHUB_APP_PRIVATE_KEY'].filter(Boolean);
  if (missing.length) throw new ConvexError({ kind: 'notConfigured', message: `${missing.join(' and ')} must be set on this deployment for a box to read a private GitHub repo (docs/guide.md, "Private repos on a virtual runner").` });
  return { appId: appId!, pem: pem! };
}

const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const textB64url = (s: string) => b64url(new TextEncoder().encode(s));

// A DER length: short form below 128, else 0x81 or 0x82 and the bytes.
function derLength(n: number): number[] {
  if (n < 0x80) return [n];
  if (n < 0x100) return [0x81, n];
  return [0x82, n >> 8, n & 0xff];
}

// PKCS#1's RSAPrivateKey inside PKCS#8's PrivateKeyInfo, which is all
// WebCrypto imports: version 0, the rsaEncryption algorithm, the key.
function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array {
  const algorithm = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
  const body = [0x02, 0x01, 0x00, ...algorithm, 0x04, ...derLength(pkcs1.length), ...pkcs1];
  return Uint8Array.from([0x30, ...derLength(body.length), ...body]);
}

/**
 * The key's PKCS#8 bytes, from the PEM GitHub gives (PKCS#1, "BEGIN RSA
 * PRIVATE KEY") or a PKCS#8 one, as pasted: multi-line, with `\n` written
 * out, or the whole PEM in base64.
 */
export function privateKeyDer(raw: string): Uint8Array {
  let pem = raw.trim().replace(/\\n/g, '\n');
  if (!pem.includes('-----BEGIN')) {
    try {
      pem = atob(pem.replace(/\s+/g, ''));
    } catch {
      // Not base64 either: refused below.
    }
  }
  const m = /-----BEGIN (RSA )?PRIVATE KEY-----([\s\S]+?)-----END (RSA )?PRIVATE KEY-----/.exec(pem);
  if (!m || (m[1] ?? '') !== (m[3] ?? '')) throw new ConvexError({ kind: 'notConfigured', message: "GITHUB_APP_PRIVATE_KEY isn't a private key in PEM form: paste the whole .pem file GitHub gave." });
  let der: Uint8Array;
  try {
    der = fromB64(m[2]!.replace(/\s+/g, ''));
  } catch {
    throw new ConvexError({ kind: 'notConfigured', message: "GITHUB_APP_PRIVATE_KEY's PEM body isn't base64." });
  }
  return m[1] ? pkcs1ToPkcs8(der) : der;
}

/** The App's JWT: RS256, issued a minute ago (GitHub's clock may be behind), for nine minutes. */
export async function appJwt(appId: string, pem: string, nowSec: number): Promise<string> {
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey('pkcs8', privateKeyDer(pem) as Uint8Array<ArrayBuffer>, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  } catch (e) {
    if (e instanceof ConvexError) throw e;
    throw new ConvexError({ kind: 'notConfigured', message: "GITHUB_APP_PRIVATE_KEY can't be read as an RSA private key." });
  }
  const signing = `${textB64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${textB64url(JSON.stringify({ iat: nowSec - 60, exp: nowSec + 540, iss: appId }))}`;
  const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(signing)));
  return `${signing}.${b64url(signature)}`;
}

const headers = (jwt: string) => ({ Accept: 'application/vnd.github+json', Authorization: `Bearer ${jwt}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'threadbear' });

async function githubSaid(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { message?: unknown } | null;
  return typeof body?.message === 'string' ? `: ${body.message.slice(0, 200)}` : '';
}

/**
 * A token that can read `repo`'s contents, from the App's installation on
 * it: GitHub finds the installation, then mints a token narrowed to that
 * one repo and `contents: read`, whatever else the installation may do.
 */
export async function installationToken(fetchFn: typeof fetch, appId: string, pem: string, repo: GithubRepo, nowSec: number): Promise<InstallationToken> {
  const jwt = await appJwt(appId, pem, nowSec);
  const name = `${repo.owner}/${repo.repo}`;
  const found = await fetchFn(`${API}/repos/${repo.owner}/${repo.repo}/installation`, { method: 'GET', headers: headers(jwt) });
  if (found.status === 404) throw new ConvexError({ kind: 'notInstalled', message: `The GitHub App isn't installed on ${name}. Add the repo to its installation at ${INSTALLATIONS_PAGE}.` });
  if (!found.ok) throw new ConvexError({ kind: 'github', status: found.status, message: `GitHub refused to find the App's installation on ${name} (HTTP ${found.status})${await githubSaid(found)}.` });
  const id = ((await found.json()) as { id?: unknown }).id;
  if (typeof id !== 'number' || !Number.isSafeInteger(id)) throw new ConvexError({ kind: 'github', status: found.status, message: `GitHub's answer for ${name}'s installation has no id.` });
  const minted = await fetchFn(`${API}/app/installations/${id}/access_tokens`, {
    method: 'POST',
    headers: { ...headers(jwt), 'Content-Type': 'application/json' },
    body: JSON.stringify({ repositories: [repo.repo], permissions: { contents: 'read' } }),
  });
  if (!minted.ok) throw new ConvexError({ kind: 'github', status: minted.status, message: `GitHub refused a token for ${name} (HTTP ${minted.status})${await githubSaid(minted)}.` });
  const got = (await minted.json()) as { token?: unknown; expires_at?: unknown };
  const expiresAt = typeof got.expires_at === 'string' ? Date.parse(got.expires_at) : NaN;
  if (typeof got.token !== 'string' || !got.token || !Number.isFinite(expiresAt)) throw new ConvexError({ kind: 'github', status: minted.status, message: `GitHub's token answer for ${name} has no token or expiry.` });
  return { token: got.token, expiresAt };
}
