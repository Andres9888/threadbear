// The bears of a running council (council-bar.ts has the rest of it): which
// picture each one shows and where it is at each moment, as the Mac's
// (desktop/core/src/council_bar.rs) and the phones' do. How they look and
// move, on every app: docs/council-design/bears/README.md.
import type { CouncilBar } from './council-bar.ts';

export type Pose = 'writing' | 'sitting' | 'arguing' | 'holding' | 'measuring' | 'judging' | 'asleep';
export type Picture = Exclude<Pose, 'arguing'> | 'talking';
type Model = CouncilBar['models'][number];

const POSES: readonly string[] = ['writing', 'sitting', 'arguing', 'holding', 'measuring', 'judging', 'asleep'] satisfies Pose[];

// Whose bear it is: a lab with no pictures of its own gets the plain one.
export function bearOf(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes('gpt')) return 'codex';
  return ['claude', 'codex', 'grok', 'gemini', 'opencode'].find((lab) => lower.includes(lab)) ?? 'plain';
}

// The runner's word for it, or what can be told without one.
export function poseOf(m: Model): Pose {
  if (m.pose && POSES.includes(m.pose)) return m.pose as Pose;
  return m.out ? 'asleep' : m.active ? 'writing' : 'sitting';
}

// Its status without the name it starts with, for under the name.
export function doing(m: Model): string {
  return (m.status.startsWith(m.name) ? m.status.slice(m.name.length).trimStart() : '') || m.status;
}

// The models from left to right: as sent, but the chair third.
export function seated(models: Model[]): Model[] {
  const row = models.filter((m) => poseOf(m) !== 'judging');
  for (const chair of models.filter((m) => poseOf(m) === 'judging')) row.splice(2, 0, chair);
  return row;
}

export const pictureOf = (pose: Pose): Picture => (pose === 'arguing' ? 'sitting' : pose);

const BEAT = 1.5;
const TALKS = 1.05;
const MOUTH = 0.15;
const THROWN = 0.42;
const LANDS = 1.04;

type Moved = { picture: Picture; dx: number; dy: number };
// `along`: how far across it is, 0 to 1. `lift`: how far over the straight
// line there. `turn`: in degrees, flying right.
type Plane = { from: number; to: number; along: number; lift: number; turn: number };
export type Scene = { bears: Moved[]; talking?: number; plane?: Plane };

// A hop `at` seconds into it: up and down once, 0 before and after.
const hop = (at: number, high: number, long: number) => (at >= 0 && at < long ? -high * Math.sin((at / long) * Math.PI) : 0);

// The row at `t` seconds: each bear's pose and how long it's been in it
// (none from the start, which hops nothing).
export function scene(row: { pose: Pose; since?: number }[], t: number): Scene {
  const arguing = row.flatMap((b, i) => (b.pose === 'arguing' ? [i] : []));
  const beat = Math.floor(t / BEAT);
  const into = t - beat * BEAT;
  const speaker = arguing[beat % arguing.length];
  const others = row.flatMap((b, i) => (i !== speaker && b.pose !== 'asleep' ? [i] : []));
  const target = speaker === undefined ? undefined : others[beat % others.length];
  const bears = row.map(({ pose, since }, i): Moved => {
    let dx = pose === 'writing' ? 0.7 * Math.sin(13 * t + 2 * i) : 0;
    let dy = pose === 'asleep' ? 0 : pose === 'writing' ? 0.9 * Math.sin(9 * t + i) : 1.1 * Math.sin(1.9 * t + 1.7 * i);
    if (pose === 'judging') dy += hop(t % 1.7, 5, 0.2);
    if (since !== undefined) dy += hop(since, 9, 0.34);
    if (target === i) dy += hop(into - LANDS, 7, 0.26);
    const open = speaker === i && into < TALKS && Math.floor(into / MOUTH) % 2 === 0;
    if (open) dx = 0;
    return { picture: open ? 'talking' : pictureOf(pose), dx, dy };
  });
  const along = (into - THROWN) / (LANDS - THROWN);
  return {
    bears,
    ...(speaker !== undefined && into < TALKS ? { talking: speaker } : {}),
    ...(speaker !== undefined && target !== undefined && along >= 0 && along < 1
      ? { plane: { from: speaker, to: target, along, lift: 37 * 4 * along * (1 - along), turn: -18 + 50 * along } }
      : {}),
  };
}
