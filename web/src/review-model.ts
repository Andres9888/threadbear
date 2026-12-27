// A design review, the part with no React in it: what the runner sends
// (phone:designReviews' JSON), the answer's draft (picks, None of these and
// Decide later by question, notes, the reply, and the browser's own marks),
// and the agent's ink. The draft follows the same rules as the iPhone's
// (ThreadbearKit DesignReviews.swift) and the desktop's
// (desktop/core/src/review.rs). review-pane-host.tsx, the desktop app's page,
// draws its marks with the ink here too.
//
// node --test web/src/review-model.test.ts

// ------------------------------------------------------------ what the runner sends
import { boundedReviewResult, REVIEW_LIMITS } from '../../convex/reviewResult.ts';

export type AgentMark = { kind: string; box: number[]; note?: string; ink?: string };
export type ReviewShot = { src: string; title?: string; note?: string; kind: string; preview?: boolean; marks?: AgentMark[]; media?: string };
export type ReviewOption = {
  id: string; title: string; note?: string; reference?: boolean; shots: ReviewShot[];
  // The question it answers, its title without that question in front, and
  // whether it's the agent's pick for it.
  question?: string; optionTitle?: string; suggested?: boolean;
  // The option's words alone, when its shots carry their own ('' for none). `note` then has them all together.
  ownNote?: string;
};

// The browser's own mark: a circle, highlight or pin on part of a shot's
// still, box as fractions of it. `n` is what "[Mark n]" in the reply points
// at. `path` is the stroke as drawn, to draw it again; it isn't sent.
export type UserMark = { n: number; kind: 'circle' | 'highlight' | 'pin'; optionId: string; shot: number; box: number[]; path?: number[][] };

export type ReviewDraft = {
  pickedId?: string;
  pickedIds?: string[];
  notes: Record<string, string>;
  reply?: string;
  none?: boolean;
  // Questions answered None of these, and ones put off (API 189).
  noneFor?: string[];
  later?: string[];
  // The browser's own marks, added to the Mac's saved ones. Never read from
  // the runner's draft: a Mac's marks point at its own cut-outs.
  marks?: UserMark[];
  // The highest number among the Mac's saved marks, and how many there are:
  // the browser numbers its own on from there, sharing the cap of 20.
  nextMark?: number;
  markCount?: number;
};

export type DesignReview = {
  id: string;
  title: string;
  note?: string;
  recommended?: string;
  status: string;
  revision: number;
  draft: ReviewDraft;
  options: ReviewOption[];
  // Whether this thread's runner takes marks from the phone and the website.
  canMark?: boolean;
  // Whether the answer may say None of these or Decide later for one question.
  perQuestion?: boolean;
};

export type ReviewListResult = { reviews?: { id: string; title: string }[]; review?: DesignReview; truncated?: boolean };

/** The runner refuses more marks in one answer. */
const MAX_MARKS = 20;

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function readMark(v: unknown): AgentMark | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const m = v as Record<string, unknown>;
  const box = Array.isArray(m.box) ? m.box : [];
  if (typeof m.kind !== 'string' || box.length !== 4 || !box.every((n) => finite(n) && n >= 0 && n <= 1)) return undefined;
  return { kind: m.kind, box: box as number[], ...(str(m.note) ? { note: str(m.note) } : {}), ...(str(m.ink) ? { ink: str(m.ink) } : {}) };
}

function readShot(v: unknown): ReviewShot | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const s = v as Record<string, unknown>;
  if (typeof s.src !== 'string' || typeof s.kind !== 'string') return undefined;
  // A mark the browser can't read (a newer kind's shape, a bad box) is
  // dropped rather than losing the whole review.
  const marks = Array.isArray(s.marks) ? s.marks.map(readMark).filter((m): m is AgentMark => !!m) : undefined;
  return {
    src: s.src,
    kind: s.kind,
    ...(str(s.title) ? { title: str(s.title) } : {}),
    ...(str(s.note) ? { note: str(s.note) } : {}),
    ...(typeof s.preview === 'boolean' ? { preview: s.preview } : {}),
    ...(marks ? { marks } : {}),
    ...(str(s.media) ? { media: str(s.media) } : {}),
  };
}

const readNames = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

