// The sidebar, working as the Mac's: Starred, Inbox, Running, Hibernating and
// Archived under headings that fold and say how many, a search that cuts every
// section down, a sort on the Inbox heading, and the arrow keys through the
// rows. Which rows go where is sections.ts. On top of the Mac's: a filter
// beside the search, and every heading shows its number, folded or not (Mike
// asked for numbers on them, 5 Nov; the Mac only shows it folded).
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { useConvex, useQuery } from 'convex/react';
import { useLiveQuery } from './live';
import { useInbox } from './inbox';
import { SearchOnce, searchArgs, TROUBLE, unlisted, type Found, type Hit } from './search-once';
import { api } from '../../convex/_generated/api';
import { go, threadPath } from './route';
import { messagePath } from './route-path';
import { lineNear, wordSpans } from './open-at';
import { ago } from './format';
import { MenuChoice, Pop } from './menu';
import { wakeLine, ARCHIVE_FIRST, ARCHIVE_STEP, archived, archiveShown, build, clampWidth, hibernating, insideThreads, isFiltering, neighbour, NO_FILTER, placeChoices, placeFound, placesOf, readFolded, readOrder, readSearch, readWidth, shows, showsWorking, SIDEBAR_DEFAULT, titleSpans, wakesOf, type Filter, type InboxOrder, type Search, type SectionKey } from './sections';
import { InboxTaskRows, ThreadTaskTag, useInboxTaskCount } from './inbox-tasks-view';
import * as Icon from './icons';

export type Row = NonNullable<ReturnType<typeof useQuery<typeof api.phone.threads>>>[number];

export const busy = (r: { status: string }) => r.status === 'running' || r.status === 'starting';

const FOLDED_KEY = 'threadbear.foldedSections';
const ORDER_KEY = 'threadbear.inboxOrder';
const WIDTH_KEY = 'threadbear.sidebarWidth';

const ORDERS: { order: InboxOrder; label: string; icon: ReactNode }[] = [
  { order: 'needsYou', label: 'Needs you first', icon: <Icon.Hand /> },
  { order: 'newest', label: 'Newest first', icon: <Icon.Down /> },
  { order: 'oldest', label: 'Oldest first', icon: <Icon.ArrowUp /> },
];

const SHOWS: { show: Filter['show']; label: string; icon: ReactNode }[] = [
  { show: 'all', label: 'All threads', icon: <Icon.Threads /> },
  { show: 'needsYou', label: 'Needs you', icon: <Icon.Hand /> },
  { show: 'unread', label: 'Unread', icon: <Icon.Unread /> },
  { show: 'shared', label: 'Shared by link', icon: <Icon.Link /> },
];

