// Searching inside threads from the sidebar (features/inside-threads.feature).
import { Then, When } from '@cucumber/cucumber';
import assert from 'node:assert/strict';
import type { ThreadbearWorld } from '../support/world.ts';

type Hit = { threadId: string; title: string; who: string | null; line: string; when: string | null; marked: string[] };
type Inside = { shown: boolean; searching: boolean; partial: boolean; hits: Hit[] };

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
