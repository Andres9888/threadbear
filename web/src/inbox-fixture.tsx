// The signed-in website on sample threads and tasks with no backend
// (web/inbox-fixture.html), for checking tasks in the Inbox: their rows, the
// counts, a tick and the link to the Tasks page. A pretend client answers the
// queries below and nothing else (the rest stay loading). ?dark=1 for the
// dark look, ?refuse=1 to refuse a tick, ?few=1 for three tasks, ?off=1 for
// no view ticked for the Inbox, ?quiet=1 for no threads in it. Searching for
// "walnut" finds two threads by name and four by a message, anything else but
// "dentist" nothing; ?old=1 has a backend from before a search said where,
// and fixture.connect(false) in the console loses the connection. ?at=<seq>&q=<words>
// opens a long thread at a message, by the address the app itself uses: 2100
// near the end, 2185 a tool call in folded work, 900 some pages back, 20 past
// where it stops, 1500 one that's gone, 2201 one with no line of its own, 2301
// a reply the agent woke up for, 2321 a draft sent back edited, 2381 a
// schedule's message. In the console, fixture.reply() adds a new reply to it
// (fixture.reply(45) that many at once) and fixture.fail() makes the next page
// asked for fail; ?slow=1 makes each page take a second.
// ?council=<stage> has a council running in "Speed up the search", with
// ?four=1 for four models. Dev only.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ConvexProvider, type ConvexReactClient } from 'convex/react';
import { getFunctionName, type FunctionReference } from 'convex/server';
import { App } from './App';
import { messagePath } from './route-path';
import type { ProjectTask, TaskState } from './project-tasks';
import './styles.css';

const params = new URLSearchParams(location.search);
const on = (name: string) => params.get(name) === '1';
if (on('dark')) document.documentElement.dataset.theme = 'dark';
// What the sign-in would have kept (token.ts), for this dev server's address only.
localStorage.setItem('threadbear.token', 'fixture');

