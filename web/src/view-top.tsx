// The top of the Tasks page while a saved view is picked, as the Mac's
// (desktop/gpui/src/task_views.rs, task_view_dialog.rs, task_workspace.rs's
// render_task_top): the view's name (click to rename), a ⋯ menu, its counts
// and the tools, then its conditions as chips that change it at once, ＋,
// Edit and Undo, and the dialog a sentence is said in, for Edit and for
// New view. Every change goes up whole through phone:setUserPrefs
// (useViewEditing); the moves themselves are task-view-edit.ts.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { errorText } from './command';
import * as Icon from './icons';
import { MenuChoice } from './menu';
import {
  addChoice,
  addCondition,
  adoptList,
  applyChange,
  applyUndo,
  describeValue,
  describeValues,
  flipOp,
  getFieldLabel,
  getOpWords,
  hasRoomForChoice,
  hasRoomForCondition,
  isSameList,
  listChipEntries,
  listFieldValues,
  PICKABLE,
  removeCondition,
  toggleValue,
  BADGE_LABELS,
  type At,
  type ViewsEdit,
} from './task-view-edit';
import type { ProjectTask } from './project-tasks';
import { GROUPS, SORTS, VIEW_DEFAULT, type Show, type View } from './task-view';
import { BADGE_COLORS, type BadgeColor, type ViewClause, type ViewField } from './task-views';
import type { ViewParser } from './view-parse';

type Raw = Record<string, unknown>;

// The synced list as the backend has it (userPrefs.taskViews, raw), its
// revision, the save, and the Mac that reads sentences.
export type SavedViews = { list: unknown[]; rev: number; save: (list: unknown[]) => Promise<number>; parser: ViewParser };

// The list as this page shows it: saved at once on every change, rolled
// back with a note if the backend refuses it, and replaced (with Undo gone)
// by a list that arrives from elsewhere while nothing of ours is on its way.
export function useViewEditing(source: SavedViews | undefined) {
  const [edit, setEdit] = useState<ViewsEdit>(() => adoptList(source?.list ?? []));
  const [pending, setPending] = useState(0);
  const [problem, setProblem] = useState<string>();
  const baseRev = useRef(source?.rev ?? 0);
  const rev = source?.rev ?? 0;
  const incoming = source?.list;
  useEffect(() => {
    if (!incoming || pending > 0 || rev <= baseRev.current) return;
    baseRev.current = rev;
    setEdit((e) => (isSameList(e.list, incoming) ? e : adoptList(incoming)));
  }, [incoming, rev, pending]);
  const write = useCallback(
    async (next: ViewsEdit, before: ViewsEdit) => {
      if (!source) return;
      setEdit(next);
      setProblem(undefined);
      setPending((n) => n + 1);
      try {
        baseRev.current = Math.max(baseRev.current, await source.save(next.list));
      } catch (e) {
        setEdit(adoptList(before.list));
        setProblem(`Couldn’t save that: ${errorText(e)}`);
      } finally {
        setPending((n) => n - 1);
      }
    },
    [source],
  );
  // A change: `before` is the pick it leaves, for Undo; `show` the pick after.
  const change = (list: unknown[], before: string, show: string, note?: string) => void write(applyChange(edit, list, before, show, note), edit);
  // Undo: gives the pick to go back to.
  const undo = (): string | undefined => {
    const back = applyUndo(edit);
    if (!back) return undefined;
    void write(back.edit, edit);
    return back.pick;
  };
  return { edit, change, undo, problem, setProblem, clearProblem: () => setProblem(undefined) };
}

const FIELD_ICONS: Record<ViewField, () => ReactNode> = {
  status: Icon.Circle,
  list: Icon.Tray,
  priority: Icon.Flag,
  due: Icon.Calendar,
  project: Icon.Folder,
  tag: Icon.Tag,
  kind: Icon.Bug,
  owner: Icon.CircleUser,
  addedBy: Icon.Sparkle,
  threads: Icon.Bubble,
  title: Icon.FileText,
  added: Icon.Clock,
  changed: Icon.Clock,
};
const FieldIcon = ({ field }: { field: ViewField }) => FIELD_ICONS[field]();

// A menu hung under its button: closes on a press outside it or Escape.
function Hung({ open, close, children, className = '', trigger }: { open: boolean; close: () => void; children: ReactNode; className?: string; trigger: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('mousedown', down);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', down);
      window.removeEventListener('keydown', key);
    };
  }, [open, close]);
  return (
    <span className={`hung ${className}`} ref={ref}>
      {trigger}
      {open ? <div className="pop-panel menu hung-panel" role="menu">{children}</div> : null}
    </span>
  );
}

export function useOpen() {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return { open, close, toggle: () => setOpen((o) => !o) };
}

