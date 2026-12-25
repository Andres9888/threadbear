// The "Recent messages" part of a handoff note: what a fresh session on
// another login or provider is told about the thread so far. Modelled on
// T3 Code's handoff budget (packages/provider-core/src/server/handoffBudget.ts):
// messages and the work between them (commands with a little of their
// output, files edited, errors), not just the chat, so a model taking over
// mid-task knows what was already tried. The last user message, the last
// reply and the thread's first message go in first; the rest fill the
// budget from newest to oldest. Shown in the order they happened.
//
// Pictures attached to picked user messages come along too (up to
// HANDOFF_IMAGE_LIMIT, newest messages first), renumbered across the handoff
// and the new message so placePictures puts each picture at its own message.
//
// The note goes to another login or provider, so what it quotes of the work,
// the agent's own words and any message the user didn't type is masked first
// (scrub.ts). The user's own stay as typed: a key they pasted to be used still
// has to work. Of the tools' work it has only what the thread index would
// (workShown): one whose output that withholds (withhold.ts: `env list`, a
// read of a .env) is only named, with why.
import { sentByAgent, type ImageRef, type PersistedEvent } from './protocol.ts';
import { DocBuilder, withheldLabel, type RawDoc } from './archive-docs.ts';
import { scrubText, type Scrub } from './redaction.ts';
import { fromMike } from './runner/messages.ts';

export const HANDOFF_BUDGET = 16000;
export const HANDOFF_IMAGE_LIMIT = 6;
const MESSAGE_CHARS = 2000;
const OUTPUT_CHARS = 300;
const PICTURE_MARKER = /\[Picture (\d{1,3})\]/g;

type Item = {
  seq: number;
  text: string;
  role: 'user' | 'assistant' | 'work';
  prefix?: string;
  body?: string;
  images?: ImageRef[];
};

export type HistoryOptions = {
  maxImages?: number;
  resolveImage?: (ref: ImageRef) => ImageRef | undefined;
  // Number of images attached to the new message following the handoff, so
  // stray literal "[Picture N]" text in earlier messages cannot steal them.
  trailingImages?: number;
  // When the caller read only head + tail slices of a long log, the last seq
  // of the head slice: any item after it crosses an omitted window gap.
  windowGapAfterSeq?: number;
};

export type HistoryMask = {
  // Must not throw (Scrubber.safeText).
  mask: Scrub;
  // The work (commands, output, errors, edited files) is left out: what's
  // secret in it can't all be known yet.
  leaveOutWork?: boolean;
  // Messages the user didn't type, though nothing on them says so.
  notTyped?: ReadonlySet<number>;
};

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…' : s);

// What the thread index makes of each call, edit and result, by seq: the one
// say on which result is whose, what's withheld and what's shown at all. One
// it drops (a result of a call it doesn't know, or has let go of) isn't here,
// nor are search_threads' results, which it leaves out as copies.
// Started again where events are missing (between a long thread's start and its
// recent end), as an id can be used again there by a call that isn't here.
function workShown(events: PersistedEvent[]): Map<number, RawDoc> {
  const shown = new Map<number, RawDoc>();
  const give = (docs: RawDoc[]) => { for (const d of docs) shown.set(d.seq, d); };
  let index = new DocBuilder();
  const finish = () => {
    give(index.unanswered());
    give(index.retract.map((d) => ({ ...d, kind: 'withheld' as const, text: '' })));
  };
  let last: number | undefined;
  for (const e of events) {
    if (last !== undefined && e.seq !== last + 1) {
      finish();
      index = new DocBuilder();
    }
    last = e.seq;
    // Without its changed lines, which can be long and aren't in the note.
    if (e.type === 'edit.diff') give(index.see({ ...e, hunks: [] }));
    else if (e.type === 'tool.call' || e.type === 'tool.result' || e.type === 'turn.completed') give(index.see(e));
  }
  finish();
  return shown;
}

