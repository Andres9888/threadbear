import { Then } from '@cucumber/cucumber';
import type { Dump } from '../support/driver.ts';
import type { ThreadbearWorld } from '../support/world.ts';

// `asking`: pressed by its key and waiting for Return (patch_keys.rs).
// `number`: what it was last drawn with (patches.rs).
type Button = { title: string; asking?: boolean; number?: string | null };
const asking = (d: Dump): string[] => ((d as Dump & { actions?: Button[] }).actions ?? []).filter((a) => a.asking).map((a) => a.title);

Then('the buttons show their numbers: {string}', async function (this: ThreadbearWorld, list: string) {
  const wanted = list.split('|').map((s) => s.trim()).sort().join(' | ');
  const drawn = (d: Dump): string => ((d as Dump & { actions?: Button[] }).actions ?? []).filter((a) => a.number).map((a) => `${a.number} ${a.title}`).sort().join(' | ');
  await this.until(`the numbers ${wanted}`, (d) => drawn(d) === wanted);
});

Then('the button {string} shows no number', async function (this: ThreadbearWorld, title: string) {
  await this.until(`"${title}" with no number`, (d) => ((d as Dump & { actions?: Button[] }).actions ?? []).some((a) => a.title === title && !a.number));
});

Then('the button {string} waits for Return', async function (this: ThreadbearWorld, title: string) {
  await this.until(`"${title}" waiting for Return`, (d) => asking(d).join() === title);
});

Then('no button waits for Return', async function (this: ThreadbearWorld) {
  await this.until('no button waiting', (d) => asking(d).length === 0);
});
