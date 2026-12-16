import { Then, When } from '@cucumber/cucumber';
import { okValue } from '../support/driver.ts';
import type { ThreadbearWorld } from '../support/world.ts';

When('I scroll to the task in the latest reply', async function (this: ThreadbearWorld) {
  const reply = await this.until('the reply naming the task', (d) => d.transcript.rows.findLast((r) => r.kind === 'assistant' && r.text.includes('#6')));
  await this.app.do({ cmd: 'scroll', row: reply.id, offset: 0 });
  await this.until('the task pill in view', async () => {
    const labels = JSON.parse(await this.app.do({ cmd: 'labels' })) as Label[];
    return labels.some((item) => item.label.startsWith('Open #6 '));
  });
});

When('I scroll to my latest message', async function (this: ThreadbearWorld) {
  const mine = await this.until('my latest message', (d) => d.transcript.rows.findLast((r) => r.kind === 'user'));
  await this.app.do({ cmd: 'scroll', row: mine.id, offset: 0 });
});

When('I drag the task pill {string} into the composer', async function (this: ThreadbearWorld, label: string) {
  await this.app.do({ cmd: 'file-drag', label, onto: 'box' });
});

type Label = { label: string };

When('I comment {string} in the task drawer', async function (this: ThreadbearWorld, text: string) {
  await this.until('the comment box at the bottom of the task', async () => {
    await this.app.do({ cmd: 'project', scrollTaskToEnd: true });
    // Activity can arrive while the drawer slides in and push the box
    // below the fold again. Only retry a click the driver refused.
    try {
      await this.app.do({ cmd: 'click', tip: 'Write a task comment' });
      return true;
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('click: no control with the tip "Write a task comment"')) return false;
      throw error;
    }
  });
  await this.app.do({ cmd: 'type', here: true, text });
  await this.app.do({ cmd: 'click', tip: 'Post a task comment' });
});

Then('the comparison task has one comment from me saying {string}', async function (this: ThreadbearWorld, text: string) {
  await this.until('one saved comment', async () => {
    const response = await this.app.do({ cmd: 'mock', method: 'taskActivity', params: { taskId: 't_demo0006' } });
    const { items } = JSON.parse(okValue(response)) as { items: { kind: string; by: string; body: string }[] };
    return items.filter((i) => i.kind === 'comment' && i.by === 'you' && i.body === text).length === 1;
  });
});
