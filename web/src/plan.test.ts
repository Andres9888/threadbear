// A Plan first plan's card on the website, read as the iPhone's PlanCard reads it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planBody, planStatus, planTitle } from './plan.ts';

const plan = '# Bots and webhook triggers\n\n1. Add a bots table\n2. Call the webhook on each new message';

test("the title is the plan's first heading, without its marks", () => {
  assert.equal(planTitle(plan), 'Bots and webhook triggers');
  assert.equal(planTitle('Intro line\n\n## The **real** `plan`\n\n- a'), 'The real plan');
});

test('a plan with no heading takes its first line, and an empty one is "Plan"', () => {
  assert.equal(planTitle('Do the thing first\n\n- then this'), 'Do the thing first');
  assert.equal(planTitle('  \n\n'), 'Plan');
  assert.equal(planTitle('#'), 'Plan');
});

test('the body is the plan without its title line, wherever that was', () => {
  assert.equal(planBody(plan), '1. Add a bots table\n2. Call the webhook on each new message');
  // The website has no sheet with the whole plan, so the title isn't drawn twice or lost (review, 22 Nov).
  assert.equal(planBody('Do the thing first\n\n- then this'), '- then this');
  assert.equal(planBody('Context first\n\n## Steps\n\n1. a'), 'Context first\n\n1. a');
});

test('a long title is kept whole, as nothing else on the website shows it', () => {
  const long = 'x'.repeat(150);
  assert.equal(planTitle(`# ${long}`), long);
});

// The card says where its plan is, as the Mac's does (parity run, 24 Dec: a waiting one said nothing).
test('a plan says it waits, or what became of it', () => {
  const a = { seq: 3, plan: true };
  const b = { seq: 9, plan: true };
  const said = { seq: 12 };
  assert.equal(planStatus(a, [a, said]), 'waiting', 'a message after it decides nothing');
  assert.equal(planStatus(a, [a, b]), 'Sent back', 'a newer plan sends it back');
  assert.equal(planStatus(b, [a, b]), 'waiting');
  assert.equal(planStatus({ ...a, planDecision: 'go' }, [a, b]), 'Approved');
  assert.equal(planStatus({ ...a, planDecision: 'revise' }, [a]), 'Sent back');
  assert.equal(planStatus({ ...a, planDecision: 'later' }, [a]), undefined, "a decision this page doesn't know");
});
