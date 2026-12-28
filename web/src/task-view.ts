// The Tasks page's one list, as the Mac has it (desktop/core/src/task_view.rs):
// which tasks show, in what order, under which headings, and how subtasks
// fold under their parent. Newest added first with no headings until the
// sort or group menu says otherwise. No React here, so the tests run it bare.
import { DAY_MS, findDueDay, getViewClock } from './days.ts';
import { columnOf, isReversed, isTaskSort, type TaskSort } from './task-table.ts';
import { HEADED_GROUPS, isClosed, isToDo, type ProjectTask, type Shown } from './project-tasks.ts';

export type TaskGroup = 'none' | 'status' | 'project' | 'priority';

export const GROUPS: { group: TaskGroup; label: string }[] = [
  { group: 'none', label: 'No grouping' },
  { group: 'status', label: 'Status' },
  { group: 'project', label: 'Project' },
  { group: 'priority', label: 'Priority' },
];

// The filter menu's switches.
export type Show = {
  // Done and dropped tasks.
  closed: boolean;
  // Subtasks as rows of their own, not counted on their parent's row.
  subtaskRows: boolean;
  // Tasks an agent or the librarian added.
  agentAdded: boolean;
};

export const SHOW_DEFAULT: Show = { closed: false, subtaskRows: false, agentAdded: true };

export type View = { sort: TaskSort; group: TaskGroup; show: Show };
export const VIEW_DEFAULT: View = { sort: 'added', group: 'none', show: SHOW_DEFAULT };

// What the web app remembers, as the Mac keeps its choices in its settings.
const KEY = 'threadbear.taskView';

export function readView(raw: string | null): View {
  try {
    const saved = raw ? (JSON.parse(raw) as Partial<View>) : {};
    return {
      sort: isTaskSort(saved.sort) ? saved.sort : VIEW_DEFAULT.sort,
      group: GROUPS.some((g) => g.group === saved.group) ? saved.group! : VIEW_DEFAULT.group,
      show: { ...SHOW_DEFAULT, ...Object.fromEntries(Object.entries(saved.show ?? {}).filter(([k, v]) => k in SHOW_DEFAULT && typeof v === 'boolean')) },
    };
  } catch {
    return VIEW_DEFAULT;
  }
}

export const loadView = (): View => readView(typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY));
export const saveView = (v: View) => localStorage.setItem(KEY, JSON.stringify(v));

// One row of the list. `subtasks`: the ones folded into it, done of total.
export type Line = Shown & { task: ProjectTask; subtasks?: [number, number] };
// The rows under one heading. `title` is empty when nothing is grouped.
export type Section = { key: string; title: string; lines: Line[] };
export type Counts = { open: number; needsYou: number; addedThisWeek: number };

const WEEK_MS = 7 * 86_400_000;
// How long an agent's subtask goes untouched before it sinks into its
// parent's one quiet line.
const QUIET_MS = 2 * WEEK_MS;
// Deeper than this nothing unfolds, should tasks ever nest in a ring.
const DEPTH_MAX = 12;

// A row once the folds are applied (`rows`).
export type Row =
  | { kind: 'task'; line: Line; depth: number; open?: boolean; quiet: boolean }
  | { kind: 'quiet'; parent: ProjectTask; count: number; depth: number; open: boolean };

// What `unfolded` holds for a task's quiet line (the task's own id opens its subtasks).
export const quietKey = (taskId: string) => `quiet:${taskId}`;

const ms = (iso: string | undefined) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : undefined;
};

// When it was added. A task from before the runner stamped that falls back
// to its last change, so it still has a place in the order.
const addedMs = (t: ProjectTask) => ms(t.createdAt) ?? ms(t.updatedAt) ?? 0;
const changedMs = (t: ProjectTask) => ms(t.updatedAt) ?? addedMs(t);

// Urgent first and no priority last, as Linear has it.
const PRIORITY_TITLES = ['Urgent', 'High', 'Medium', 'Low', 'No priority'];
const priorityRank = (p: ProjectTask['priority']) => (p === 'urgent' ? 0 : p === 'high' ? 1 : p === 'medium' ? 2 : p === 'low' ? 3 : p ? 2 : 4);

const cmp = (a: number | string, b: number | string) => (a < b ? -1 : a > b ? 1 : 0);
const newestFirst = (a: ProjectTask, b: ProjectTask) => cmp(addedMs(b), addedMs(a)) || cmp(b.number, a.number) || cmp(a.id, b.id);

