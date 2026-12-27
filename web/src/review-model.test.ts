// node --test web/src/review-model.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boundedReviewResult } from '../../convex/reviewResult.ts';
import {
  addMark,
  answerTo,
  asksSeveral,
  canSend,
  clearNone,
  countOpenQuestions,
  cutOutRect,
  draftArgument,
  finishDrawing,
  groupOptions,
  isRecommended,
  listQuestions,
  markCapacity,
  markStrokes,
  nextMarkNumber,
  optionName,
  optionWords,
  overNote,
  parseReviewResult,
  pick,
  picks,
  removeMark,
  reopening,
  reviewSources,
  sendLabel,
  shotWords,
  takeMacMarks,
  toggleSkip,
  wheelAction,
  wobble,
  type DesignReview,
  type ReviewDraft,
} from './review-model.ts';

/** Two questions: Layout (A, B) and Theme (C, and D for reference). */
function several(over: Partial<DesignReview> = {}): DesignReview {
  const shot = (n: string) => ({ src: `review:r1:${n.repeat(64)}`, kind: 'image' });
  return review({
    perQuestion: true,
    options: [
      { id: 'A', title: 'Layout · Rows ★', question: 'Layout', optionTitle: 'Rows', suggested: true, note: 'Close up.', ownNote: '', shots: [{ ...shot('a'), note: 'Close up.' }] },
      { id: 'B', title: 'Layout · Cards', question: 'Layout', optionTitle: 'Cards', shots: [shot('b')] },
      { id: 'C', title: 'Theme · Dark', question: 'Theme', optionTitle: 'Dark', note: 'Easy on the eyes.', shots: [{ ...shot('c'), note: 'Not shown twice.' }] },
      { id: 'D', title: 'Theme · Today', question: 'Theme', optionTitle: 'Today', reference: true, shots: [shot('d')] },
    ],
    ...over,
  });
}

function review(over: Partial<DesignReview> = {}): DesignReview {
  return {
    id: 'r1',
    title: 'Sidebar',
    status: 'pending',
    revision: 3,
    note: 'Three directions for the sidebar.',
    draft: { notes: {} },
    canMark: true,
    options: [
      { id: 'A', title: 'Compact', note: 'Tight rows', shots: [{ src: 'review:r1:' + 'a'.repeat(64), kind: 'image', marks: [{ kind: 'circle', box: [0.6, 0.1, 0.9, 0.4], note: 'this', ink: 'yellow' }, { kind: 'circle', box: [0.1, 0.1, 0.2, 0.2], note: 'left side' }] }] },
      { id: 'B', title: 'B. Roomy', shots: [{ src: 'review:r1:' + 'b'.repeat(64), kind: 'image' }, { src: 'review:r1:' + 'c'.repeat(64), kind: 'video', media: 'review:r1:' + 'd'.repeat(64) }] },
      { id: 'Today', title: 'Today', reference: true, shots: [{ src: 'review:r1:' + 'e'.repeat(64), kind: 'image' }] },
    ],
    ...over,
  };
}

test('reads the runner’s JSON text, dropping marks it can’t read', () => {
  const r = review();
  const raw = JSON.stringify({ review: { ...r, options: [{ ...r.options[0], shots: [{ ...r.options[0]!.shots[0], marks: [{ kind: 'circle', box: [0, 0, 1] }, { kind: 'pin', box: [0.5, 0.5, 0.5, 0.5] }] }] }], draft: { notes: { A: 'nice' }, pickedIds: ['A'], nextMark: 2, markCount: 2 } } });
  const parsed = parseReviewResult(raw)!;
  assert.equal(parsed.review?.options[0]!.shots[0]!.marks?.length, 1);
  assert.deepEqual(parsed.review?.draft, { notes: { A: 'nice' }, pickedIds: ['A'], nextMark: 2, markCount: 2 });
  assert.deepEqual(parseReviewResult('{"reviews":[{"id":"x","title":"One"}],"truncated":true}'), { reviews: [{ id: 'x', title: 'One' }], truncated: true });
  assert.equal(parseReviewResult('not json'), undefined);
  assert.equal(parseReviewResult('{"review":{"id":1}}'), undefined);
});