// One item per message, tool call (with its result folded in) and edited
// file, oldest first. `skipTurnId`'s own user message is left out: it
// follows the note. `skipSeqs` leaves out what isn't to be told: turns the user
// took back, and messages already recovered into the new prompt
// (withInterruptedMessages), so they aren't sent twice.
export function historyItems(events: PersistedEvent[], skipTurnId?: string, skipSeqs?: ReadonlySet<number>, { mask, leaveOutWork, notTyped }: HistoryMask = { mask: scrubText }): Item[] {
  const items: Item[] = [];
  const calls = new Map<string, (() => string)[]>();
  // Masked whole, then cut: half a secret no longer looks like one. And only
  // when its text is asked for, as outputs run to 64 KB and few are picked.
  const quote = (s: string, n: number) => clip(mask(s), n);
  const add = (seq: number, role: 'assistant' | 'work', ...parts: (() => string)[]) => {
    let text: string | undefined;
    items.push({ seq, role, get text() { return (text ??= parts.map((part) => part()).join('')); } });
    return parts;
  };
  // All of it first, as an edit of a secret file withholds the call before it.
  const work = leaveOutWork ? new Map<number, RawDoc>() : workShown(events);
  const edited = new Set<string>();
  // A summary's replacement comes later with its itemId (protocol.md,
  // Transient events): only the last text of an itemId is kept.
  const lastText = new Map<string, number>();
  for (const e of events) if (e.type === 'assistant.text' && !skipSeqs?.has(e.seq)) lastText.set(e.itemId, e.seq);
  for (const e of events) {
    if (skipSeqs?.has(e.seq)) {
      // Nor what comes of a call in them.
      if (e.type === 'tool.call') calls.delete(e.itemId);
      continue;
    }
    if (e.type === 'user.message') {
      if (skipTurnId && e.turnId === skipTurnId) continue;
      // An agent's message (another thread's, or a move's `then`) isn't
      // Mike's, though it came in as one.
      const who = !e.origin && (e.notOwner || sentByAgent(e.text)) ? 'Agent message' : 'User';
      const prefix = `${who}: `;
      const body = fromMike(e.text, e) && !notTyped?.has(e.seq) ? clip(e.text, MESSAGE_CHARS) : quote(e.text, MESSAGE_CHARS);
      const images = e.images?.length ? e.images : undefined;
      items.push({ seq: e.seq, role: 'user', text: `${prefix}${body}`, prefix, body, ...(images ? { images } : {}) });
    } else if (e.type === 'assistant.text') {
      if (e.text.trim() && lastText.get(e.itemId) === e.seq) add(e.seq, 'assistant', () => `Assistant: ${quote(e.text, MESSAGE_CHARS)}`);
    } else if (leaveOutWork) {
      continue;
    } else if (e.type === 'tool.call') {
      // An id used again is this call's from here on, shown or not.
      calls.delete(e.itemId);
      // Threadbear's own end_turn says nothing about the work.
      if (e.name.endsWith('end_turn')) continue;
      const doc = work.get(e.seq);
      if (doc?.kind === 'withheld') add(e.seq, 'work', () => `Tool: ${withheldLabel(doc.tool, doc.reason)}`);
      else if (doc) calls.set(e.itemId, add(e.seq, 'work', () => `Tool: ${quote(e.title, 200)}`));
    } else if (e.type === 'tool.result') {
      if (work.get(e.seq)?.kind !== 'result') continue;
      const call = calls.get(e.itemId);
      const out = e.text.trim();
      if (call && (out || !e.ok)) call.push(() => `\n  ${e.ok ? '→' : 'failed:'} ${quote(out, OUTPUT_CHARS).replace(/\n/g, '\n    ')}`);
    } else if (e.type === 'edit.diff') {
      // One withheld, its call says so.
      if (work.get(e.seq)?.kind !== 'diff') continue;
      // Once per file per edit: the same file edited again later shows again.
      const key = `${e.itemId}:${e.path}`;
      if (edited.has(key)) continue;
      edited.add(key);
      add(e.seq, 'work', () => `Edited: ${mask(e.path)}`);
    } else if (e.type === 'error') {
      add(e.seq, 'work', () => `Error: ${quote(e.message, 500)}`);
    }
  }
  return items;
}

type Slot = { kind: 'included'; ref: ImageRef } | { kind: 'unavailable' } | { kind: 'omitted' };
export type UserPictureMap = { slots: Slot[]; assigned: (number | undefined)[] };