// A line's place in a column, smaller first on the heading's first click;
// undefined when it has nothing there. As the row shows it, so the order is
// the one on screen.
function sortKey(sort: TaskSort, { task: t, status, needsYou }: Line, projects: ReadonlyMap<string, string>): number | string | undefined {
  switch (columnOf(sort)) {
    case 'title':
      return t.title.toLowerCase() || undefined;
    case 'priority':
      return t.priority ? priorityRank(t.priority) : undefined;
    // Needs you is what the column shows for one that does, so it leads.
    case 'status':
      return needsYou ? -1 : STATUS_ORDER.indexOf(status);
    case 'tags':
      return t.tags?.join(' ').toLowerCase() || undefined;
    case 'project': {
      const id = memberships(t).at(0);
      return id === undefined ? undefined : (projects.get(id) ?? id).toLowerCase() || undefined;
    }
    // Dates are ISO, so they order as text.
    case 'due':
      return t.due?.toLowerCase() || undefined;
    case 'threads':
      return -t.threadIds.length || undefined;
    case 'added':
      return -addedMs(t);
    case 'changed':
      return -changedMs(t);
  }
}

// The lines in order: ties newest added first, and a line with nothing in the
// column last, whichever way the column goes.
function sortLines(list: Line[], sort: TaskSort, projects: ReadonlyMap<string, string>): Line[] {
  if (sort === 'added') return list.sort((a, b) => newestFirst(a.task, b.task));
  if (sort === 'oldest') return list.sort((a, b) => newestFirst(b.task, a.task));
  const way = isReversed(sort) ? -1 : 1;
  return list
    .map((line) => ({ line, key: sortKey(sort, line, projects) }))
    .sort((a, b) => {
      const order = a.key === undefined || b.key === undefined ? cmp(Number(a.key === undefined), Number(b.key === undefined)) : way * cmp(a.key, b.key);
      return order || newestFirst(a.line.task, b.line.task);
    })
    .map(({ line }) => line);
}

function memberships(t: ProjectTask): string[] {
  return t.projectIds ?? (t.projectId && t.projectId !== 'unfiled' ? [t.projectId] : []);
}

type Pair = [ProjectTask, Shown];

// Every status in the order its headings take.
const STATUS_ORDER = HEADED_GROUPS.flatMap(({ statuses }) => statuses);

const isChildOf = (child: ProjectTask, parent: ProjectTask) => child.projectId === parent.projectId && child.parentId === parent.id;

// A task's subtasks as its row counts them: how many are done, of how many
// that weren't dropped.
function folded(task: ProjectTask, all: Pair[]): [number, number] | undefined {
  let done = 0;
  let total = 0;
  for (const [kid, { status }] of all) {
    if (!isChildOf(kid, task) || status === 'dropped') continue;
    total += 1;
    if (status === 'done') done += 1;
  }
  return total ? [done, total] : undefined;
}

// An agent's subtask that is open, doesn't need the user, isn't being worked
// on, has nothing open under it, and nobody has touched for two weeks.
function isQuiet(task: ProjectTask, { status, needsYou }: Shown, all: Pair[], now: number): boolean {
  return (
    task.by !== undefined &&
    task.by !== 'you' &&
    !needsYou &&
    (isToDo(status) || status === 'waiting') &&
    now - changedMs(task) > QUIET_MS &&
    !all.some(([kid, s]) => isChildOf(kid, task) && !isClosed(s.status))
  );
}

// The list's rows in order. `matching` is what the page's filter lets through
// and `all` is every task, so a folded parent counts subtasks the filter or
// the switches hide. A subtask that needs you keeps its own row: folded away,
// nothing on the page would say so. `projects` gives each project's name, for
// the order by project.
export function lines(matching: Pair[], all: Pair[], show: Show, sort: TaskSort, projects: ReadonlyMap<string, string> = new Map()): Line[] {
  const visible = matching.filter(([t, s]) => (show.closed || !isClosed(s.status)) && (show.agentAdded || t.by === undefined || t.by === 'you'));
  const shown = new Set(visible.map(([t]) => `${t.projectId}\n${t.id}`));
  const out = visible
    .filter(([t, s]) => show.subtaskRows || s.needsYou || t.parentId === undefined || !shown.has(`${t.projectId}\n${t.parentId}`))
    .map(([task, shownAs]): Line => {
      const subtasks = show.subtaskRows ? undefined : folded(task, all);
      return { task, ...shownAs, ...(subtasks ? { subtasks } : {}) };
    });
  return sortLines(out, sort, projects);
}

