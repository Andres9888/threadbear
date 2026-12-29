// The Plugins page (features/plugins.feature). The dump's `sidebar.plugins`
// has the list as it's drawn and the main panel's words, from the same
// `Detail` it's drawn from (desktop/core/src/plugins_page.rs).
import { type DataTable, Then, When } from '@cucumber/cucumber';
import assert from 'node:assert/strict';
import { okValue } from '../support/driver.ts';
import type { ThreadbearWorld } from '../support/world.ts';

type Row = { name: string; line: string; full: boolean; dot: boolean; picked: boolean };
type Projects = { everywhere: boolean | null; folders: string[]; note: string | null };
type Section = { title: string; lines: { text: string }[] };
type Detail = {
  title: string; icon: string; line: string | null; full: boolean; waits: string | null; problems: string[]; notes: string[]; about: string | null; uses: string[]; how: string[];
  pictures: string[]; repo: string | null;
  sketch: { buttons: string[]; checks: string[]; panel: { title: string; summary: string | null; shows: string | null; rows: string[] } | null } | null;
  sections: Section[]; choose: Projects | null; main: { label: string; tip: string; blocked: string | null } | null; stay: string | null; on: boolean | null;
  projects: Projects | null; versions: { text: string; button: string | null; tip: string | null }[]; from: string; version: string | null; sharedBy: string | null;
};
type Sheet = { title: string; full: string[] | null; sections: Section[]; cannot: string | null; notes: string[]; confirm: string; tip: string; current: boolean };
// What the page starts with (desktop/core/src/plugins_find.rs).
type Get = {
  showing: boolean; text: string; looking: boolean; making: boolean; makes: string | null; problem: string | null;
  answer: { groups?: { heading: string; note: string | null; rows: { name: string; stands: string | null; by: string | null }[] }[]; nothing?: true; failed?: string } | null;
};
// Other people's (desktop/core/src/plugins_listed.rs): the newest under the
// box, and `all` once See all is pressed.
type Card = { name: string; line: string; kind: string; by: string };
type Others = { newest: Card[]; all: Card[] | null; problem: string | null };
type Plugins = {
  on: boolean; loaded: boolean; listRevision: number | null; groups: { name: string; rows: Row[] }[]; note: string | null; picture: number | null; detail: Detail | null; thread: string | null; sheet: Sheet | null;
  refusal: { message: string; byProjects: boolean } | null; busy: string[]; adding: boolean; get: Get; others: Others;
};
const plugins = (d: unknown): Plugins | undefined => (d as { sidebar?: { plugins?: Plugins } }).sidebar?.plugins;
const detail = (d: unknown): Detail | null => plugins(d)?.detail ?? null;
const sheet = (d: unknown): Sheet | null => plugins(d)?.sheet ?? null;
const rows = (d: unknown): Row[] => plugins(d)?.groups.flatMap((g) => g.rows) ?? [];
const words = (x: Detail): string => [x.title, x.line ?? '', x.waits ?? '', ...x.problems, ...x.notes, x.about ?? '', ...x.uses, ...x.how, x.from].join('\n');
const under = (sections: Section[] | undefined, title: string): string[] | undefined => sections?.find((s) => s.title === title)?.lines.map((l) => l.text);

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

Then('the Plugins list reads {string}', async function (this: ThreadbearWorld, want: string) {
  await this.until(`the list ${want}`, (d) => plugins(d)?.groups.map((g) => `${g.name}: ${g.rows.map((r) => r.name).join(', ')}`).join(' | ') === want);
});

Then('the plugin {string} is listed with {string}', async function (this: ThreadbearWorld, name: string, line: string) {
  await this.until(`"${name}" with ${line}`, (d) => rows(d).some((r) => r.name === name && r.line === line));
});

Then('the plugin {string} is listed as Full access', async function (this: ThreadbearWorld, name: string) {
  await this.until(`"${name}" as Full access, and not all of them`, (d) => rows(d).some((r) => r.name === name && r.full) && rows(d).some((r) => !r.full));
});

Then('only the plugin {string} has a dot', async function (this: ThreadbearWorld, name: string) {
  await this.until(`a dot on "${name}" alone`, (d) => rows(d).filter((r) => r.dot).map((r) => r.name).join() === name);
});