// Rewrite [Picture N] references in items that didn't attach their own
// pictures: remap references to the latest contiguous user message's pictures
// so they follow its renumbering, mark references across an omitted-history
// gap so they cannot falsely name an earlier pre-gap picture, and neutralize
// any stray literal marker that would collide with a picture placed later.
function remapOrGuardMarkers(
  text: string,
  lastUser: UserPictureMap | undefined,
  afterGap: boolean,
  totalImages: number,
  placedSoFar: ReadonlySet<number>,
): string {
  if (!lastUser && !afterGap && totalImages <= 0) return text;
  return text.replace(PICTURE_MARKER, (match, n) => {
    const num = Number(n);
    const idx = num - 1;
    if (lastUser && idx >= 0 && idx < lastUser.slots.length) {
      const slot = lastUser.slots[idx];
      if (slot.kind === 'included') return `[Picture ${lastUser.assigned[idx]}]`;
      return slot.kind === 'unavailable' ? `[Picture ${n} unavailable]` : `[Picture ${n} omitted]`;
    }
    if (afterGap && !lastUser && placedSoFar.has(num)) return `[Picture ${n} omitted]`;
    return num >= 1 && num <= totalImages && !placedSoFar.has(num) ? `[Picture #${n}]` : match;
  });
}

// The items that fit in `budget` characters, in the order they happened,
// their resolved pictures, and how many items were left out.
export function selectHistory(
  items: Item[],
  budget = HANDOFF_BUDGET,
  opts: HistoryOptions = {},
): { lines: string[]; images: ImageRef[]; omitted: number; lastUser?: UserPictureMap; afterGap?: boolean } {
  const picked = new Set<Item>();
  let left = budget;
  const take = (item: Item | undefined) => {
    if (!item || picked.has(item)) return true;
    const cost = item.text.length + 2;
    if (cost > left) return false;
    left -= cost;
    picked.add(item);
    return true;
  };
  const last = (role: Item['role']) => items.findLast((i) => i.role === role);
  take(last('user'));
  take(last('assistant'));
  take(items.find((i) => i.role === 'user'));
  for (let i = items.length - 1; i >= 0; i--) if (!take(items[i])) break;

  // Pick pictures from newest picked user messages first, up to maxImages.
  const resolve = opts.resolveImage ?? ((ref: ImageRef) => ref);
  let imageRoom = Math.max(0, opts.maxImages ?? HANDOFF_IMAGE_LIMIT);
  const slotsByItem = new Map<Item, Slot[]>();
  let includedCount = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (!picked.has(item) || !item.images?.length) continue;
    const slots: Slot[] = [];
    for (const ref of item.images) {
      const resolved = resolve(ref);
      if (!resolved) {
        slots.push({ kind: 'unavailable' });
      } else if (imageRoom > 0) {
        imageRoom--;
        includedCount++;
        slots.push({ kind: 'included', ref: resolved });
      } else {
        slots.push({ kind: 'omitted' });
      }
    }
    slotsByItem.set(item, slots);
  }

  const totalImages = includedCount + Math.max(0, opts.trailingImages ?? 0);
  const images: ImageRef[] = [];
  const placedSoFar = new Set<number>();
  let lastUser: UserPictureMap | undefined;
  let afterGap = false;
  let crossedWindowGap = false;
  const windowGapAfterSeq = opts.windowGapAfterSeq;

  // A gap (the first message, then the recent end) is marked, so the
  // model doesn't read two far-apart items as one exchange.
  const lines: string[] = [];
  let gap = false;
  for (const item of items) {
    if (!picked.has(item)) {
      gap = lines.length > 0 || gap;
      continue;
    }
    const hitWindowGap = windowGapAfterSeq !== undefined && !crossedWindowGap && item.seq > windowGapAfterSeq;
    if (hitWindowGap) crossedWindowGap = true;
    if (gap || hitWindowGap) {
      if (lines.length > 0) lines.push('[…]');
      lastUser = undefined;
      afterGap = true;
    }
    gap = false;

    const slots = slotsByItem.get(item);
    if (!slots) {
      lines.push(remapOrGuardMarkers(item.text, lastUser, afterGap, totalImages, placedSoFar));
      continue;
    }

    const assigned: (number | undefined)[] = slots.map((slot) => {
      if (slot.kind !== 'included') return undefined;
      images.push(slot.ref);
      return images.length;
    });
    const placedInItem = new Set<number>();
    const rawBody = item.body ?? '';
    const shifted = rawBody.replace(PICTURE_MARKER, (match, n) => {
      const idx = Number(n) - 1;
      if (idx >= 0 && idx < slots.length) {
        const slot = slots[idx];
        if (slot.kind === 'included') {
          const num = assigned[idx]!;
          placedInItem.add(idx);
          placedSoFar.add(num);
          return `[Picture ${num}]`;
        }
        return slot.kind === 'unavailable' ? `[Picture ${n} unavailable]` : `[Picture ${n} omitted]`;
      }
      const num = Number(n);
      return num >= 1 && num <= totalImages && !placedSoFar.has(num) ? `[Picture #${n}]` : match;
    });
    const unplaced: string[] = [];
    for (let idx = 0; idx < slots.length; idx++) {
      if (slots[idx].kind === 'included' && !placedInItem.has(idx)) {
        const num = assigned[idx]!;
        placedSoFar.add(num);
        unplaced.push(`[Picture ${num}]`);
      }
    }
    lastUser = { slots, assigned };
    afterGap = false;
    const finalBody = unplaced.length ? (shifted ? `${unplaced.join(' ')} ${shifted}` : unplaced.join(' ')) : shifted;
    lines.push(`${item.prefix ?? ''}${finalBody}`);
  }
  // Even if the tail slice had no selected items, a head/tail read gap means
  // earlier picture mappings must not carry into an attachment-free follow-up.
  if (windowGapAfterSeq !== undefined && !crossedWindowGap) {
    lastUser = undefined;
    afterGap = true;
  }
  return { lines, images, omitted: items.length - picked.size, ...(lastUser ? { lastUser } : {}), ...(afterGap ? { afterGap } : {}) };
}

