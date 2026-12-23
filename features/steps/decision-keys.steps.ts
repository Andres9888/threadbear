import { Then } from '@cucumber/cucumber';
import type { Dump } from '../support/driver.ts';
import type { ThreadbearWorld } from '../support/world.ts';

// Where the open card's keys are (composer_keys.rs's `cardKeys`): the
// highlighted row as [ask, answer] counted from 1, and the follow-up.
type CardKeys = { highlight?: [number, number] | null; followUp?: number | null; onReview?: boolean };
const cardKeys = (d: Dump): CardKeys =>
  ((d.composer as unknown as { cardKeys?: CardKeys }).cardKeys) ?? {};

Then('answer {int} of ask {int} is highlighted on the card', async function (this: ThreadbearWorld, answer: number, ask: number) {
  await this.until(`answer ${answer} of ask ${ask} highlighted`, (d) => {
    const h = cardKeys(d).highlight;
    return !!h && h[0] === ask && h[1] === answer;
  });
});

Then('nothing is highlighted on the card', async function (this: ThreadbearWorld) {
  await this.until('no highlight on the card', (d) => !cardKeys(d).highlight && !cardKeys(d).followUp);
});