test('sources are every still and media, once', () => {
  assert.equal(reviewSources(review()).length, 5);
});

test('remote reviews are bounded before expanding layout and SVG work', () => {
  const r = review();
  const parsed = (patch: Partial<DesignReview>) => parseReviewResult({ review: { ...r, ...patch } });
  assert.equal(parsed({ options: Array.from({ length: 1000 }, (_, i) => ({ id: `o${i}`, title: 'x', shots: [] })) }), undefined);
  assert.equal(parsed({ options: [{ ...r.options[0], shots: Array.from({ length: 1000 }, () => ({ src: 'x', kind: 'image' })) }] }), undefined);
  assert.equal(parsed({ note: 'x'.repeat(8001) }), undefined);
  assert.equal(parsed({ revision: Infinity }), undefined);
  assert.equal(parsed({ options: [r.options[0], r.options[0]] }), undefined);
  assert.equal(parseReviewResult({ reviews: Array.from({ length: 101 }, (_, i) => ({ id: `r${i}` })) }), undefined);
  assert.equal(parseReviewResult(' '.repeat(256 * 1024 + 1)), undefined);
  const badMark = parsed({ options: [{ ...r.options[0], shots: [{ src: 'x', kind: 'image', marks: [{ kind: 'circle', box: [0, 0, 1e200, 1] }] }] }] });
  assert.equal(badMark, undefined);
  assert.ok(parsed({ note: 'Ordinary review', options: r.options }));

  // Six options with ordinary Markdown bullet lists and snake_case identifiers
  // easily pass 1,024 newlines/punctuation characters across a review and must open.
  const bulletBlock = Array.from({ length: 12 }, (_, i) => `- **point_${i}**: uses \`some_helper_${i}\` and [ref_${i}]`).join('\n');
  const richOptions = Array.from({ length: 6 }, (_, i) => ({
    id: `opt_${i}`,
    title: `Option ${i}`,
    note: `${bulletBlock}\n\n${bulletBlock}`,
    shots: [{ src: `review:r1:${String(i).repeat(64)}`, kind: 'image' }],
  }));
  assert.ok(parsed({ note: bulletBlock, options: richOptions }));

  // Pathological walls of newlines, Markdown punctuation, or unbounded shot notes are still rejected.
  assert.equal(parsed({ options: Array.from({ length: 6 }, (_, i) => ({ id: `l${i}`, title: 'x', note: '\n'.repeat(800), shots: [] })) }), undefined);
  assert.equal(parsed({ options: Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, title: 'x', note: '*'.repeat(3000), shots: [] })) }), undefined);
  assert.equal(parsed({ options: [{ ...r.options[0], shots: [{ src: 'x', kind: 'image', note: '*a* '.repeat(2000) }] }] }), undefined);
});

test('marks number on from the Mac’s and share the cap of 20', () => {
  const d: ReviewDraft = { notes: {}, nextMark: 3, markCount: 2 };
  assert.equal(nextMarkNumber(d), 4);
  assert.equal(markCapacity(d), 18);
  const added = addMark(d, { kind: 'circle', optionId: 'A', shot: 0, box: [0, 0, 0.5, 0.5] })!;
  assert.equal(added.draft.reply, '[Mark 4] ');
  assert.equal(nextMarkNumber(added.draft), 5);
  const full: ReviewDraft = { notes: {}, markCount: 20 };
  assert.equal(addMark(full, { kind: 'pin', optionId: 'A', shot: 0, box: [0, 0, 0, 0] }), undefined);
});

