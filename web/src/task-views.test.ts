import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { ProjectTask, Status } from './project-tasks.ts';
import { matchesView, readTaskViews, showsAgentAdded, showsClosed, type ViewClock } from './task-views.ts';

type Case = {
  name: string;
  view: unknown;
  task?: ProjectTask;
  status?: Status;
  now?: string;
  expect: boolean | { showsClosed: boolean; showsAgentAdded: boolean };
};

// "2026-12-16T12:00:00+08:00" as the moment and its offset.
function clockAt(now: string): ViewClock {
  const m = /([+-])(\d{2}):(\d{2})$/.exec(now);
  const offsetMinutes = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
  return { nowMs: Date.parse(now), offsetMinutes };
}

// The cases the Mac's task_views.rs is held to, and the iPhone's copy runs.
test('the shared saved view cases', () => {
  const file = new URL('../../shared/cases/task-views.json', import.meta.url);
  const { cases } = JSON.parse(readFileSync(file, 'utf8')) as { cases: Case[] };
  assert.ok(cases.length >= 200);
  for (const c of cases) {
    const [view] = readTaskViews([c.view]);
    assert.ok(view, `${c.name}: the view reads`);
    if (c.task) {
      assert.equal(matchesView(view, c.task, c.status!, clockAt(c.now!)), c.expect, c.name);
    } else {
      assert.deepEqual({ showsClosed: showsClosed(view), showsAgentAdded: showsAgentAdded(view) }, c.expect, c.name);
    }
  }
});

test('a list drops only the views it cannot read, and keeps what it does not know', () => {
  const views = readTaskViews([
    { id: 'v_aaaaaa', name: 'A', filter: { all: [] } },
    { name: 4 },
    { id: 'v_bbbbbb', name: 'B', prompt: 7 },
    { id: 'v_cccccc', name: 'C', filter: { all: 'x' } },
    {
      id: 'v_dddddd',
      name: 'D',
      prompt: null,
      color: 'red',
      layout: 'board',
      sort: 'random',
      group: 'status',
      filter: { all: [{ field: 'estimate', op: 'is', values: ['small'] }, { any: [{ field: 'priority', op: 'is', values: ['high'] }] }], mode: 'x' },
    },
    { id: 'v_eeeeee', name: 'E' },
  ]);
  assert.deepEqual(
    views.map((v) => v.id),
    ['v_aaaaaa', 'v_dddddd', 'v_eeeeee'],
  );
  const d = views[1];
  assert.equal(d.color, 'red');
  assert.equal(d.layout, 'board');
  assert.equal(d.group, 'status');
  assert.ok(!('sort' in d), 'an unknown sort is left out, as on the Mac');
  assert.ok(!('prompt' in d));
  assert.deepEqual(d.filter, {
    all: [{ field: 'estimate', op: 'is', values: ['small'] }, { any: [{ field: 'priority', op: 'is', values: ['high'] }] }],
    mode: 'x',
  });
  assert.deepEqual(views[2].filter, { all: [] });
  assert.deepEqual(readTaskViews({ views: [] }), []);
});
