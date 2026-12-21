// Making and changing saved task views on the website, as the Mac's chips
// and dialog do (desktop/core/src/task_views.rs, desktop/gpui/src/
// task_views.rs): the field and value lists, the moves a chip makes, and the
// list's own moves (rename, duplicate, delete, a view made, a Tasks badge
// colour given).
//
// Every move works on the list as it came from userPrefs.taskViews, raw: a
// view, a clause or a field this version can't read is saved back exactly
// as it was, and only what changed is written (docs/protocol/task-workspace.md,
// "Saved views (desktop)"). No React here, so the tests run it bare:
// node --test web/src/task-view-edit.test.ts
import type { ProjectTask } from './project-tasks.ts';
import { GROUPS, SORTS } from './task-view.ts';
import { BADGE_COLORS, isObject, readClause, readGroup, type BadgeColor, type ViewClause, type ViewField } from './task-views.ts';

export const VIEWS_MAX = 50;
export const CLAUSES_MAX = 12;
// Clauses in one "or" group.
export const GROUP_MAX = 6;
export const VALUES_MAX = 20;
const NAME_CHARS_MAX = 40;
const VALUE_CHARS_MAX = 200;
export const PROMPT_CHARS_MAX = 500;

type Raw = Record<string, unknown>;

// Where a condition is: its entry in `filter.all`, and its place in that
// entry's group when it's in one.
export type At = { entry: number; choice?: number };

// The fields a condition can be added for by hand, in the ＋ menu's order.
// `title` text comes only from a sentence.
export const PICKABLE: ViewField[] = ['status', 'priority', 'due', 'project', 'tag', 'list', 'kind', 'owner', 'addedBy', 'threads', 'added', 'changed'];

const FIELD_LABELS: Record<ViewField, string> = {
  status: 'Status',
  list: 'List',
  priority: 'Priority',
  due: 'Due date',
  project: 'Project',
  tag: 'Tag',
  kind: 'Type',
  owner: 'Owner',
  addedBy: 'Added by',
  threads: 'Threads',
  title: 'Title',
  added: 'Added',
  changed: 'Changed',
};

export const getFieldLabel = (field: ViewField) => FIELD_LABELS[field];

// A field's fixed values, in menu order; undefined for those taken from the
// tasks (list, project, tag) and for title text.
function findFixedValues(field: ViewField): string[] | undefined {
  switch (field) {
    case 'status':
      return ['needsYou', 'doing', 'waiting', 'todo', 'done', 'dropped'];
    case 'priority':
      return ['urgent', 'high', 'medium', 'low', 'none'];
    case 'due':
      return ['overdue', 'today', 'tomorrow', 'thisWeek', 'next7Days', 'thisMonth', 'any', 'none'];
    case 'kind':
      return ['feature', 'bug', 'chore', 'none'];
    case 'owner':
      return ['you', 'agent', 'none'];
    case 'addedBy':
      return ['you', 'agent', 'librarian'];
    case 'threads':
      return ['any', 'none'];
    case 'added':
    case 'changed':
      return ['today', 'last7Days', 'last30Days'];
    case 'list':
    case 'project':
    case 'tag':
    case 'title':
      return undefined;
  }
}

const VALUE_WORDS: Partial<Record<ViewField, Record<string, string>>> = {
  status: { needsYou: 'Needs you', doing: 'In progress', waiting: 'Waiting', todo: 'To do', done: 'Done', dropped: 'Dropped' },
  priority: { urgent: 'Urgent', high: 'High', medium: 'Medium', low: 'Low' },
  due: { overdue: 'Overdue', today: 'Today', tomorrow: 'Tomorrow', thisWeek: 'This week', next7Days: 'Next 7 days', thisMonth: 'This month', any: 'Any date', none: 'No date' },
  kind: { feature: 'Feature', bug: 'Bug', chore: 'Chore' },
  owner: { you: 'You', agent: 'An agent' },
  addedBy: { you: 'You', agent: 'An agent', librarian: 'The librarian' },
  threads: { any: 'Linked', none: 'None linked' },
  added: { today: 'Today', last7Days: 'Last 7 days', last30Days: 'Last 30 days' },
  changed: { today: 'Today', last7Days: 'Last 7 days', last30Days: 'Last 30 days' },
  list: { none: 'No list' },
  project: { none: 'No project' },
  tag: { none: 'No tag' },
};

