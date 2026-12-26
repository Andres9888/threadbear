// The Tasks page's table: its columns, how wide they are, which fit, and the
// two orders a click on each heading gives. A port of the Mac's
// desktop/core/src/task_table.rs; the orders run through
// shared/cases/task-table.json in both. No React here, so the tests run it bare.

const PAIRS = {
  title: ['title', 'titleReversed'],
  priority: ['priority', 'priorityReversed'],
  status: ['status', 'statusReversed'],
  tags: ['tags', 'tagsReversed'],
  project: ['project', 'projectReversed'],
  due: ['due', 'dueReversed'],
  threads: ['threads', 'threadsReversed'],
  added: ['added', 'oldest'],
  changed: ['changed', 'changedReversed'],
} as const;

export type TaskColumn = keyof typeof PAIRS;
// Each column's order, then that one turned round.
export type TaskSort = (typeof PAIRS)[TaskColumn][number];

// Each order in words, for a heading's tip ("Sort by due date, soonest first").
const ORDERS: Record<TaskSort, string> = {
  added: 'when it was added, newest first',
  oldest: 'when it was added, oldest first',
  changed: 'when it last changed, newest first',
  changedReversed: 'when it last changed, oldest first',
  priority: 'priority, highest first',
  priorityReversed: 'priority, lowest first',
  due: 'due date, soonest first',
  dueReversed: 'due date, latest first',
  title: 'name, A to Z',
  titleReversed: 'name, Z to A',
  status: 'status, Needs you first',
  statusReversed: 'status, Needs you last',
  tags: 'tags, A to Z',
  tagsReversed: 'tags, Z to A',
  project: 'project, A to Z',
  projectReversed: 'project, Z to A',
  threads: 'threads, most first',
  threadsReversed: 'threads, fewest first',
};

export const isTaskSort = (v: unknown): v is TaskSort => typeof v === 'string' && Object.hasOwn(ORDERS, v);
export const describeSort = (sort: TaskSort) => ORDERS[sort];

const COLUMNS = Object.keys(PAIRS) as TaskColumn[];

export const columnOf = (sort: TaskSort): TaskColumn => COLUMNS.find((c) => (PAIRS[c] as readonly TaskSort[]).includes(sort))!;
export const isReversed = (sort: TaskSort) => PAIRS[columnOf(sort)][1] === sort;

// What a click on a column's heading sorts by, with `now` the order in use.
export const clickHeading = (column: TaskColumn, now: TaskSort): TaskSort => PAIRS[column][now === PAIRS[column][0] ? 1 : 0];

// The arrow by a heading points up for the smallest, soonest or A first.
export function pointsUp(sort: TaskSort): boolean {
  const fallsFirst = (['priority', 'threads', 'added', 'changed'] as TaskColumn[]).includes(columnOf(sort));
  return fallsFirst === isReversed(sort);
}

// The orders every app knows, from before the table, when a menu had them.
const MENU_SORTS = ['added', 'oldest', 'changed', 'priority', 'due'] as const satisfies readonly TaskSort[];
type MenuSort = (typeof MENU_SORTS)[number];
export const isMenuSort = (v: unknown): v is MenuSort => (MENU_SORTS as readonly unknown[]).includes(v);

// The nearest of those.
export function getMenuSort(sort: TaskSort): MenuSort {
  if (isMenuSort(sort)) return sort;
  const first = PAIRS[columnOf(sort)][0];
  return isMenuSort(first) ? first : 'added';
}

// A saved view's order. One that isn't one of those is kept in `order`, which an
// app from before the table keeps as it is, with the nearest it knows in
// `sort`. An `order` that isn't `sort`'s was left by one of them picking
// another sort, so `sort` holds.
export function readSortedBy(view: { sort?: unknown; order?: unknown }): TaskSort | undefined {
  if (isTaskSort(view.order) && getMenuSort(view.order) === view.sort) return view.order;
  return isMenuSort(view.sort) ? view.sort : undefined;
}

export function writeSortedBy<V extends Record<string, unknown>>(view: V, sort: TaskSort): V {
  const { order: _, ...rest } = view;
  const menu = getMenuSort(sort);
  return { ...rest, sort: menu, ...(menu === sort ? {} : { order: sort }) } as unknown as V;
}

export const HEADINGS: Record<TaskColumn, string> = { title: 'Task', priority: 'Priority', status: 'Status', tags: 'Tags', project: 'Project', due: 'Due', threads: 'Threads', added: 'Added', changed: 'Changed' };

// The headings' order over the list, which has no columns to sit over: what's
// sorted by most first, as the rest slide in from the side. The phones' too.
export const LIST_COLUMNS: TaskColumn[] = ['due', 'priority', 'status', 'title', 'project', 'tags', 'threads', 'added', 'changed'];

// How wide each column is; the title's takes what's left, and gives way to
// the others until it's TITLE_MIN.
const WIDTHS: Record<Exclude<TaskColumn, 'title'>, number> = { priority: 66, status: 112, tags: 180, project: 142, due: 92, threads: 66, added: 62, changed: 74 };
export const getColumnWidth = (column: TaskColumn) => (column === 'title' ? undefined : WIDTHS[column]);
const COLUMN_GAP = 10;
const TITLE_MIN = 240;
// Narrower than this there's no table: the list's rows take two lines each,
// and its headings slide sideways.
export const TABLE_MIN = 560;

// The order they go in when there's no room, the least missed first.
const DROPPED: TaskColumn[] = ['threads', 'tags', 'project', 'added', 'priority', 'due', 'changed', 'status'];

// The columns a table `width` pixels wide has room for, left to right. The
// one it's sorted by never goes: with it gone, nothing would say why the rows
// are in the order they are. Changed is only there while it's that one.
export function fitColumns(width: number, sort: TaskSort): TaskColumn[] {
  const by = columnOf(sort);
  let columns = COLUMNS.filter((c) => c !== 'changed' || by === 'changed');
  const needs = () => columns.reduce((sum, c) => sum + (c === 'title' ? TITLE_MIN : WIDTHS[c] + COLUMN_GAP), 0);
  for (const column of DROPPED) {
    if (needs() <= width) break;
    if (column !== by) columns = columns.filter((c) => c !== column);
  }
  return columns;
}