When('I press "Turn on all" beside Suggested', async function (this: ThreadbearWorld) {
  await this.until('the suggested plugins', (d) => plugins(d)?.groups.some((g) => g.name === 'Suggested'));
  await this.app.do({ cmd: 'click', title: 'See what each of these can do, and turn them all on with one yes' });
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

// The small ones' tooltips say what each shows.
Then("the plugin's page shows {string} big, of {int} screenshots", async function (this: ThreadbearWorld, text: string, count: number) {
  await this.until(`"${text}" big, of ${count}`, (d) => {
    const all = detail(d)?.pictures;
    return all?.length === count && all[plugins(d)!.picture!] === text && detail(d)!.sketch === null;
  });
});

When("I click the plugin's screenshot {string}", async function (this: ThreadbearWorld, text: string) {
  await scrollTo(this, `Show “${text}”`);
  await this.app.do({ cmd: 'click', title: `Show “${text}”` });
});

When("I click the plugin's big screenshot", async function (this: ThreadbearWorld) {
  await this.app.do({ cmd: 'click', title: 'Open the picture' });
});

Then("the plugin's page links to the repo {string}", async function (this: ThreadbearWorld, name: string) {
  await this.until(`the repo ${name}`, (d) => detail(d)?.repo === name);
  await scrollTo(this, `Open ${name} in your browser`);
  await scrollTo(this, "Say what you'd like changed, on its GitHub page");
});

Then('the picture of the plugin has the button {string} and the rows {string}', async function (this: ThreadbearWorld, button: string, want: string) {
  await this.until(`${button} over ${want}`, (d) => {
    const drawn = detail(d)?.sketch;
    return drawn?.buttons.join(', ') === button && drawn.panel?.rows.join(', ') === want;
  });
});

Then('the picture of the plugin has {string} after the turn', async function (this: ThreadbearWorld, want: string) {
  await this.until(`${want} after the turn`, (d) => detail(d)?.sketch?.checks.join(', ') === want);
});

Then("the plugin's page has {string}", async function (this: ThreadbearWorld, title: string) {
  await this.until(`the part "${title}"`, (d) => Boolean(detail(d)?.sections.some((s) => s.title === title)));
});

Then("the plugin's page has no {string}", async function (this: ThreadbearWorld, title: string) {
  await this.until(`no part "${title}"`, (d) => detail(d) !== null && !detail(d)!.sections.some((s) => s.title === title));
});

Then("the plugin's page is marked Full access", async function (this: ThreadbearWorld) {
  await this.until('the Full access mark', (d) => detail(d)?.full === true);
});

Then("the plugin's page has no switch", async function (this: ThreadbearWorld) {
  await this.until('no switch', (d) => detail(d) !== null && detail(d)!.on === null);
});

Then("the plugin's sheet asks {string}", async function (this: ThreadbearWorld, title: string) {
  await this.until(`the sheet "${title}"`, (d) => sheet(d)?.title === title);
});

Then("no plugin's sheet is up", async function (this: ThreadbearWorld) {
  await this.until('no sheet', (d) => plugins(d)?.on === true && sheet(d) === null);
});

Then('the sheet lists under {string}:', async function (this: ThreadbearWorld, title: string, table: DataTable) {
  const want = table.raw().map((r) => r[0]);
  await this.until(`${title}: ${want.join(' | ')}`, (d) => JSON.stringify(under(sheet(d)?.sections, title)) === JSON.stringify(want));
});

Then("the sheet says it can't do anything else", async function (this: ThreadbearWorld) {
  await this.until("what it can't do", (d) => Boolean(sheet(d)?.cannot?.startsWith("It can't run anything else")));
});

Then("the sheet promises nothing it can't do", async function (this: ThreadbearWorld) {
  await this.until('no promise', (d) => sheet(d) !== null && sheet(d)!.cannot === null);
});

Then('the sheet warns of Full access', async function (this: ThreadbearWorld) {
  await this.until('the Full access warning', (d) => Array.isArray(sheet(d)?.full));
});

// The blue button while part of the list is still below it.
const MORE = "There's more it can do further down";
const labelled = async (world: ThreadbearWorld, tip: string) => (JSON.parse(await world.app.do({ cmd: 'labels' })) as { label: string }[]).some((l) => l.label === tip);

// By its tooltip, as the page has a Turn on of its own behind it. The sheet
// slides in, and a press while it moves can miss, so it's pressed until it goes.
When('I press {string} on the sheet', async function (this: ThreadbearWorld, label: string) {
  const up = sheet(await this.until('a sheet', (d) => sheet(d) !== null && d))!;
  const tip = label === 'Cancel' ? 'Leave it as it is' : label === up.confirm ? up.tip : undefined;
  assert.ok(tip, `no "${label}" on ${JSON.stringify(up)}`);
  // A small window can't show it all: down it first, as you'd have to.
  for (let down = 0; label !== 'Cancel' && down < 20 && (await labelled(this, MORE)); down++) await this.app.do({ cmd: 'click', title: MORE });
  for (let press = 0; press < 5; press++) {
    await this.app.do({ cmd: 'click', title: tip });
    for (const end = Date.now() + 1_000; Date.now() < end;) {
      if (sheet(await this.app.dump()) === null) return;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error(`pressing ${label} left the sheet up`);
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
  const tip = x.main?.label === label ? x.main.tip : x.stay === label ? "Leave it as it is. You won't be asked again about this version" : tips[label];
  assert.ok(tip, `no "${label}" on ${JSON.stringify(x)}`);
  await scrollTo(this, tip);
  // A sheet still sliding away takes the press, so the blue button's is made
  // again until something comes of it.
  const again = x.main?.label === label && !x.main.blocked;
  for (let press = 0; press < (again ? 5 : 1); press++) {
    await this.app.do({ cmd: 'click', title: tip });
    for (const end = Date.now() + 1_000; again && Date.now() < end;) {
      const d = await this.app.dump();
      if (sheet(d) !== null || plugins(d)?.busy.length || JSON.stringify(detail(d)) !== JSON.stringify(x)) return;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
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

When('I turn the plugin on for every project', async function (this: ThreadbearWorld) {
  const tip = 'On in the projects below. Turn it on for every thread';
  await scrollTo(this, tip);
  await this.app.do({ cmd: 'click', title: tip });
});

Then('the plugin is on for every project', async function (this: ThreadbearWorld) {
  await this.until('on for every project', (d) => detail(d)?.projects?.everywhere === true && plugins(d)?.busy.length === 0);
});

// What the folder picker would have answered.
When('I give the plugin the project {string}', async function (this: ThreadbearWorld, folder: string) {
  okValue(await this.app.do({ cmd: 'plugins', project: folder }));
  await this.until(`${folder} picked`, (d) => Boolean(detail(d)?.choose?.folders.includes(folder)));
});

When('I take the plugin off {string}', async function (this: ThreadbearWorld, name: string) {
  const tip = `Turn it off for ${name}`;
  await scrollTo(this, tip);
  await this.app.do({ cmd: 'click', title: tip });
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
  await scrollTo(this, line.tip!);
  await this.app.do({ cmd: 'click', title: line.tip });
});

// Opening the page and a refusal both start a refresh. If either is still
// in flight, even a silent change can reach the app through that request.
async function getListRevision(world: ThreadbearWorld): Promise<number> {
  const page = await world.until('the latest plugin list', (d) => {
    const page = plugins(d);
    return page?.loaded && page.listRevision != null && page.busy.length === 0 ? page : undefined;
  });
  return page.listRevision!;
}

When("the plugin {string}'s files change", async function (this: ThreadbearWorld, title: string) {
  await getListRevision(this);
  await this.app.do({ cmd: 'mock', method: 'pluginFilesChanged', params: { title } });
});

When("the plugin {string}'s files change and the app is told", async function (this: ThreadbearWorld, title: string) {
  await this.app.do({ cmd: 'mock', method: 'pluginFilesChanged', params: { title, tell: true } });
  await this.until('the app to have heard, with the sheet as it was', (d) => sheet(d)?.current === false);
});

When('the plugin {string} asks for more than the sheet can show', async function (this: ThreadbearWorld, title: string) {
  const before = await getListRevision(this);
  await this.app.do({ cmd: 'mock', method: 'pluginFilesChanged', params: { title, long: true, tell: true } });
  await this.until('the longer plugin list', (d) => {
    const page = plugins(d);
    return page?.listRevision != null && page.listRevision > before && page.busy.length === 0
      && page.detail?.title === title && page.detail.main?.label === 'Turn on';
  });
});

Then("the sheet can't be said yes to before its end", async function (this: ThreadbearWorld) {
  const tip = sheet(await this.app.dump())!.tip;
  await this.until('"See the rest"', () => labelled(this, MORE));
  // On the sheet it's the only one: the page's own has other words.
  assert.equal(await labelled(this, tip), false);
  await this.app.do({ cmd: 'click', title: MORE });
  assert.notEqual(sheet(await this.app.dump()), null, 'the first press only moves it down');
});

Then('the Plugins page says no with {string}', async function (this: ThreadbearWorld, message: string) {
  await this.until(`"${message}"`, (d) => plugins(d)?.refusal?.message === message && plugins(d)?.busy.length === 0);
  await getListRevision(this);
});

When('the plugin {string} was trusted before its buttons were seen', async function (this: ThreadbearWorld, id: string) {
  await this.app.do({ cmd: 'mock', method: 'pluginUnseen', params: { id } });
});

const get = (d: unknown): Get | undefined => plugins(d)?.get;

When('I go to get a plugin', async function (this: ThreadbearWorld) {
  await this.app.do({ cmd: 'click', title: 'Say what you\'d like, and find a plugin for it or have one made' });
  await this.until('the box for what I would like', (d) => get(d)?.showing === true);
});

// Typed where the cursor is, as keys are: the row's click puts it in the box.
When('I type {string} in the box', async function (this: ThreadbearWorld, text: string) {
  await this.app.do({ cmd: 'type', here: true, text });
  await this.until(`"${text}" typed`, (d) => get(d)?.text.endsWith(text.trim()) === true);
});

When('I use the example {string}', async function (this: ThreadbearWorld, words: string) {
  await this.app.do({ cmd: 'click', title: `Put this in the box: ${words}` });
  await this.until(`"${words}" typed`, (d) => get(d)?.text === words);
});

Then("the box for what I'd like is empty, with examples", async function (this: ThreadbearWorld) {
  await this.until('an empty box', (d) => get(d)?.showing === true && get(d)?.text === '' && get(d)?.answer === null && get(d)?.makes === null);
});

Then('it found {string} under {string}', async function (this: ThreadbearWorld, want: string, heading: string) {
  await this.until(`${want} under ${heading}`, (d) => {
    const { looking, answer } = get(d)!;
    const rows = answer?.groups?.find((g) => g.heading === heading)?.rows;
    return !looking && rows?.map((r) => `${r.name} (${r.by ?? r.stands})`).join(', ') === want;
  });
});

Then('it found nothing', async function (this: ThreadbearWorld) {
  await this.until('nothing found', (d) => get(d)?.looking === false && get(d)?.answer?.nothing === true);
});

Then("it couldn't look, because {string}", async function (this: ThreadbearWorld, why: string) {
  await this.until(why, (d) => get(d)?.looking === false && get(d)?.answer?.failed === why);
});

When('I open {string} from what it found', async function (this: ThreadbearWorld, name: string) {
  await this.app.do({ cmd: 'click', title: `See what ${name} does` });
});

When("I choose who it's for", async function (this: ThreadbearWorld) {
  await this.app.do({ cmd: 'click', title: "Pick which project it's for" });
});

When("it's to be for the folder {string}", async function (this: ThreadbearWorld, folder: string) {
  await this.app.do({ cmd: 'plugins', makeFor: folder });
});

Then('having it made is for {string}', async function (this: ThreadbearWorld, who: string) {
  await this.until(`made for ${who}`, (d) => get(d)?.makes === who);
});

When('I have it made', async function (this: ThreadbearWorld) {
  await this.app.do({ cmd: 'click', title: 'Start a thread that makes this plugin for you' });
});

Then("it isn't being made, because {string}", async function (this: ThreadbearWorld, why: string) {
  await this.until(why, (d) => get(d)?.making === false && get(d)?.problem === why);
});

// ---------------------------------------------------------- other people's

const others = (d: unknown): Others | undefined => plugins(d)?.others;
const names = (cards: Card[] | null | undefined): string | undefined => cards?.map((c) => c.name).join(', ');

Then('the newest from other people are {string}', async function (this: ThreadbearWorld, want: string) {
  await this.until(`the newest ${want}`, (d) => get(d)?.showing === true && names(others(d)?.newest) === want && others(d)?.all === null);
});

Then('all of the ones from other people are {string}', async function (this: ThreadbearWorld, want: string) {
  await this.until(`all of ${want}`, (d) => names(others(d)?.all) === want);
});

Then('it says nobody has checked the ones other people made', async function (this: ThreadbearWorld) {
  await this.until('that nobody has checked them', (d) => Boolean(get(d)?.answer?.groups?.some((g) => g.note === 'Nobody has checked these. Anyone can share one.' && g.rows.every((r) => r.by !== null))));
});

When('I see all of the ones from other people', async function (this: ThreadbearWorld) {
  const tip = 'See every plugin other people share, newest first';
  await scrollTo(this, tip);
  await this.app.do({ cmd: 'click', title: tip });
});

When('I open {string} from the ones other people share', async function (this: ThreadbearWorld, name: string) {
  const tip = `See what ${name} does`;
  await scrollTo(this, tip);
  await this.app.do({ cmd: 'click', title: tip });
});

When('I go back from the plugin', async function (this: ThreadbearWorld) {
  await this.app.do({ cmd: 'click', title: 'Go back to where you found it' });
});

Then('the plugin is shared by {string}', async function (this: ThreadbearWorld, who: string) {
  await this.until(`shared by ${who}`, (d) => detail(d)?.sharedBy === who);
});

When('the version of {string} I have is blocked, because {string}', async function (this: ThreadbearWorld, id: string, why: string) {
  await this.app.do({ cmd: 'mock', method: 'pluginBlocked', params: { id, why } });
});