// A value as a chip shows it. A project's is its name when `projects` has it.
export function describeValue(field: ViewField, value: string, projects?: Map<string, string>): string {
  if (field === 'title') return `“${value}”`;
  if (field === 'project' && value !== 'none') return projects?.get(value) ?? value;
  return VALUE_WORDS[field]?.[value] ?? (value === 'none' ? 'None' : value);
}

export const describeValues = (c: ViewClause, projects?: Map<string, string>) => c.values.map((v) => describeValue(c.field, v, projects)).join(', ');

// A chip's op as it reads, and what a click makes it.
export function getOpWords(field: ViewField, op: ViewClause['op']): [string, string] {
  if (field === 'title') return op === 'is' ? ['contains', 'doesn’t contain'] : ['doesn’t contain', 'contains'];
  return op === 'is' ? ['is', 'is not'] : ['is not', 'is'];
}

// The values a chip's menu offers: the field's own, or those the tasks use
// (projects in their order, the rest A to Z), then `none`.
export function listFieldValues(field: ViewField, tasks: ProjectTask[], projects: Map<string, string>): string[] {
  const fixed = findFixedValues(field);
  if (fixed) return fixed;
  const out: string[] = [];
  const push = (value: string | undefined) => {
    const v = value?.trim();
    if (v && !out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v);
  };
  if (field === 'list') tasks.forEach((t) => push(t.list));
  if (field === 'tag') tasks.forEach((t) => t.tags?.forEach(push));
  if (field === 'project') {
    const used = new Set(tasks.flatMap((t) => t.projectIds ?? (t.projectId && t.projectId !== 'unfiled' ? [t.projectId] : [])));
    [...projects.keys()].filter((id) => used.has(id)).forEach(push);
  } else {
    out.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  }
  return [...out, 'none'];
}

const clip = (text: string, chars: number) => [...text].slice(0, chars).join('');

// A name for the list: trimmed and at most 40 characters; undefined when
// nothing's left.
function tidyName(name: string): string | undefined {
  const tidy = clip(name.trim(), NAME_CHARS_MAX).trim();
  return tidy || undefined;
}

const nameOf = (v: unknown) => (isObject(v) && typeof v.name === 'string' ? v.name : undefined);
const idOf = (v: unknown) => (isObject(v) && typeof v.id === 'string' ? v.id : undefined);

