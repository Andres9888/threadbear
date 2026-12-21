import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ProjectTask } from './project-tasks.ts';
import {
  addChoice,
  addCondition,
  adoptList,
  applyChange,
  applyUndo,
  CLAUSES_MAX,
  deleteView,
  describeView,
  duplicateView,
  flipOp,
  getCurrent,
  GROUP_MAX,
  hasRoomForChoice,
  isSameList,
  judgeReply,
  listChipEntries,
  listFieldValues,
  makeEmptyView,
  makeUniqueName,
  makeViewFromDraft,
  makeViewId,
  readParseReply,
  removeCondition,
  renameView,
  setOrder,
  setBadge,
  findBadgeHolder,
  getBadge,
  takeChange,
  toggleValue,
  updateView,
  VALUES_MAX,
  type ViewsEdit,
} from './task-view-edit.ts';

const due = { field: 'due', op: 'is', values: ['overdue', 'today'] };
const urgent = { field: 'priority', op: 'is', values: ['urgent'] };
const weekend = { field: 'tag', op: 'is', values: ['weekend'], note: 'kept' };
const unknownClause = { field: 'estimate', op: 'is', values: ['small'] };

// A view with a group, a plain clause, one this version can't read, and keys it doesn't know.
const view = () => ({
  id: 'v_duenow',
  name: 'Due now',
  layout: 'board',
  color: 'red',
  sort: 'random',
  filter: { all: [{ any: [due, urgent], tint: 'x' }, weekend, unknownClause], mode: 'strict' },
});

test('the chips: a group as its clauses, a plain clause, nothing for what it cannot read', () => {
  const entries = listChipEntries(view());
  assert.deepEqual(
    entries.map((e) => e.chips.map((c) => [c.at, c.clause.field])),
    [
      [
        [{ entry: 0, choice: 0 }, 'due'],
        [{ entry: 0, choice: 1 }, 'priority'],
      ],
      [[{ entry: 1 }, 'tag']],
    ],
  );
  assert.equal(describeView(view()), 'Due date is Overdue, Today or Priority is Urgent and Tag is weekend');
  assert.equal(describeView({ id: 'v_x', name: 'X', filter: { all: [] } }), 'All tasks');
  assert.equal(describeView({ id: 'v_x', name: 'X', filter: { all: [{ field: 'project', op: 'isNot', values: ['p1', 'none'] }, { field: 'title', op: 'is', values: ['blog'] }] } }, new Map([['p1', 'Uploader']])), 'Project is not Uploader, No project and Title contains “blog”');
});

test('a chip changes only what it says, and unknown keys and clauses stay as they were', () => {
  const flipped = flipOp(view(), { entry: 1 });
  assert.deepEqual(flipped.filter, { all: [{ any: [due, urgent], tint: 'x' }, { ...weekend, op: 'isNot' }, unknownClause], mode: 'strict' });
  assert.equal(flipped.layout, 'board');
  assert.equal(flipped.sort, 'random', 'a sort it does not know is kept');
  assert.deepEqual(flipOp(flipped, { entry: 1 }), view());
  assert.deepEqual(flipOp(view(), { entry: 2 }), view(), 'an unknown clause has no chip to flip');

  const ticked = toggleValue(view(), { entry: 0, choice: 0 }, 'tomorrow');
  assert.deepEqual((ticked.filter as { all: unknown[] }).all[0], { any: [{ ...due, values: ['overdue', 'today', 'tomorrow'] }, urgent], tint: 'x' });
  const unticked = toggleValue(view(), { entry: 0, choice: 0 }, 'today');
  assert.deepEqual((unticked.filter as { all: unknown[] }).all[0], { any: [{ ...due, values: ['overdue'] }, urgent], tint: 'x' });
});

test('unticking the last value takes the condition away, and a group of one is that clause', () => {
  const gone = toggleValue(view(), { entry: 0, choice: 1 }, 'urgent');
  assert.deepEqual(gone.filter, { all: [due, weekend, unknownClause], mode: 'strict' });
  assert.deepEqual(removeCondition(view(), { entry: 1 }).filter, { all: [{ any: [due, urgent], tint: 'x' }, unknownClause], mode: 'strict' });
  const lone = { id: 'v_lone', name: 'L', filter: { all: [{ any: [due] }] } };
  assert.deepEqual(removeCondition(lone, { entry: 0, choice: 0 }).filter, { all: [] }, 'an empty group is nothing');
});