test('a mark goes in at the caret, spaced, or on the end', () => {
  const d: ReviewDraft = { notes: {}, reply: 'make this bigger' };
  const mid = addMark(d, { kind: 'circle', optionId: 'A', shot: 0, box: [0, 0, 1, 1] }, { start: 9, end: 9 })!;
  assert.equal(mid.draft.reply, 'make this [Mark 1] bigger');
  assert.equal(mid.caret, 'make this [Mark 1]'.length);
  const end = addMark(d, { kind: 'circle', optionId: 'A', shot: 0, box: [0, 0, 1, 1] })!;
  assert.equal(end.draft.reply, 'make this bigger [Mark 1] ');
  assert.deepEqual(removeMark(end.draft, 1), { notes: {}, reply: 'make this bigger ' });
});

test('the Mac’s new marks renumber the browser’s, and the reply follows', () => {
  const mine: ReviewDraft = { notes: {}, nextMark: 0, markCount: 0, reply: 'see [Mark 1] and [Mark 2]', marks: [{ n: 1, kind: 'circle', optionId: 'A', shot: 0, box: [0, 0, 1, 1] }, { n: 2, kind: 'pin', optionId: 'B', shot: 0, box: [0, 0, 0, 0] }] };
  const now = takeMacMarks(mine, { notes: {}, nextMark: 2, markCount: 2 });
  assert.deepEqual(now.marks?.map((m) => m.n), [3, 4]);
  assert.equal(now.reply, 'see [Mark 3] and [Mark 4]');
  // An answered review shows as the runner keeps it.
  const answered = review({ status: 'answered', draft: { notes: { A: 'x' } } });
  assert.deepEqual(reopening(answered, mine), { notes: { A: 'x' } });
  // Too many after the Mac's: says how many to take off.
  const over = takeMacMarks(mine, { notes: {}, nextMark: 19, markCount: 19 });
  assert.equal(overNote(over), 'The Mac added marks, so remove 1 of yours to send.');
});

test('one question: any number of picks, or words alone', () => {
  const r = review();
  let d: ReviewDraft = { notes: {} };
  assert.equal(canSend(d, r), false);
  assert.equal(sendLabel(d, r, false), 'Send');
  d = pick(d, r, 'B', true);
  d = pick(d, r, 'A', true);
  assert.deepEqual(d.pickedIds, ['A', 'B']);
  assert.equal(sendLabel(d, r, false), 'Send');
  assert.equal(canSend(d, r), true);
  d = pick(pick(d, r, 'A', false), r, 'B', false);
  assert.equal(d.pickedId, undefined);
  assert.equal(canSend(d, r), false);
  // A reference can't be picked, or marked.
  assert.equal(pick(d, r, 'Today', true), d);
  assert.equal(canSend({ notes: {}, pickedIds: ['Today'] }, r), false);
  assert.equal(canSend({ notes: {}, marks: [{ n: 1, kind: 'pin', optionId: 'Today', shot: 0, box: [0, 0, 0, 0] }] }, r), false);
  assert.equal(canSend({ notes: {}, reply: 'hi' }, r), true);
  assert.equal(canSend({ notes: {}, reply: 'hi' }, review({ status: 'answered' })), false);
  assert.equal(sendLabel({ notes: {}, reply: 'hi' }, r, true), 'Sending…');
  // Only one option has a question: still an ordinary review, one pick for it.
  const named = several({ options: several().options.slice(0, 2) });
  assert.equal(asksSeveral(named), false);
  assert.equal(countOpenQuestions({ notes: {} }, named), 0);
  assert.deepEqual([...picks(pick(pick({ notes: {} }, named, 'A', true), named, 'B', true))], ['B']);
  assert.equal(canSend({ notes: {}, reply: 'neither' }, named), true);
});

test('a saved None of them still reads and sends, and a pick takes it away', () => {
  const r = review();
  const saved = parseReviewResult({ review: { ...r, draft: { notes: {}, none: true } } })!.review!.draft;
  assert.equal(saved.none, true);
  assert.equal(canSend(saved, r), true);
  assert.equal(draftArgument(saved).none, true);
  assert.equal(pick(saved, r, 'A', true).none, undefined);
  assert.equal(canSend(clearNone(saved), r), false);
  // Over several questions it answers every one, until one gets its own answer.
  const s = several();
  assert.deepEqual(answerTo(saved, s, 'Theme'), { kind: 'none', words: 'None of these' });
  assert.equal(countOpenQuestions(saved, s), 0);
  assert.equal(canSend(saved, s), true);
  const one = toggleSkip(saved, s, 'Theme', 'later');
  assert.equal(one.none, undefined);
  assert.equal(answerTo(one, s, 'Layout').kind, 'open');
});

