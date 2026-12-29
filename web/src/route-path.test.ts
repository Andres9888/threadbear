// The website's pages from the address (web/src/route-path.ts). A bad %
// escape used to throw while the app loaded, so it never showed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { messagePath, parsePath } from './route-path.ts';

test('each page from its address', () => {
  assert.deepEqual(parsePath('/'), { page: 'list' });
  assert.deepEqual(parsePath('/new'), { page: 'new' });
  assert.deepEqual(parsePath('/t/th%201'), { page: 'thread', threadId: 'th 1' });
  assert.deepEqual(parsePath('/s/my-slug/'), { page: 'share', slug: 'my-slug' });
  // A project's page names its runner (Daybreak 141); the id alone, from before, has none.
  assert.deepEqual(parsePath('/projects/laptop000001/p_1'), { page: 'projects', runnerId: 'laptop000001', id: 'p_1' });
  assert.deepEqual(parsePath('/projects/p_1'), { page: 'projects', id: 'p_1' });
  assert.deepEqual(parsePath('/tasks'), { page: 'tasks' });
  assert.deepEqual(parsePath('/tasks/t_1'), { page: 'tasks', id: 't_1' });
  assert.deepEqual(parsePath('/usage'), { page: 'usage' });
});

test('a bad escape is the list, not an error that stops the app loading', () => {
  for (const p of ['/s/%zz', '/t/%E0%A4%A', '/projects/%zz', '/projects/%zz/p', '/projects/r/%zz']) assert.deepEqual(parsePath(p), { page: 'list' }, p);
});

test('/machines is the Machines page, with or without a trailing slash', () => {
  assert.deepEqual(parsePath('/machines'), { page: 'machines' });
  assert.deepEqual(parsePath('/machines/'), { page: 'machines' });
  assert.deepEqual(parsePath('/machines/x'), { page: 'list' });
});

test('a thread at a message, with the words that found it', () => {
  const at = (path: string) => {
    const [pathname, hash] = path.split('#');
    return parsePath(pathname!, hash ? `#${hash}` : '');
  };
  assert.deepEqual(at(messagePath('th 1', 12)), { page: 'thread', threadId: 'th 1', at: { seq: 12 } });
  assert.deepEqual(at(messagePath('th1', 12, 'the walnut & #code=1')), { page: 'thread', threadId: 'th1', at: { seq: 12, words: 'the walnut code 1' } }, 'its words alone');
  assert.equal(messagePath('th1', 12, 'Walnut \ud800'), '/t/th1#m=12&q=walnut', 'half an emoji would throw');
  assert.equal(messagePath('th1', 12, '\ud83e\udeb5 "'), '/t/th1#m=12');
  assert.ok(messagePath('th1', 12, 'é'.repeat(100_000)).length < 10_000, 'a browser refuses a very long one');
  for (const bad of ['#', '#m=', '#m=x', '#m=-1', '#code=1', '#m=1.5']) assert.deepEqual(parsePath('/t/th1', bad), { page: 'thread', threadId: 'th1' }, bad);
  assert.deepEqual(parsePath('/t/th1', '#m=3&q=%zz'), { page: 'thread', threadId: 'th1', at: { seq: 3 } });
});
