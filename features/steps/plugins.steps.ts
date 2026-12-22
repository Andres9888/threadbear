// The Plugins page (features/plugins.feature). The dump's `sidebar.plugins`
// has the list as it's drawn and the main panel's words, from the same
// `Detail` it's drawn from (desktop/core/src/plugins_page.rs).
import { type DataTable, Then, When } from '@cucumber/cucumber';
import assert from 'node:assert/strict';
import { okValue } from '../support/driver.ts';
import type { ThreadbearWorld } from '../support/world.ts';

type Row = { name: string; meta: string; line: string; dot: boolean; picked: boolean };
type Projects = { everywhere: boolean | null; folders: string[]; note: string | null };
type Detail = {
  title: string; subtitle: string; says: string | null; problems: string[]; notes: string[]; full: string[] | null;
  sections: { title: string; lines: { text: string }[] }[]; keepsUp: boolean; choose: Projects | null;
  main: { label: string; tip: string; blocked: string | null } | null; stay: string | null; on: boolean | null;
  projects: Projects | null; versions: { text: string; button: string | null; tip: string | null }[];
};
type Plugins = {
  on: boolean; loaded: boolean; tab: string; suggested: number; groups: { name: string; rows: Row[] }[]; note: string | null;
  detail: Detail | null; refusal: { message: string; byProjects: boolean } | null; busy: string[]; adding: boolean;
};
const plugins = (d: unknown): Plugins | undefined => (d as { sidebar?: { plugins?: Plugins } }).sidebar?.plugins;
const detail = (d: unknown): Detail | null => plugins(d)?.detail ?? null;
const rows = (d: unknown): Row[] => plugins(d)?.groups.flatMap((g) => g.rows) ?? [];
const words = (x: Detail): string => [x.title, x.subtitle, x.says ?? '', ...x.problems, ...x.notes].join('\n');

When('I open the Plugins page', async function (this: ThreadbearWorld) {
  await this.until('the Plugins page from the runner', (d) => plugins(d)?.on === true);
  await this.app.do({ cmd: 'mode', mode: 'plugins' });
  await this.until('the Plugins page', (d) => d.sidebar.mode === 'plugins');
});

// As ⌘7 or its menu item would: nothing while the runner hasn't got the page.
When('I ask for the Plugins page', async function (this: ThreadbearWorld) {
  await this.until('the runner said whether it has the page', (d) => plugins(d)?.loaded === true);
  await this.app.do({ cmd: 'mode', mode: 'plugins' });
});

Then('the Plugins page is on {string}', async function (this: ThreadbearWorld, tab: string) {
  await this.until(`the ${tab} tab`, (d) => plugins(d)?.tab === tab);
});

When('I click the Plugins tab {string}', async function (this: ThreadbearWorld, tab: string) {
  await this.app.do({ cmd: 'click', title: tab === 'Suggested' ? 'Plugins your repos suggest' : "Plugins you've added" });
  await this.until(`the ${tab} tab`, (d) => plugins(d)?.tab === tab);
});

Then('the Plugins list reads {string}', async function (this: ThreadbearWorld, want: string) {
  await this.until(`the list ${want}`, (d) => plugins(d)?.groups.map((g) => `${g.name}: ${g.rows.map((r) => r.name).join(', ')}`).join(' | ') === want);
});

Then('the plugin {string} is listed as {string} and {string}', async function (this: ThreadbearWorld, name: string, meta: string, line: string) {
  await this.until(`"${name}" as ${meta}, ${line}`, (d) => rows(d).some((r) => r.name === name && r.meta === meta && r.line === line));
});

Then('{int} plugins are counted as suggested', async function (this: ThreadbearWorld, n: number) {
  await this.until(`${n} suggested`, (d) => plugins(d)?.suggested === n);
});

Then('no plugin in the list has a dot', async function (this: ThreadbearWorld) {
  await this.until('no dots', (d) => rows(d).length > 0 && rows(d).every((r) => !r.dot));
});