export function Lists({ token, selected, isNew }: { token: string; selected?: string; isNew?: boolean }) {
  const inbox = useInbox();
  const counts = useLiveQuery(api.phone.counts, { token });
  const schedules = useLiveQuery(api.phone.wakes, { token });
  const [folded, setFolded] = useState(() => readFolded(localStorage.getItem(FOLDED_KEY)));
  const [order, setOrder] = useState(() => readOrder(localStorage.getItem(ORDER_KEY)));
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>(NO_FILTER);
  const [archiveLimit, setArchiveLimit] = useState(ARCHIVE_FIRST);
  const nav = useRef<HTMLElement>(null);
  const taskCount = useInboxTaskCount();
  useTick();

  const q = query.trim();
  const search = readSearch(q);
  // Searching or filtering looks in the put-away threads too, so they're
  // loaded for it. Otherwise only while their heading is open.
  const narrowing = !!q || isFiltering(filter);
  const snoozed = useLiveQuery(api.phone.threads, narrowing || !folded.has('hibernating') ? { token, view: 'hibernating' } : 'skip');
  const den = useLiveQuery(api.phone.threads, narrowing || !folded.has('archived') ? { token, view: 'den' } : 'skip');
  // Threads by a word said in a message, which go last under Inside threads,
  // and by name archived ones past the newest 100, which is all the den list has.
  const listed = useMemo(() => new Set([...(inbox ?? []), ...(snoozed ?? []), ...(den ?? [])].map((r) => r.threadId)), [inbox, snoozed, den]);
  const { found, fresher } = useFound(token, q, listed);

  // Keeps the open thread in view when the arrow keys or a link change it.
  useEffect(() => {
    nav.current?.querySelector('.row.on')?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const toggle = (section: SectionKey) => {
    const next = new Set(folded);
    if (next.has(section)) next.delete(section);
    else next.add(section);
    setFolded(next);
    localStorage.setItem(FOLDED_KEY, JSON.stringify([...next]));
  };
  const pickOrder = (next: InboxOrder) => {
    setOrder(next);
    localStorage.setItem(ORDER_KEY, next);
  };

  const ready = inbox && schedules;
  const now = Date.now();
  const wakes = wakesOf(schedules ?? []);
  const foundIds = new Set(found?.rows?.map((r) => r.threadId));
  // The one open beside this: its page follows the same query, so asking here costs nothing more.
  const open = useLiveQuery(api.phone.threadRow, selected && foundIds.has(selected) ? { token, threadId: selected } : 'skip');
  useEffect(() => {
    if (open) fresher(open);
  }, [open, found, fresher]);
  const fromAnswer = unlisted(found, listed).map((r) => (r.threadId === open?.threadId ? open : r));
  const more = placeFound(fromAnswer, now);
  const split = build([...(inbox ?? []), ...more.live], now, wakes, order);
  // A thread can sit in two lists for a moment while the runner moves it, so
  // the first one drawn has it.
  const seen = new Set<string>();
  const keep = (rows: Row[]) => rows.filter((r) => shows(r, search, filter, selected) && !seen.has(r.threadId) && seen.add(r.threadId));
  const starred = keep(split.starred);
  const inInbox = keep(split.inbox);
  const running = keep(split.running);
  const asleep = hibernating(keep(split.scheduled), keep([...(snoozed ?? []), ...more.snoozed]), wakes);
  // The search's after the newest, best match first, as it gave them.
  const allArchived = keep([...archived(den ?? []), ...more.archived]);
  const archive = archiveShown(allArchived, archiveLimit, narrowing, selected);
  const hits = found?.hits ?? NO_HITS;
  const inside = insideThreads([...foundIds], [inbox, snoozed, den, fromAnswer], hits, search, filter, selected).filter((r) => !seen.has(r.threadId));

  const count: Record<SectionKey, number> = {
    starred: starred.length,
    // Its tasks too, except while narrowing, which finds threads.
    inbox: inInbox.length + (narrowing ? 0 : taskCount),
    running: running.length,
    // Folded and not narrowing, the backend's count stands in for a list
    // that isn't loaded, plus the scheduled ones it doesn't count.
    hibernating: snoozed ? asleep.length : (counts?.hibernating ?? 0) + asleep.length,
    archived: narrowing ? allArchived.length : (counts?.den ?? allArchived.length),
  };
  const rows: Record<SectionKey, Row[]> = { starred, inbox: inInbox, running, hibernating: asleep, archived: archive.rows };
  const isOpen = (s: SectionKey) => narrowing || !folded.has(s);
  const headed = (['starred', 'inbox', 'running', 'hibernating', 'archived'] as SectionKey[]).filter(isOpen).flatMap((s) => rows[s].map((r) => r.threadId));
  const drawn = [...headed, ...inside.map((r) => r.threadId)];
  const trouble = q ? found?.trouble : undefined;
  // These words have had no answer yet.
  const asking = !!q && !trouble && !found?.rows;
  const settling = narrowing && !trouble && (!snoozed || !den || (!!q && (!found || found.asking)));
  const nothing = narrowing && !settling && !trouble && drawn.length === 0;
  // How the search stands, for a screen reader.
  const says = () => {
    if (!q) return '';
    if (trouble) return TROUBLE[trouble];
    if (inside.length) return `${inside.length} ${inside.length === 1 ? 'thread' : 'threads'} found inside`;
    if (settling) return 'Searching messages';
    return nothing ? 'No threads found' : 'Nothing found inside threads';
  };

  // Up and down move through the rows, as on the Mac, from the search box or
  // the list, but not while a menu is open under the focus.
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || (e.target as HTMLElement).closest('.pop')) return;
    e.preventDefault();
    const next = neighbour(drawn, selected, e.key === 'ArrowDown' ? 1 : -1);
    if (next) go(inside.some((r) => r.threadId === next) ? insidePath(next, hits.get(next), q) : threadPath(next));
  };
  const focusList = () => nav.current?.focus({ preventScroll: true });

  const section = (key: SectionKey, title: string, icon: ReactNode, accessory?: ReactNode, after?: ReactNode, before?: ReactNode) => (
    <>
      <Heading icon={icon} title={title} count={count[key]} collapsed={!isOpen(key)} toggle={narrowing ? undefined : () => toggle(key)} accessory={accessory} />
      {isOpen(key) ? (
        <>
          {before}
          {rows[key].length ? <Rows rows={rows[key]} search={search} selected={selected} inInbox={key === 'inbox'} focusList={focusList} /> : null}
          {after}
        </>
      ) : null}
    </>
  );

  return (
    <div className="lists-wrap" onKeyDown={onKeyDown}>
      <div className="search-row">
        <SearchBox value={query} onChange={setQuery} />
        <FilterMenu filter={filter} setFilter={setFilter} rows={[...(inbox ?? []), ...(snoozed ?? []), ...(den ?? [])]} />
        <a
          className={`icon-btn ${isNew ? 'lit-btn' : ''}`}
          href="/new"
          title="Start a new thread"
          aria-label="Start a new thread"
          onClick={(e) => {
            e.preventDefault();
            go('/new');
          }}
        >
          <Icon.Pencil />
        </a>
      </div>
      {/* Always here, as one that comes with its words in it often isn't read out. */}
      <div className="sr-only" role="status">
        {says()}
      </div>
      {!ready ? (
        <div className="lists muted pad">Loading…</div>
      ) : (
        <nav className="lists" ref={nav} tabIndex={-1}>
          {nothing ? <div className="list note">No threads found</div> : null}
          {count.starred > 0 ? section('starred', 'Starred', <Icon.Star />) : null}
          {count.inbox > 0 || !narrowing ? section('inbox', 'Inbox', <Icon.Inbox />, <OrderMenu order={order} pick={pickOrder} />, count.inbox === 0 ? <div className="list note">Nothing waiting.</div> : null, narrowing ? null : <InboxTaskRows />) : null}
          {count.running > 0 ? section('running', 'Running', <Icon.Bolt />) : null}
          {count.hibernating > 0 ? section('hibernating', 'Hibernating', <Icon.Moon />, undefined, !snoozed ? <div className="list note">Loading…</div> : null) : null}
          {count.archived > 0
            ? section(
                'archived',
                'Archived',
                <Icon.Archive />,
                undefined,
                !den ? (
                  <div className="list note">Loading…</div>
                ) : archive.more > 0 ? (
                  <button className="more-row" title={`${archive.more} older archived ${archive.more === 1 ? 'thread' : 'threads'} not shown`} onClick={() => setArchiveLimit((n) => n + ARCHIVE_STEP)}>
                    <Icon.More />
                    Show {Math.min(archive.more, ARCHIVE_STEP)} more
                  </button>
                ) : !narrowing && (counts?.den ?? 0) > allArchived.length ? (
                  <div className="list note">Search finds the older ones.</div>
                ) : null,
              )
            : null}
          {asking || trouble || inside.length ? (
            <>
              <Heading icon={<Icon.Said />} title="Inside threads" count={inside.length} collapsed={false} />
              {inside.length ? <InsideRows rows={inside} hits={hits} query={q} search={search} selected={selected} focusList={focusList} /> : null}
              {asking ? (
                <div className="list note waiting">
                  <span className="spinner" />
                  Searching messages
                </div>
              ) : null}
              {trouble ? <div className="list note">{TROUBLE[trouble]}</div> : null}
            </>
          ) : settling && drawn.length === 0 ? (
            <div className="list note">Searching…</div>
          ) : null}
        </nav>
      )}
    </div>
  );
}

