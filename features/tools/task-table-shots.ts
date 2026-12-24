// Pictures of the Tasks page's table (task #181), on the mock runner with a
// few more tasks than the demo has, for putting beside the design's sketch:
//
//   desktop/scripts/remote.sh tinker-desk --desk -- bash -c 'cd desktop && cargo build -p threadbear-gpui --features automation && cd ../features && node tools/task-table-shots.ts /tmp/task-table'
//
// Writes 01-table.png to 08-light.png. Everything goes through the app's
// automation commands, none through the real pointer.
import fs from 'node:fs';
import path from 'node:path';
import { GpuiDriver } from '../support/gpui.ts';
import { sleep } from '../support/driver.ts';
import { ensurePerfLock } from './perf-lock.ts';

await ensurePerfLock();

const [outArg] = process.argv.slice(2);
if (!outArg) throw new Error('usage: task-table-shots.ts <out folder>');
const out = path.resolve(outArg);
fs.mkdirSync(out, { recursive: true });
process.env.TB_MOCK_TASK_WORKSPACE = '1';

const THREADBEAR = 'p_3b1d9e20';
function localDay(days: number): string {
  const d = new Date(Date.now() + days * 86400000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
// Saved through the New task box, then filled in as the small model would.
const added: [string, Record<string, unknown>][] = [
  ['Plant lettuce seeds in the beds outside', { priority: 'high', tags: ['weekend'], projectIds: [], due: localDay(-2) }],
  ['Go into Jaycar for the gift', { priority: 'medium', tags: ['weekend'], projectIds: [], due: localDay(-1) }],
  ['Get the bike brakes fixed', { priority: 'high', tags: ['weekend'], projectIds: [], due: localDay(0) }],
  ['Export the walkthrough video', { priority: 'medium', tags: ['video'], projectIds: [THREADBEAR], due: localDay(0) }],
  ['Book the car in for a service', { priority: 'low', tags: ['weekday'], projectIds: [], due: localDay(0), list: 'Backlog' }],
  ['Renew the domain for the blog', { priority: 'urgent', projectIds: [], list: 'Up next' }],
];

const app = new GpuiDriver();
async function until(what: string, ok: () => Promise<boolean>, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await ok()) return;
    await sleep(100);
  }
  throw new Error(`waited for ${what}`);
}
async function labels(): Promise<string[]> {
  return (JSON.parse(await app.do({ cmd: 'labels' })) as { label: string }[]).map((l) => l.label);
}
async function press(tip: string) {
  await until(`"${tip}"`, async () => (await labels()).includes(tip));
  await app.do({ cmd: 'click', tip });
  await sleep(400);
}
async function shot(name: string, offControls = true) {
  // Off every control, so a click's tooltip doesn't sit in the picture.
  if (offControls) await app.do({ cmd: 'pointer-move', x: 1000, y: 60 });
  await sleep(800);
  const file = path.join(out, name);
  await app.saveWindowShot(file);
  console.log(`saved ${file}`);
}
async function type(text: string) {
  await app.do({ cmd: 'type', text, here: true });
}

await app.start();
try {
  await app.do({ cmd: 'appearance', mode: 'dark' });
  // Wide enough for every column.
  await app.do({ cmd: 'resize', w: 1900, h: 900 });
  await app.do({ cmd: 'menu-item', title: 'Hide Panels' });
  await until('Tasks in the activity bar', async () => (await app.dump()).rails?.activity.some((b) => b.title === 'Tasks') ?? false, 30_000);
  await app.do({ cmd: 'click', tip: 'Tasks' });
  await sleep(600);
  for (const [title] of added) {
    await press('New task from anywhere');
    await type(title);
    await app.do({ cmd: 'return' });
    await sleep(500);
  }
  for (const [title, fields] of added) {
    await app.do({ cmd: 'mock', method: 'taskAutoFilled', params: { title, fields } });
  }

  await shot('01-table.png');
  await press('Sort by due date, soonest first');
  await shot('02-due.png');
  await press('Sort by due date, latest first');
  await shot('03-due-latest.png');
  await press('Sort by tags, A to Z');
  await shot('04-tags-tip.png', false);
  await press('Show subtasks of Make uploads resume after a crash');
  await press('Group tasks');
  await app.do({ cmd: 'menu-popover', click: 'Status' });
  await sleep(400);
  await shot('05-grouped.png');
  await press('Show in columns');
  await shot('06-columns.png');
  await press('Show as a table');

  // Narrow: a small window with the task drawer open.
  // Tall enough that the row is drawn, so it can be pressed.
  await press('Group tasks');
  await app.do({ cmd: 'menu-popover', click: 'No grouping' });
  await app.do({ cmd: 'resize', w: 1180, h: 900 });
  await press('Open task Get the bike brakes fixed');
  await shot('07-narrow.png');
  await press('Close task details (Esc)');
  await app.do({ cmd: 'resize', w: 1900, h: 900 });

  await app.do({ cmd: 'appearance', mode: 'light' });
  await shot('08-light.png');
} finally {
  await app.stop();
}
