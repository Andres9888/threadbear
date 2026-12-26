// node --test web/src/task-table.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { ProjectTask, Shown } from './project-tasks.ts';
import { shownOf } from './project-tasks.ts';
import { clickHeading, columnOf, fitColumns, getMenuSort, isReversed, isTaskSort, pointsUp, readSortedBy, writeSortedBy, type TaskColumn, type TaskSort } from './task-table.ts';
import { lines, sections, SHOW_DEFAULT } from './task-view.ts';

const cases = JSON.parse(readFileSync(new URL('../../shared/cases/task-table.json', import.meta.url), 'utf8')) as {
  projects: [string, string][];
  needsYou: string[];
  tasks: ProjectTask[];
  cases: { name: string; sort: string; menu: string; expect: number[] }[];
};
const pairs = cases.tasks.map((t): [ProjectTask, Shown] => [t, { ...shownOf(t, () => undefined), needsYou: cases.needsYou.includes(t.id) }]);
const sorted = (sort: TaskSort) => lines(pairs, pairs, SHOW_DEFAULT, sort, new Map(cases.projects));
const numbers = (list: { task: ProjectTask }[]) => list.map((l) => l.task.number);

test("every order puts the shared cases' tasks where the Mac does, and falls back to its menu's", () => {
  assert.equal(new Set(cases.cases.map((c) => c.sort)).size, 18);
  for (const { name, sort, menu, expect } of cases.cases) {
    assert.ok(isTaskSort(sort), name);
    assert.deepEqual(numbers(sorted(sort)), expect, name);
    assert.equal(getMenuSort(sort), menu, name);
  }
});

test('under status headings a sort by status keeps its own direction', () => {
  const todo = (sort: TaskSort) => numbers(sections(sorted(sort), 'status', cases.projects, sort).find((s) => s.title === 'To do')!.lines);
  assert.deepEqual(todo('status'), [2, 4, 1]);
  assert.deepEqual(todo('statusReversed'), [1, 4, 2]);
  assert.deepEqual(todo('title'), [4, 1, 2]);
});

test('a heading flips its own order and starts afresh from another', () => {
  for (const column of ['title', 'priority', 'status', 'tags', 'project', 'due', 'threads', 'added', 'changed'] as TaskColumn[]) {
    const first = clickHeading(column, column === 'due' ? 'oldest' : 'due');
    const second = clickHeading(column, first);
    assert.deepEqual([columnOf(first), columnOf(second)], [column, column]);
    assert.deepEqual([isReversed(first), isReversed(second)], [false, true]);
    assert.equal(clickHeading(column, second), first);
    assert.notEqual(pointsUp(first), pointsUp(second), column);
  }
  assert.ok(pointsUp('due'));
  assert.ok(!pointsUp('added'));
});

test('a view keeps an order older apps know nothing of beside the nearest they do', () => {
  assert.equal(readSortedBy({}), undefined);
  assert.equal(readSortedBy({ sort: 'random', order: 'random' }), undefined);
  const view = writeSortedBy({ id: 'v_a', badge: 'red' }, 'dueReversed');
  assert.deepEqual(view, { id: 'v_a', badge: 'red', sort: 'due', order: 'dueReversed' });
  assert.equal(readSortedBy(view), 'dueReversed');
  // An older app picks another sort and leaves `order` as it was.
  assert.equal(readSortedBy({ ...view, sort: 'priority' }), 'priority');
  assert.deepEqual(writeSortedBy(view, 'oldest'), { id: 'v_a', badge: 'red', sort: 'oldest' });
});

test('a narrow table drops columns but never the one it is sorted by', () => {
  assert.deepEqual(fitColumns(1200, 'added'), ['title', 'priority', 'status', 'tags', 'project', 'due', 'threads', 'added']);
  assert.ok(fitColumns(1200, 'changed').includes('changed'));
  assert.ok(!fitColumns(700, 'added').includes('tags'));
  assert.ok(fitColumns(560, 'tags').includes('tags'));
  assert.deepEqual(fitColumns(0, 'threads'), ['title', 'threads']);
});