function Heading({ icon, title, count, collapsed, toggle, accessory }: { icon: ReactNode; title: string; count: number; collapsed: boolean; toggle?: () => void; accessory?: ReactNode }) {
  const label = (
    <>
      {icon}
      <span className="section-title">{title}</span>
      <span className="rule" />
      {count > 0 ? <span className="count">{count}</span> : null}
      {toggle ? <Icon.ChevronDown /> : null}
    </>
  );
  return (
    <div className={`section-head ${collapsed ? 'folded' : ''}`}>
      {toggle ? (
        <button className="fold" onClick={toggle} aria-expanded={!collapsed} title={collapsed ? `Show ${title}` : `Hide ${title}`}>
          {label}
        </button>
      ) : (
        <div className="fold">{label}</div>
      )}
      {accessory}
    </div>
  );
}

function SearchBox({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  return (
    <div className="search">
      <Icon.Search />
      <input
        type="text"
        value={value}
        placeholder="Search threads"
        aria-label="Search threads"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onChange('');
        }}
      />
      {value ? (
        <button className="clear" title="Clear the search" aria-label="Clear the search" onClick={() => onChange('')}>
          <Icon.Close />
        </button>
      ) : null}
    </div>
  );
}

function FilterMenu({ filter, setFilter, rows }: { filter: Filter; setFilter: (f: Filter) => void; rows: Row[] }) {
  const places = placeChoices(rows);
  const on = isFiltering(filter);
  const words = [filter.show !== 'all' ? SHOWS.find((s) => s.show === filter.show)?.label : null, filter.placeLabel].filter(Boolean).join(', ');
  return (
    <Pop title={on ? `Filter: ${words}` : 'Filter threads'} icon={<Icon.Filter />} lit={on}>
      {(close) => (
        <>
          {SHOWS.map((s) => (
            <MenuChoice
              key={s.show}
              icon={s.icon}
              label={s.label}
              on={filter.show === s.show}
              pick={() => {
                setFilter({ ...filter, show: s.show });
                close();
              }}
            />
          ))}
          <hr />
          <MenuChoice
            icon={<Icon.Folder />}
            label="Every project"
            on={filter.place === undefined}
            pick={() => {
              setFilter({ show: filter.show });
              close();
            }}
          />
          <div className="menu-scroll">
            {places.map((p) => (
              <MenuChoice
                key={p.place}
                icon={<Icon.Folder />}
                label={p.label}
                note={p.count}
                on={filter.place === p.place}
                pick={() => {
                  setFilter({ ...filter, place: p.place, placeLabel: p.label });
                  close();
                }}
              />
            ))}
          </div>
        </>
      )}
    </Pop>
  );
}