function readDraft(v: unknown): ReviewDraft {
  const d = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const notes: Record<string, string> = {};
  if (d.notes && typeof d.notes === 'object' && !Array.isArray(d.notes)) {
    for (const [k, text] of Object.entries(d.notes)) if (typeof text === 'string') notes[k] = text;
  }
  const ids = Array.isArray(d.pickedIds) ? d.pickedIds.filter((x): x is string => typeof x === 'string') : undefined;
  const noneFor = readNames(d.noneFor);
  const later = readNames(d.later);
  return {
    notes,
    ...(str(d.pickedId) ? { pickedId: str(d.pickedId) } : {}),
    ...(ids ? { pickedIds: ids } : {}),
    ...(str(d.reply) !== undefined ? { reply: str(d.reply) } : {}),
    ...(d.none === true ? { none: true } : {}),
    ...(noneFor.length ? { noneFor } : {}),
    ...(later.length ? { later } : {}),
    ...(finite(d.nextMark) ? { nextMark: d.nextMark } : {}),
    ...(finite(d.markCount) ? { markCount: d.markCount } : {}),
  };
}

function readReview(v: unknown): DesignReview | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const r = v as Record<string, unknown>;
  if (typeof r.id !== 'string' || typeof r.status !== 'string' || !finite(r.revision) || !Array.isArray(r.options)) return undefined;
  const options: ReviewOption[] = [];
  for (const o of r.options) {
    if (!o || typeof o !== 'object') return undefined;
    const x = o as Record<string, unknown>;
    if (typeof x.id !== 'string' || !Array.isArray(x.shots)) return undefined;
    options.push({
      id: x.id,
      title: str(x.title) ?? x.id,
      ...(str(x.note) ? { note: str(x.note) } : {}),
      ...(x.reference === true ? { reference: true } : {}),
      ...(str(x.question) ? { question: str(x.question) } : {}),
      ...(str(x.optionTitle) ? { optionTitle: str(x.optionTitle) } : {}),
      ...(x.suggested === true ? { suggested: true } : {}),
      ...(str(x.ownNote) !== undefined ? { ownNote: str(x.ownNote) } : {}),
      shots: x.shots.map(readShot).filter((s): s is ReviewShot => !!s),
    });
  }
  return {
    id: r.id,
    title: str(r.title) ?? 'Design review',
    status: r.status,
    revision: r.revision,
    draft: readDraft(r.draft),
    options,
    ...(str(r.note) ? { note: str(r.note) } : {}),
    ...(str(r.recommended) ? { recommended: str(r.recommended) } : {}),
    ...(r.canMark === true ? { canMark: true } : {}),
    ...(r.perQuestion === true ? { perQuestion: true } : {}),
  };
}

/** phone:command's result for a designReviews command: JSON text (or, from a
 * backend that parsed it, the object). Undefined when it can't be read. */
export function parseReviewResult(result: unknown): ReviewListResult | undefined {
  let v = result;
  if (typeof v === 'string') {
    if (v.length > REVIEW_LIMITS.bytes || new TextEncoder().encode(v).byteLength > REVIEW_LIMITS.bytes) return undefined;
    try {
      v = JSON.parse(v);
    } catch {
      return undefined;
    }
  }
  if (!boundedReviewResult(v)) return undefined;
  const r = v as Record<string, unknown>;
  if (r.review !== undefined) {
    const review = readReview(r.review);
    return review ? { review } : undefined;
  }
  if (Array.isArray(r.reviews)) {
    const reviews = r.reviews.flatMap((e) => (e && typeof e === 'object' && typeof (e as { id?: unknown }).id === 'string' ? [{ id: (e as { id: string }).id, title: str((e as { title?: unknown }).title) ?? 'Design review' }] : []));
    return { reviews, ...(r.truncated === true ? { truncated: true } : {}) };
  }
  return undefined;
}

/** Every still and media src, for phone:reviewImages. */
export function reviewSources(review: DesignReview): string[] {
  return [...new Set(review.options.flatMap((o) => o.shots.flatMap((s) => (s.media && s.kind !== 'page' ? [s.src, s.media] : [s.src]))))].sort();
}

export const isPending = (review: DesignReview) => review.status === 'pending';

// ------------------------------------------------------------ the options and their questions

/** An option's name: its title without the question in front. */
export const optionName = (o: ReviewOption) => o.optionTitle ?? o.title;

export const isRecommended = (review: DesignReview, o: ReviewOption) => review.recommended === o.id || o.suggested === true;

