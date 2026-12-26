// node --test web/src/council-bears.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bearOf, doing, pictureOf, poseOf, scene, seated, type Pose } from './council-bears.ts';

const model = (name: string, status: string, pose?: string) => ({ name, status, ...(pose ? { pose } : {}) });

test('a bear for each model, with the chair third', () => {
  const row = seated([
    model('Codex', 'Codex held its position', 'holding'),
    model('GPT', 'GPT changed position', 'sitting'),
    model('Mistral', 'Mistral held its position', 'holding'),
    model('Claude', 'Claude deciding', 'judging'),
  ]);
  assert.deepEqual(row.map((m) => [bearOf(m.name), poseOf(m), doing(m)]), [
    ['codex', 'holding', 'held its position'],
    ['codex', 'sitting', 'changed position'],
    ['claude', 'judging', 'deciding'],
    ['plain', 'holding', 'held its position'],
  ]);
  assert.equal(seated([model('Claude', 'Claude deciding', 'judging')]).length, 1);
});

test('a pose it does not know goes by what it can tell', () => {
  assert.equal(poseOf({ ...model('Grok', 'Grok running Evidence 1'), active: true }), 'writing');
  assert.equal(poseOf({ ...model('Codex', 'Codex dropped out'), out: true }), 'asleep');
  assert.equal(poseOf(model('Grok', 'Grok', 'juggling')), 'sitting');
  assert.equal(doing(model('Grok', 'Grok')), 'Grok', 'never empty');
});

test('they take turns, and never throw at one asleep', () => {
  const row: { pose: Pose }[] = [{ pose: 'arguing' }, { pose: 'asleep' }, { pose: 'arguing' }];
  for (let beat = 0; beat < 6; beat++) {
    const start = beat * 1.5;
    const speaker = beat % 2 === 0 ? 0 : 2;
    const talks = scene(row, start + 0.01);
    assert.equal(talks.talking, speaker);
    assert.equal(talks.bears[speaker]!.picture, 'talking');
    assert.equal(talks.plane, undefined, 'it says something first');
    const { plane } = scene(row, start + 0.7);
    assert.deepEqual([plane?.from, plane?.to], [speaker, 2 - speaker]);
    const quiet = scene(row, start + 1.4);
    assert.deepEqual([quiet.talking, quiet.plane], [undefined, undefined]);
    assert.equal(quiet.bears[1]!.dy, 0, 'asleep, it is still');
  }
  const lonely = scene([{ pose: 'arguing' }, { pose: 'asleep' }], 0.7);
  assert.deepEqual([lonely.talking, lonely.plane], [0, undefined]);
  assert.deepEqual(scene([], 3), { bears: [] });
});

test('a new pose hops once', () => {
  const at = (since?: number) => scene([{ pose: 'holding', since }], 0).bears[0]!.dy;
  assert.equal(at(), 0);
  assert.ok(at(0.17) < -8.9);
  assert.equal(at(0.4), 0);
  assert.equal(pictureOf('arguing'), 'sitting');
});

test('every bear has every picture', () => {
  const files = new Set(fs.readdirSync(new URL('../../shared/art/council/', import.meta.url)));
  for (const bear of ['claude', 'codex', 'grok', 'gemini', 'opencode', 'plain'])
    for (const picture of ['writing', 'sitting', 'talking', 'holding', 'measuring', 'judging', 'asleep']) assert.ok(files.has(`council_${bear}_${picture}.webp`), `${bear} ${picture}`);
});