// `base`, or `base 2`, `base 3`… when a view already has that name.
export function makeUniqueName(base: string, list: unknown[]): string {
  const taken = new Set(list.map(nameOf).filter((n) => n !== undefined).map((n) => n.toLowerCase()));
  for (let n = 1; ; n += 1) {
    const name = n === 1 ? base : `${base} ${n}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

// A fresh id, "v_" and base 36, not one already taken.
export function makeViewId(seed: number, list: unknown[]): string {
  const taken = new Set(list.map(idOf));
  for (let s = Math.max(0, Math.floor(seed)); ; s += 1) {
    const id = 'v_' + s.toString(36).padStart(6, '0').slice(0, 18);
    if (!taken.has(id)) return id;
  }
}

// The entries of a view's filter, as saved.
function listEntries(view: Raw): unknown[] {
  return isObject(view.filter) && Array.isArray(view.filter.all) ? view.filter.all : [];
}

function withEntries(view: Raw, all: unknown[]): Raw {
  return { ...view, filter: { ...(isObject(view.filter) ? view.filter : {}), all } };
}

// A group of one entry is that entry, and an empty one is nothing.
function tidyEntry(entry: unknown): unknown[] {
  if (!isObject(entry) || readClause(entry) || !Array.isArray(entry.any) || entry.any.length > 1) return [entry];
  return entry.any;
}

export type ChipEntry = { entry: number; chips: { at: At; clause: ViewClause }[] };

// The chips line 2 shows, an entry at a time: a clause, or a group's clauses
// (an outline with "or" between them when it has more than one). Entries it
// can't read show nothing.
export function listChipEntries(view: Raw): ChipEntry[] {
  return listEntries(view).flatMap((raw, entry) => {
    const clause = readClause(raw);
    if (clause) return [{ entry, chips: [{ at: { entry }, clause }] }];
    if (!readGroup(raw)) return [];
    const chips = ((raw as Raw).any as unknown[]).flatMap((c, choice) => {
      const read = readClause(c);
      return read ? [{ at: { entry, choice }, clause: read }] : [];
    });
    return chips.length ? [{ entry, chips }] : [];
  });
}

// The condition at `at`, changed by `change`, its unknown keys kept.
function updateClause(view: Raw, at: At, change: (clause: Raw) => Raw): Raw {
  const all = [...listEntries(view)];
  const entry = all[at.entry];
  if (at.choice === undefined) {
    if (!readClause(entry)) return view;
    all[at.entry] = change(entry as Raw);
    return withEntries(view, all);
  }
  if (!readGroup(entry)) return view;
  const any = [...((entry as Raw).any as unknown[])];
  if (!readClause(any[at.choice])) return view;
  any[at.choice] = change(any[at.choice] as Raw);
  all[at.entry] = { ...(entry as Raw), any };
  return withEntries(view, all);
}

function findClause(view: Raw, at: At): ViewClause | undefined {
  const entry = listEntries(view)[at.entry];
  if (at.choice === undefined) return readClause(entry);
  return readGroup(entry) ? readClause(((entry as Raw).any as unknown[])[at.choice]) : undefined;
}

// Clicking a chip's op: is becomes is not, and back.
export function flipOp(view: Raw, at: At): Raw {
  return updateClause(view, at, (c) => ({ ...c, op: c.op === 'is' ? 'isNot' : 'is' }));
}

// Ticking a value in a chip's menu, or unticking it. Unticking the last one
// takes the condition away.
export function toggleValue(view: Raw, at: At, value: string): Raw {
  const clause = findClause(view, at);
  if (!clause) return view;
  if (clause.values.includes(value)) {
    const values = clause.values.filter((v) => v !== value);
    return values.length ? updateClause(view, at, (c) => ({ ...c, values })) : removeCondition(view, at);
  }
  if (clause.values.length >= VALUES_MAX) return view;
  return updateClause(view, at, (c) => ({ ...c, values: [...clause.values, clip(value, VALUE_CHARS_MAX)] }));
}

// A chip's ×. Taking one out of a group of two leaves the other as a plain
// condition.
export function removeCondition(view: Raw, at: At): Raw {
  const all = [...listEntries(view)];
  if (at.entry >= all.length) return view;
  if (at.choice === undefined) {
    all.splice(at.entry, 1);
    return withEntries(view, all);
  }
  const entry = all[at.entry];
  if (!readGroup(entry)) return view;
  const any = ((entry as Raw).any as unknown[]).filter((_, i) => i !== at.choice);
  all.splice(at.entry, 1, ...tidyEntry({ ...(entry as Raw), any }));
  return withEntries(view, all);
}

const newClause = (field: ViewField, value: string) => ({ field, op: 'is', values: [clip(value, VALUE_CHARS_MAX)] });

// Whether there's room for another condition (＋).
export const hasRoomForCondition = (view: Raw) => listEntries(view).length < CLAUSES_MAX;

// ＋: a new `is` condition with one value.
export function addCondition(view: Raw, field: ViewField, value: string): Raw {
  if (!hasRoomForCondition(view)) return view;
  return withEntries(view, [...listEntries(view), newClause(field, value)]);
}

// Whether the entry at `at` (a plain chip, or its group) can take another choice.
export function hasRoomForChoice(view: Raw, at: At): boolean {
  const entry = listEntries(view)[at.entry];
  if (readClause(entry)) return true;
  return !!readGroup(entry) && ((entry as Raw).any as unknown[]).length < GROUP_MAX;
}

// A chip's Or…: another condition either of which will do, making a group
// or adding to its group.
export function addChoice(view: Raw, at: At, field: ViewField, value: string): Raw {
  if (!hasRoomForChoice(view, at)) return view;
  const all = [...listEntries(view)];
  const entry = all[at.entry];
  all[at.entry] = readClause(entry) ? { any: [entry, newClause(field, value)] } : { ...(entry as Raw), any: [...((entry as Raw).any as unknown[]), newClause(field, value)] };
  return withEntries(view, all);
}

// Sorting or grouping from the page's top while the view is open.
export function setOrder(view: Raw, order: { sort?: string; group?: string }): Raw {
  return { ...view, ...order };
}

// The view's conditions in plain words, for the dialog that covers its
// chips: "Due date is Overdue, Today or Priority is Urgent".
export function describeView(view: Raw, projects?: Map<string, string>): string {
  const said = listChipEntries(view).map((e) => e.chips.map(({ clause: c }) => `${getFieldLabel(c.field)} ${getOpWords(c.field, c.op)[0]} ${describeValues(c, projects)}`).join(' or '));
  return said.length ? said.join(' and ') : 'All tasks';
}

const knownSort = (v: unknown) => (SORTS.some((s) => s.sort === v) ? (v as string) : undefined);
const knownGroup = (v: unknown) => (GROUPS.some((g) => g.group === v) ? (v as string) : undefined);

// The view as tasks.parseView is given it to change (`current`): its name,
// its filter without what this version can't read, its sort and grouping.
export function getCurrent(view: Raw): Raw {
  const all = listEntries(view).flatMap((entry) => {
    if (readClause(entry)) return [entry];
    if (!readGroup(entry)) return [];
    return tidyEntry({ any: ((entry as Raw).any as unknown[]).filter((c) => readClause(c)) });
  });
  const sort = knownSort(view.sort);
  const group = knownGroup(view.group);
  return { name: nameOf(view) ?? '', filter: { all }, ...(sort ? { sort } : {}), ...(group ? { group } : {}) };
}

// A view the model wrote (tasks.parseView's `view`).
export type ParsedDraft = { name: string; filter: Raw & { all: unknown[] }; sort?: string; group?: string };

// The model's view as it's read: a name, a filter whose groups of one are
// their clause, and a sort and grouping only when known.
function readParsedDraft(raw: unknown): ParsedDraft | undefined {
  if (!isObject(raw)) return undefined;
  const filter = isObject(raw.filter) ? raw.filter : {};
  const all = (Array.isArray(filter.all) ? filter.all : []).flatMap(tidyEntry);
  const sort = knownSort(raw.sort);
  const group = knownGroup(raw.group);
  return { name: typeof raw.name === 'string' ? raw.name : '', filter: { ...filter, all }, ...(sort ? { sort } : {}), ...(group ? { group } : {}) };
}

// A change in words read: the filter the model wrote, with what this version
// couldn't read (and so never sent) put back after it; its sort and grouping
// when it gave them; its name when it gave one. Everything else on the view
// stays as it was.
export function takeChange(view: Raw, draft: ParsedDraft): Raw {
  const kept: unknown[] = [];
  const keptInGroups: unknown[] = [];
  for (const entry of listEntries(view)) {
    if (readClause(entry)) continue;
    // Inside a group an unknown clause never holds, as one on its own is
    // ignored: back on its own it matches the same.
    if (readGroup(entry)) keptInGroups.push(...((entry as Raw).any as unknown[]).filter((c) => !readClause(c)));
    else kept.push(entry);
  }
  const changed: Raw = { ...view, filter: { ...draft.filter, all: [...draft.filter.all, ...keptInGroups, ...kept] } };
  delete changed.builtin;
  if (draft.sort) changed.sort = draft.sort;
  if (draft.group) changed.group = draft.group;
  const name = tidyName(draft.name);
  if (name) changed.name = name;
  return changed;
}

// A new view from a sentence read: the model's name (or "New view"), the
// sentence it came from, the model's filter, sort and grouping.
export function makeViewFromDraft(draft: ParsedDraft, said: string, id: string, list: unknown[]): Raw {
  return {
    id,
    name: tidyName(draft.name) ?? makeUniqueName('New view', list),
    prompt: clip(said, PROMPT_CHARS_MAX),
    filter: draft.filter,
    ...(draft.sort ? { sort: draft.sort } : {}),
    ...(draft.group ? { group: draft.group } : {}),
  };
}

// Pick filters by hand: an empty view called "New view" (or "New view 2").
export const makeEmptyView = (id: string, list: unknown[]): Raw => ({ id, name: makeUniqueName('New view', list), filter: { all: [] } });

// The list with the view `id` changed; the rest as they were.
export function updateView(list: unknown[], id: string, change: (view: Raw) => Raw): unknown[] {
  return list.map((v) => (isObject(v) && v.id === id ? change(v) : v));
}

// A rename; the list as it was when the name is empty or the same.
export function renameView(list: unknown[], id: string, name: string): unknown[] {
  const tidy = tidyName(name);
  const view = list.find((v) => idOf(v) === id);
  if (!tidy || !view || nameOf(view) === tidy) return list;
  return updateView(list, id, (v) => ({ ...v, name: tidy }));
}

export const deleteView = (list: unknown[], id: string) => list.filter((v) => idOf(v) !== id);

// A copy just after it, named "<name> copy", with a fresh id. A Tasks badge
// stays on the view it was on: one view holds each colour.
export function duplicateView(list: unknown[], id: string, copyId: string): unknown[] {
  const at = list.findIndex((v) => idOf(v) === id);
  if (at < 0 || list.length >= VIEWS_MAX) return list;
  const view = list[at] as Raw;
  const name = nameOf(view) ?? '';
  const copy: Raw = { ...view, id: copyId, name: tidyName(`${name} copy`) ?? name };
  delete copy.badge;
  return [...list.slice(0, at + 1), copy, ...list.slice(at + 1)];
}

// The Tasks badge colours' names (docs/protocol/task-workspace.md, "The
// Tasks badge"), in the menu's order.
export const BADGE_LABELS: Record<BadgeColor, string> = { red: 'Red', amber: 'Amber', blue: 'Blue' };

// The colour a view holds; undefined for none, or one this version doesn't know.
export function getBadge(view: unknown): BadgeColor | undefined {
  const badge = isObject(view) ? view.badge : undefined;
  return BADGE_COLORS.find((c) => c === badge);
}

// The view holding a colour (the first, should two say so), by id and name.
export function findBadgeHolder(list: unknown[], color: BadgeColor): { id: string; name: string } | undefined {
  const view = list.find((v) => getBadge(v) === color && idOf(v) !== undefined);
  return view ? { id: idOf(view)!, name: nameOf(view) ?? '' } : undefined;
}

// The list with `color` on view `id` and off whichever view had it; no
// colour takes this view's off. A colour a newer app wrote on another view
// stays as it was. The list as it was when nothing changes.
export function setBadge(list: unknown[], id: string, color: BadgeColor | undefined): unknown[] {
  const target = list.find((v) => idOf(v) === id);
  if (!target || (getBadge(target) === color && !list.some((v) => idOf(v) !== id && color !== undefined && getBadge(v) === color))) return list;
  return list.map((v) => {
    if (!isObject(v)) return v;
    if (v.id === id) {
      const next: Raw = { ...v };
      if (color) next.badge = color;
      else delete next.badge;
      return next;
    }
    if (color && getBadge(v) === color) {
      const next: Raw = { ...v };
      delete next.badge;
      return next;
    }
    return v;
  });
}

// The same lists, key order aside: a list that came back from the backend
// is the one this page saved.
export function isSameList(a: unknown, b: unknown): boolean {
  return stableJson(a) === stableJson(b);
}

function stableJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  const entries = Object.entries(v as Raw)
    .filter(([, val]) => val !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, val]) => `${JSON.stringify(k)}:${stableJson(val)}`).join(',')}}`;
}

// The page's list and its one level of Undo: the list and the pick as they
// were before the last change, shown while the page shows `shownOn`, the
// pick that change left. `note` is the amber line a change in words left,
// for the view it's on. Every move is one of the three below.
export type ViewsEdit = {
  list: unknown[];
  undo?: { list: unknown[]; pick: string; shownOn: string };
  note?: { on: string; text: string };
};

// A change made from the page: saved at once, what was there kept for Undo,
// `show` picked, and the last amber line gone (or this one's in its place).
export function applyChange(edit: ViewsEdit, list: unknown[], pickBefore: string, show: string, note?: string): ViewsEdit {
  return { list, undo: { list: edit.list, pick: pickBefore, shownOn: show }, ...(note ? { note: { on: show, text: note } } : {}) };
}

// Undo: the list and the pick as they were, with nothing more to undo.
export function applyUndo(edit: ViewsEdit): { edit: ViewsEdit; pick: string } | undefined {
  return edit.undo ? { edit: { list: edit.undo.list }, pick: edit.undo.pick } : undefined;
}

// A list from elsewhere (the Mac's, or this one's put back after a refused
// save) replaces this one: Undo would put back a list that's been replaced.
export const adoptList = (list: unknown[]): ViewsEdit => ({ list });

// tasks.parseView's answer, read leniently: a field that can't be read is
// left out rather than failing the whole.
export type ParseReply = { view?: ParsedDraft; unused: string[]; reason?: string; changed?: boolean };

export function readParseReply(raw: unknown): ParseReply {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      value = undefined;
    }
  }
  if (!isObject(value)) return { unused: [] };
  const view = readParsedDraft(value.view);
  const unused = Array.isArray(value.unused) ? value.unused.filter((u): u is string => typeof u === 'string') : [];
  return {
    ...(view ? { view } : {}),
    unused,
    ...(typeof value.reason === 'string' ? { reason: value.reason } : {}),
    ...(typeof value.changed === 'boolean' ? { changed: value.changed } : {}),
  };
}

// What the dialog does with an answer: use the view (with what couldn't be
// used, for the amber line under the chips), or stay up saying why, with
// Pick filters by hand when it was a new view.
export type Judged = { kind: 'use'; draft: ParsedDraft; note?: string } | { kind: 'stay'; note: string; byHand: boolean };

export const NEEDS_UPDATE = 'Your Mac’s Threadbear needs updating to read that.';
export const NEEDS_MAC = 'Your Mac’s Threadbear needs to be online to read sentences.';
export const NO_ANSWER = 'Your Mac didn’t answer. It may be asleep, offline or need updating.';

export function judgeReply(reply: ParseReply, changing: boolean): Judged {
  // A runner from before changes in words reads one as a new view.
  if (changing && reply.changed !== true) return { kind: 'stay', note: 'Your Mac’s Threadbear needs updating to change a view in words.', byHand: false };
  const unused = reply.unused.map((u) => u.trim()).filter(Boolean);
  if (!reply.view) return { kind: 'stay', note: reply.reason?.trim() || 'Couldn’t read that. Add conditions by hand.', byHand: !changing };
  return { kind: 'use', draft: reply.view, ...(unused.length ? { note: `Couldn’t use: ${unused.join(', ')}` } : {}) };
}
