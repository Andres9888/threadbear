// Threads dragged to a place in the sidebar's Starred section (star_drag.rs).
import { Then, When } from '@cucumber/cucumber';
import assert from 'node:assert/strict';
import type { ThreadbearWorld } from '../support/world.ts';

async function dragBeside(world: ThreadbearWorld, title: string, side: string, other: string, more: Record<string, unknown> = {}): Promise<void> {
  const row = await world.until(`a row called "${title}"`, (d) => world.thread(d, title));
  const beside = await world.until(`a row called "${other}"`, (d) => world.thread(d, other));
  await world.app.do({ cmd: 'row-drag', id: row.id, [side]: beside.id, ...more });
}

When(/^I drag the row "([^"]*)" to just (above|below) "([^"]*)"$/, async function (this: ThreadbearWorld, title: string, side: string, other: string) {
  await dragBeside(this, title, side, other);
});

When(/^I drag the row "([^"]*)" to just (above|below) "([^"]*)" and press Escape$/, async function (this: ThreadbearWorld, title: string, side: string, other: string) {
  await dragBeside(this, title, side, other, { key: 'escape' });
});

Then('the {string} section is in the order {string}', async function (this: ThreadbearWorld, name: string, titles: string) {
  const want = titles.split(', ');
  let got: string[] = [];
  await this.until(`${name} in the order ${titles}`, (d) => {
    got = (d.sidebar?.sections?.find((s: { name: string }) => s.name === name)?.threads ?? []).map((t: { title: string }) => t.title);
    return JSON.stringify(got) === JSON.stringify(want) || undefined;
  });
  assert.deepEqual(got, want);
});
