// What a plugin's author says about it for its page (docs/protocol/plugins.md,
// "The page"): screenshots, what it's for, how it's used and how it works, an
// icon, and made-up rows for its panel. Read as data and never a reason to refuse the plugin: a part that
// can't be used is left out, and `tb plugin check` says why.
//
// None of it is on the list you approve. That's Threadbear's own words, from
// what the plugin does (plugin-ui.ts).
import fs from 'node:fs';
import path from 'node:path';
import { imageBudget } from './image-budget.ts';
import { badgeCount, panelItem, summaryText } from './patches.ts';
import { shownLine, type PluginUi } from './plugin-ui.ts';
import type { PanelItem } from './protocol.ts';

const MAX_PAGE_BYTES = 64 * 1024;
const ABOUT_MAX = 600;
const USE_MAX = 3;
const USE_TEXT_MAX = 140;
const HOW_MAX = 3;
const HOW_TEXT_MAX = 400;
const PICTURES_MAX = 4;
const PICTURE_NAME = /\.(?:png|jpe?g|webp)$/i;
const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const SAMPLE_ROWS = 8;
const SAMPLES_MAX = 4;

const PAGE_COLORS = ['blue', 'green', 'orange', 'pink', 'purple', 'red', 'teal', 'grey'] as const;
type PageColor = (typeof PAGE_COLORS)[number];

const ICON_RE = /^[a-z0-9][a-z0-9.]{0,79}$/;
// The icon is beside the name on the sheet you approve, where a tick, a shield
// or a padlock would look like Threadbear vouching for it, and its own marks
// (`task.done`, `bear.plus`) like it came from Threadbear.
const VOUCHES = /^(?:checkmark|shield|seal|rosette|medal|lock|exclamationmark|xmark|hand\.raised|questionmark|task|bear)(?:\.|$)|\.(?:shield|seal)(?:\.|$)|\.badge\.(?:checkmark|shield)/;

type PageSample = { panel: string; title: string; icon?: string; badge?: number; summary?: string; items: PanelItem[] };
type PagePicture = { path: string; width: number; height: number; text: string };
export type PluginPage = {
  icon?: string;
  color?: PageColor;
  about?: string;
  pictures?: PagePicture[];
  use?: { icon?: string; text: string }[];
  how?: string[];
  sample?: PageSample[];
};

type ReadFile = (rel: string) => { bytes: Buffer } | { error: string };
/** Where a file of the plugin's is on this computer. Nothing for a name that isn't one in its folder. */
type PathOf = (rel: string) => string | undefined;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// Why an icon can't be used, if it can't.
function iconProblem(icon: unknown): string | undefined {
  if (typeof icon !== 'string' || !ICON_RE.test(icon)) return 'icon is a symbol\'s name, like "clock"';
  return VOUCHES.test(icon) ? "icon can't be a tick, a cross, a warning, a shield, a padlock or one of Threadbear's own marks, which would look like Threadbear vouching for it" : undefined;
}

/**
 * The page file `section` names, held to what a page can have, and what's
 * wrong with it. Without `pathOf` (one from the directory, whose files aren't
 * here) it has no pictures, and that's nothing wrong.
 */
