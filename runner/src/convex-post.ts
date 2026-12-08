import { credentialUrlProblem } from './secure-url.ts';
import { wellFormedJson } from './well-formed-json.ts';
import { withNetworkCause } from './network-cause.ts';

export const POST_TIMEOUT_MS = 15_000;

export type ConvexPost = (kind: 'mutation' | 'query' | 'action', fn: string, args: Record<string, unknown>) => Promise<unknown>;

// POST /api/mutation or /api/query on a Convex deployment, the plain HTTP
// API, so a write needs no client and a fake is one function.
//
// Every body has the runner key in it, so: only to an https URL, or plain
// http to this Mac (config.ts already turns sync off for any other, this
// is for any caller that didn't go through it), and never a redirect, as
// fetch sends a 307's or 308's body on to wherever it points. Convex's
// /api/mutation and /api/query answer without one.
export function convexPoster(url: string, fetchFn: typeof fetch = fetch): ConvexPost {
  const base = url.replace(/\/+$/, '');
  const problem = credentialUrlProblem(base);
  return async (kind, fn, args) => {
    if (problem) throw new Error(`The sync URL ${problem}.`);
    const res = await fetchFn(`${base}/api/${kind}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // No half emoji (a cut through one in a message or a tool line):
      // the phone and the website read these back strictly too (well-formed-json.ts).
      body: wellFormedJson(JSON.stringify({ path: fn, args, format: 'json' })),
      redirect: 'error',
      signal: AbortSignal.timeout(POST_TIMEOUT_MS),
    }).catch((e: unknown) => { throw withNetworkCause(e); });
    const body = (await res.json().catch((e: unknown) => {
      // A write may already have committed. Keep the read failure useful
      // without copying JSON parser snippets from the private response.
      throw withNetworkCause(new Error(`Couldn't read the Convex reply (HTTP ${res.status})`, { cause: e }));
    })) as { status?: string; value?: unknown; errorMessage?: string; errorData?: unknown } | undefined;
    if (!res.ok || !body || body.status !== 'success') {
      // A ConvexError's data (`{ kind, message }`), as the Convex client
      // keeps it, so forbiddenText can tell a runner key's refusal. Its
      // message is the error's own: a ConvexError's errorMessage over HTTP
      // is only "[Request ID: …] Server Error", and the backend's refusals
      // (tooMany, badArgs) are written for whoever ran the tb command to
      // read. Anything else keeps errorMessage, request id and all.
      const said = (body?.errorData as { message?: unknown } | null | undefined)?.message;
      const message = typeof said === 'string' && said.trim() ? said : (body?.errorMessage ?? `HTTP ${res.status}`);
      throw Object.assign(new Error(message), body?.errorData !== undefined ? { data: body.errorData } : {});
    }
    return body.value;
  };
}