// The lines under their headings. `projects` gives each project's name, in
// the order the headings take; a task in two projects shows under both.
export function sections(list: Line[], group: TaskGroup, projects: [string, string][], sort: TaskSort = 'added'): Section[] {
  let out: Section[];
  switch (group) {
    case 'none':
      return [{ key: '', title: '', lines: list }];
    // A heading per group, its statuses in order and each keeping the sort. A
    // sort by status already has them the way it was asked for.
    case 'status':
      out = HEADED_GROUPS.map(({ title, statuses }) => ({
        key: `status:${title}`,
        title,
        lines: columnOf(sort) === 'status' ? list.filter((l) => statuses.includes(l.status)) : statuses.flatMap((s) => list.filter((l) => l.status === s)),
      }));
      break;
    case 'priority':
      out = PRIORITY_TITLES.map((title, rank) => ({ key: `priority:${title}`, title, lines: list.filter((l) => priorityRank(l.task.priority) === rank) }));
      break;
    case 'project': {
      const known = new Map(projects);
      for (const l of list) for (const id of memberships(l.task)) if (!known.has(id)) known.set(id, id);
      out = [...known].map(([id, title]) => ({ key: `project:${id}`, title, lines: list.filter((l) => memberships(l.task).includes(id)) }));
      out.push({ key: 'project:', title: 'No project', lines: list.filter((l) => !memberships(l.task).length) });
      break;
    }
  }
  return out.filter((s) => s.lines.length);
}

// One heading's rows with each unfolded task's subtasks under it, every level
// folding on its own. `unfolded` holds the ids of the tasks opened, and a
// `quietKey` for each quiet line opened. Open subtasks come first in their own
// order, then finished ones, then the quiet line. Dropped ones show only with
// done and dropped tasks switched on.
export function rows(list: Line[], all: Pair[], unfolded: ReadonlySet<string>, show: Show, now: number): Row[] {
  const out: Row[] = [];
  const under = ([task, shownAs]: Pair): Line => {
    const subtasks = folded(task, all);
    return { task, ...shownAs, ...(subtasks ? { subtasks } : {}) };
  };
  const push = (line: Line, depth: number, quiet: boolean) => {
    const open = line.subtasks ? depth < DEPTH_MAX && unfolded.has(line.task.id) : undefined;
    out.push({ kind: 'task', line, depth, open, quiet });
    if (!open) return;
    const kids = all
      .filter(([kid, s]) => isChildOf(kid, line.task) && (show.closed || s.status !== 'dropped'))
      .sort((a, b) => Number(isClosed(a[1].status)) - Number(isClosed(b[1].status)) || a[0].order - b[0].order || a[0].number - b[0].number);
    const sunk = kids.filter(([kid, s]) => isQuiet(kid, s, all, now));
    for (const kid of kids) if (!sunk.includes(kid)) push(under(kid), depth + 1, false);
    if (!sunk.length) return;
    const quietOpen = unfolded.has(quietKey(line.task.id));
    out.push({ kind: 'quiet', parent: line.task, count: sunk.length, depth: depth + 1, open: quietOpen });
    if (quietOpen) for (const kid of sunk) push(under(kid), depth + 1, true);
  };
  for (const line of list) push(line, 0, false);
  return out;
}

// The numbers beside the title.
export function counts(matching: Pair[], now: number): Counts {
  const c: Counts = { open: 0, needsYou: 0, addedThisWeek: 0 };
  for (const [t, s] of matching) {
    if (!isClosed(s.status)) c.open += 1;
    if (s.needsYou) c.needsYou += 1;
    const added = addedMs(t);
    if (added > 0 && now - added < WEEK_MS) c.addedThisWeek += 1;
  }
  return c;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// "21 Dec", the day it's due in this browser.
function sayDueDay(due: string, now: number): string | undefined {
  const day = findDueDay(due.trim(), getViewClock(now));
  if (day === undefined) return undefined;
  const at = new Date(day * DAY_MS);
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}`;
}

// "now", "5m", "3h", "2d", "3w", as the Mac's rows have it.
function since(then: number, now: number): string {
  if (!then) return '';
  const s = Math.max(0, Math.floor((now - then) / 1000));
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d`;
  return `${Math.floor(s / (86400 * 7))}w`;
}

// The time on a row, following the sort: when it changed, its due day, or
// when it was added.
export function when(t: ProjectTask, sort: TaskSort, now: number): string {
  if (columnOf(sort) === 'changed') return since(changedMs(t), now);
  if (columnOf(sort) === 'due' && t.due) return sayDueDay(t.due, now) ?? since(addedMs(t), now);
  return since(addedMs(t), now);
}