test('＋ adds a plain condition, up to 12 entries; Or… makes a group or adds to one, up to 6', () => {
  const added = addCondition(view(), 'list', 'Backlog');
  assert.deepEqual((added.filter as { all: unknown[] }).all.at(-1), { field: 'list', op: 'is', values: ['Backlog'] });
  const full = { id: 'v_full', name: 'F', filter: { all: Array.from({ length: CLAUSES_MAX }, () => urgent) } };
  assert.equal(addCondition(full, 'tag', 'x'), full);

  const grouped = addChoice(view(), { entry: 1 }, 'tag', 'weekday');
  assert.deepEqual((grouped.filter as { all: unknown[] }).all[1], { any: [weekend, { field: 'tag', op: 'is', values: ['weekday'] }] });
  const more = addChoice(view(), { entry: 0, choice: 1 }, 'status', 'needsYou');
  assert.deepEqual((more.filter as { all: unknown[] }).all[0], { any: [due, urgent, { field: 'status', op: 'is', values: ['needsYou'] }], tint: 'x' });
  const big = { id: 'v_big', name: 'B', filter: { all: [{ any: Array.from({ length: GROUP_MAX }, () => urgent) }] } };
  assert.equal(hasRoomForChoice(big, { entry: 0, choice: 0 }), false);
  assert.equal(addChoice(big, { entry: 0, choice: 0 }, 'tag', 'x'), big);
  assert.equal(hasRoomForChoice(view(), { entry: 2 }), false, 'not beside a clause it cannot read');
});

test('a value goes in clipped, and no more than 20', () => {
  const long = toggleValue(view(), { entry: 1 }, 'x'.repeat(300));
  assert.equal(((long.filter as { all: { values: string[] }[] }).all[1].values[1]).length, 200);
  const many = { id: 'v_m', name: 'M', filter: { all: [{ field: 'tag', op: 'is', values: Array.from({ length: VALUES_MAX }, (_, i) => `t${i}`) }] } };
  assert.equal(toggleValue(many, { entry: 0 }, 'one more'), many);
});

test('the list: rename, duplicate, delete, and views it cannot read left alone', () => {
  const odd = { id: 'v_odd', name: 7 };
  const list = [view(), odd, { id: 'v_backlog', name: 'Backlog', filter: { all: [] } }];
  const renamed = renameView(list, 'v_duenow', '  Due soon  ');
  assert.equal((renamed[0] as { name: string }).name, 'Due soon');
  assert.equal(renamed[1], odd);
  assert.equal(renameView(list, 'v_duenow', '   '), list, 'an empty name changes nothing');
  assert.equal(renameView(list, 'v_duenow', 'Due now'), list);
  assert.equal((renameView(list, 'v_duenow', 'x'.repeat(60))[0] as { name: string }).name.length, 40);

  const copied = duplicateView(list, 'v_duenow', 'v_copy01');
  assert.deepEqual(copied.map((v) => (v as { id: string }).id), ['v_duenow', 'v_copy01', 'v_odd', 'v_backlog']);
  assert.deepEqual(copied[1], { ...view(), id: 'v_copy01', name: 'Due now copy' });
  assert.deepEqual(deleteView(list, 'v_duenow'), [odd, list[2]]);
  assert.deepEqual(updateView(list, 'v_backlog', (v) => setOrder(v, { group: 'status' }))[2], { id: 'v_backlog', name: 'Backlog', filter: { all: [] }, group: 'status' });
});

