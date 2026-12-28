// Searching inside threads from the sidebar (features/inside-threads.feature).
import { Given, Then, When } from '@cucumber/cucumber';
import assert from 'node:assert/strict';
import type { ThreadbearWorld } from '../support/world.ts';

type Hit = { threadId: string; title: string; who: string | null; line: string; when: string | null; marked: string[] };
type Inside = { shown: boolean; searching: boolean; partial: boolean; failed: boolean; hits: Hit[] };

const inside = (d: unknown): Inside | undefined => (d as { sidebar?: { inside?: Inside } }).sidebar?.inside;
const hit = (d: unknown, title: string): Hit | undefined => inside(d)?.hits.find((h) => h.title === title);

Then('{string} is inside threads, said by {string}', async function (this: ThreadbearWorld, title: string, who: string) {
  await this.until(`"${title}" inside threads, said by ${who}`, (d) => hit(d, title)?.who === who, 10_000);
});

Then("{string} isn't inside threads", async function (this: ThreadbearWorld, title: string) {
  await this.until(`"${title}" not inside threads`, (d) => inside(d)?.searching === false && !hit(d, title));
});

Then('its line marks {string}', async function (this: ThreadbearWorld, word: string) {
  await this.until(`"${word}" marked in each line`, (d) => Boolean(inside(d)?.hits.length && inside(d)?.hits.every((h) => h.marked.some((m) => m.toLowerCase().startsWith(word)))));
});

When('I type {string} in the thread search', async function (this: ThreadbearWorld, text: string) {
  await this.app.do({ cmd: 'search', text, focus: true });
});

When('I press Return in the thread search', async function (this: ThreadbearWorld) {
  await this.app.do({ cmd: 'return' });
});

When('I click {string} inside threads', async function (this: ThreadbearWorld, title: string) {
  const found = await this.until(`"${title}" inside threads`, (d) => hit(d, title), 10_000);
  await this.app.do({ cmd: 'click', title });
  await this.until(`"${title}" open`, (d) => d.selection?.id === found.threadId);
});

Then('the thread is open at a message with {string} marked in it', async function (this: ThreadbearWorld, word: string) {
  await this.until(`a message with "${word}" marked, on screen`, (d) => {
    const { found, rows } = d.transcript;
    return Boolean(found?.marked.includes(word) && rows.some((r) => r.id === found.row && r.onScreen));
  });
});

Then('Go to latest takes me to the end of the thread', async function (this: ThreadbearWorld) {
  await this.until('Go to latest up', (d) => d.transcript.found?.latest === true && d.transcript.atBottom === false);
  await this.app.do({ cmd: 'click', title: 'Go to latest' });
  await this.until('the end, with Go to latest gone', (d) => d.transcript.atBottom === true && d.transcript.found?.latest === false);
});

Then("the search says it's searching messages", async function (this: ThreadbearWorld) {
  await this.until('"Searching messages"', (d) => inside(d)?.searching === true);
});

Then('the search says there may be more', async function (this: ThreadbearWorld) {
  await this.until('that there may be more', (d) => inside(d)?.partial === true);
});

Then('nothing inside threads is shown or asked for', async function (this: ThreadbearWorld) {
  await new Promise((done) => setTimeout(done, 1000));
  assert.equal(inside(await this.app.dump())?.shown, false);
  const asked = await this.app.do({ cmd: 'mock', method: 'said', params: {} });
  assert.deepEqual(typeof asked === 'string' ? JSON.parse(asked) : asked, []);
});

Then("the thread says it's finding the message", async function (this: ThreadbearWorld) {
  await this.until('"Finding the message"', (d) => d.transcript.seek === 'finding');
});

When('I open the Projects page', async function (this: ThreadbearWorld) {
  await this.app.do({ cmd: 'mode', mode: 'projects' });
});

When("I open {string} at a message that's gone", async function (this: ThreadbearWorld, title: string) {
  const id = await this.until(`"${title}" listed`, (d) => d.sidebar.sections.flatMap((s) => s.threads).find((t) => t.title === title)?.id);
  await this.app.do({ cmd: 'open', id, at: 99_999, words: 'chunks' });
});

Then("the thread says the message isn't there any more", async function (this: ThreadbearWorld) {
  await this.until('that the message is gone', (d) => d.transcript.seek === 'gone' && !d.transcript.found);
});

Then("the search says the messages couldn't be searched", async function (this: ThreadbearWorld) {
  await this.until("that the messages couldn't be searched", (d) => inside(d)?.shown === true && inside(d)?.failed === true, 10_000);
});

Given('the runner takes {int} ms to save a setting', async function (this: ThreadbearWorld, ms: number) {
  await this.app.do({ cmd: 'mock', method: 'slow', params: { settingsMs: ms } });
});

// Put a third of the way down, so what's above it shows until the view goes on.
Then('the view is part of the way down the message', async function (this: ThreadbearWorld) {
  await this.until('nothing above the message on screen, nor its end', (d) => {
    const { found, rows } = d.transcript;
    const at = rows.findIndex((r) => r.id === found?.row);
    return at > 0 && Boolean(rows[at].onScreen) && !rows[at - 1].onScreen && !d.transcript.atBottom;
  });
});

When('I open the work above the message', async function (this: ThreadbearWorld) {
  const { found, rows } = (await this.app.dump()).transcript;
  const above = rows.slice(0, rows.findIndex((r) => r.id === found?.row)).findLast((r) => r.kind === 'group');
  assert.ok(above, 'a group above the message');
  await this.app.do({ cmd: 'expand', row: above.id });
  await this.until('the group open', (d) => d.transcript.rows.find((r) => r.id === above.id)?.expanded === true);
});

