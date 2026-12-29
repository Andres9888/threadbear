// The user's name and picture for the phones (backend API 193), which have no
// sign-in to take one from. The computer's own account has a name; its picture
// is usually one of the system's flowers, so the picture is the one on the
// GitHub account `gh` is signed in as, which is public. Without `gh`, or
// signed out, there's none, and the phone shows a letter until one is chosen
// there.
//
// The bytes go to the user's own backend. GitHub's address never does: each
// phone would then tell GitHub whenever the app opened.
import os from 'node:os';
import { imageBudget } from './image-budget.ts';
import { gh as realGh, type Gh } from './land-gate.ts';
import { accountFullName } from './user-name.ts';

export type FoundProfile = { name?: string; picture?: { bytes: Uint8Array; mediaType: string } };

const PICTURE_PX = 512;
const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 15_000;

type Deps = { gh?: Gh; fetch?: typeof fetch; fullName?: () => string | undefined; login?: () => string };

export async function findProfile(missing: { name: boolean; picture: boolean }, deps: Deps = {}): Promise<FoundProfile> {
  const fullName = (deps.fullName ?? accountFullName)();
  const login = (deps.login ?? (() => os.userInfo().username))();
  // An account with no name of its own answers with its login ("m5-mike").
  const named = fullName && fullName !== login ? fullName : undefined;
  if (!missing.picture && named) return { name: named };
  const viewer = await fetchViewer(deps.gh ?? realGh);
  const name = missing.name ? (named ?? viewer.name ?? fullName) : undefined;
  const picture = missing.picture && viewer.avatarUrl ? await fetchPicture(viewer.avatarUrl, deps.fetch ?? fetch) : undefined;
  return { ...(name ? { name } : {}), ...(picture ? { picture } : {}) };
}

async function fetchViewer(gh: Gh): Promise<{ name?: string; avatarUrl?: string }> {
  // From the temp folder, so no repo's own settings pick the host.
  const r = await gh(['api', 'graphql', '--hostname', 'github.com', '-f', `query={viewer{name avatarUrl(size:${PICTURE_PX})}}`], os.tmpdir());
  if (!r.ok) return {};
  try {
    const viewer = (JSON.parse(r.stdout) as { data?: { viewer?: { name?: unknown; avatarUrl?: unknown } } }).data?.viewer;
    return {
      ...(typeof viewer?.name === 'string' && viewer.name.trim() ? { name: viewer.name.trim() } : {}),
      ...(typeof viewer?.avatarUrl === 'string' ? { avatarUrl: viewer.avatarUrl } : {}),
    };
  } catch {
    return {};
  }
}

/** The picture at GitHub's own picture host, and nowhere else, or nothing. */
async function fetchPicture(address: string, fetchFn: typeof fetch): Promise<FoundProfile['picture']> {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.host !== 'avatars.githubusercontent.com' || url.username || url.password) return undefined;
  try {
    const res = await fetchFn(url, { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok || !res.body) return undefined;
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += part.byteLength;
      if (size > MAX_BYTES) return undefined;
      parts.push(part);
    }
    const bytes = new Uint8Array(Buffer.concat(parts));
    const image = imageBudget(bytes);
    return image ? { bytes, mediaType: image.mediaType } : undefined;
  } catch {
    return undefined;
  }
}
