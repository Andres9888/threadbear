import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldFollowAfterScroll } from './follow-newest.ts';

const at = (scrollTop: number, scrollHeight = 5000) => ({ scrollTop, scrollHeight, clientHeight: 700 });

test('scrolling up stops a thread following new messages, until back at the bottom', () => {
  assert.equal(shouldFollowAfterScroll(true, 4300, at(4200)), false);
  assert.equal(shouldFollowAfterScroll(false, 4200, at(4250, 5400)), false, 'part of the way back down');
  assert.equal(shouldFollowAfterScroll(false, 4200, at(4280)), true, 'back at the bottom');
});

test('a thread at the bottom keeps following when nobody scrolled away', () => {
  assert.equal(shouldFollowAfterScroll(true, 0, at(2000)), true, 'on its way down as it opens');
  assert.equal(shouldFollowAfterScroll(true, 4300, at(4300, 6500)), true, 'a tall message came in');
  assert.equal(shouldFollowAfterScroll(true, 4300, at(4270)), true, 'a nudge');
});