// docs/protocol/task-workspace.md, "The Tasks badge" and "Saved views on the website".
test('a Tasks badge colour moves onto one view, off the one that had it, and a copy never takes it', () => {
  const list: unknown[] = [
    { id: 'v_needs1', name: 'Needs you', badge: 'blue', filter: { all: [] } },
    { id: 'v_press1', name: 'Pressing', badge: 'amber', filter: { all: [] } },
    { id: 'v_late01', name: 'Late', badge: 'violet', filter: { all: [] } },
    { id: 'v_plain1', name: 'Plain', filter: { all: [] } },
  ];
  assert.equal(getBadge(list[0]), 'blue');
  assert.equal(getBadge(list[2]), undefined, 'a colour this version does not know is no badge');
  assert.deepEqual(findBadgeHolder(list, 'amber'), { id: 'v_press1', name: 'Pressing' });
  assert.equal(findBadgeHolder(list, 'red'), undefined);
  // Blue moves from Needs you to Plain.
  const moved = setBadge(list, 'v_plain1', 'blue');
  assert.deepEqual(moved.map(getBadge), [undefined, 'amber', undefined, 'blue']);
  assert.ok(!('badge' in (moved[0] as object)));
  assert.equal((moved[2] as { badge: string }).badge, 'violet', "another app's colour stays as it was");
  assert.equal(moved[1], list[1]);
  // A view has one colour: red takes Pressing's amber off it.
  assert.deepEqual(setBadge(list, 'v_press1', 'red').map(getBadge), ['blue', 'red', undefined, undefined]);
  // None takes this view's off; the same colour again changes nothing.
  assert.ok(!('badge' in (setBadge(list, 'v_press1', undefined)[1] as object)));
  assert.equal(setBadge(list, 'v_press1', 'amber'), list);
  assert.equal(setBadge(list, 'v_plain1', undefined), list);
  assert.equal(setBadge(list, 'v_gone01', 'red'), list);
  // A copy never holds the colour its view does.
  const copied = duplicateView(list, 'v_needs1', 'v_copy01');
  assert.equal(getBadge(copied[0]), 'blue');
  assert.deepEqual(copied[1], { id: 'v_copy01', name: 'Needs you copy', filter: { all: [] } });
});

test('names are unique for New view, and ids are fresh', () => {
  const list = [{ id: 'v_000001', name: 'New view' }, { id: 'v_000002', name: 'new view 2' }];
  assert.equal(makeUniqueName('New view', list), 'New view 3');
  assert.equal(makeUniqueName('Backlog', list), 'Backlog');
  assert.equal(makeViewId(1, list), 'v_000003');
  assert.match(makeViewId(Date.now() * 31, []), /^v_[a-z0-9]{6,18}$/);
  assert.deepEqual(makeEmptyView('v_000009', list), { id: 'v_000009', name: 'New view 3', filter: { all: [] } });
});

test('what the model is sent to change leaves out what this version cannot read', () => {
  const v = { ...view(), sort: 'priority', group: 'status', builtin: 'other' };
  assert.deepEqual(getCurrent(v), { name: 'Due now', filter: { all: [{ any: [due, urgent] }, weekend] }, sort: 'priority', group: 'status' });
  const halfKnown = { id: 'v_h', name: 'H', sort: 'random', filter: { all: [{ any: [due, unknownClause] }] } };
  assert.deepEqual(getCurrent(halfKnown), { name: 'H', filter: { all: [due] } }, 'a group left with one clause is that clause');
});

test('a change in words takes the model filter and puts back what it could not read', () => {
  const v = { ...view(), filter: { all: [{ any: [due, unknownClause] }, urgent, { odd: true }] }, builtin: 'old', prompt: 'due now' };
  const reply = readParseReply({ view: { name: 'Due soon', filter: { all: [due, { any: [urgent] }] }, sort: 'priority', group: 'nonsense' }, unused: [], changed: true });
  const changed = takeChange(v, reply.view!);
  assert.deepEqual(changed.filter, { all: [due, urgent, unknownClause, { odd: true }] });
  assert.equal(changed.name, 'Due soon');
  assert.equal(changed.sort, 'priority');
  assert.equal(changed.group, undefined);
  assert.equal(changed.prompt, 'due now');
  assert.equal(changed.layout, 'board');
  assert.ok(!('builtin' in changed));
  const unnamed = takeChange(view(), readParseReply({ view: { filter: { all: [] } }, changed: true }).view!);
  assert.equal(unnamed.name, 'Due now', 'no name keeps the old one');
  assert.equal(unnamed.sort, 'random', 'no sort keeps the old one');
});

test('a new view from a sentence, with its name or New view', () => {
  const draft = readParseReply({ view: { name: 'High, no date', filter: { all: [{ field: 'priority', op: 'is', values: ['high'] }] }, sort: 'due' }, unused: [] }).view!;
  assert.deepEqual(makeViewFromDraft(draft, 'high priority with no due date', 'v_000010', []), {
    id: 'v_000010',
    name: 'High, no date',
    prompt: 'high priority with no due date',
    filter: { all: [{ field: 'priority', op: 'is', values: ['high'] }] },
    sort: 'due',
  });
  assert.equal(makeViewFromDraft({ ...draft, name: ' ' }, 'x', 'v_000011', [{ id: 'v_a00000', name: 'New view' }]).name, 'New view 2');
});

