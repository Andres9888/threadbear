import { Then, When, type DataTable } from '@cucumber/cucumber';
import type { Dump } from '../support/driver.ts';
import type { ThreadbearWorld } from '../support/world.ts';

type Bar = { now: string | null; bears: string[]; when: string };
const bar = (d: Dump) => (d.composer as { councilBar?: Bar | null }).councilBar;

// mock.council (mock-runner/server.mjs): a row is a model, what it's doing
// in the runner's words, and its pose.
When('a council in {string} is at {string} with:', async function (this: ThreadbearWorld, title: string, stage: string, rows: DataTable) {
  const models = rows.raw().map(([name, doing, pose]) => ({ name, status: `${name} ${doing}`, pose, ...(pose === 'asleep' ? { out: true } : {}) }));
  await this.app.do({ cmd: 'mock', method: 'council', params: { title, stage, models } });
});

When('the council in {string} ends', async function (this: ThreadbearWorld, title: string) {
  await this.app.do({ cmd: 'mock', method: 'council', params: { title } });
});

When('I press Stop on the council', async function (this: ThreadbearWorld) {
  await this.until('the council over the message box', (d) => bar(d));
  await this.app.do({ cmd: 'click', tipPrefix: 'End the council now' });
});

Then('the bears are {string}', async function (this: ThreadbearWorld, want: string) {
  await this.until(`the bears ${want}`, (d) => bar(d)?.bears.join(', ') === want);
});

Then("the council's lit stage is {string}", async function (this: ThreadbearWorld, stage: string) {
  await this.until(`the council at ${stage}`, (d) => bar(d)?.now === stage);
});

Then('the council says {string}', async function (this: ThreadbearWorld, words: string) {
  await this.until(`the council saying "${words}"`, (d) => bar(d)?.when === words);
});

Then('no council shows over the message box', async function (this: ThreadbearWorld) {
  await this.until('no council', (d) => !bar(d));
});