/** The option's words, under its first shot. */
export const optionWords = (o: ReviewOption) => (o.ownNote ?? o.note ?? '').trim();

/** A shot's own words. Without an `ownNote` the option's note has them already. */
export const shotWords = (o: ReviewOption, s: ReviewShot) => (o.ownNote === undefined ? '' : (s.note ?? '').trim());

/** The questions a review asks, in its options' order. */
export function listQuestions(review: DesignReview): string[] {
  return [...new Set(review.options.flatMap((o) => (o.question ? [o.question] : [])))];
}

/** Two questions or more are answered one by one, as on the desktop's answer tray. One is an ordinary review. */
export const asksSeveral = (review: DesignReview) => listQuestions(review).length > 1;

export type OptionGroup = { question?: string; options: ReviewOption[] };

/** The options as the strip shows them: a group a question, any with no question last. All in one unless it asks several. */
export function groupOptions(review: DesignReview): OptionGroup[] {
  if (!asksSeveral(review)) return [{ options: review.options }];
  const groups: OptionGroup[] = listQuestions(review).map((question) => ({ question, options: review.options.filter((o) => o.question === question) }));
  const rest = review.options.filter((o) => !o.question);
  return rest.length ? [...groups, { options: rest }] : groups;
}

// ------------------------------------------------------------ the draft

function markToken(n: number): string {
  return `[Mark ${n}]`;
}

/** The first number the browser may give a mark. */
function firstMarkNumber(d: ReviewDraft): number {
  return Math.max(0, d.nextMark ?? 0) + 1;
}

/** How many marks the browser may have, after the Mac's. */
export function markCapacity(d: ReviewDraft): number {
  return Math.max(0, MAX_MARKS - Math.max(0, d.markCount ?? d.nextMark ?? 0));
}

/** The lowest number the browser can still give a mark, or undefined when there's no room. */
export function nextMarkNumber(d: ReviewDraft): number | undefined {
  const marks = d.marks ?? [];
  if (marks.length >= markCapacity(d)) return undefined;
  const used = new Set(marks.map((m) => m.n));
  let n = firstMarkNumber(d);
  while (used.has(n)) n++;
  return n;
}

/** How many of the browser's marks are over the cap, after the Mac added some. */
function marksOver(d: ReviewDraft): number {
  return Math.max(0, (d.marks ?? []).length - markCapacity(d));
}

/** Takes the Mac's marks as a freshly loaded review has them. A mark of the
 * browser's whose number the Mac has since used is numbered on from the
 * Mac's, and the reply's "[Mark n]" follow it. */
export function takeMacMarks(d: ReviewDraft, fresh: ReviewDraft): ReviewDraft {
  const out: ReviewDraft = { ...d };
  if (fresh.nextMark !== undefined) out.nextMark = fresh.nextMark;
  else delete out.nextMark;
  if (fresh.markCount !== undefined) out.markCount = fresh.markCount;
  else delete out.markCount;
  const first = firstMarkNumber(out);
  const mine = [...(d.marks ?? [])];
  if (!mine.length || !mine.some((m) => m.n < first)) return out;
  mine.sort((a, b) => a.n - b.n);
  // Through placeholders, so a new number that an old one had isn't rewritten twice.
  let text = d.reply;
  mine.forEach((m, i) => {
    text = text?.split(markToken(m.n)).join(`\u0001${i}\u0001`);
  });
  out.marks = mine.map((m, i) => ({ ...m, n: first + i }));
  out.marks.forEach((m, i) => {
    text = text?.split(`\u0001${i}\u0001`).join(markToken(m.n));
  });
  if (text !== undefined) out.reply = text;
  return out;
}

/** What a freshly loaded review shows: an answered one exactly as the runner
 * keeps it; a pending one the browser's own draft if there is one (`kept`),
 * brought up to date with the Mac's marks. */
export function reopening(loaded: DesignReview, kept?: ReviewDraft): ReviewDraft {
  if (!isPending(loaded)) return loaded.draft;
  return keepSkips(takeMacMarks(kept ?? loaded.draft, loaded.draft), loaded);
}

/** Drops None of these and Decide later for questions the review no longer
 * asks, or all of them when it doesn't take them, and Decide later for its
 * only question: the runner refuses those. */
