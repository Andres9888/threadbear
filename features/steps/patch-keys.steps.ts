import { Then } from '@cucumber/cucumber';
import type { Dump } from '../support/driver.ts';
import type { ThreadbearWorld } from '../support/world.ts';

// `asking`: pressed by its key and waiting for Return (patch_keys.rs).
type Button = { title: string; asking?: boolean };
const asking = (d: Dump): string[] => ((d as Dump & { actions?: Button[] }).actions ?? []).filter((a) => a.asking).map((a) => a.title);

Then('the button {string} waits for Return', async function (this: ThreadbearWorld, title: string) {
  await this.until(`"${title}" waiting for Return`, (d) => asking(d).join() === title);
});

Then('no button waits for Return', async function (this: ThreadbearWorld) {
  await this.until('no button waiting', (d) => asking(d).length === 0);
});