// The fields, then a field's values: ＋'s menu and a chip's Or….
function FieldMenu({ values, projects, pick }: { values: (field: ViewField) => string[]; projects: Map<string, string>; pick: (field: ViewField, value: string) => void }) {
  const [field, setField] = useState<ViewField>();
  if (!field) {
    return PICKABLE.map((f) => (
      <button key={f} type="button" className="menu-choice" title={`Show tasks by ${getFieldLabel(f).toLowerCase()}`} onClick={() => setField(f)}>
        <FieldIcon field={f} />
        <span className="menu-label">{getFieldLabel(f)}</span>
        <Icon.Chevron />
      </button>
    ));
  }
  return (
    <>
      <button type="button" className="menu-choice menu-back" title="Back to the fields" onClick={() => setField(undefined)}>
        <Icon.Back />
        <span className="menu-label">{getFieldLabel(field)}</span>
      </button>
      <hr />
      {values(field).map((v) => (
        <button key={v} type="button" className="menu-choice" title={describeValue(field, v, projects)} onClick={() => pick(field, v)}>
          <FieldIcon field={field} />
          <span className="menu-label">{describeValue(field, v, projects)}</span>
        </button>
      ))}
    </>
  );
}

type ChipProps = {
  view: Raw;
  at: At;
  clause: ViewClause;
  projects: Map<string, string>;
  values: (field: ViewField) => string[];
  change: (next: Raw) => void;
};

// One condition: Field | is | values | ×. The op flips, the values open a
// menu to tick several (with Or… for another condition either of which
// will do), × takes it away.
function ConditionChip({ view, at, clause: c, projects, values, change }: ChipProps) {
  const menu = useOpen();
  const [or, setOr] = useState(false);
  const label = getFieldLabel(c.field);
  const [opWord, other] = getOpWords(c.field, c.op);
  const said = describeValues(c, projects);
  const offered = [...values(c.field), ...c.values.filter((v) => !values(c.field).includes(v))];
  const close = () => {
    menu.close();
    setOr(false);
  };
  return (
    <span className="view-chip">
      <span className="view-chip-part dim">{label}</span>
      <button type="button" className="view-chip-part dim" title={`${label} ${opWord}: make it ${other}`} onClick={() => change(flipOp(view, at))}>
        {opWord}
      </button>
      {c.field === 'title' ? (
        <span className="view-chip-part value">{said}</span>
      ) : (
        <Hung
          open={menu.open}
          close={close}
          trigger={
            <button type="button" className="view-chip-part value" title={`Choose which ${label.toLowerCase()} it shows`} aria-haspopup="menu" aria-expanded={menu.open} onClick={() => (menu.open ? close() : menu.toggle())}>
              {said}
            </button>
          }
        >
          {or ? (
            <FieldMenu
              values={values}
              projects={projects}
              pick={(field, value) => {
                change(addChoice(view, at, field, value));
                close();
              }}
            />
          ) : (
            <>
              {offered.map((v) => (
                <MenuChoice
                  key={v}
                  toggle
                  icon={<FieldIcon field={c.field} />}
                  label={describeValue(c.field, v, projects)}
                  on={c.values.includes(v)}
                  pick={() => {
                    // The last value going takes the condition, and its menu, with it.
                    if (c.values.length === 1 && c.values[0] === v) close();
                    change(toggleValue(view, at, v));
                  }}
                />
              ))}
              {hasRoomForChoice(view, at) ? (
                <>
                  <hr />
                  <button type="button" className="menu-choice" title="Add another condition, either of which will do" onClick={() => setOr(true)}>
                    <Icon.Plus />
                    <span className="menu-label">Or…</span>
                    <Icon.Chevron />
                  </button>
                </>
              ) : null}
            </>
          )}
        </Hung>
      )}
      <button type="button" className="view-chip-part dim" title={`Remove ${label} ${opWord} ${said}`} aria-label={`Remove ${label} ${opWord} ${said}`} onClick={() => change(removeCondition(view, at))}>
        ×
      </button>
    </span>
  );
}

