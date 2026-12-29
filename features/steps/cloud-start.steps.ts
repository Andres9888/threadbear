import { Given, Then, When } from '@cucumber/cucumber';
import assert from 'node:assert/strict';
import { okValue } from '../support/driver.ts';
import type { ThreadbearWorld } from '../support/world.ts';

// Starting a thread on Cloud (@cloud-start turns on the mock's, world.ts).

type Card = { title: string; text: string; orgs: string[]; code: string | null; buttons: string[]; busy: string | null; error: string | null } | null;
const card = (d: unknown): Card => (d as { cloudCard?: Card }).cloudCard ?? null;
type Setup = (NonNullable<Card> & { step: string; rows: string[]; links: string[]; size: string | null; words: string | null }) | null;
const setup = (d: unknown): Setup => (d as { cloudSetup?: Setup }).cloudSetup ?? null;
type Section = { busy: boolean; state: string; facts: string[]; buttons: string[]; error: string | null } | null;
const section = (d: unknown): Section => (d as { settingsWindow?: { cloud?: Section } | null }).settingsWindow?.cloud ?? null;

const mock = (world: ThreadbearWorld, method: string, params: object = {}) => world.app.do({ cmd: 'mock', method, params });
const runsOn = async (world: ThreadbearWorld) => JSON.parse(await world.app.do({ cmd: 'composer-menu', menu: 'runner' })) as string[];
const calls = async (world: ThreadbearWorld) =>
  (JSON.parse(okValue(await mock(world, 'cloudCalls'))) as { calls: { method: string; params: Record<string, unknown> }[] }).calls;

