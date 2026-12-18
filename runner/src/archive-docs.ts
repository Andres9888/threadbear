// What the thread index (archive-index.ts, the archiveSearch experiment;
// docs/archive-search-plan.md, stage 1) holds of each event, and how a
// query is made safe for SQLite's full-text search. Pure: the worker, the
// tests and the replay all go through these.
//
// One document per event. Only scrubbed text goes in, and a tool full sync
// would withhold (withhold.ts) goes in as an empty "withheld" row, so a
// search never finds it and read_thread can say why it's missing. The same
// rules as full sync's BodyCollector (full-sync.ts), kept per event here,
// as that one joins a tool's call, result and diffs into one body.
import type { PersistedEvent } from './protocol.ts';
import { outputOfJob, withholdPath, withholdReason } from './withhold.ts';

export type DocKind = 'user' | 'agent' | 'reasoning' | 'call' | 'result' | 'diff' | 'action' | 'plan' | 'note' | 'error' | 'withheld';

// A document about to go in: `text` is as the event has it (not yet
// scrubbed), or `blob` names the file holding a cut tool result whole.
export type RawDoc = { seq: number; ts: number; kind: DocKind; tool?: string; text: string; blob?: string; reason?: string };

// Tools a thread can have open before the oldest is forgotten (as full sync).
const OPEN_PER_THREAD = 200;
const SAFE_JOBS = 500;

// A search's own answer: snippets of other threads, which would make every
// thread that searched for a word look like one about it. A read_thread's
// answer stays: on Mike's replay a thread that had read another was what an
// agent went on to open in 3 of 79 searches.
const COPY_TOOLS = /(?:^|__)search_threads$/;

type Open = { seq: number; name: string; withheld?: string; background: boolean; docs: number[] };

/** One thread's withhold state, fed its events in order. */
export class DocBuilder {
  private open = new Map<string, Open>();
  private safeJobs = new Set<string>();
  // Seqs indexed earlier that a later event showed must not be (a diff of a
  // secret file under a call already in): the caller takes them out.
  readonly retract: { seq: number; reason: string; ts: number; tool: string }[] = [];

  /** The document this event makes, if any. */
  see(e: PersistedEvent): RawDoc | undefined {
    const ts = Date.parse(e.ts) || 0;
    switch (e.type) {
      case 'user.message':
        return text(e.seq, ts, 'user', e.text);
      case 'assistant.text':
        return text(e.seq, ts, 'agent', e.text);
      case 'reasoning':
        return text(e.seq, ts, 'reasoning', e.text);
      case 'plan.proposed':
        return text(e.seq, ts, 'plan', e.text);
      case 'system.note':
        return text(e.seq, ts, 'note', e.text);
      case 'error':
        return text(e.seq, ts, 'error', e.message);
      case 'action.run': {
        const why = withholdReason({ input: { command: e.command } });
        if (why) return { seq: e.seq, ts, kind: 'withheld', tool: 'action', text: '', reason: why };
        return text(e.seq, ts, 'action', eventText(e));
      }
      case 'tool.call': {
        const input = e.input ?? {};
        // Stopping a job prints nothing of what it printed.
        const job = /stop|kill/i.test(e.name) ? undefined : outputOfJob(input);
        const withheld = withholdReason(e) ?? (job !== undefined && !this.safeJobs.has(job) ? 'output of an earlier command' : undefined);
        const o: Open = { seq: e.seq, name: e.name, background: input.run_in_background === true, docs: [], ...(withheld ? { withheld } : {}) };
        this.open.set(e.itemId, o);
        if (this.open.size > OPEN_PER_THREAD) this.open.delete(this.open.keys().next().value!);
        if (withheld) return { seq: e.seq, ts, kind: 'withheld', tool: e.name, text: '', reason: withheld };
        o.docs.push(e.seq);
        return { seq: e.seq, ts, kind: 'call', tool: e.name, text: eventText(e) };
      }
      case 'edit.diff': {
        const o = this.open.get(e.itemId);
        // From before anything here followed the thread: nothing says it's safe.
        if (!o) return undefined;
        const why = withholdPath(e.path);
        if (why && !o.withheld) {
          o.withheld = why;
          for (const seq of o.docs) this.retract.push({ seq, reason: why, ts, tool: o.name });
          o.docs = [];
        }
        if (o.withheld) return { seq: e.seq, ts, kind: 'withheld', tool: o.name, text: '', reason: o.withheld };
        o.docs.push(e.seq);
        return { seq: e.seq, ts, kind: 'diff', tool: o.name, text: eventText(e) };
      }
      case 'tool.result': {
        const o = this.open.get(e.itemId);
        if (!o) return undefined;
        this.open.delete(e.itemId);
        // A job started here that could be indexed: what's read of it later can too.
        if (!o.withheld && o.background) {
          const id = /\bID:?\s*["'`]?([\w-]+)/i.exec(e.text ?? '')?.[1];
          if (id) {
            if (this.safeJobs.size >= SAFE_JOBS) this.safeJobs.clear();
            this.safeJobs.add(id);
          }
        }
        if (o.withheld) return { seq: e.seq, ts, kind: 'withheld', tool: o.name, text: '', reason: o.withheld };
        if (COPY_TOOLS.test(o.name)) return undefined;
        const blob = e.truncated && e.blobPath ? e.blobPath : undefined;
        return { seq: e.seq, ts, kind: 'result', tool: o.name, text: e.text ?? '', ...(blob ? { blob } : {}) };
      }
      default:
        return undefined;
    }
  }
}

/** An event's words as the index has them (before scrubbing): the same for indexing and for a snippet or a read later. */
export function eventText(e: PersistedEvent): string {
  switch (e.type) {
    case 'user.message':
    case 'assistant.text':
    case 'reasoning':
    case 'plan.proposed':
    case 'system.note':
    case 'tool.result':
      return e.text ?? '';
    case 'error':
      return e.message ?? '';
    case 'action.run':
      return [e.title, e.command, e.text].filter(Boolean).join('\n');
    case 'tool.call':
      return [e.name, e.title, inputText(e.input ?? {})].filter(Boolean).join('\n');
    case 'edit.diff':
      return `${e.path}\n${(e.hunks ?? []).flatMap((h) => h.lines.map((l) => l.slice(1))).join('\n')}`;
    default:
      return '';
  }
}

function text(seq: number, ts: number, kind: DocKind, t: string | undefined): RawDoc | undefined {
  return t ? { seq, ts, kind, text: t } : undefined;
}

// A tool's input as words: each string or number with its key, so a path
// or a command reads as it was typed (JSON would glue `\n` onto the next word).
export function inputText(v: unknown, key = '', out: string[] = [], depth = 0): string {
  if (depth > 8) return out.join('\n');
  if (typeof v === 'string') out.push(key ? `${key}: ${v}` : v);
  else if (typeof v === 'number' || typeof v === 'boolean') out.push(key ? `${key}: ${v}` : String(v));
  else if (Array.isArray(v)) for (const x of v) inputText(x, key, out, depth + 1);
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) inputText(x, k, out, depth + 1);
  return depth === 0 ? out.join('\n') : '';
}