When('I pick the plugin {string}', async function (this: ThreadbearWorld, name: string) {
  await this.until(`"${name}" on the list`, (d) => rows(d).some((r) => r.name === name));
  await this.app.do({ cmd: 'click', title: `Show ${name}` });
  await this.until(`"${name}" picked`, (d) => rows(d).some((r) => r.name === name && r.picked) && detail(d) !== null);
});

Then('no plugin is picked', async function (this: ThreadbearWorld) {
  await this.until('no plugin picked', (d) => plugins(d)?.on === true && detail(d) === null);
});

Then("the plugin's page is titled {string}", async function (this: ThreadbearWorld, title: string) {
  await this.until(`the page "${title}"`, (d) => detail(d)?.title === title && plugins(d)?.busy.length === 0);
});

Then("the plugin's page says {string}", async function (this: ThreadbearWorld, text: string) {
  await this.until(`"${text}"`, (d) => words(detail(d)!).includes(text));
});

Then("the plugin's page doesn't say {string}", async function (this: ThreadbearWorld, text: string) {
  await this.until(`no "${text}"`, (d) => detail(d) !== null && !words(detail(d)!).includes(text));
});

Then("the plugin's page lists under {string}:", async function (this: ThreadbearWorld, title: string, table: DataTable) {
  const want = table.raw().map((r) => r[0]);
  await this.until(`${title}: ${want.join(' | ')}`, (d) => {
    const lines = detail(d)?.sections.find((s) => s.title === title)?.lines.map((l) => l.text);
    return JSON.stringify(lines) === JSON.stringify(want);
  });
});

Then("the plugin's page has {string}", async function (this: ThreadbearWorld, title: string) {
  await this.until(`the part "${title}"`, (d) => Boolean(detail(d)?.sections.some((s) => s.title === title)));
});

Then("the plugin's page has no {string}", async function (this: ThreadbearWorld, title: string) {
  await this.until(`no part "${title}"`, (d) => detail(d) !== null && !detail(d)!.sections.some((s) => s.title === title));
});

Then("the plugin's page says it keeps itself up to date", async function (this: ThreadbearWorld) {
  await this.until('that it keeps itself up to date', (d) => detail(d)?.keepsUp === true);
});

Then("the plugin's page doesn't say it keeps itself up to date", async function (this: ThreadbearWorld) {
  await this.until('nothing about keeping up to date', (d) => detail(d)?.keepsUp === false);
});

Then("the plugin's page warns of Full access", async function (this: ThreadbearWorld) {
  await this.until('the Full access warning', (d) => Array.isArray(detail(d)?.full));
});

// Down the plugin's page until the button's in view, as a person would: a
// long page ends below the fold in the 1024 by 768 of GitHub's Mac and
// Windows screens (22 Dec), and a click only finds what's showing.
async function scrollTo(world: ThreadbearWorld, tip: string): Promise<void> {
  const size = /^ok \S+ ([0-9.]+)x([0-9.]+)$/.exec(String(await world.app.do({ cmd: 'window' })));
  assert.ok(size, 'the window has a size');
  await world.until(`"${tip}" in view`, async () => {
    const labels = JSON.parse(await world.app.do({ cmd: 'labels' })) as { label: string }[];
    if (labels.some((l) => l.label === tip)) return true;
    await world.app.do({ cmd: 'point', x: Number(size[1]) / 2, y: Number(size[2]) / 2, scrollY: -100 });
    return false;
  });
}

// The blue button by its tooltip, which says what it will do, the way a
// person would point at it; the rest by their words. One that can't be
// pressed yet has a tooltip that says why, and a click on it does nothing.
When("I press {string} on the plugin's page", async function (this: ThreadbearWorld, label: string) {
  const x = detail(await this.until(`"${label}" ready`, (d) => detail(d) !== null && plugins(d)?.busy.length === 0 && d))!;
  const tips: Record<string, string> = { Remove: 'Take it out of Threadbear', 'Add a project': 'Pick another project for it to be on in' };
  const tip = x.main?.label === label ? x.main.tip : x.stay === label ? 'Leave it as it is. It keeps waiting under Needs you' : tips[label];
  assert.ok(tip, `no "${label}" on ${JSON.stringify(x)}`);
  await scrollTo(this, tip);
  await this.app.do({ cmd: 'click', title: tip });
});