function OrderMenu({ order, pick }: { order: InboxOrder; pick: (o: InboxOrder) => void }) {
  const current = ORDERS.find((o) => o.order === order)!;
  return (
    <Pop title={`Sort: ${current.label}`} icon={<Icon.Sort />} lit={order !== 'needsYou'}>
      {(close) =>
        ORDERS.map((o) => (
          <MenuChoice
            key={o.order}
            icon={o.icon}
            label={o.label}
            on={order === o.order}
            pick={() => {
              pick(o.order);
              close();
            }}
          />
        ))
      }
    </Pop>
  );
}

function Rows({ rows, search, selected, inInbox, focusList }: { rows: Row[]; search: Search; selected?: string; inInbox: boolean; focusList: () => void }) {
  return (
    <ul className="list">
      {rows.map((r) => (
        <RowLink key={r.threadId} row={r} path={threadPath(r.threadId)} marks={search} selected={selected} focusList={focusList} when={<When row={r} />}>
          {/* Its place, as on the Mac and the phone, with the last thing
              Mike said to it on hover. While it works, what it's doing. */}
          <span className="sub" title={r.asked ? `You: ${r.asked}` : undefined}>
            {inInbox ? <ThreadTaskTag threadId={r.threadId} /> : null}
            {r.working && showsWorking(r) ? r.working : (wakeLine(r, placesOf(r), Date.now()) ?? placesOf(r).join(', '))}
          </span>
        </RowLink>
      ))}
    </ul>
  );
}