// Combines a handoff note (and its attached pictures) with the new message
// (and its pictures), shifting the new message's [Picture N] markers past the
// handoff's pictures and giving unplaced new-message pictures explicit markers
// so placePictures never floats them ahead of the handoff header.
export function combineHandoff(
  note: string,
  handoffImages: ImageRef[],
  body: string,
  bodyImages: ImageRef[],
  historyTail?: { lastUser?: UserPictureMap; afterGap?: boolean },
): { text: string; images: ImageRef[] } {
  if (!handoffImages.length && !bodyImages.length) {
    if (!historyTail?.lastUser && !historyTail?.afterGap) return { text: note + body, images: [] };
    return { text: note + remapOrGuardMarkers(body, historyTail.lastUser, Boolean(historyTail.afterGap), 0, new Set()), images: [] };
  }
  if (!bodyImages.length) {
    const placed = new Set<number>(handoffImages.map((_, i) => i + 1));
    const remapped = remapOrGuardMarkers(body, historyTail?.lastUser, Boolean(historyTail?.afterGap), handoffImages.length, placed);
    return { text: note + remapped, images: handoffImages };
  }
  const offset = handoffImages.length;
  const placed = new Set<number>();
  const shifted = body.replace(PICTURE_MARKER, (match, n) => {
    const num = Number(n);
    const idx = num - 1;
    if (idx >= 0 && idx < bodyImages.length) {
      placed.add(idx);
      return `[Picture ${offset + idx + 1}]`;
    }
    // Neutralize an out-of-range literal marker in the body if its raw number
    // would collide with one of the shifted bodyImages.
    if (num > offset && num <= offset + bodyImages.length) return `[Picture #${n}]`;
    return match;
  });
  const unplaced: string[] = [];
  for (let i = 0; i < bodyImages.length; i++) {
    if (!placed.has(i)) unplaced.push(`[Picture ${offset + i + 1}]`);
  }
  const finalBody = unplaced.length ? (shifted ? `${unplaced.join('\n')}\n${shifted}` : unplaced.join('\n')) : shifted;
  return { text: note + finalBody, images: [...handoffImages, ...bodyImages] };
}