Then('{string} is still marked in it', async function (this: ThreadbearWorld, word: string) {
  // Drawn again since, not as it was a moment ago.
  await new Promise((done) => setTimeout(done, 500));
  const { found } = (await this.app.dump()).transcript;
  assert.ok(found?.marked.includes(word), `"${word}" marked`);
  // Not one left behind, marked, for where the row was before.
  assert.equal(found?.messagePages, 1);
});

When('the archive has answered, with the messages still being searched', async function (this: ThreadbearWorld) {
  await this.until("the archive's sessions, and the messages being searched", (d) => {
    const { archive } = (d as unknown as { sidebar: { archive?: { hits?: unknown[] | null } } }).sidebar;
    return Boolean(archive?.hits?.length) && inside(d)?.searching === true;
  });
});

Then('nothing opens', async function (this: ThreadbearWorld) {
  await new Promise((done) => setTimeout(done, 500));
  const d = await this.app.dump();
  assert.deepEqual([d.selection?.id ?? null, (d as { archivePage?: unknown }).archivePage ?? null], [null, null]);
});

When('the open thread is deleted elsewhere', async function (this: ThreadbearWorld) {
  const id = (await this.app.dump()).selection?.id;
  await this.app.do({ cmd: 'mock', method: 'deleteThread', params: { threadId: id } });
});

const readAt = new WeakMap<object, { id: string; at: number }>();

When('reading the open thread fails once, after the runner restarts', async function (this: ThreadbearWorld) {
  const d = await this.app.dump();
  const id = d.selection?.id ?? '';
  const at = d.transcript.rows.find((r) => r.kind === 'assistant' && r.text?.includes('chunk'))?.seq;
  assert.ok(id && at, 'a message about chunks');
  readAt.set(this, { id, at });
  await this.app.do({ cmd: 'mock', method: 'failEvents', params: { threadId: id, times: 1 } });
  await this.app.do({ cmd: 'mock', method: 'restart', params: {} });
  await this.until('the connection to drop', (dump) => dump.connection !== 'connected');
  await this.until('the app connected again', (dump) => dump.connection === 'connected', 30_000);
});

When('I go to {string} in it while it\'s being read', async function (this: ThreadbearWorld, words: string) {
  await this.app.do({ cmd: 'open', ...readAt.get(this), words });
});

/** Clicks it, and waits till its row is there and the text in it isn't yet. */
async function clickAndCatch(world: ThreadbearWorld, title: string): Promise<void> {
  await world.until(`"${title}" inside threads`, (d) => hit(d, title), 10_000);
  await world.app.do({ cmd: 'click', title });
  const deadline = Date.now() + 10_000;
  while (!(await world.app.dump()).transcript.found) assert.ok(Date.now() < deadline, 'the message never came');
}

When('I click {string} inside threads and scroll to the top straight away', async function (this: ThreadbearWorld, title: string) {
  await clickAndCatch(this, title);
  await this.app.do({ cmd: 'scroll', to: 'top' });
});

const covered = new WeakMap<object, string>();

When('I click {string} inside threads and open the Projects page as soon as it\'s there', async function (this: ThreadbearWorld, title: string) {
  await clickAndCatch(this, title);
  covered.set(this, (await this.app.dump()).transcript.threadId ?? '');
  await this.app.do({ cmd: 'mode', mode: 'projects' });
});

// By its id: it's not in the list, which the search still filters.
When('I come back from the page to the thread', async function (this: ThreadbearWorld) {
  await this.app.do({ cmd: 'open', id: covered.get(this) });
});

Then('the message is part way down, with what came before it over it', async function (this: ThreadbearWorld) {
  await this.until('the message on screen under two rows or more', ({ transcript: { found, rows } }) => {
    const at = rows.findIndex((r) => r.id === found?.row);
    return rows[at]?.onScreen && rows.slice(0, at).filter((r) => r.onScreen).length >= 2;
  });
});

Then('the view is still at the top once the reply is ready', async function (this: ThreadbearWorld) {
  await this.until('the words marked', (d) => Boolean(d.transcript.found?.marked.length));
  // Each look draws a frame, and it takes a few to put a message in place.
  for (let i = 0; i < 8; i += 1) {
    const { rows } = (await this.app.dump()).transcript;
    assert.equal(rows[0]?.onScreen, true, `the first row on screen, look ${i}`);
    await new Promise((done) => setTimeout(done, 250));
  }
});

When('I open {string} at the end of what was said', async function (this: ThreadbearWorld, title: string) {
  const { id } = await this.open(title);
  const last = await this.until('its last row', (d) => d.transcript.rows.at(-1));
  await this.app.do({ cmd: 'open', id, at: last.seq });
  await this.until('it found', (d) => d.transcript.found?.row === last.id);
  await new Promise((done) => setTimeout(done, 500));
  assert.equal((await this.app.dump()).transcript.atBottom, true);
});

When('its agent goes on for a while', async function (this: ThreadbearWorld) {
  const { selection, transcript } = await this.app.dump();
  const text = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of what came next.`).join('\n\n');
  await this.app.do({ cmd: 'mock', method: 'stream', params: { threadId: selection?.id, text, hz: 120 } });
  await this.until('the turn to end', (d) => d.transcript.rows.length > transcript.rows.length && d.transcript.rows.at(-1)?.kind === 'footer', 30_000);
});

Then('the view follows it to the end', async function (this: ThreadbearWorld) {
  await this.until('the end, with the message out of view', (d) => d.transcript.atBottom && !d.transcript.rows.find((r) => r.id === d.transcript.found?.row)?.onScreen);
});

Then('the thread is at its newest rows, with nothing marked', async function (this: ThreadbearWorld) {
  await this.until('nothing marked, at the end', (d) => d.transcript.state === 'loaded' && !d.transcript.found && d.transcript.atBottom);
});