test("the dialog: an answer is used, or it stays up saying why", () => {
  const view = { name: 'X', filter: { all: [] } };
  assert.deepEqual(judgeReply(readParseReply({ view, unused: ['by friday', ' '] }), false), { kind: 'use', draft: { name: 'X', filter: { all: [] } }, note: 'Couldn’t use: by friday' });
  assert.deepEqual(judgeReply(readParseReply({ view, unused: [], changed: true }), true), { kind: 'use', draft: { name: 'X', filter: { all: [] } } });
  assert.deepEqual(judgeReply(readParseReply({ view, unused: [] }), true), { kind: 'stay', note: 'Your Mac’s Threadbear needs updating to change a view in words.', byHand: false }, 'a change answered as a new view is not used');
  assert.deepEqual(judgeReply(readParseReply({ unused: ['zzz'], reason: 'No tasks match words like that.' }), false), { kind: 'stay', note: 'No tasks match words like that.', byHand: true });
  assert.deepEqual(judgeReply(readParseReply({ unused: [], changed: true }), true), { kind: 'stay', note: 'Couldn’t read that. Add conditions by hand.', byHand: false });
  assert.deepEqual(readParseReply(JSON.stringify({ view, unused: ['a', 3], changed: true })), { view: { name: 'X', filter: { all: [] } }, unused: ['a'], changed: true }, 'JSON text is read too');
  assert.deepEqual(readParseReply('not json'), { unused: [] });
  assert.deepEqual(readParseReply({ view: 'x', reason: 4 }), { unused: [] });
});

test('Undo is one level: the list and the pick before the last change', () => {
  const a = [view()];
  const b = deleteView(a, 'v_duenow');
  let edit: ViewsEdit = adoptList(a);
  edit = applyChange(edit, b, 'view:v_duenow', '');
  assert.deepEqual(edit.undo, { list: a, pick: 'view:v_duenow', shownOn: '' });
  const c = renameView(a, 'v_duenow', 'Soon');
  edit = applyChange(applyChange(adoptList(a), c, 'view:v_duenow', 'view:v_duenow', 'Couldn’t use: by friday'), a, 'view:v_duenow', 'view:v_duenow');
  assert.equal(edit.note, undefined, 'the next change clears the amber line');
  assert.equal(edit.undo?.list, c, 'only the last change is undone');
  const undone = applyUndo(edit)!;
  assert.deepEqual(undone, { edit: { list: c }, pick: 'view:v_duenow' });
  assert.equal(applyUndo(undone.edit), undefined, 'nothing more to undo');
  assert.deepEqual(applyChange(adoptList(a), c, '', 'view:v_duenow', 'Couldn’t use: x').note, { on: 'view:v_duenow', text: 'Couldn’t use: x' });
  assert.equal(adoptList(c).undo, undefined, 'a list from the Mac clears Undo');
});

test('a list that came back is the one saved, whatever its key order', () => {
  assert.ok(isSameList([{ a: 1, b: [{ c: 2, d: 3 }] }], [{ b: [{ d: 3, c: 2 }], a: 1 }]));
  assert.ok(!isSameList([{ a: 1 }], [{ a: 2 }]));
});

test("a chip's menu offers the field's values, or those the tasks use, then none", () => {
  const t = (over: Partial<ProjectTask>) => ({ id: 't', number: 1, type: 'task', title: 'x', state: 'todo', projectId: 'unfiled', threadIds: [], order: 1, rev: 1, ...over }) as ProjectTask;
  const tasks = [t({ tags: ['weekend', 'Garden'], list: 'Up next' }), t({ tags: ['garden'], list: 'Backlog', projectIds: ['p2'] }), t({ projectId: 'p1' })];
  const projects = new Map([['p1', 'Uploader'], ['p2', 'Website'], ['p3', 'Unused']]);
  assert.deepEqual(listFieldValues('priority', tasks, projects), ['urgent', 'high', 'medium', 'low', 'none']);
  assert.deepEqual(listFieldValues('tag', tasks, projects), ['Garden', 'weekend', 'none']);
  assert.deepEqual(listFieldValues('list', tasks, projects), ['Backlog', 'Up next', 'none']);
  assert.deepEqual(listFieldValues('project', tasks, projects), ['p1', 'p2', 'none']);
});