function keepSkips(d: ReviewDraft, review: DesignReview): ReviewDraft {
  const asked = review.perQuestion ? listQuestions(review) : [];
  const out = { ...d };
  for (const key of ['noneFor', 'later'] as const) setNames(out, key, key === 'later' && asked.length < 2 ? [] : (d[key] ?? []).filter((q) => asked.includes(q)));
  return out;
}

function setNames(d: ReviewDraft, key: 'noneFor' | 'later', names: string[]) {
  if (names.length) d[key] = names;
  else delete d[key];
}

export function picks(d: ReviewDraft): Set<string> {
  return new Set(d.pickedIds ?? (d.pickedId ? [d.pickedId] : []));
}

function setPicks(d: ReviewDraft, chosen: Set<string>) {
  d.pickedIds = [...chosen].sort();
  if (d.pickedIds[0] !== undefined) d.pickedId = d.pickedIds[0];
  else delete d.pickedId;
}

/** Takes away whatever answers a question: its picks, None of these, Decide later. */
function clearQuestion(d: ReviewDraft, review: DesignReview, question: string): ReviewDraft {
  const out = { ...d };
  delete out.none;
  setPicks(out, new Set([...picks(d)].filter((id) => review.options.find((o) => o.id === id)?.question !== question)));
  setNames(out, 'noneFor', (d.noneFor ?? []).filter((q) => q !== question));
  setNames(out, 'later', (d.later ?? []).filter((q) => q !== question));
  return out;
}

/** Picks an option or takes it back. One with a question takes the place of
 * that question's other pick, None of these or Decide later; with none, any
 * number go together. A reference is there to compare with, not to pick. */
export function pick(d: ReviewDraft, review: DesignReview, id: string, selected: boolean): ReviewDraft {
  const option = review.options.find((o) => o.id === id);
  if (!option || option.reference) return d;
  const out = selected && option.question ? clearQuestion(d, review, option.question) : { ...d };
  const chosen = picks(out);
  if (selected) {
    chosen.add(id);
    delete out.none;
  } else chosen.delete(id);
  setPicks(out, chosen);
  return out;
}

/** Turns None of these (`noneFor`) or Decide later (`later`) on or off for one question. */
export function toggleSkip(d: ReviewDraft, review: DesignReview, question: string, how: 'noneFor' | 'later'): ReviewDraft {
  const was = answerTo(d, review, question).kind === (how === 'later' ? 'later' : 'none');
  const out = clearQuestion(d, review, question);
  if (!was) {
    const names = new Set([...(out[how] ?? []), question]);
    setNames(out, how, listQuestions(review).filter((q) => names.has(q)));
  }
  return out;
}

/** Takes back a None of them saved for the whole review. */
export function clearNone(d: ReviewDraft): ReviewDraft {
  const out = { ...d };
  delete out.none;
  delete out.noneFor;
  return out;
}

export type Answer = { kind: 'picked' | 'none' | 'later'; words: string } | { kind: 'open' };

/** What a question has for an answer. A `none` for the whole review answers them all. */
export function answerTo(d: ReviewDraft, review: DesignReview, question: string | undefined): Answer {
  const chosen = picks(d);
  const names = review.options.filter((o) => o.question === question && chosen.has(o.id)).map(optionName);
  if (names.length) return { kind: 'picked', words: names.join(' + ') };
  if (question === undefined) return { kind: 'open' };
  if (d.none || d.noneFor?.includes(question)) return { kind: 'none', words: 'None of these' };
  return d.later?.includes(question) ? { kind: 'later', words: 'Decide later' } : { kind: 'open' };
}

/** How many questions still have no answer; none for a review that doesn't ask several. */
export function countOpenQuestions(d: ReviewDraft, review: DesignReview): number {
  return asksSeveral(review) ? listQuestions(review).filter((q) => answerTo(d, review, q).kind === 'open').length : 0;
}

const blank = (s: string | undefined) => !(s ?? '').trim();

function marksFit(d: ReviewDraft, review: DesignReview): boolean {
  const marks = d.marks ?? [];
  if (!marks.length) return true;
  if (marks.length > markCapacity(d) || new Set(marks.map((m) => m.n)).size !== marks.length) return false;
  const first = firstMarkNumber(d);
  return marks.every((m) => {
    // A reference is there to compare against, not to answer on.
    const option = review.options.find((o) => o.id === m.optionId);
    return m.n >= first && !!option && !option.reference && m.shot >= 0 && m.shot < option.shots.length && m.box.length === 4 && m.box.every((x) => Number.isFinite(x) && x >= 0 && x <= 1);
  });
}