const day = (days: number) => {
  const d = new Date(Date.now() + days * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
let number = 40;
const task = (title: string, over: Partial<ProjectTask> = {}): ProjectTask => {
  number += 1;
  return { id: `t_${number}`, number, type: 'task', title, state: 'todo', projectId: 'p_app', threadIds: [], order: number, rev: 1, by: 'you', ...over };
};
let tasks = [
  task('Book the car in for a service', { projectId: 'unfiled', due: day(0) }),
  task('Renew the domain for the blog before it lapses at the end of the month', { projectId: 'p_site', priority: 'urgent', due: day(-3) }),
  task('Make uploads resume after a crash', { state: 'doing', priority: 'high', threadIds: ['th1'] }),
  task('Pick a sidebar layout for tasks', { type: 'question', priority: 'high', projectIds: ['p_app', 'p_site'] }),
  task('Compare SQLite and plain files', { priority: 'high', due: day(3) }),
  task('Post the presents', { projectId: 'unfiled', priority: 'high', due: day(12) }),
  task('Fix the sync bug', { state: 'waiting', priority: 'high' }),
  task('Write the release notes', { projectId: 'p_site', priority: 'high' }),
  task('Tidy the old screenshots', { priority: 'low' }),
];
if (on('few')) tasks = tasks.slice(0, 3);

const thread = (threadId: string, title: string, minutesAgo: number, over: object = {}) => ({
  threadId, title, preview: '', cwd: '/code/uploader', runnerId: 'mac', status: 'idle', needsYou: false, unread: false, lastActivityMs: Date.now() - minutesAgo * 60_000, projects: [{ id: 'p_app', title: 'Uploader' }], ...over,
});
const council = (stage: string) => ({
  stage,
  startedAt: new Date(Date.now() - 7 * 60_000).toISOString(),
  ...(stage === 'chair' ? {} : { canFinish: true }),
  models: [
    ...(stage === 'chair' ? [{ name: 'Claude', status: 'Claude deciding', active: true, pose: 'judging' }] : []),
    ...['Claude', 'Codex', 'Grok', ...(on('four') ? ['Gemini'] : [])].map((name, i) => ({
      name,
      ...({
        alone: i === 1 ? { status: `${name} has an answer`, pose: 'sitting' } : { status: `${name} writing its answer`, pose: 'writing', active: true },
        measuring: i === 0 ? { status: `${name} running Evidence 1`, pose: 'measuring', active: true } : { status: `${name} waiting to attack`, pose: 'sitting' },
        attacks: i === 2 ? { status: `${name} ran short`, pose: 'asleep', out: true } : { status: `${name} attacking the others' claims`, pose: 'arguing', active: true },
        chair: { status: `${name} held its position`, pose: 'holding' },
      }[stage] ?? { status: name }),
    })),
  ],
});
const threads = [
  ...(on('quiet') ? [] : [
    thread('th1', 'Uploads that survive a crash', 4, { needsYou: true, unread: true }),
    thread('th2', 'Why the thumbnails are blurry', 50, { unread: true }),
    thread('th3', 'Tidy the settings page', 300),
  ]),
  thread('th4', 'Speed up the search', 1, { status: 'running', working: 'Reading the index code', ...(params.get('council') ? { council: council(params.get('council')!) } : {}) }),
];

// What phone:search finds for "walnut": the last by its name, the rest only by
// a message. All of them open on the long thread below.
const hit = (seq: number, who: string | undefined, line: string) => (on('old') ? {} : { hit: { seq, line, ...(who ? { who } : {}), at: at(seq) } });
const said = () => [
  { ...threads.find((t) => t.threadId === 'long')!, ...hit(2100, 'agent', 'Two walnut offcuts are left over from shelf 210, so it can be walnut as well. The first pass is done. The boards are cut to length and the shelf sits level, so what is left is the sanding…') },
  thread('s1', 'Measure up for <b>Friday</b>', 60 * 24 * 9, { waitState: 'done', ...hit(2101, 'you', 'Will the walnut offcuts do for the second shelf?') }),
  thread('s2', 'Plan the week off', 60 * 30, { waitState: 'hibernating', snoozedUntil: new Date(Date.now() + 3 * 86_400_000).toISOString(), ...hit(2185, 'tool', 'Bash: grep -n "walnut" cutting-list.md orders/2026/timber-yard-and-everything-else-that-was-bought-for-the-shelves.md') }),
  thread('s4', 'Glue the frame', 60 * 24 * 150, { waitState: 'archived', archivedAt: '2026-08-01T00:00:00Z', cwd: '/code/workshop', projects: undefined, ...hit(900, 'agent', '…to the timber yard and back before noon, <i>with</i> the walnuts, a WALNUT board and the chestnut…') }),
  thread('s3', 'Timber order: oak and walnut', 60 * 24 * 200, { waitState: 'archived', archivedAt: '2026-06-01T00:00:00Z' }),
];

// A long thread, for opening at a message: question, work, answer, over and over.
const LONG = 2400;
const at = (seq: number) => new Date(Date.now() - (LONG - seq) * 90_000).toISOString();
const body = [
  'The first pass is done. The boards are cut to length and the shelf sits level, so what is left is the sanding and one more coat.',
  'I moved the pins up by a hole. It holds the taller boxes now, and nothing else had to change.',
  'Both came out the same. I kept the second, as it leaves less to tidy up afterwards.',
];
// The rows that aren't a question, its work or its answer.
const wokeUp = { role: 'assistant', summary: true, turn: 'woke', wokeBy: [{ kind: 'agent', description: 'Glue the frame' }] };
const others: Record<number, object> = {
  2201: { role: 'note', text: 'Woke up for a reply.' },
  2202: { role: 'note', text: 'A reply came in.', reply: { from: 'Sam', app: 'Slack', text: 'The offcuts are in the shed.' } },
  2301: { ...wokeUp, text: `${Array.from({ length: 12 }, (_, i) => body[i % 3]).join('\n\n')}\n\nThe walnut frame is glued.` },
  2321: { text: 'I edited your draft. Use my version below exactly as it is, not yours:\n\n```email\nHello,\n\nCould you keep two walnut boards for me?\n```' },
  2381: { origin: 'schedule', text: `[Scheduled: "Check the glue", every day at 9 am]\n${Array.from({ length: 24 }, (_, i) => body[i % 3]).join('\n\n')}\n\nThen oil the walnut.` },
};
const longThread = Array.from({ length: LONG }, (_, i) => i + 1)
  .filter((seq) => seq !== 1500)
  .map((seq) => {
    const row = { seq, at: at(seq), turn: `turn${Math.floor((seq - 1) / 10)}` };
    const step = seq % 10;
    if (others[seq]) return { ...row, role: 'user', ...others[seq] };
    if (step === 1) return { ...row, role: 'user', text: seq === 2101 ? 'Will the **walnut** offcuts do for the second shelf?' : `What about shelf ${Math.ceil(seq / 10)}?` };
    if (step === 0) return { ...row, role: 'assistant', summary: true, text: seq % 100 === 0 ? `Two walnut offcuts are left over from shelf ${seq / 10}, so it can be **walnut** as well.\n\n${body[0]}\n\n- Walnut for the top\n- Oak for the sides` : `${body[seq % 3]}\n\n${body[(seq + 1) % 3]}` };
    return { ...row, role: 'tool', toolKind: step % 2 ? 'command' : 'read', text: seq === 2185 ? 'Bash: grep -n "walnut" cutting-list.md orders/2026/timber-yard-and-everything-else-that-was-bought-for-the-shelves.md' : `Read plans/shelf-${Math.ceil(seq / 10)}/step-${step}.md` };
  });
threads.push(thread('long', 'Build the shelves', 2), ...(on('quiet') ? [] : [thread('th5', 'Oil the Walnut table', 90, { waitState: 'done' })]));
const page = ({ beforeSeq = Infinity, limit = 30 }: { beforeSeq?: number; limit?: number }) => {
  const older = longThread.filter((m) => m.seq < beforeSeq);
  return { messages: older.slice(-limit), hasMore: older.length > limit };
};
if (params.has('at')) {
  history.replaceState(null, '', messagePath('long', Number(params.get('at')), params.get('q') ?? undefined));
  // route.ts has already read the address by now.
  dispatchEvent(new PopStateEvent('popstate'));
}

const either = { any: [{ field: 'due', op: 'is', values: ['overdue', 'today'] }, { field: 'priority', op: 'is', values: ['urgent', 'high'] }] };
const answers: Record<string, () => unknown> = {
  'phone:me': () => ({ id: 'fixture', apiVersion: on('old') ? 184 : 190 }),
  'phone:threadsAt': () => ({ at: Date.now(), rows: threads }),
  'phone:threadsSince': () => ({ rows: [], gone: [] }),
  'phone:counts': () => ({ hibernating: 0, den: 0 }),
  'phone:wakes': () => [],
  'phone:threads': () => [],
  'phone:images': () => [],
  'phone:runners': () => [{ runnerId: 'mac', name: 'studio', lastSeenAt: Date.now(), main: true, taskWorkspace: true, taskBadges: [] }],
  'phone:projects': () => [{ runnerId: 'mac', id: 'p_app', title: 'Uploader' }, { runnerId: 'mac', id: 'p_site', title: 'Website' }],
  'phone:allTasks': () => tasks,
  'phone:taskActivity': () => ({ items: [] }),
  // Two views that share tasks, so each has to be listed once.
  'phone:userPrefs': () => ({
    taskViews: [
      { id: 'v_now', name: 'Due now', filter: { all: [either] }, ...(on('off') ? {} : { inbox: true }) },
      { id: 'v_high', name: 'High', filter: { all: [{ field: 'priority', op: 'is', values: ['high'] }] }, ...(on('off') ? {} : { inbox: true }) },
      { id: 'v_low', name: 'Low', filter: { all: [{ field: 'priority', op: 'is', values: ['low'] }] } },
    ],
    revs: { taskViews: 1 },
  }),
};

// Each answer is kept until something changes, as a query's result must be the
// same object between renders.
const kept = new Map<string, unknown>();
const tail = () => page({});
const listeners = new Set<() => void>();
let failing = false;
let connected = true;
const connections = new Set<(c: { isWebSocketConnected: boolean }) => void>();
const client = {
  watchQuery: (query: FunctionReference<'query'>, args: { threadId?: string }) => ({
    onUpdate: (update: () => void) => {
      listeners.add(update);
      return () => listeners.delete(update);
    },
    localQueryResult: () => {
      const name = getFunctionName(query);
      const key = `${name} ${args?.threadId ?? ''}`;
      if (!kept.has(key)) kept.set(key, name === 'phone:threadRow' ? { ...[...threads, ...said()].find((x) => x.threadId === args.threadId), hit: undefined, view: 'inbox' } : name === 'phone:messages' ? (args.threadId === 'long' || args.threadId?.startsWith('s') ? tail() : { messages: [], hasMore: false }) : answers[name]?.());
      return kept.get(key);
    },
    journal: () => undefined,
  }),
  query: async (query: FunctionReference<'query'>, args: { text?: string; why?: boolean; beforeSeq?: number; limit?: number }) => {
    const name = getFunctionName(query);
    if (name === 'phone:me') return answers[name]!();
    await new Promise((r) => setTimeout(r, on('slow') ? 1000 : 400));
    if (name === 'phone:messages') {
      if (!failing) return page(args);
      failing = false;
      throw new Error('the page could not be read');
    }
    console.info(`asked ${name} ${JSON.stringify(args)}`);
    if (args.why && on('old')) throw new Error('ArgumentValidationError: Object contains extra field `why`');
    return name === 'phone:search' && args.text && 'walnut'.startsWith(args.text.split(' ').at(-1)!) ? said() : [];
  },
  mutation: async (mutation: FunctionReference<'mutation'>, args: { taskId?: string; state?: TaskState }) => {
    await new Promise((r) => setTimeout(r, 600));
    if (getFunctionName(mutation) !== 'phone:setTaskState') return undefined;
    if (on('refuse')) throw new Error('the backend refused it');
    tasks = tasks.map((t) => (t.id === args.taskId ? { ...t, state: args.state!, rev: t.rev + 1 } : t));
    kept.delete('phone:allTasks ');
    listeners.forEach((l) => l());
    return 2;
  },
  connectionState: () => ({ isWebSocketConnected: connected }),
  subscribeToConnectionState: (told: (c: { isWebSocketConnected: boolean }) => void) => {
    connections.add(told);
    return () => connections.delete(told);
  },
} as unknown as ConvexReactClient;

Object.assign(window, {
  fixture: {
    fail: () => {
      failing = true;
    },
    connect: (on: boolean) => {
      connected = on;
      connections.forEach((told) => told({ isWebSocketConnected: on }));
    },
    reply: (count = 1) => {
      for (let i = 0; i < count; i++) {
        const seq = longThread.at(-1)!.seq + 1;
        longThread.push({ seq, at: new Date().toISOString(), turn: 'new', role: 'assistant', text: `${body[seq % 3]}\n\n${body[(seq + 1) % 3]}` });
      }
      kept.delete('phone:messages long');
      listeners.forEach((l) => l());
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConvexProvider client={client}>
      <App />
    </ConvexProvider>
  </StrictMode>,
);