const NO_HITS: ReadonlyMap<string, Hit> = new Map();
// A newer backend may say someone this build doesn't know.
const WHO: Partial<Record<string, string>> = { you: 'You: ', agent: 'Agent: ', tool: 'Tool: ' };

// Opens at the message, in a new tab too. Without one to go to, as usual.
const insidePath = (threadId: string, hit: Hit | undefined, query: string) => (hit ? messagePath(threadId, hit.seq, query) : threadPath(threadId));

// Threads found by what was said in them: the line, and when it was said.
function InsideRows({ rows, hits, query, search, selected, focusList }: { rows: Row[]; hits: ReadonlyMap<string, Hit>; query: string; search: Search; selected?: string; focusList: () => void }) {
  return (
    <ul className="list">
      {rows.map((r) => {
        const hit = hits.get(r.threadId);
        const said = hit && Date.parse(hit.at);
        const who = hit?.who && WHO[hit.who];
        const line = hit && lineNear(hit.line, search.words);
        return (
          <RowLink
            key={r.threadId}
            row={r}
            path={insidePath(r.threadId, hit, query)}
            marks={line ? undefined : search}
            selected={selected}
            focusList={focusList}
            when={
              said ? (
                <span className="when" title={`Said ${new Date(said).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`}>
                  {ago(said)}
                </span>
              ) : (
                <When row={r} />
              )
            }
          >
            <span className="sub">{placesOf(r).join(', ')}</span>
            {line ? (
              <span className="sub line">
                {who ? <b>{who}</b> : null}
                <Marked text={line} spans={wordSpans(line, search.words)} />
              </span>
            ) : null}
          </RowLink>
        );
      })}
    </ul>
  );
}

// `marks`: the search to mark in its title, when that's what it was found by.
function RowLink({ row: r, path, marks, selected, focusList, when, children }: { row: Row; path: string; marks?: Search; selected?: string; focusList: () => void; when: ReactNode; children: ReactNode }) {
  return (
    <li>
      <a
        href={path}
        className={`row ${r.threadId === selected ? 'on' : ''} ${r.unread ? 'unread' : ''} ${r.needsYou ? 'needs' : ''}`}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey) return;
          e.preventDefault();
          // So the arrow keys carry on from here, as on the Mac.
          focusList();
          go(path);
        }}
      >
        <span className="row-top">
          {r.needsYou ? <span className="mark needs" title="Needs you" /> : r.unread ? <span className="mark unread" title="Unread" /> : null}
          <span className="title">{r.title ? <Marked text={r.title} spans={marks ? titleSpans(r.title, marks) : []} /> : 'Untitled'}</span>
          {r.share?.access === 'link' ? (
            <span className="shared" title="Shared by link">
              <Icon.Link />
            </span>
          ) : null}
          {when}
        </span>
        {children}
      </a>
    </li>
  );
}

// Text with stretches of it marked, first to last.
function Marked({ text, spans }: { text: string; spans: [number, number][] }) {
  return (
    <>
      {spans.map(([from, to], i) => (
        <Fragment key={from}>
          {text.slice(i ? spans[i - 1]![1] : 0, from)}
          <mark>{text.slice(from, to)}</mark>
        </Fragment>
      ))}
      {text.slice(spans.at(-1)?.[1] ?? 0)}
    </>
  );
}