export function canSend(d: ReviewDraft, review: DesignReview): boolean {
  const known = new Set(review.options.map((o) => o.id));
  const pickable = new Set(review.options.filter((o) => !o.reference).map((o) => o.id));
  const chosen = picks(d);
  if (!isPending(review) || !Number.isSafeInteger(review.revision) || review.revision < 0) return false;
  if ([...chosen].some((id) => !pickable.has(id)) || Object.keys(d.notes).some((id) => !known.has(id))) return false;
  if (d.none && chosen.size) return false;
  if ((d.reply?.length ?? 0) > 8000 || Object.values(d.notes).some((n) => n.length > 4000)) return false;
  if (!marksFit(d, review)) return false;
  const questions = listQuestions(review);
  const skipped = [...(d.noneFor ?? []), ...(d.later ?? [])];
  if (skipped.length && (!review.perQuestion || skipped.some((q) => !questions.includes(q)))) return false;
  // The runner takes an answer to each, at least one of them now.
  if (questions.length > 1) return countOpenQuestions(d, review) === 0 && questions.some((q) => answerTo(d, review, q).kind !== 'later');
  return chosen.size > 0 || d.none === true || !!d.noneFor?.length || (d.marks ?? []).length > 0 || !blank(d.reply) || Object.values(d.notes).some((n) => !blank(n));
}

/** What Send says: how many questions are left while some are. */
export function sendLabel(d: ReviewDraft, review: DesignReview, sending: boolean): string {
  if (sending) return 'Sending…';
  const open = countOpenQuestions(d, review);
  return open ? `${open} to go` : 'Send';
}

type MarkArgument = { n: number; kind: UserMark['kind']; optionId: string; shot: number; box: number[]; storageId?: string };
export type DraftArgument = { pickedId?: string; pickedIds?: string[]; notes: { id: string; text: string }[]; reply?: string; none?: boolean; noneFor?: string[]; later?: string[]; marks?: MarkArgument[] };

/** phone:respondReview's draft. Notes go as a list: an option id can be any
 * text, and Convex refuses an object key that isn't plain ASCII or starts
 * with "$". `cutOuts` are the uploaded cut-outs by mark number. */
export function draftArgument(d: ReviewDraft, cutOuts: Map<number, string> = new Map()): DraftArgument {
  const out: DraftArgument = { notes: Object.keys(d.notes).sort().map((id) => ({ id, text: d.notes[id] ?? '' })) };
  if (d.pickedIds) out.pickedIds = d.pickedIds;
  else if (d.pickedId) out.pickedId = d.pickedId;
  if (d.reply !== undefined) out.reply = d.reply;
  if (d.none) out.none = true;
  // Only when there are some: a backend before API 189 refuses the fields.
  if (d.noneFor?.length) out.noneFor = d.noneFor;
  if (d.later?.length) out.later = d.later;
  // Only when there are some: a backend before API 106 refuses the field.
  if (d.marks?.length) {
    out.marks = [...d.marks]
      .sort((a, b) => a.n - b.n)
      .map((m) => {
        const storageId = cutOuts.get(m.n);
        return { n: m.n, kind: m.kind, optionId: m.optionId, shot: m.shot, box: m.box, ...(storageId ? { storageId } : {}) };
      });
  }
  return out;
}

/** Adds a mark and its "[Mark n]" to the reply, at the caret if there is
 * one (`at`, a selection in the reply), else on the end. Undefined when
 * there's no room for another. Gives the new caret too. */
export function addMark(d: ReviewDraft, mark: Omit<UserMark, 'n'>, at?: { start: number; end: number }): { draft: ReviewDraft; caret: number } | undefined {
  const n = nextMarkNumber(d);
  if (n === undefined) return undefined;
  const token = markToken(n);
  const text = d.reply ?? '';
  let reply: string;
  let caret: number;
  if (at && at.start >= 0 && at.end <= text.length && at.start <= at.end) {
    const before = text[at.start - 1];
    const after = text[at.end];
    const piece = (before === undefined || before === ' ' || before === '\n' ? '' : ' ') + token + (after === ' ' ? '' : ' ');
    reply = text.slice(0, at.start) + piece + text.slice(at.end);
    caret = at.start + piece.length;
  } else {
    const gap = !text || text.endsWith(' ') || text.endsWith('\n') ? '' : ' ';
    reply = `${text}${gap}${token} `;
    caret = reply.length;
  }
  return { draft: { ...d, marks: [...(d.marks ?? []), { ...mark, n }], reply }, caret };
}

