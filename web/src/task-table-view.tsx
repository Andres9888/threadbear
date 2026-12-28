// The Tasks page's table, as the Mac's (desktop/gpui/src/task_workspace/
// table.rs): headings that sort when clicked, and each row's cells lined up
// under them. Which columns there are, and which fit, is task-table.ts.
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { findDueDay, getToday, getViewClock, sayDay, writeDay } from './days';
import { memberships, projectLabel, STATUS_LABELS, type ProjectTask } from './project-tasks';
import { NeedsYou } from './task-mark';
import { clickHeading, columnOf, describeSort, getColumnWidth, HEADINGS, LIST_COLUMNS, pointsUp, type TaskColumn, type TaskSort } from './task-table';
import { when, type Line } from './task-view';

const layCell = (column: TaskColumn) => {
  const width = getColumnWidth(column);
  return { className: `task-cell ${column}`, style: width === undefined ? undefined : { width } };
};

type SortProps = { sort: TaskSort; sortBy: (sort: TaskSort) => void };

// A click on one sorts by it, another turns that round. Its tip says the
// order a click gives.
function TaskHeading({ column, name, sort, sortBy }: SortProps & { column: TaskColumn; name: string }) {
  const on = columnOf(sort) === column;
  const next = clickHeading(column, sort);
  const tip = `Sort by ${describeSort(next)}`;
  return (
    <button type="button" className={`task-heading ${on ? 'on' : ''}`} title={tip} aria-label={on ? `${name}, sorted by ${describeSort(sort)}. ${tip}` : `${name}. ${tip}`} onClick={() => sortBy(next)}>
      {name}
      <span className="task-arrow" aria-hidden="true">{pointsUp(on ? sort : next) ? '↑' : '↓'}</span>
    </button>
  );
}

export function TaskHeadings({ columns, ...rest }: SortProps & { columns: TaskColumn[] }) {
  return (
    <div className="task-headings">
      {columns.map((column) => <span key={column} {...layCell(column)}><TaskHeading column={column} name={HEADINGS[column]} {...rest} /></span>)}
    </div>
  );
}

// The same over a list with no room for the table, in one row that slides
// sideways, as the phones have it (Mike picked it over a sort button and a
// real table, 25 Dec 2026).
export function SlidingHeadings({ sort, sortBy }: SortProps) {
  const ref = useRef<HTMLDivElement>(null);
  // The one it's sorted by, when it's past the edge. Not for newest added, how
  // the page starts: that would hide the first ones.
  useLayoutEffect(() => {
    const row = ref.current;
    const on = row?.querySelector<HTMLElement>('.on');
    if (!row || !on || sort === 'added') return;
    const [left, right] = [on.offsetLeft, on.offsetLeft + on.offsetWidth];
    if (left < row.scrollLeft) row.scrollLeft = left;
    else if (right > row.scrollLeft + row.clientWidth) row.scrollLeft = right - row.clientWidth;
  }, [sort]);
  return (
    <div ref={ref} className="task-headings sliding">
      {LIST_COLUMNS.map((column) => <TaskHeading key={column} column={column} name={column === 'title' ? 'Name' : HEADINGS[column]} sort={sort} sortBy={sortBy} />)}
    </div>
  );
}

const BARS: Partial<Record<string, number>> = { high: 3, medium: 2, low: 1 };

export function Priority({ priority }: { priority: ProjectTask['priority'] }) {
  if (!priority) return null;
  const tip = `${priority.charAt(0).toUpperCase()}${priority.slice(1)} priority`;
  if (priority === 'urgent') return <span className="task-priority urgent" role="img" aria-label={tip} title={tip}>!</span>;
  const bars = BARS[priority] ?? 2;
  return (
    <span className="task-priority" role="img" aria-label={tip} title={tip}>
      {[1, 2, 3].map((n) => <i key={n} className={n <= bars ? 'on' : ''} />)}
    </span>
  );
}

function Due({ task, now }: { task: ProjectTask; now: number }) {
  const today = getToday(now);
  const at = task.due === undefined ? undefined : findDueDay(task.due.trim(), getViewClock(now));
  const day = at === undefined ? undefined : writeDay(at);
  const said = day === undefined ? undefined : sayDay(day, today);
  if (day === undefined || said === undefined) return null;
  const open = task.state !== 'done' && task.state !== 'dropped';
  return <span className={day === today ? 'today' : day < today && open ? 'late' : ''}>{said}</span>;
}

// What a task wants of you, said in place of its status.
function findAsk(line: Line, finished: boolean): ReactNode {
  if (line.needsYou) return <NeedsYou />;
  return finished ? <span className="task-agent-finished" title="An agent says this is finished. Tick it to mark it done">Agent finished</span> : undefined;
}

const TAGS_SHOWN = 2;

function Tags({ tags }: { tags: string[] }) {
  return (
    <span className="task-tags" title={`Tags: ${tags.join(', ')}`}>
      {tags.slice(0, TAGS_SHOWN).map((tag) => <span key={tag} className="task-tag">{tag}</span>)}
      {tags.length > TAGS_SHOWN ? `+${tags.length - TAGS_SHOWN}` : null}
    </span>
  );
}

type CellsProps = { line: Line; columns: TaskColumn[]; now: number; projects: Map<string, string>; finished: boolean };

// A row's cells, under the headings. Priority and Needs you matter too much
// to go with their columns when there's no room: they move in beside the title.
export function TaskCells({ line, columns, now, projects, finished }: CellsProps) {
  const t = line.task;
  const ask = findAsk(line, finished);
  const fill = (column: TaskColumn): ReactNode => {
    switch (column) {
      case 'title':
        return (
          <>
            {columns.includes('priority') ? null : <Priority priority={t.priority} />}
            <span className={`task-title ${line.status === 'done' || line.status === 'dropped' ? 'closed' : ''}`}>{t.title}</span>
            {line.subtasks ? <span className="task-done-of" title={`${line.subtasks[0]} of ${line.subtasks[1]} subtasks done`}>{line.subtasks[0]} of {line.subtasks[1]}</span> : null}
            {columns.includes('status') ? null : ask}
          </>
        );
      case 'priority':
        return <Priority priority={t.priority} />;
      case 'status':
        return ask ?? STATUS_LABELS[line.status];
      case 'tags':
        return t.tags?.length ? <Tags tags={t.tags} /> : null;
      case 'project':
        return memberships(t).length ? <span className="task-cell-text" title={projectLabel(t, projects)}>{projectLabel(t, projects)}</span> : null;
      case 'due':
        return <Due task={t} now={now} />;
      case 'threads':
        return t.threadIds.length ? <span title={`${t.threadIds.length} linked ${t.threadIds.length === 1 ? 'thread' : 'threads'}`}>{t.threadIds.length}</span> : null;
      case 'added':
        return when(t, 'added', now);
      case 'changed':
        return when(t, 'changed', now);
    }
  };
  return <>{columns.map((column) => <span key={column} {...layCell(column)}>{fill(column)}</span>)}</>;
}
