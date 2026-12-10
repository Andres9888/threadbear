// node --test web/src/tool-summary.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyDiffLine, describeToolRun } from './tool-summary.ts';

test('describeToolRun matches desktop WorkSummary phrasing and order', () => {
  assert.equal(describeToolRun([]), 'Worked');
  assert.equal(
    describeToolRun([
      { toolKind: 'read', text: 'Read voice guides' },
      { toolKind: 'read', text: 'Read notes.md' },
      { toolKind: 'read', text: 'Read instructions' },
    ]),
    'Read 3 files',
  );
  assert.equal(
    describeToolRun([
      { toolKind: 'read', text: 'Read a.ts' },
      { toolKind: 'command', text: 'npm test' },
      { toolKind: 'edit', text: 'Edit a.ts' },
      { toolKind: 'edit', text: 'Edit b.ts' },
    ]),
    'Read a file, ran a command, edited 2 files',
  );
  assert.equal(
    describeToolRun([
      { toolKind: 'search', text: 'Search foo' },
      { toolKind: 'search', text: 'Search bar' },
    ]),
    'Searched twice',
  );
  assert.equal(
    describeToolRun([
      { text: 'Read voice guides' },
      { text: 'Read X instructions' },
    ]),
    'Read 2 files',
  );
});

test('classifyDiffLine identifies added, removed, hunk, and context lines', () => {
  assert.equal(classifyDiffLine('+added line'), 'add');
  assert.equal(classifyDiffLine('-removed line'), 'del');
  assert.equal(classifyDiffLine('+++ b/file.ts'), 'context');
  assert.equal(classifyDiffLine('--- a/file.ts'), 'context');
  assert.equal(classifyDiffLine('@@ -1,3 +1,4 @@'), 'hunk');
  assert.equal(classifyDiffLine(' unchanged'), 'context');
});