export function removeMark(d: ReviewDraft, n: number): ReviewDraft {
  const out = { ...d };
  const marks = (d.marks ?? []).filter((m) => m.n !== n);
  if (marks.length) out.marks = marks;
  else delete out.marks;
  if (d.reply !== undefined) out.reply = d.reply.split(`${markToken(n)} `).join('').split(markToken(n)).join('');
  return out;
}

// ------------------------------------------------------------ rects

export type Rect = { x: number; y: number; w: number; h: number };
export type Point = { x: number; y: number };

const midX = (r: Rect) => r.x + r.w / 2;
const midY = (r: Rect) => r.y + r.h / 2;

/** A point given as fractions of a rect. */
function at(r: Rect, fx: number, fy: number): Point {
  return { x: r.x + fx * r.w, y: r.y + fy * r.h };
}

/** A mark's box on a rect, unnormalised as the Mac's is (an arrow's box runs tail to head). */
export function part(r: Rect, box: number[]): Rect {
  if (box.length !== 4) return { x: 0, y: 0, w: 0, h: 0 };
  const a = at(r, box[0]!, box[1]!);
  const b = at(r, box[2]!, box[3]!);
  return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
}

/** The same rect with a positive width and height. */
export function standard(r: Rect): Rect {
  return { x: Math.min(r.x, r.x + r.w), y: Math.min(r.y, r.y + r.h), w: Math.abs(r.w), h: Math.abs(r.h) };
}

// ------------------------------------------------------------ the wheel

// What a wheel event does over a picture that fills the screen
// (picture-viewer.tsx): a mouse's wheel zooms round the pointer (Mike asked,
// 22 Nov), whether it counts lines or pixels; a trackpad's two fingers move
// it, and zoom with ⌘ or Control held, or by pinching (which browsers send as a wheel with ctrlKey). Browsers don't say
// which device sent it, so a trackpad is told by its fine, two-axis deltas:
// Chrome and Safari give a trackpad's as wheelDeltaY = -3 × deltaY, a
// mouse notch as a multiple of 120.
export type WheelInput = { deltaX: number; deltaY: number; deltaMode: number; ctrlKey: boolean; metaKey: boolean; wheelDeltaY?: number };
export type WheelAction = { kind: 'zoom'; factor: number } | { kind: 'pan'; dx: number; dy: number };

const WHEEL_STEP = 0.18;
const SMOOTH_WHEEL_PIXELS = 80;

export function wheelAction(e: WheelInput): WheelAction {
  const lineY = e.deltaMode === 1 ? e.deltaY : e.deltaMode === 2 ? e.deltaY * 3 : undefined;
  if (lineY !== undefined) {
    if (!lineY || !Number.isFinite(lineY)) return { kind: 'zoom', factor: 1 };
    return { kind: 'zoom', factor: Math.exp(-Math.sign(lineY) * Math.min(3, Math.max(1, Math.abs(lineY))) * WHEEL_STEP) };
  }
  if (e.ctrlKey || e.metaKey) return { kind: 'zoom', factor: Math.exp(-Math.max(-50, Math.min(50, e.deltaY)) * 0.01) };
  if (isMouseWheel(e)) return { kind: 'zoom', factor: Math.exp((-Math.max(-80, Math.min(80, e.deltaY)) * WHEEL_STEP) / SMOOTH_WHEEL_PIXELS) };
  return { kind: 'pan', dx: -e.deltaX, dy: -e.deltaY };
}

function isMouseWheel(e: WheelInput): boolean {
  if (e.deltaX !== 0) return false;
  if (e.wheelDeltaY !== undefined && e.wheelDeltaY !== 0) {
    if (e.wheelDeltaY === -3 * e.deltaY) return false;
    return e.wheelDeltaY % 120 === 0;
  }
  // Firefox, in pixels: a notch is a big round step.
  return Math.abs(e.deltaY) >= 50 && Number.isInteger(e.deltaY);
}

// ------------------------------------------------------------ the agent's ink