// ---- Queries. Nothing an agent typed reaches FTS5's query syntax: each word
// goes in as a quoted string ("" for a quote), so paths, dotted names,
// colons, dashes, stars, NEAR and AND are only ever words.

// What unicode61 counts as part of a word: letters, numbers, marks and
// private-use characters; everything else separates. Lowercased, as it is.
const WORD = /[\p{L}\p{N}\p{M}\p{Co}]+/gu;
// A query with more words than this is cut: past it nothing ranks better.
const MAX_WORDS = 32;

export function words(text: string): string[] {
  const out: string[] = [];
  for (const m of text.toLowerCase().matchAll(WORD)) if (!out.includes(m[0])) out.push(m[0]);
  return out;
}

function quoted(s: string): string {
  return `"${s.replace(/"/g, '""')}"`;
}

/** Ranked mode: any of the words (one letter only when there's nothing longer), BM25 over them. */
export function rankedMatch(query: string): { match: string; words: string[] } | undefined {
  const all = words(query);
  const long = all.filter((w) => w.length >= 2);
  const use = (long.length ? long : all).slice(0, MAX_WORDS);
  return use.length ? { match: use.map(quoted).join(' OR '), words: use } : undefined;
}

/** Exact mode: every word and every "quoted phrase", in any order (a phrase's words together). */
export function exactMatch(query: string): { match: string; words: string[] } | undefined {
  const parts: string[] = [];
  const all: string[] = [];
  const rest = query.replace(/"([^"]*)"/g, (_, phrase: string) => {
    const w = words(phrase);
    if (w.length) {
      parts.push(quoted(w.join(' ')));
      all.push(...w);
    }
    return ' ';
  });
  for (const w of words(rest)) {
    if (all.includes(w)) continue;
    parts.push(quoted(w));
    all.push(w);
  }
  return parts.length ? { match: parts.slice(0, MAX_WORDS).join(' AND '), words: [...new Set(all)] } : undefined;
}

// The plan's lean to recent events: up to 30% more for one written today,
// half that at two weeks old (docs/archive-search-plan.md, "What was measured").
export const RECENCY_BOOST = 0.3;
export const RECENCY_HALF_LIFE_MS = 14 * 24 * 3600_000;
export function recencyFactor(ageMs: number): number {
  return 1 + RECENCY_BOOST * 0.5 ** (Math.max(0, ageMs) / RECENCY_HALF_LIFE_MS);
}

/** A short piece of `text` around the most of `want` in one place, on one line. */
export function snippet(text: string, want: string[], width = 220): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= width) return flat;
  const hits: { at: number; w: number }[] = [];
  const lower = flat.toLowerCase();
  for (const m of lower.matchAll(WORD)) {
    const w = want.indexOf(m[0]);
    if (w >= 0) hits.push({ at: m.index, w });
    if (hits.length > 5000) break;
  }
  let start = 0;
  if (hits.length) {
    // The window holding the most different words; the first such.
    let best = -1;
    let j = 0;
    const seen = new Map<number, number>();
    for (let i = 0; i < hits.length; i++) {
      seen.set(hits[i].w, (seen.get(hits[i].w) ?? 0) + 1);
      while (hits[i].at - hits[j].at > width - 40) {
        const n = seen.get(hits[j].w)! - 1;
        if (n) seen.set(hits[j].w, n);
        else seen.delete(hits[j].w);
        j++;
      }
      if (seen.size > best) {
        best = seen.size;
        start = Math.max(0, hits[j].at - 40);
      }
    }
  }
  start = Math.min(start, flat.length - width);
  // On a word's edge, and never inside a surrogate pair.
  if (start > 0) {
    const sp = flat.lastIndexOf(' ', start);
    start = sp >= 0 && start - sp < 20 ? sp + 1 : start;
    if (/[\uDC00-\uDFFF]/.test(flat[start] ?? '')) start++;
  }
  let end = Math.min(flat.length, start + width);
  if (/[\uD800-\uDBFF]/.test(flat[end - 1] ?? '')) end--;
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
}