// Line 2: the conditions as chips (an "or" group in one outline), ＋, Edit,
// and Undo while there's a change to undo. They wrap.
export function ConditionLine({ view, tasks, projects, change, edit, undo }: { view: Raw; tasks: ProjectTask[]; projects: Map<string, string>; change: (next: Raw) => void; edit: () => void; undo?: () => void }) {
  const add = useOpen();
  const values = (field: ViewField) => listFieldValues(field, tasks, projects);
  const room = hasRoomForCondition(view);
  const chip = (at: At, clause: ViewClause) => <ConditionChip key={`${at.entry}-${at.choice ?? ''}`} view={view} at={at} clause={clause} projects={projects} values={values} change={change} />;
  return (
    <div className="view-conditions">
      {listChipEntries(view).map(({ entry, chips }) =>
        chips.length > 1 ? (
          <span key={entry} className="view-or-group">
            {chips.map(({ at, clause }, n) => (
              <span key={n} className="view-or-item">
                {n ? <span className="view-or" title="A task shows when any of these holds">or</span> : null}
                {chip(at, clause)}
              </span>
            ))}
          </span>
        ) : (
          chip(chips[0].at, chips[0].clause)
        ),
      )}
      <Hung
        open={add.open}
        close={add.close}
        trigger={
          <button type="button" className="view-add" disabled={!room} title={room ? 'Add a condition' : 'There’s room for no more conditions'} aria-label="Add a condition" aria-haspopup="menu" aria-expanded={add.open} onClick={add.toggle}>
            ＋
          </button>
        }
      >
        <FieldMenu
          values={values}
          projects={projects}
          pick={(field, value) => {
            change(addCondition(view, field, value));
            add.close();
          }}
        />
      </Hung>
      <button type="button" className="view-edit" title="Say what to change" onClick={edit}>
        <Icon.Bubble />
        Edit
      </button>
      {undo ? (
        <button type="button" className="view-undo" title="Put the views back as they were before that change" onClick={undo}>
          Undo
        </button>
      ) : null}
    </div>
  );
}

// The view's name as the page's title: a click (or Rename) makes it a box;
// Return or a click away saves it, Escape leaves it as it was.
export function ViewTitle({ name, renaming, canRename, start, commit, cancel }: { name: string; renaming: boolean; canRename: boolean; start: () => void; commit: (name: string) => void; cancel: () => void }) {
  const box = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    if (!renaming) return;
    done.current = false;
    box.current?.focus();
    box.current?.select();
  }, [renaming]);
  if (renaming) {
    const finish = (save: boolean) => {
      if (done.current) return;
      done.current = true;
      if (save) commit(box.current?.value ?? name);
      else cancel();
    };
    return (
      <input
        ref={box}
        className="view-title-box"
        defaultValue={name}
        maxLength={40}
        aria-label="View name"
        title="Type a name and press Return"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) finish(true);
          if (e.key === 'Escape') finish(false);
        }}
        onBlur={() => finish(true)}
      />
    );
  }
  return canRename ? (
    <h1>
      <button type="button" className="view-title" title="Rename this view" onClick={start}>
        {name}
      </button>
    </h1>
  ) : (
    <h1>{name}</h1>
  );
}

// ⋯ beside the title: Rename, Duplicate, Delete. Delete asks nothing: Undo
// brings it back.
// The open view's Tasks badge (docs/protocol/task-workspace.md, "The Tasks
// badge"): the colour it has, the other views holding a colour, and the pick.
export type ViewBadge = { color?: BadgeColor; holders: Partial<Record<BadgeColor, string>>; pick: (color: BadgeColor | undefined) => void };

// The view's ⋯ menu, which a right-click on its name opens too (`menu`):
// Rename, Duplicate, Tasks badge ▸ (Red, Amber, Blue, None, as the Mac's
// submenu) and Delete.
export function ViewMore({ name, rename, duplicate, remove, full, badge, menu }: { name: string; rename: () => void; duplicate: () => void; remove: () => void; full: boolean; badge: ViewBadge; menu: ReturnType<typeof useOpen> }) {
  const [badges, setBadges] = useState(false);
  const { close: shut } = menu;
  const close = useCallback(() => {
    shut();
    setBadges(false);
  }, [shut]);
  const run = (act: () => void) => () => {
    close();
    act();
  };
  return (
    <Hung
      open={menu.open}
      close={close}
      className="view-more"
      trigger={
        <button type="button" className="view-icon" title={`More for ${name}`} aria-label={`More for ${name}`} aria-haspopup="menu" aria-expanded={menu.open} onClick={() => (menu.open ? close() : menu.toggle())}>
          <Icon.More />
        </button>
      }
    >
      {badges ? (
        <>
          <button type="button" className="menu-choice menu-back" title="Back to the view's menu" onClick={() => setBadges(false)}>
            <Icon.Back />
            <span className="menu-label">Tasks badge</span>
          </button>
          <hr />
          {BADGE_COLORS.map((color) => {
            const other = badge.holders[color];
            const label = BADGE_LABELS[color];
            const tip = badge.color === color ? `The ${color} Tasks badge counts this view` : other ? `Count this view in the ${color} Tasks badge, in place of ${other}` : `Count this view in the ${color} Tasks badge`;
            return <MenuChoice key={color} icon={<span className={`badge-dot ${color}`} aria-hidden="true" />} label={label} note={other} tip={tip} on={badge.color === color} pick={run(() => badge.pick(color))} />;
          })}
          <hr />
          <MenuChoice icon={<span className="badge-dot" aria-hidden="true" />} label="None" tip="No Tasks badge counts this view" on={!badge.color} pick={run(() => badge.pick(undefined))} />
        </>
      ) : (
        <>
          <button type="button" className="menu-choice" title="Rename this view" onClick={run(rename)}>
            <Icon.Pencil />
            <span className="menu-label">Rename</span>
          </button>
          <button type="button" className="menu-choice" title={full ? 'There’s room for no more views' : 'Make a copy of this view'} disabled={full} onClick={run(duplicate)}>
            <Icon.Copy />
            <span className="menu-label">Duplicate</span>
          </button>
          <button type="button" className="menu-choice" title="Pick the Tasks badge colour that counts this view" aria-haspopup="menu" onClick={() => setBadges(true)}>
            <span className={`badge-dot ${badge.color ?? ''}`} aria-hidden="true" />
            <span className="menu-label">Tasks badge</span>
            <Icon.Chevron />
          </button>
          <hr />
          <button type="button" className="menu-choice" title={badge.color ? 'Delete this view, after asking, as a Tasks badge counts it' : 'Delete this view. Undo brings it back'} onClick={run(remove)}>
            <Icon.Trash />
            <span className="menu-label">Delete</span>
          </button>
        </>
      )}
    </Hung>
  );
}