// A pen stroke: a start and cubic segments (control 1, control 2, end).
export type Stroke = { start: Point; curves: [Point, Point, Point][] };

/** A smooth stroke through points (Catmull-Rom). */
export function through(points: Point[]): Stroke {
  const start = points[0] ?? { x: 0, y: 0 };
  const curves: Stroke['curves'] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)]!;
    const p1 = points[i]!;
    const p2 = points[i + 1]!;
    const p3 = points[i + 2] ?? p2;
    curves.push([
      { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 },
      { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 },
      p2,
    ]);
  }
  return { start, curves };
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** The strokes as an SVG path's d. */
export function pathData(strokes: Stroke[]): string {
  return strokes
    .map((s) => `M${r2(s.start.x)} ${r2(s.start.y)}` + s.curves.map(([a, b, c]) => `C${r2(a.x)} ${r2(a.y)} ${r2(b.x)} ${r2(b.y)} ${r2(c.x)} ${r2(c.y)}`).join(''))
    .join('');
}

/** The Mac's seeded wobble (mulberry32), so a mark draws the same every time and the same as on the Mac. */
export function wobble(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1) >>> 0;
    t = (t ^ (t + Math.imul(t ^ (t >>> 7), t | 61))) >>> 0;
    return ((t ^ (t >>> 14)) >>> 0) / 0xffffffff;
  };
}

/** The Mac's seed for a mark's wobble: option × 97 + shot × 13 + mark + 7. */
export function seedOf(option: number, shot: number, mark: number): number {
  return (option * 97 + shot * 13 + mark + 7) >>> 0;
}

/** A loop round a box, a little more than once round, the ends crossing. */
function circleStroke(p: Rect, seed: number): Stroke {
  const w = wobble(seed);
  const c = { x: p.x + p.w / 2, y: p.y + p.h / 2 };
  const rx = (p.w / 2) * 1.42 + 8;
  const ry = (p.h / 2) * 1.42 + 8;
  const start = -2.2 + w() * 0.6;
  const turn = 2 * Math.PI * 1.12;
  const n = 22;
  const points: Point[] = [];
  for (let i = 0; i <= n; i++) {
    const t = start + (turn * i) / n;
    const k = 1 + (w() - 0.5) * 0.06 + (i / n) * 0.05;
    points.push({ x: c.x + Math.cos(t) * rx * k, y: c.y + Math.sin(t) * ry * k });
  }
  return through(points);
}

/** Two passes under a box's bottom edge, the second a touch lower. */
function underlineStrokes(p: Rect, seed: number): Stroke[] {
  const w = wobble(seed);
  const bottom = p.y + p.h;
  return [0, 1].map((pass) => {
    const points: Point[] = [];
    for (let i = 0; i <= 6; i++) {
      const f = i / 6;
      points.push({ x: p.x - 6 + (p.w + 18) * f, y: bottom + 4 + pass * 5 + (w() - 0.5) * 3 + Math.sin(f * Math.PI) * 2 });
    }
    return through(points);
  });
}

/** A marker swipe's middle line, a little uphill; drawn as thick as the box. */
export function swipeStroke(p: Rect): Stroke {
  return through([
    { x: p.x - 6, y: p.y + p.h * 0.55 + 2 },
    { x: p.x + p.w / 2, y: p.y + p.h * 0.5 },
    { x: p.x + p.w + 6, y: p.y + p.h * 0.45 - 2 },
  ]);
}

/** An open arrowhead at a stroke's end. */
function arrowhead(s: Stroke, size: number): Stroke {
  const last = s.curves.at(-1);
  if (!last) return { start: { x: 0, y: 0 }, curves: [] };
  const end = last[2];
  const from = last[1].x !== end.x || last[1].y !== end.y ? last[1] : last[0];
  const len = Math.max(0.001, Math.hypot(end.x - from.x, end.y - from.y));
  const dx = (end.x - from.x) / len;
  const dy = (end.y - from.y) / len;
  const b = { x: end.x - dx * size, y: end.y - dy * size };
  const wing = size * 0.56;
  const one = { x: b.x - dy * wing, y: b.y + dx * wing };
  const two = { x: b.x + dy * wing, y: b.y - dx * wing };
  return { start: one, curves: [[one, end, end], [end, two, two]] };
}