test('questions are read with each option’s own name and words', () => {
  const r = parseReviewResult({ review: several() })!.review!;
  assert.deepEqual(listQuestions(r), ['Layout', 'Theme']);
  assert.equal(asksSeveral(r), true);
  assert.equal(r.perQuestion, true);
  assert.deepEqual(r.options.map(optionName), ['Rows', 'Cards', 'Dark', 'Today']);
  assert.deepEqual(r.options.map((o) => isRecommended(r, o)), [true, false, false, false]);
  // The shot carries its own words, so the option's joined-up note isn't shown as well.
  assert.equal(optionWords(r.options[0]!), '');
  assert.equal(shotWords(r.options[0]!, r.options[0]!.shots[0]!), 'Close up.');
  assert.equal(optionWords(r.options[2]!), 'Easy on the eyes.');
  assert.equal(shotWords(r.options[2]!, r.options[2]!.shots[0]!), '');
  assert.deepEqual(groupOptions(r).map((g) => [g.question, g.options.map((o) => o.id)]), [['Layout', ['A', 'B']], ['Theme', ['C', 'D']]]);
  const loose = several({ options: [{ id: 'X', title: 'X', shots: [] }, ...several().options] });
  assert.deepEqual(groupOptions(loose).map((g) => g.question), ['Layout', 'Theme', undefined]);
  assert.equal(groupOptions(review()).length, 1);
});

test('each question takes one pick and Send waits for all', () => {
  const r = several();
  let d = pick(pick({ notes: {} }, r, 'A', true), r, 'B', true);
  assert.deepEqual(d.pickedIds, ['B']);
  assert.deepEqual(answerTo(d, r, 'Layout'), { kind: 'picked', words: 'Cards' });
  assert.equal(countOpenQuestions(d, r), 1);
  assert.equal(sendLabel(d, r, false), '1 to go');
  d = { ...d, reply: 'Words don’t stand in for an answer' };
  assert.equal(canSend(d, r), false);
  d = pick(d, r, 'D', true);
  assert.deepEqual(d.pickedIds, ['B'], 'a reference can’t be picked');
  d = pick(d, r, 'C', true);
  assert.deepEqual(d.pickedIds, ['B', 'C']);
  assert.equal(sendLabel(d, r, false), 'Send');
  assert.equal(canSend(d, r), true);
});

test('None of these and Decide later stand in for a pick', () => {
  const r = several();
  let d = toggleSkip(pick({ notes: {} }, r, 'A', true), r, 'Layout', 'later');
  assert.equal(picks(d).size, 0);
  assert.deepEqual(answerTo(d, r, 'Layout'), { kind: 'later', words: 'Decide later' });
  d = toggleSkip(d, r, 'Theme', 'later');
  assert.equal(countOpenQuestions(d, r), 0);
  assert.equal(canSend(d, r), false, 'at least one is answered now');
  d = toggleSkip(d, r, 'Theme', 'noneFor');
  assert.deepEqual([d.later, d.noneFor], [['Layout'], ['Theme']]);
  assert.equal(canSend(d, r), true);
  const sent = draftArgument(d);
  assert.deepEqual([sent.later, sent.noneFor], [['Layout'], ['Theme']]);
  assert.deepEqual(parseReviewResult({ review: { ...r, draft: { notes: {}, later: ['Layout'], noneFor: ['Theme'] } } })!.review!.draft, { notes: {}, later: ['Layout'], noneFor: ['Theme'] });
  d = pick(d, r, 'C', true);
  assert.equal(d.noneFor, undefined);
  d = toggleSkip(d, r, 'Layout', 'later');
  assert.equal(answerTo(d, r, 'Layout').kind, 'open');
  const plain = draftArgument(d);
  assert.equal('later' in plain || 'noneFor' in plain, false);
});