export function readPluginPage(section: unknown, ui: PluginUi | undefined, readFile: ReadFile, pathOf?: PathOf): { page?: PluginPage; problems: string[] } {
  if (!isObject(section) || section.page === undefined) return { problems: [] };
  const wrong = (why: string) => ({ problems: [`Its page isn't shown: ${why}.`] });
  if (typeof section.page !== 'string' || !section.page) return wrong('"page" is a file in the plugin');
  const file = readFile(section.page);
  if ('error' in file) return wrong(`${section.page} ${file.error}`);
  if (file.bytes.length > MAX_PAGE_BYTES) return wrong(`${section.page} is over ${MAX_PAGE_BYTES / 1024} KB`);
  let raw: unknown;
  try {
    raw = JSON.parse(file.bytes.toString('utf8'));
  } catch (e) {
    return wrong(`${section.page} isn't valid JSON (${(e as Error).message})`);
  }
  if (!isObject(raw)) return wrong(`${section.page} isn't an object`);

  const problems: string[] = [];
  const left = (what: string) => void problems.push(`On its page, ${what}.`);
  const page: PluginPage = {};
  if (raw.icon !== undefined) {
    const bad = iconProblem(raw.icon);
    if (bad) left(bad);
    else page.icon = raw.icon as string;
  }
  if (raw.color !== undefined) {
    const color = PAGE_COLORS.find((c) => c === raw.color);
    if (color) page.color = color;
    else left(`color is one of ${PAGE_COLORS.join(', ')}`);
  }
  const about = shownLine(raw.about, ABOUT_MAX + 1);
  if (about) {
    page.about = about.slice(0, ABOUT_MAX);
    if (about.length > ABOUT_MAX) left(`about is cut at ${ABOUT_MAX} characters`);
  } else if (raw.about !== undefined) left('about is a paragraph of text');
  if (raw.use !== undefined) {
    if (!Array.isArray(raw.use)) left('use is a list');
    else {
      if (raw.use.length > USE_MAX) left(`use has over ${USE_MAX} lines, and only the first ${USE_MAX} are shown`);
      const use = (raw.use as unknown[]).slice(0, USE_MAX).flatMap((u) => {
        const text = isObject(u) ? shownLine(u.text, USE_TEXT_MAX) : undefined;
        if (!text) return left('each line of use needs its text'), [];
        const icon = (u as { icon?: unknown }).icon;
        const bad = icon === undefined ? undefined : iconProblem(icon);
        if (bad) left(`“${text}” has no icon: an ${bad}`);
        return [{ ...(typeof icon === 'string' && !bad ? { icon } : {}), text }];
      });
      if (use.length) page.use = use;
    }
  }
  if (raw.how !== undefined) {
    if (!Array.isArray(raw.how)) left('how is a list of paragraphs');
    else {
      if (raw.how.length > HOW_MAX) left(`how has over ${HOW_MAX} paragraphs, and only the first ${HOW_MAX} are shown`);
      const how = (raw.how as unknown[]).slice(0, HOW_MAX).flatMap((words, i) => {
        const text = shownLine(words, HOW_TEXT_MAX + 1);
        if (!text) return left('each paragraph of how is text'), [];
        if (text.length > HOW_TEXT_MAX) left(`paragraph ${i + 1} of how is cut at ${HOW_TEXT_MAX} characters`);
        return [text.slice(0, HOW_TEXT_MAX)];
      });
      if (how.length) page.how = how;
    }
  }
  if (raw.pictures !== undefined && pathOf) {
    if (!Array.isArray(raw.pictures)) left('pictures is a list');
    else {
      if (raw.pictures.length > PICTURES_MAX) left(`there are over ${PICTURES_MAX} pictures, and only the first ${PICTURES_MAX} are shown`);
      const pictures: PagePicture[] = [];
      for (const p of (raw.pictures as unknown[]).slice(0, PICTURES_MAX)) {
        const read = pictureOf(p, readFile, pathOf);
        if (typeof read === 'string') left(read);
        else if (pictures.some((had) => had.path === read.path)) left(`${path.basename(read.path)} is there twice`);
        else pictures.push(read);
      }
      if (pictures.length) page.pictures = pictures;
    }
  }
  if (raw.sample !== undefined) {
    if (!isObject(raw.sample)) left("sample gives each panel's id its rows");
    else {
      const panels = new Map((ui?.contributions ?? []).filter((c) => c.kind === 'panel').map((c) => [c.id, c]));
      const sample: PageSample[] = [];
      for (const [id, v] of Object.entries(raw.sample)) {
        const panel = panels.get(id);
        if (!panel || !isObject(v)) {
          left(`sample has "${shownLine(id, 40) ?? '?'}", which isn't one of its panels`);
          continue;
        }
        if (sample.length === SAMPLES_MAX) break;
        const items = (Array.isArray(v.items) ? (v.items as unknown[]) : []).slice(0, SAMPLE_ROWS).flatMap((r) => sampleRow(r) ?? []);
        const summary = summaryText(v.summary)?.split('\n').map((l) => shownLine(l, 120)).filter(Boolean).join('\n');
        const badge = badgeCount(v.badge);
        if (!items.length && !summary) left(`the sample for "${id}" has no rows`);
        else sample.push({ panel: id, title: panel.title, ...(panel.icon ? { icon: panel.icon } : {}), ...(badge ? { badge } : {}), ...(summary ? { summary } : {}), items });
      }
      if (sample.length) page.sample = sample;
    }
  }
  return Object.keys(page).length ? { page, problems } : { problems };
}