const SWITCHES: { key: keyof Show; label: string }[] = [
  { key: 'closed', label: 'Done and dropped' },
  { key: 'subtaskRows', label: 'Subtasks as their own rows' },
  { key: 'agentAdded', label: 'Tasks agents added' },
];

// Sort, Group and Show, named as on the Mac: the dim name and what it's set
// to, blue once it's off its default. In a saved view sort and grouping are
// the view's own and saved on it; the Show switches are this browser's, and
// one the view asks for is ticked and fixed.
export function OrderTools({ shown, switches, forced, sort, group, setShow }: { shown: View; switches: Show; forced: Show; sort: (s: View['sort']) => void; group: (g: View['group']) => void; setShow: (s: Show) => void }) {
  const sortMenu = useOpen();
  const groupMenu = useOpen();
  const showMenu = useOpen();
  const sortLabel = SORTS.find((s) => s.sort === shown.sort)?.label ?? '';
  const groupLabel = shown.group === 'none' ? 'None' : (GROUPS.find((g) => g.group === shown.group)?.label ?? '');
  const showing = SWITCHES.some(({ key }) => switches[key] !== VIEW_DEFAULT.show[key]);
  const tool = (name: string, value: string | undefined, lit: boolean, tip: string, m: ReturnType<typeof useOpen>) => (
    <button type="button" className={`view-tool ${value === undefined ? 'bare' : ''}`} title={tip} aria-haspopup="menu" aria-expanded={m.open} onClick={m.toggle}>
      <span className={value === undefined && lit ? 'lit' : 'dim'}>{name}</span>
      {value !== undefined ? <b className={lit ? 'lit' : ''}>{value}</b> : null}
      <Icon.ChevronDown />
    </button>
  );
  return (
    <div className="view-tools">
      <Hung open={sortMenu.open} close={sortMenu.close} trigger={tool('Sort', sortLabel, shown.sort !== VIEW_DEFAULT.sort, 'Sort tasks', sortMenu)}>
        {SORTS.map(({ sort: s, label }) => (
          <MenuChoice key={s} icon={<Icon.Sort />} label={label} on={shown.sort === s} pick={() => { sort(s); sortMenu.close(); }} />
        ))}
      </Hung>
      <Hung open={groupMenu.open} close={groupMenu.close} trigger={tool('Group', groupLabel, shown.group !== VIEW_DEFAULT.group, 'Group tasks', groupMenu)}>
        {GROUPS.map(({ group: g, label }) => (
          <MenuChoice key={g} icon={<Icon.Stack />} label={label} on={shown.group === g} pick={() => { group(g); groupMenu.close(); }} />
        ))}
      </Hung>
      <Hung open={showMenu.open} close={showMenu.close} trigger={tool('Show', undefined, showing, 'Choose which tasks show', showMenu)}>
        {SWITCHES.map(({ key, label }) =>
          forced[key] ? (
            <MenuChoice key={key} toggle icon={<Icon.Check />} label={label} note="This view asks for it" on pick={() => undefined} />
          ) : (
            <MenuChoice key={key} toggle icon={<Icon.Check />} label={label} on={switches[key]} pick={() => setShow({ ...switches, [key]: !switches[key] })} />
          ),
        )}
      </Hung>
    </div>
  );
}
