// Threads dragged to a place in the sidebar's Starred section (star_drag.rs).
import { Then, When } from '@cucumber/cucumber';
import assert from 'node:assert/strict';
import type { ThreadbearWorld } from '../support/world.ts';

async function dragBeside(world: ThreadbearWorld, title: string, side: string, other: string, more: Record<string, unknown> = {}): Promise<void> {
  const row = await world.until(`a row called "${title}"`, (d) => world.thread(d, title));
  const beside = await world.until(`a row called "${other}"`, (d) => world.thread(d, other));
  // Starring a row below the fold scrolled the list to it, and Starred is at the top.
  await world.app.do({ cmd: 'sidebar-scroll', to: 'top' });
  await world.app.do({ cmd: 'row-drag', id: row.id, [side]: beside.id, ...more });
}

const STAR = 'Star: keep at the top';

// Waits for the row's own button, then for the star: the rows slide as one is
// starred, and the next press landed on nothing.
When('I star the row {string}', async function (this: ThreadbearWorld, title: string) {
  const row = await this.until(`a row called "${title}"`, (d) => (d.sidebar.loading ? undefined : this.thread(d, title)));
  await this.app.do({ cmd: 'hover', id: row.id });
  await this.until(`"${title}" offering its star`, (d) => this.thread(d, title)?.hoverButtons?.some((b) => b.startsWith(STAR)));
  await this.app.do({ cmd: 'click', tipPrefix: STAR, enabled: true });
  await this.until(`"${title}" in Starred`, (d) => d.sidebar.sections.find((s) => s.name === 'Starred')?.threads.some((t) => t.title === title));
});

// Past the dock's own hold, which picks a panel up by its background.
When(/^I hold the row "([^"]*)" a moment, then drag it to just (above|below) "([^"]*)"$/, async function (this: ThreadbearWorld, title: string, side: string, other: string) {
  await dragBeside(this, title, side, other, { hold: 700 });
});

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
