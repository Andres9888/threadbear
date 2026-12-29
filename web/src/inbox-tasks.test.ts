// Tasks in the Inbox (web/src/inbox-tasks.ts), against the cases the desktop
// app and the iPhone run too.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { countShown, describeDay, describeDue, findTasksRunner, listInboxTasks, type Finished } from './inbox-tasks.ts';
import { shownOf, type ProjectTask } from './project-tasks.ts';
import { readTaskViews } from './task-views.ts';

type Case = { name: string; views: unknown[]; tasks: ProjectTask[]; inbox?: string[]; finished?: Finished; expect: string[]; held?: Record<string, string> };
const file = JSON.parse(fs.readFileSync(new URL('../../shared/cases/inbox-tasks.json', import.meta.url), 'utf8')) as { now: string; cases: Case[] };

test('the shared cases', () => {
  assert.ok(file.cases.length >= 18);
  const clock = { nowMs: Date.parse(file.now), offsetMinutes: 0 };
  for (const c of file.cases) {
    const got = listInboxTasks(readTaskViews(c.views), c.tasks, (t) => shownOf(t, () => undefined), c.finished ?? [], c.inbox ?? [], clock);
    assert.deepEqual(got.tasks.map((t) => t.id), c.expect, c.name);
    if (c.held) assert.deepEqual(Object.fromEntries([...got.held].map(([thread, h]) => [thread, h.task.id])), c.held, c.name);
  }
});

test('a held task has its nearest parent’s due day', () => {
  const base = { projectId: 'p', type: 'task', title: 't', state: 'todo', order: 1, rev: 1, by: 'you' } as const;
  const tasks: ProjectTask[] = [{ ...base, id: 'top', number: 1, threadIds: [], due: '2026-12-22' }, { ...base, id: 'child', number: 2, threadIds: ['t'], parentId: 'top' }];
  const now = new Date(2026, 11, 23, 12).getTime();
  const got = listInboxTasks(readTaskViews([{ id: 'a', name: 'A', filter: { all: [] }, inbox: true }]), tasks, (t) => shownOf(t, () => undefined), [], ['t'], { nowMs: now, offsetMinutes: 0 });
  assert.equal(got.held.get('t')?.task.id, 'child');
  assert.equal(describeDay(got.held.get('t')?.due, now)?.text, 'Yesterday');
});

// Quality review, 28 Dec 2026: due at 2am in Perth, the Today view had it and
// its row said Yesterday.
test('a task due early today, written in UTC as yesterday, is today’s in the list and its order', () => {
  const base = { projectId: 'p', type: 'task', title: 't', state: 'todo', order: 1, rev: 1, by: 'you', threadIds: [] } as const;
  const perth = { nowMs: Date.parse('2026-12-28T01:00:00Z'), offsetMinutes: 480 };
  const tasks: ProjectTask[] = [{ ...base, id: 'yesterday', number: 2, due: '2026-12-27' }, { ...base, id: 'early', number: 1, due: '2026-12-27T18:00:00Z', threadIds: ['th'] }];
  const [all, todays] = [{ all: [] }, { all: [{ field: 'due', op: 'is', values: ['today'] }] }].map((filter) => readTaskViews([{ id: 'a', name: 'A', filter, inbox: true }]));
  const list = (views: typeof all, inbox: string[] = []) => listInboxTasks(views!, tasks, (t) => shownOf(t, () => undefined), [], inbox, perth);
  assert.deepEqual([list(all).tasks.map((t) => t.id), list(todays).tasks.map((t) => t.id)], [['yesterday', 'early'], ['early']]);
  assert.equal(list(all, ['th']).held.get('th')?.due, Date.parse('2026-12-28T00:00:00Z') / 86_400_000);
});

test('one more than fits is just shown', () => {
  assert.deepEqual(countShown(6, false), { shown: 6, more: 0 });
  assert.deepEqual(countShown(9, false), { shown: 5, more: 4 });
  assert.deepEqual(countShown(9, true), { shown: 9, more: 0 });
});

test('the main Mac’s tasks show, else the first with Tasks on', () => {
  const [off, first, main] = [{ id: 'off', main: true }, { id: 'first', taskWorkspace: true }, { id: 'main', taskWorkspace: true, main: true }];
  assert.equal(findTasksRunner([off, first, main]), main);
  assert.equal(findTasksRunner([off, first]), first);
  assert.equal(findTasksRunner([off]), undefined);
  assert.equal(findTasksRunner(undefined), undefined);
});

test('a due date in a row’s words', () => {
  const now = new Date(2026, 11, 23, 12).getTime();
  const say = (due?: string) => describeDue(due, now);
  assert.deepEqual(say('2026-12-20'), { text: '3 days late', tone: 'late' });
  assert.deepEqual(say('2026-12-22'), { text: 'Yesterday', tone: 'late' });
  // A time is the day it falls on here, whatever day it's written with.
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString();
  assert.deepEqual([say(at(23, 0)), say(at(23, 23))], Array(2).fill({ text: 'Today', tone: 'today' }));
  assert.deepEqual([say(at(22, 23))?.text, say('2026-12-24T09:00:00+99:00')?.text], ['Yesterday', 'Thu 24']);
  assert.deepEqual(say('2026-12-28'), { text: 'Mon 28', tone: '' });
  assert.deepEqual(say('2026-12-30'), { text: '30 Dec', tone: '' });
  assert.deepEqual(say('2027-01-04'), { text: '4 Jan 2027', tone: '' });
  assert.equal(say('soon'), undefined);
  assert.equal(say(), undefined);
});