/** A short bowed arrow landing on `to`, from the side with more room. */
function arrowStrokes(picture: Rect, to: Point): Stroke[] {
  const dx = to.x > midX(picture) ? -1 : 1;
  const dy = to.y > midY(picture) ? -1 : 1;
  const from = { x: to.x + dx * Math.min(54, picture.w * 0.2), y: to.y + dy * Math.min(40, picture.h * 0.2) };
  const shaft: Stroke = { start: from, curves: [[{ x: from.x, y: from.y + (to.y - from.y) * 0.55 }, { x: to.x + (from.x - to.x) * 0.45, y: to.y }, to]] };
  return [shaft, arrowhead(shaft, 12)];
}

/** One of the agent's marks. An arrow points at its box's centre. */
export function markStrokes(picture: Rect, m: AgentMark, seed: number): Stroke[] {
  const p = part(picture, m.box);
  switch (m.kind) {
    case 'circle':
      return [circleStroke(p, seed)];
    case 'underline':
      return underlineStrokes(p, seed);
    case 'highlight':
      return [swipeStroke(p)];
    case 'arrow':
      return arrowStrokes(picture, { x: midX(p), y: midY(p) });
    default:
      return [];
  }
}

// ------------------------------------------------------------ marking

export type Tool = 'circle' | 'highlight' | 'pin';

/** What a stroke drawn on a picture makes: its box and path as fractions of
 * the picture, from points on it `size` across. Nothing when most of it is
 * off the picture, nor for a circle or highlight too small to mean anything.
 * `grow` is half the marker's width, for a highlight. */
export function finishDrawing(tool: Tool, points: Point[], size: { w: number; h: number }, grow: number): Pick<UserMark, 'kind' | 'box' | 'path'> | undefined {
  const first = points[0];
  if (!first || size.w <= 0 || size.h <= 0 || (tool !== 'pin' && points.length < 3)) return undefined;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const y0 = Math.min(...ys);
  const y1 = Math.max(...ys);
  const middle = tool === 'pin' ? first : { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
  if (middle.x < 0 || middle.x > size.w || middle.y < 0 || middle.y > size.h) return undefined;
  const frac = (q: Point) => [Math.min(1, Math.max(0, q.x / size.w)), Math.min(1, Math.max(0, q.y / size.h))];
  const g = tool === 'highlight' ? grow : 0;
  const a = frac({ x: x0 - g, y: y0 - g });
  const b = frac({ x: x1 + g, y: y1 + g });
  const box = tool === 'pin' ? [...frac(first), ...frac(first)] : [a[0]!, a[1]!, b[0]!, b[1]!];
  // A long stroke keeps every so many points, so it's still drawn whole.
  const every = Math.ceil(points.length / 200);
  return { kind: tool, box, path: points.filter((_, i) => i % every === 0).map(frac) };
}

/** A mark's cut-out: the marked part of a still padded by 0.04 of it each
 * side, in the still's pixels, and the size to draw it at (no more than 480
 * wide). Undefined for nothing to cut. */
export function cutOutRect(box: number[], width: number, height: number): { sx: number; sy: number; sw: number; sh: number; w: number; h: number } | undefined {
  if (box.length !== 4 || width < 1 || height < 1) return undefined;
  const x0 = Math.max(0, Math.min(box[0]!, box[2]!) - 0.04);
  const x1 = Math.min(1, Math.max(box[0]!, box[2]!) + 0.04);
  const y0 = Math.max(0, Math.min(box[1]!, box[3]!) - 0.04);
  const y1 = Math.min(1, Math.max(box[1]!, box[3]!) + 0.04);
  const sx = Math.floor(x0 * width);
  const sy = Math.floor(y0 * height);
  const sw = Math.ceil(x1 * width) - sx;
  const sh = Math.ceil(y1 * height) - sy;
  if (sw < 1 || sh < 1) return undefined;
  const scale = Math.min(1, 480 / sw);
  return { sx, sy, sw, sh, w: Math.round(sw * scale), h: Math.max(1, Math.round(sh * scale)) };
}

/** Says how many of the browser's marks to remove when the Mac's leave too
 * little room, rather than Send just staying off. */
export const OVER_PREFIX = 'The Mac added marks';
export function overNote(d: ReviewDraft): string | undefined {
  const over = marksOver(d);
  return over > 0 ? `${OVER_PREFIX}, so remove ${over} of yours to send.` : undefined;
}