// The menu is read from the app, not the dump, so it's asked for until it says so.
async function runsOnUntil(world: ThreadbearWorld, what: string, ok: (lines: string[]) => boolean) {
  let lines: string[] = [];
  for (const end = Date.now() + 10_000; Date.now() < end;) {
    lines = await runsOn(world);
    if (ok(lines)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`${what}: ${lines.join(' | ')}`);
}

Then('Runs on lists {string}', async function (this: ThreadbearWorld, line: string) {
  await runsOnUntil(this, `no "${line}"`, (lines) => lines.includes(line));
});

Then('Runs on has no {string}', async function (this: ThreadbearWorld, name: string) {
  await runsOnUntil(this, `"${name}" is there`, (lines) => !lines.some((l) => l.includes(name)));
});

When('I pick {string} in Runs on', async function (this: ThreadbearWorld, name: string) {
  await this.app.do({ cmd: 'composer-menu', menu: 'runner', click: name });
});

When('I make {string} the default in Runs on', async function (this: ThreadbearWorld, name: string) {
  await runsOnUntil(this, `no ${name}`, (lines) => lines.some((l) => l.includes(name)));
  await this.app.do({ cmd: 'composer-menu', menu: 'runner', setDefault: name });
});

async function sendWithCard(world: ThreadbearWorld, text: string) {
  await world.app.do({ cmd: 'send', text });
  await world.until(`"${text}" open`, (d) => d.selection?.title === text && card(d) !== null, 20_000);
}

When('I send {string} on Cloud', async function (this: ThreadbearWorld, text: string) {
  await this.app.do({ cmd: 'new' });
  await this.until('the new-thread page', (d) => !d.selection && d.composer.draft === 'new');
  await runsOnUntil(this, 'no Cloud', (lines) => lines.some((l) => l.includes('Cloud')));
  // Before it's set up a pick opens the setup, and only the default sends there.
  await this.app.do({ cmd: 'composer-menu', menu: 'runner', setDefault: 'Cloud' });
  await runsOnUntil(this, 'Cloud not picked', (lines) => lines.some((l) => l.startsWith('[x] Cloud')));
  await sendWithCard(this, text);
});

When('I send {string} from the new-thread box', async function (this: ThreadbearWorld, text: string) {
  await sendWithCard(this, text);
});

Given('Cloud is {string}', async function (this: ThreadbearWorld, state: string) {
  await mock(this, 'cloud', { runner: { state } });
});

Given('this Mac has no Claude logins for Cloud', async function (this: ThreadbearWorld) {
  await mock(this, 'cloud', { logins: [] });
});

When('Cloud failed with {string}', async function (this: ThreadbearWorld, error: string) {
  await mock(this, 'cloud', { runner: { state: 'failed', error } });
});

When("Fly won't delete Cloud", async function (this: ThreadbearWorld) {
  await mock(this, 'cloud', { runner: { state: 'removing', refused: true } });
});

When('Fly says who can pay', async function (this: ThreadbearWorld) {
  await mock(this, 'cloud', { fly: { step: 'choose' } });
  await this.until('who pays', (d) => setup(d)?.step === 'Who pays');
});

When('the cloud experiment is turned off', async function (this: ThreadbearWorld) {
  await mock(this, 'cloud', { on: false });
});

When('the runner holds Cloud\'s answers', async function (this: ThreadbearWorld) {
  await mock(this, 'holdCloud');
});

When('the runner lets Cloud\'s answers through', async function (this: ThreadbearWorld) {
  await mock(this, 'releaseCloud');
});

When('the runner will refuse Cloud with {string}', async function (this: ThreadbearWorld, refuse: string) {
  await mock(this, 'cloud', { refuse });
});

When('the waiting threads are at {string}', async function (this: ThreadbearWorld, step: string) {
  await mock(this, 'cloudStart', { step, ...(step === 'failed' ? { message: 'Cloud has no login for sam@example.com.' } : {}) });
});

let before = '';
When('the waiting threads start on Cloud', async function (this: ThreadbearWorld) {
  before = (await this.app.dump()).selection?.id ?? '';
  await mock(this, 'cloudArrive');
});

Then('the cloud card says {string} with {string}', async function (this: ThreadbearWorld, title: string, buttons: string) {
  await this.until(`the cloud card saying ${title}`, (d) => card(d)?.title === title && card(d)?.buttons.join(', ') === buttons && card(d)?.busy === null);
});

Then('the cloud card shows the code {string}', async function (this: ThreadbearWorld, code: string) {
  await this.until(`the code ${code}`, (d) => card(d)?.code === code);
});

Then("there's no cloud card", async function (this: ThreadbearWorld) {
  await this.until('no cloud card', (d) => card(d) === null);
});

When('I press {string} on the cloud card', async function (this: ThreadbearWorld, press: string) {
  await this.until(`${press} on the card`, (d) => card(d)?.buttons.includes(press) === true && card(d)?.busy === null);
  okValue(await this.app.do({ cmd: 'cloud-card', press }));
});

Then("Cloud's setup is closed", async function (this: ThreadbearWorld) {
  await this.until("Cloud's setup closed", (d) => setup(d) === null);
});

Then("Cloud's setup is at {string} saying {string} with {string}", async function (this: ThreadbearWorld, step: string, title: string, buttons: string) {
  await this.until(`Cloud's setup saying ${title}`, (d) => {
    const s = setup(d);
    return s?.step === step && s.title === title && s.buttons.join(', ') === buttons && s.busy === null;
  });
});

Then("Cloud's setup mentions {string}", async function (this: ThreadbearWorld, words: string) {
  await this.until(`Cloud's setup mentioning ${words}`, (d) => setup(d)?.text.includes(words) === true);
});

Then("Cloud's setup lists {string}", async function (this: ThreadbearWorld, row: string) {
  await this.until(`Cloud's setup listing ${row}`, (d) => setup(d)?.rows.includes(row) === true);
});

Then("Cloud's setup offers {string}", async function (this: ThreadbearWorld, orgs: string) {
  await this.until(`Cloud's setup with ${orgs}`, (d) => setup(d)?.orgs.join(', ') === orgs);
});

Then("Cloud's setup is busy with {string}", async function (this: ThreadbearWorld, label: string) {
  await this.until(`Cloud's setup busy with ${label}`, (d) => setup(d)?.busy === label);
});

Then("the error in Cloud's setup is {string}", async function (this: ThreadbearWorld, error: string) {
  await this.until(`the error ${error}`, (d) => setup(d)?.error === error && setup(d)?.busy === null);
});

When("I press {string} in Cloud's setup", async function (this: ThreadbearWorld, press: string) {
  await this.until(`${press} in Cloud's setup`, (d) => [...(setup(d)?.buttons ?? []), ...(setup(d)?.links ?? [])].includes(press) && setup(d)?.busy === null);
  okValue(await this.app.do({ cmd: 'cloud-setup', press }));
});

// Past what it is and where it runs, to the step that signs in to Fly.
When("I go on to Connect Fly in Cloud's setup", async function (this: ThreadbearWorld) {
  for (const press of ['Choose where it runs', 'Continue with Fly']) {
    await this.until(`${press} in Cloud's setup`, (d) => setup(d)?.buttons.includes(press) === true);
    okValue(await this.app.do({ cmd: 'cloud-setup', press }));
  }
  await this.until('Connect Fly', (d) => setup(d)?.step === 'Connect Fly');
});

When("I pick the size {string} in Cloud's setup", async function (this: ThreadbearWorld, size: string) {
  okValue(await this.app.do({ cmd: 'cloud-setup', size }));
  await this.until(`${size} picked`, (d) => setup(d)?.size === size);
});

Then("Cloud's setup has no sizes to pick", async function (this: ThreadbearWorld) {
  await this.until('no sizes', (d) => setup(d)?.step === 'Where it runs' && setup(d)?.size === null);
});

Given("the backend can't take a size for Cloud", async function (this: ThreadbearWorld) {
  await mock(this, 'cloud', { sizes: false });
});

When("I name the provider {string} in Cloud's setup", async function (this: ThreadbearWorld, provider: string) {
  okValue(await this.app.do({ cmd: 'cloud-setup', provider }));
});

Then("Cloud's setup would send {string}", async function (this: ThreadbearWorld, words: string) {
  await this.until(`Cloud's setup with ${words}`, (d) => setup(d)?.words?.includes(words) === true);
});

When("I choose {string} in Cloud's setup", async function (this: ThreadbearWorld, org: string) {
  okValue(await this.app.do({ cmd: 'cloud-setup', org }));
});

When("I close Cloud's setup", async function (this: ThreadbearWorld) {
  okValue(await this.app.do({ cmd: 'cloud-setup', close: true }));
});

When("I open Cloud's setup from the note under the box", async function (this: ThreadbearWorld) {
  await this.until('the link to it', (d) => noteLink(d) !== null);
  okValue(await this.app.do({ cmd: 'cloud-setup', show: true }));
});

const noteLink = (d: unknown) => (d as { newThread?: { noteLink?: string | null } | null }).newThread?.noteLink ?? null;
Then('the note under the box links to {string}', async function (this: ThreadbearWorld, label: string) {
  await this.until(`the link ${label}`, (d) => noteLink(d) === label);
});

Then('the browser is sent to {string}', async function (this: ThreadbearWorld, url: string) {
  const seen: string[] = [];
  for (const end = Date.now() + 10_000; Date.now() < end;) {
    seen.push(...(JSON.parse(okValue(await this.app.do({ cmd: 'opened' }))) as string[]));
    if (seen.includes(url)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`opened ${seen.join(', ') || 'nothing'}`);
});

Then('the runner was asked for a thread on Cloud', async function (this: ThreadbearWorld) {
  await this.until('the thread held', (d) => card(d) !== null && !d.composer.creating);
});

Then('the thread is waiting with {string}', async function (this: ThreadbearWorld, text: string) {
  await this.until(`"${text}" in the thread`, (d) => JSON.stringify(d.transcript).includes(text));
});

Then('the runner was asked to make Cloud for {string} with this Mac\'s logins', async function (this: ThreadbearWorld, orgId: string) {
  const made = (await calls(this)).filter((c) => c.method === 'cloudRunner.create');
  assert.deepEqual(made.map((c) => c.params), [{ orgId, shareLogins: true }]);
});

Then('the runner was asked to make a {string} Cloud', async function (this: ThreadbearWorld, size: string) {
  const made = (await calls(this)).filter((c) => c.method === 'cloudRunner.create');
  assert.deepEqual(made.map((c) => c.params.size), [size]);
});

Then('{string} has started here, its message there once', async function (this: ThreadbearWorld, text: string) {
  await this.until(`"${text}" running here`, (d) => {
    const rows = JSON.stringify(d.transcript).split(`"${text}"`).length - 1;
    return d.selection?.title === text && d.selection.status !== 'idle' && rows >= 1;
  });
  assert.equal((await calls(this)).filter((c) => c.method === 'threads.cloudStart' && c.params.action === 'here').length, 1);
});

Then('the open thread is the one on Cloud, and never went blank', async function (this: ThreadbearWorld) {
  await this.until('the thread on Cloud', (d) => {
    // The page or an empty pane between the two would be a flash of nothing.
    assert.ok(d.selection, 'the pane went blank');
    if (d.selection.id === before) return false;
    assert.equal(d.transcript.state, 'loaded', 'it opened before it was read');
    return true;
  });
});

Then("I'm still on the new-thread page", async function (this: ThreadbearWorld) {
  const d = await this.app.dump();
  assert.ok(!d.selection && d.composer.draft === 'new', `on ${d.selection?.title}`);
});

Then('{string} is in one panel of its own, on Cloud', async function (this: ThreadbearWorld, title: string) {
  await this.until(`"${title}" in its panel`, (d) => {
    const on = d.sidebar.sections.flatMap((s) => s.threads).filter((t) => t.title === title);
    const panels = d.threadPanels ?? [];
    return on.length === 1 && panels.length === 1 && panels[0]?.id === on[0]?.id && on[0]?.id !== undefined;
  });
});

Then('Settings says Cloud is {string} with {string}', async function (this: ThreadbearWorld, state: string, buttons: string) {
  await this.until(`Cloud ${state} in Settings`, (d) => section(d)?.state === state && section(d)?.buttons.join(', ') === buttons);
});

Then("Settings has Cloud's {string}", async function (this: ThreadbearWorld, facts: string) {
  await this.until(`Cloud's ${facts}`, (d) => section(d)?.facts.join(', ') === facts);
});

Then("Settings' Cloud mentions {string}", async function (this: ThreadbearWorld, words: string) {
  await this.until(`Cloud mentioning ${words}`, (d) => section(d)?.state.includes(words) === true);
});

Then('Settings has no Cloud', async function (this: ThreadbearWorld) {
  await this.until('no Cloud in Settings', (d) => {
    const settings = (d as { settingsWindow?: { tab: string; cloud: Section } | null }).settingsWindow;
    return settings?.tab === 'runners' && settings.cloud === null;
  });
  const removals = (await calls(this)).filter((c) => c.method === 'cloudRunner.remove');
  assert.deepEqual(removals.map((c) => c.params.gone === true), [false, true]);
});

// A dialog slides in, so a press that misses is made again.
When('I click {string} in Settings', async function (this: ThreadbearWorld, title: string) {
  // Cloud's buttons can have their new labels while the previous action
  // is still reading back the state and all the buttons are disabled.
  await this.until('Cloud controls enabled', (d) => section(d)?.busy !== true);
  for (const end = Date.now() + 10_000; ;) {
    const said = await this.app.do({ cmd: 'click', title, settings: true }).catch((e: Error) => `error ${e.message}`);
    if (!said.startsWith('error')) return;
    assert.ok(Date.now() < end, said);
    await new Promise((r) => setTimeout(r, 200));
  }
});

Then('the composer has both {string} and {string}', async function (this: ThreadbearWorld, first: string, second: string) {
  await this.until(`"${first}" and "${second}" in the box`, (d) => {
    const text = (d.composer as { text?: string }).text ?? '';
    return text.includes(first) && text.includes(second);
  });
});