// A screenshot, or why it isn't shown. It's never decoded here: the app does
// that, within its own limits (fit_picture.rs).
function pictureOf(raw: unknown, readFile: ReadFile, pathOf: PathOf): PagePicture | string {
  if (!isObject(raw) || typeof raw.file !== 'string' || !raw.file) return 'each picture names its file';
  const name = shownLine(raw.file, 80) ?? '?';
  const text = shownLine(raw.text, USE_TEXT_MAX);
  if (!text) return `${name} needs its text, for what it shows`;
  // The app opens a file as a picture by its name.
  if (!PICTURE_NAME.test(raw.file)) return `${name} isn't named as a .png, .jpg or .webp`;
  const at = pathOf(raw.file);
  // Not so much as looked at: it could be on a disk that never answers.
  if (!at) return `${name} isn't a path in the plugin`;
  const size = sizeOf(raw.file, at, readFile);
  return typeof size === 'string' ? `${name} ${size}` : { path: at, ...size, text };
}

// What was found in each file, by what it was then, so the list doesn't read
// every plugin's pictures again each time it's asked for. By the name it was
// asked for too: one plugin's own file isn't another's to show.
type Size = { width: number; height: number };
const SEEN_MAX = 500;
const seen = new Map<string, { stamp: string; found: Size | string }>();

function sizeOf(rel: string, at: string, readFile: ReadFile): Size | string {
  const key = `${rel}\n${at}`;
  let stamp = '';
  try {
    const st = fs.lstatSync(at);
    stamp = [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join(' ');
    const had = seen.get(key);
    if (had?.stamp === stamp) return had.found;
  } catch {
    // Not there: readFile says so.
  }
  const file = readFile(rel);
  let found: Size | string;
  if ('error' in file) found = file.error;
  else {
    const image = imageBudget(file.bytes);
    if (!image || !PICTURE_TYPES.includes(image.mediaType)) found = "isn't a PNG, JPEG or WebP picture of at most 16 million pixels, and 8,192 on a side";
    else if (image.decodedPixels !== image.width * image.height) found = 'moves, and only a still picture is shown';
    else found = { width: image.width, height: image.height };
  }
  if (seen.size >= SEEN_MAX) seen.clear();
  if (stamp) seen.set(key, { stamp, found });
  return found;
}

// A made-up row: as a panel's (readAnswer), but it goes nowhere when clicked.
function sampleRow(raw: unknown): PanelItem | undefined {
  const read = panelItem(raw);
  const title = read && shownLine(read.title, 300);
  if (!title) return undefined;
  const item: PanelItem = { title };
  for (const [k, max] of [['detail', 200], ['section', 80], ['trailing', 24]] as const) {
    const s = shownLine(read[k], max);
    if (s) item[k] = s;
  }
  if (read.icon && ICON_RE.test(read.icon)) item.icon = read.icon;
  if (read.tone) item.tone = read.tone;
  return item;
}