test('an older runner is never sent them', () => {
  const r = several();
  const older = several();
  delete older.perQuestion;
  const d = toggleSkip(pick({ notes: {} }, r, 'A', true), r, 'Theme', 'noneFor');
  assert.equal(canSend(d, r), true);
  assert.equal(canSend(d, older), false);
  // Loading it again drops them, and ones for a question that's gone.
  assert.equal(reopening(older, d).noneFor, undefined);
  assert.deepEqual(reopening(r, { ...d, later: ['Gone'] }), { ...d });
  // Its only question can't be put off: the runner refuses that.
  const one = { ...r, options: r.options.filter((o) => o.question === 'Layout') };
  assert.equal(reopening(one, { notes: {}, later: ['Layout'] }).later, undefined);
});

test('words kept for an older app are held to the limits too', () => {
  const r = several();
  const result = (note: string) => ({ review: { ...r, options: r.options.map((o) => ({ ...o, note, ownNote: '' })) } });
  assert.equal(boundedReviewResult(result('Close up.')), true);
  assert.equal(boundedReviewResult(result('['.repeat(1700))), false);
  assert.equal(boundedReviewResult({ review: { ...r, options: r.options.map((o) => ({ ...o, note: '\n'.repeat(4000), ownNote: '' })) } }), false);
});

test('the answer sends notes as a list and marks with their cut-outs', () => {
  const d: ReviewDraft = { notes: { B: 'b', A: 'a' }, pickedIds: ['A'], pickedId: 'A', reply: 'r', marks: [{ n: 2, kind: 'pin', optionId: 'A', shot: 0, box: [0.1, 0.1, 0.1, 0.1], path: [[0.1, 0.1]] }, { n: 1, kind: 'circle', optionId: 'A', shot: 0, box: [0, 0, 1, 1] }] };
  assert.deepEqual(draftArgument(d, new Map([[1, 'kg2']])), {
    notes: [{ id: 'A', text: 'a' }, { id: 'B', text: 'b' }],
    pickedIds: ['A'],
    reply: 'r',
    marks: [
      { n: 1, kind: 'circle', optionId: 'A', shot: 0, box: [0, 0, 1, 1], storageId: 'kg2' },
      { n: 2, kind: 'pin', optionId: 'A', shot: 0, box: [0.1, 0.1, 0.1, 0.1] },
    ],
  });
  assert.equal('marks' in draftArgument({ notes: {} }), false);
});

test('a mouse wheel zooms, a trackpad moves, a pinch zooms', () => {
  assert.equal(wheelAction({ deltaX: 0, deltaY: -100, deltaMode: 0, ctrlKey: false, metaKey: false, wheelDeltaY: 120 }).kind, 'zoom');
  assert.ok((wheelAction({ deltaX: 0, deltaY: -100, deltaMode: 0, ctrlKey: false, metaKey: false, wheelDeltaY: 120 }) as { factor: number }).factor > 1);
  assert.equal(wheelAction({ deltaX: 0, deltaY: 3, deltaMode: 1, ctrlKey: false, metaKey: false }).kind, 'zoom');
  assert.deepEqual(wheelAction({ deltaX: 2, deltaY: 7, deltaMode: 0, ctrlKey: false, metaKey: false, wheelDeltaY: -21 }), { kind: 'pan', dx: -2, dy: -7 });
  assert.deepEqual(wheelAction({ deltaX: 0, deltaY: 7, deltaMode: 0, ctrlKey: false, metaKey: false, wheelDeltaY: -21 }), { kind: 'pan', dx: -0, dy: -7 });
  const pinch = wheelAction({ deltaX: 0, deltaY: -10, deltaMode: 0, ctrlKey: true, metaKey: false });
  assert.equal(pinch.kind, 'zoom');
  assert.ok((pinch as { factor: number }).factor > 1);
});

