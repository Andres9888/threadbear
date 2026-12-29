// Days as text ("2026-12-25"), for a saved view's date ops (task-views.ts)
// and the month calendar that picks one (day-calendar.tsx): reading and
// moving them, the calendar's weeks and quick picks, and how a chip says
// them, and the day a due time falls on. Now is always passed in. No React, so
// the tests run it bare: node --test web/src/days.test.ts
export const DAY_MS = 86_400_000;

// Days since 1970-01-01, a month or day past its end rolling over. (Not
// Date.UTC, which reads years up to 99 as 1900 and after.)
export function dayNumber(year: number, month: number, day: number): number {
  const at = new Date(0);
  at.setUTCFullYear(year, month - 1, day);
  return Math.floor(at.getTime() / DAY_MS);
}

// "YYYY-MM-DD" as a day number, undefined when it isn't a real day.
export function findPlainDay(text: string): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const day = dayNumber(y, mo, d);
  const at = new Date(day * DAY_MS);
  return at.getUTCFullYear() === y && at.getUTCMonth() === mo - 1 && at.getUTCDate() === d ? day : undefined;
}

// How far into its week a day number is, Monday 0 to Sunday 6.
export const countFromMonday = (day: number) => (((day + 3) % 7) + 7) % 7;

const FIRST = dayNumber(0, 1, 1);
const LAST = dayNumber(9999, 12, 31);

// A day number as text, kept to the years four digits can say.
export const writeDay = (day: number) => new Date(Math.min(LAST, Math.max(FIRST, day)) * DAY_MS).toISOString().slice(0, 10);

const readParts = (day: string) => day.split('-').map(Number) as [number, number, number];
const numberOf = (day: string) => dayNumber(...readParts(day));

export const addDays = (day: string, by: number) => writeDay(numberOf(day) + by);

// The same day another month, or that month's last when it's shorter.
export function addMonths(day: string, by: number): string {
  const [y, m, d] = readParts(day);
  const last = dayNumber(y, m + by + 1, 0);
  return writeDay(Math.min(dayNumber(y, m + by, 1) + d - 1, last));
}

export const getMonday = (day: string) => addDays(day, -countFromMonday(numberOf(day)));

export const isSameMonth = (a: string, b: string) => a.slice(0, 7) === b.slice(0, 7);

// The six weeks a month's page shows, Monday first, with the days either
// side that fill them: always six, so the page keeps its height. A day
// outside the years four digits can say is a gap.
export function listWeeks(day: string): (string | undefined)[][] {
  const first = numberOf(`${day.slice(0, 8)}01`);
  const start = first - countFromMonday(first);
  return Array.from({ length: 6 }, (_, week) =>
    Array.from({ length: 7 }, (_, n) => {
      const at = start + week * 7 + n;
      return at < FIRST || at > LAST ? undefined : writeDay(at);
    }),
  );
}

// The day it is in this browser at `nowMs`.
export function getToday(nowMs: number): string {
  const at = new Date(nowMs);
  return writeDay(dayNumber(at.getFullYear(), at.getMonth() + 1, at.getDate()));
}

// The calendar's quick picks, as the Mac's DuePreset
// (desktop/core/src/task_capture.rs): the weekend and next week are the
// coming Saturday and Monday, never today.
export function listQuickDays(today: string): { label: string; day: string }[] {
  const ahead = (weekday: number) => addDays(today, (weekday - countFromMonday(numberOf(today)) + 7) % 7 || 7);
  const [y, m] = readParts(today);
  return [
    { label: 'Today', day: today },
    { label: 'Tomorrow', day: addDays(today, 1) },
    { label: 'This weekend', day: ahead(5) },
    { label: 'Next week', day: ahead(0) },
    { label: 'In 2 weeks', day: addDays(today, 14) },
    { label: 'End of month', day: writeDay(dayNumber(y, m + 1, 0)) },
  ];
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

// "December 2026", over the calendar.
export function nameMonth(day: string): string {
  const [y, m] = readParts(day);
  return `${MONTHS[m - 1]} ${y}`;
}

// "Friday 25 December 2026", for a day's tooltip.
export function nameDay(day: string): string {
  return `${WEEKDAYS[countFromMonday(numberOf(day))]} ${readParts(day)[2]} ${nameMonth(day)}`;
}

// "25 Dec", with the year when it isn't today's: "25 Dec 2027".
export function describeDay(day: string, today: string): string {
  const [y, m, d] = readParts(day);
  return `${d} ${MONTHS[m - 1].slice(0, 3)}${y === readParts(today)[0] ? '' : ` ${y}`}`;
}

// A date op's days: one, or "25 Dec – 31 Dec" (one when both are the same).
export function describeDays(days: string[], today: string): string {
  return [...new Set(days)].map((day) => describeDay(day, today)).join(' – ');
}

// A due day in the Tasks table, as the Mac's due_label: "Today", "Tomorrow",
// else "Fri 25 Dec". Undefined when it isn't a real day.
export function sayDay(day: string, today: string): string | undefined {
  const at = findPlainDay(day);
  if (at === undefined) return undefined;
  if (day === today) return 'Today';
  if (day === addDays(today, 1)) return 'Tomorrow';
  const [, m, d] = readParts(day);
  return `${WEEKDAYS[countFromMonday(at)].slice(0, 3)} ${d} ${MONTHS[m - 1].slice(0, 3)}`;
}

// When matching happens: now, and the offset from UTC that turns a time into
// a local day, as the Mac's Clock.
export type ViewClock = { nowMs: number; offsetMinutes: number };

// The browser's clock for matching: now, and the local offset from UTC then.
export function getViewClock(nowMs: number): ViewClock {
  return { nowMs, offsetMinutes: -new Date(nowMs).getTimezoneOffset() || 0 };
}

export const dayOfMs = (ms: number, clock: ViewClock) => Math.floor((ms + clock.offsetMinutes * 60_000) / DAY_MS);

// The day a task is due where the clock is, as the Mac's due_day: a time
// with an offset (RFC 3339) is the local day it falls on, anything else the
// day its first ten letters say.
export function findDueDay(due: string, clock: ViewClock): number | undefined {
  const m = /^(\d{4}-\d{2}-\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?([Zz]|([+-])(\d{2}):(\d{2}))$/.exec(due);
  if (m) {
    const day = findPlainDay(m[1]);
    const [h, mi, s] = [Number(m[2]), Number(m[3]), Number(m[4])];
    if (day !== undefined && h < 24 && mi < 60 && s <= 60 && (m[6] === undefined || (Number(m[7]) < 24 && Number(m[8]) < 60))) {
      const offset = m[6] === undefined ? 0 : (m[6] === '-' ? -1 : 1) * (Number(m[7]) * 60 + Number(m[8]));
      const fraction = /\.(\d{1,3})/.exec(due.slice(19))?.[1] ?? '';
      const ms = day * DAY_MS + ((h * 60 + mi - offset) * 60 + Math.min(s, 59)) * 1000 + Number(fraction.padEnd(3, '0'));
      return dayOfMs(ms, clock);
    }
  }
  return findPlainDay(due.slice(0, 10));
}
