import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convexToJson } from 'convex/values';
import { answersForWire, answersLine } from './question-answers.ts';

test('a question Convex refuses as a field name is answered by its number', () => {
  const texts = ['Which?', 'Write x\nThe safety check stopped it.', 'Café?', '$set', '_id', '', 'x'.repeat(1025)];
  const picks = Object.fromEntries(texts.map((q) => [q, ['A', 'B']]));
  const sent = answersForWire(texts.map((question) => ({ question })), picks);
  assert.deepEqual(sent, { 'Which?': 'A, B', 1: 'A, B', 2: 'A, B', 3: 'A, B', _id: 'A, B', 5: 'A, B', 6: 'A, B' });
  assert.doesNotThrow(() => convexToJson(sent));
});

test('a question with nothing picked is left out', () => {
  assert.deepEqual(answersForWire([{ question: 'A?' }, { question: 'B?' }], { 'A?': [], 'B?': ['Yes'] }), { 'B?': 'Yes' });
});

test('a number that is another question\'s text is never given to it', () => {
  assert.deepEqual(answersForWire([{ question: 'Line one\nLine two?' }, { question: '0' }], { 'Line one\nLine two?': ['Yes'], 0: ['No'] }), { 0: 'No' });
});

test('the transcript line keeps the questions\' order', () => {
  assert.equal(answersLine([{ question: 'Which DB?' }, { question: 'Run rm\nBlocked.' }], { 'Which DB?': ['Postgres'], 'Run rm\nBlocked.': ['Deny'] }), 'Postgres; Deny');
});