Then("the plugin's page has the button {string}", async function (this: ThreadbearWorld, label: string) {
  await this.until(`the button "${label}"`, (d) => detail(d)?.main?.label === label);
});

Then("{string} on the plugin's page is held back by {string}", async function (this: ThreadbearWorld, label: string, why: string) {
  await this.until(`"${label}" held back`, (d) => detail(d)?.main?.label === label && detail(d)?.main?.blocked === why && detail(d)?.main?.tip === why);
});

Then("{string} on the plugin's page can be pressed", async function (this: ThreadbearWorld, label: string) {
  await this.until(`"${label}" to press`, (d) => detail(d)?.main?.label === label && detail(d)?.main?.blocked === null);
});

Then("the plugin's switch is {word}", async function (this: ThreadbearWorld, state: string) {
  await this.until(`the switch ${state}`, (d) => detail(d)?.on === (state === 'on'));
});

When('I switch the plugin off', async function (this: ThreadbearWorld) {
  await this.app.do({ cmd: 'click', title: 'On. Turn it off and what it adds goes from your threads' });
});

Then('the plugin is on for {string}', async function (this: ThreadbearWorld, folders: string) {
  await this.until(`on for ${folders}`, (d) => detail(d)?.projects?.folders.join(', ') === folders && plugins(d)?.busy.length === 0);
});

// What the folder picker would have answered.
When('I give the plugin the project {string}', async function (this: ThreadbearWorld, folder: string) {
  okValue(await this.app.do({ cmd: 'plugins', project: folder }));
  await this.until(`${folder} picked`, (d) => Boolean(detail(d)?.choose?.folders.includes(folder)));
});

When('I take the plugin off {string}', async function (this: ThreadbearWorld, name: string) {
  await this.app.do({ cmd: 'click', title: `Turn it off for ${name}` });
});

When('I add the plugin folder {string}', async function (this: ThreadbearWorld, dir: string) {
  okValue(await this.app.do({ cmd: 'plugins', add: dir }));
  await this.until('the folder looked at', (d) => plugins(d)?.adding === false);
});

Then("the plugin's versions read {string}", async function (this: ThreadbearWorld, want: string) {
  await this.until(`the versions ${want}`, (d) => detail(d)?.versions.map((v) => v.text).join(' | ') === want);
});

Then("the plugin's versions start with {string}", async function (this: ThreadbearWorld, want: string) {
  await this.until(`the versions from ${want}`, (d) => detail(d)?.versions[0]?.text === want && plugins(d)?.busy.length === 0);
});

When('I press {string} beside version {string}', async function (this: ThreadbearWorld, label: string, version: string) {
  const d = await this.until(`${label} beside ${version}`, (x) => detail(x)?.versions.some((v) => v.button === label && v.text.startsWith(version)) && x);
  const line = detail(d)!.versions.find((v) => v.button === label && v.text.startsWith(version))!;
  await this.app.do({ cmd: 'click', title: line.tip });
});

When("the plugin {string}'s files change", async function (this: ThreadbearWorld, title: string) {
  await this.app.do({ cmd: 'mock', method: 'pluginFilesChanged', params: { title } });
});

Then('the Plugins page says no with {string}', async function (this: ThreadbearWorld, message: string) {
  await this.until(`"${message}"`, (d) => plugins(d)?.refusal?.message === message && plugins(d)?.busy.length === 0);
});

When('the plugin {string} was trusted before its buttons were seen', async function (this: ThreadbearWorld, id: string) {
  await this.app.do({ cmd: 'mock', method: 'pluginUnseen', params: { id } });
});