test('a drawing becomes a mark in fractions of its picture, and nothing off it or too small', () => {
  const size = { w: 400, h: 200 };
  const ring = Array.from({ length: 12 }, (_, i) => ({ x: 100 + 50 * Math.cos(i), y: 100 + 50 * Math.sin(i) }));
  const mark = finishDrawing('circle', ring, size, 11)!;
  assert.ok(mark.box.every((x) => x >= 0 && x <= 1));
  assert.ok(Math.abs(mark.box[0]! - 50 / 400) < 0.02);
  assert.equal(finishDrawing('circle', ring.slice(0, 2), size, 11), undefined);
  assert.equal(finishDrawing('circle', ring.map((p) => ({ x: p.x, y: p.y + 300 })), size, 11), undefined);
  assert.deepEqual(finishDrawing('pin', [{ x: 200, y: 100 }], size, 11)!.box, [0.5, 0.5, 0.5, 0.5]);
  const line = [100, 150, 200].map((x) => ({ x, y: 100 }));
  assert.deepEqual(finishDrawing('highlight', line, size, 10)!.box, [90 / 400, 90 / 200, 210 / 400, 110 / 200]);
  // A long stroke is kept whole, in fewer points.
  const long = finishDrawing('circle', Array.from({ length: 390 }, (_, i) => ({ x: i, y: 100 })), size, 0)!;
  assert.ok(long.path!.length <= 200 && long.path!.at(-1)![0]! > 0.95);
});

test('an arrow lands on its box’s middle, whichever way the box runs', () => {
  for (const box of [[0.2, 0.2, 0.6, 0.4], [0.6, 0.4, 0.2, 0.2]]) {
    const [shaft] = markStrokes({ x: 0, y: 0, w: 1000, h: 500 }, { kind: 'arrow', box }, 1);
    const end = shaft!.curves.at(-1)![2];
    assert.ok(Math.abs(end.x - 400) < 1e-6 && Math.abs(end.y - 150) < 1e-6);
  }
});

test('a cut-out is the marked part, padded, at most 480 wide', () => {
  assert.deepEqual(cutOutRect([0.5, 0.5, 0.25, 0.25], 1000, 800), { sx: 210, sy: 168, sw: 330, sh: 264, w: 330, h: 264 });
  const wide = cutOutRect([0, 0, 1, 1], 2000, 1000)!;
  assert.equal(wide.w, 480);
  assert.equal(cutOutRect([0, 0], 10, 10), undefined);
});

test('the wobble is the Mac’s mulberry32', () => {
  const w = wobble(7);
  const a = w();
  assert.ok(a >= 0 && a <= 1);
  assert.equal(wobble(7)(), a);
});

test('a page fetches only its still', () => {
  assert.deepEqual(reviewSources(review({ options: [{ id: 'A', title: 'HTML', shots: [{ src: 'still', media: 'sealed-html', kind: 'page' }] }] })), ['still']);
});

test('review budgets cover total text, marks, nested coordinates and dense Markdown', () => {
  const r = review();
  const parse = (options: DesignReview['options']) => parseReviewResult({ review: { ...r, options } });
  const mark = { kind: 'circle', box: [0, 0, 1, 1] };
  assert.equal(parse([{ ...r.options[0], shots: [{ src: 'x', kind: 'image', marks: Array(21).fill(mark) }] }]), undefined);
  assert.equal(parse([{ ...r.options[0], note: '*x* '.repeat(1000) }]), undefined);
  assert.equal(parse(Array.from({ length: 9 }, (_, i) => ({ id: `o${i}`, title: 'x', note: 'x'.repeat(8000), shots: [] }))), undefined);
  assert.equal(parse([{ ...r.options[0], shots: [{ src: 'x', kind: 'image', marks: [{ kind: 'circle', box: [[1], 0, 1, 1] as unknown as number[] }] }] }]), undefined);
});