// The time at the right of a row, or the status instead of it, as the Mac.
function When({ row: r }: { row: Row }) {
  if (showsWorking(r)) {
    return (
      <span className="when running" title="Working">
        <span className="spinner" />
      </span>
    );
  }
  if (r.status === 'error') return <span className="when failed">Failed</span>;
  return (
    <span className={`when ${r.needsYou ? 'waiting' : ''}`} title={r.needsYou ? 'Waiting for you' : undefined}>
      {ago(r.lastActivityMs)}
    </span>
  );
}

// ------------------------------------------------------------ width

export function useSidebarWidth() {
  return useState(() => readWidth(localStorage.getItem(WIDTH_KEY)));
}

// The strip on the sidebar's edge. A drag moves the shell's CSS variable
// directly and only tells React at the end: re-rendering the thread's Markdown
// on every pointer move made it lag behind the hand. The stylesheet clamps the
// variable too, for a window made narrower later.
export function ResizeHandle({ shell, width, setWidth }: { shell: RefObject<HTMLDivElement | null>; width: number; setWidth: (w: number) => void }) {
  const drag = useRef<{ x: number; from: number; to: number } | null>(null);
  // The width now, not as of the last render: a double-click's second press
  // can come before React has rendered the first's, and a drag starting from
  // that older width put the old width back.
  const latest = useRef(width);
  const show = (w: number) => shell.current?.style.setProperty('--sidebar-width', `${w}px`);
  const commit = (w: number) => {
    latest.current = w;
    setWidth(w);
    show(w);
    localStorage.setItem(WIDTH_KEY, String(w));
  };
  const current = () => clampWidth(latest.current, window.innerWidth);
  return (
    <div
      className="resize-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the sidebar"
      aria-valuenow={clampWidth(width, window.innerWidth)}
      tabIndex={0}
      title="Drag to resize, double-click to reset"
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, from: current(), to: current() };
        document.documentElement.classList.add('resizing');
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        drag.current.to = clampWidth(drag.current.from + e.clientX - drag.current.x, window.innerWidth);
        show(drag.current.to);
      }}
      onLostPointerCapture={() => {
        if (!drag.current) return;
        // A press with no drag (half a double-click) changes nothing.
        if (drag.current.to !== drag.current.from) commit(drag.current.to);
        drag.current = null;
        document.documentElement.classList.remove('resizing');
      }}
      onDoubleClick={() => commit(SIDEBAR_DEFAULT)}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        commit(clampWidth(current() + (e.key === 'ArrowRight' ? 16 : -16), window.innerWidth));
      }}
    />
  );
}

// ------------------------------------------------------------ bits

// What phone:search finds for these words that the lists don't have (SearchOnce).
function useFound(token: string, text: string, listed: ReadonlySet<string>) {
  const convex = useConvex();
  // Whose answer it is too: another deployment's or sign-in's is never shown.
  const [found, setFound] = useState<Found<Row> & { convex: typeof convex; token: string }>();
  const search = useRef<SearchOnce<Row>>(undefined);
  // Kept live, so each search has the version at hand and asks for nothing more.
  useQuery(api.phone.me, { token });
  useEffect(() => {
    const once = new SearchOnce<Row>(
      async (words) => convex.query(api.phone.search, searchArgs(token, words, (await convex.query(api.phone.me, { token })).apiVersion)),
      (f) => setFound({ ...f, convex, token }),
    );
    search.current = once;
    once.connected(convex.connectionState().isWebSocketConnected);
    const deaf = convex.subscribeToConnectionState((c) => once.connected(c.isWebSocketConnected));
    return () => {
      deaf();
      once.stop();
    };
  }, [convex, token]);
  useEffect(() => {
    search.current?.want(text);
  }, [convex, token, text]);
  useEffect(() => {
    search.current?.lists(listed);
  }, [convex, token, listed]);
  const fresher = useCallback((row: Row) => search.current?.fresher(row), []);
  return { found: text && found?.text === text && found.convex === convex && found.token === token ? found : undefined, fresher };
}

// Re-renders every half minute so "5m" stays honest between query updates.
function useTick() {
  const [, setNow] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
}
