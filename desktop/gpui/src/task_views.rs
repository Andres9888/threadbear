//! The Tasks page's saved views
//! (docs/protocol/task-workspace.md, "Saved views (desktop)"): their rows in
//! the left bar, making one or changing one by saying it (`tasks.parseView`),
//! the open view's chips, which change it at once, one level of Undo, and
//! where the list is kept: in the settings file, and through the runner in
//! the user's synced preferences (`userPrefs.taskViews`) when it carries
//! them. The views and their matching are `threadbear_core::task_views`.
//! The dialog a sentence is said into is task_view_dialog.rs; the top of the
//! page the chips sit in is task_workspace.rs.
use crate::app::Threadbear;
use crate::highlights::tipped;
use crate::project_tasks::TaskMenuAction;
use crate::sidebar::{MenuAction, MenuRow};
use crate::style::{self, px};
use crate::task_workspace::Filter;
use gpui_kit::component::input::{InputEvent, InputState, TextareaState};
use gpui_kit::component::{h_flex, ActiveTheme as _, Sizable as _, WindowExt as _};
use gpui_kit::prelude::*;
use gpui_kit::*;
use serde_json::json;
use threadbear_core::project_tasks::{ProjectTask, Status};
use threadbear_core::task_calendar::TaskLayout;
use threadbear_core::task_view::Show;
use threadbear_core::task_views::{
    self as views, At, BadgeColor, Clause, Clock, Condition, Field, Op, ParsedView, TaskView,
    ViewFilter,
};
use threadbear_core::user_prefs::{TaskViewsSync, UserPrefsPatch};

/// What the page is filtered by, resolved: a view, a project, or nothing.
#[derive(Clone, Debug)]
pub(crate) enum Lens {
    All,
    View(Box<TaskView>),
    Project(String),
}

impl Lens {
    pub(crate) fn matches(&self, task: &ProjectTask, status: Status, clock: &Clock) -> bool {
        match self {
            Self::All => true,
            Self::View(view) => view.matches(task, status, clock),
            Self::Project(id) => task.memberships().contains(id),
        }
    }

    /// The filter menu's switches as they apply here.
    pub(crate) fn show(&self, base: Show) -> Show {
        match self {
            Self::View(view) => view.show(base),
            _ => base,
        }
    }

    pub(crate) fn view(&self) -> Option<&TaskView> {
        match self {
            Self::View(view) => Some(view),
            _ => None,
        }
    }
}

/// The sentence said in the dialog (task_view_dialog.rs): for a new view
/// (`target` None), or for the open view to change (Edit).
pub(crate) struct SentenceBox {
    pub(crate) target: Option<String>,
    pub(crate) input: Entity<TextareaState>,
    /// Why the last sentence wasn't used, under the box in the dialog.
    pub(crate) note: Option<String>,
    /// The dialog's layer while it's up, so only it is closed.
    pub(crate) dialog: Option<usize>,
    _sub: Subscription,
}

/// Saying a view or renaming one. Every move between these is one of
/// `Threadbear`'s methods below (`start_new_view`, `start_changing_view`,
/// `send_view_sentence`, `land_parsed_view`, `close_view_dialog`,
/// `make_view_by_hand`, `cancel_view_edit`, `start_renaming_view`,
/// `commit_view_rename`), nowhere else. The dialog is up in `Typing` and
/// `Parsing` and in no other. A change itself is never pending: it's saved
/// as it's made (`edit_views`).
#[derive(Default)]
pub(crate) enum ViewEdit {
    #[default]
    Idle,
    /// The dialog is up with its box focused.
    Typing { sentence: SentenceBox },
    /// Sent to the runner: the dialog's box is disabled with a spinner.
    Parsing { sentence: SentenceBox, request: u64 },
    /// The open view's name, edited in the page's title.
    Renaming {
        id: String,
        input: Entity<InputState>,
        _sub: Subscription,
    },
}

impl ViewEdit {
    /// The sentence the dialog shows, while it's up.
    pub(crate) fn find_dialog_sentence(&self) -> Option<&SentenceBox> {
        match self {
            Self::Typing { sentence } | Self::Parsing { sentence, .. } => Some(sentence),
            _ => None,
        }
    }

    pub(crate) fn find_dialog_sentence_mut(&mut self) -> Option<&mut SentenceBox> {
        match self {
            Self::Typing { sentence } | Self::Parsing { sentence, .. } => Some(sentence),
            _ => None,
        }
    }

    pub(crate) fn is_parsing(&self) -> bool {
        matches!(self, Self::Parsing { .. })
    }

    /// The name box, while that view's name is being edited.
    pub(crate) fn find_rename_input(&self, view_id: &str) -> Option<&Entity<InputState>> {
        match self {
            Self::Renaming { id, input, .. } if id == view_id => Some(input),
            _ => None,
        }
    }
}

/// The views list and the pick before the last change, for Undo: one level.
/// Shown while the page shows `shown_on`, the pick the change left.
pub(crate) struct ViewUndo {
    views: Vec<TaskView>,
    filter: Filter,
    pub(crate) shown_on: Filter,
}

/// What a view's menu or one of the open view's chips does.
#[derive(Clone, Debug)]
pub(crate) enum ViewAction {
    Rename(String),
    Edit(String),
    Duplicate(String),
    /// Asks first when the view holds a Tasks badge.
    Delete(String),
    /// A view given a Tasks badge's colour (taken off the view that had
    /// it), or (None) its colour taken away.
    Badge(String, Option<BadgeColor>),
    /// The Tasks button's None: that colour's badge goes.
    TakeBadge(BadgeColor),
    FlipOp(At),
    /// A value ticked on a chip's menu, and where that menu was, to open it
    /// again there.
    ToggleValue(At, String, Point<Pixels>),
    RemoveClause(At),
    AddClause(Field, String),
    /// A chip's Or…: another condition either of which will do.
    AddChoice(At, Field, String),
}

/// A view row picked up to move it.
#[derive(Clone)]
struct DraggedView {
    id: String,
    name: SharedString,
    symbol: &'static str,
}

/// What follows the pointer while a view row is dragged.
struct ViewGhost {
    name: SharedString,
    symbol: &'static str,
}

impl Render for ViewGhost {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        h_flex()
            .w(px(200.))
            .px(px(8.))
            .py(px(6.))
            .gap(px(8.))
            .rounded(px(6.))
            .bg(cx.theme().background)
            .border_1()
            .border_color(style::hairline(cx))
            .shadow_lg()
            .text_size(px(style::size::SIDEBAR_TITLE))
            .child(crate::icons::symbol(self.symbol).with_size(px(14.)))
            .child(div().truncate().child(self.name.clone()))
    }
}

fn input_text(input: &Entity<InputState>, cx: &App) -> String {
    input.read(cx).value().trim().to_owned()
}

fn sentence_text(input: &Entity<TextareaState>, cx: &App) -> String {
    input.read(cx).value().trim().to_owned()
}

// The storage seam: the only places `taskViews` is read or written. The
// settings file keeps a copy, so the page opens at once and works offline;
// when the runner carries the field (`TaskViewsSync::Synced`) every change
// goes up whole through the userPrefs save queue, and a newer list from
// another device replaces this one.
impl Threadbear {
    pub(crate) fn list_task_views(&self) -> &[TaskView] {
        self.settings.saved.task_views.as_deref().unwrap_or(&[])
    }

    /// Every write. One that isn't a change made from the page's top
    /// (deleting a view, say) leaves nothing to undo: `edit_views` sets
    /// that after.
    pub(crate) fn write_task_views(
        &mut self,
        change: impl FnOnce(&mut Vec<TaskView>),
        cx: &mut Context<Self>,
    ) {
        self.tasks.page.undo = None;
        let before = self.list_task_views().to_vec();
        let mut list = before.clone();
        change(&mut list);
        list.truncate(views::VIEWS_MAX);
        self.settings.saved.task_views = Some(list);
        // Unsynced, the list before the first change is the base the
        // backend's is merged against; synced, it all goes up now.
        if self.user_prefs_sync.task_views_sync() == TaskViewsSync::Synced {
            self.settings.saved.task_views_base = None;
        } else if self.settings.saved.task_views_base.is_none() {
            self.settings.saved.task_views_base = Some(before.clone());
        }
        self.save_settings_soon(cx);
        self.save_task_views_up(before, false, cx);
        cx.notify();
    }

    /// The list as it is now, to the user's synced preferences, with what it
    /// was before to go back to if that's refused. `only_if_unset` for the
    /// starters, which never replace a list another device saved.
    fn save_task_views_up(
        &mut self,
        before: Vec<TaskView>,
        only_if_unset: bool,
        cx: &mut Context<Self>,
    ) {
        if self.user_prefs_sync.task_views_sync() != TaskViewsSync::Synced {
            return;
        }
        let patch = UserPrefsPatch {
            task_views: Some(self.list_task_views().to_vec()),
            ..Default::default()
        };
        let baseline = UserPrefsPatch {
            task_views: Some(before),
            ..Default::default()
        };
        if let Some(save) = self
            .user_prefs_sync
            .queue_save(patch, only_if_unset, baseline)
        {
            self.send_user_prefs_save(save, cx);
        }
    }

    /// The backend's list as last heard, again: after an update's takeover
    /// re-reads the settings file the outgoing app left.
    pub(crate) fn adopt_synced_task_views(&mut self, cx: &mut Context<Self>) {
        if self.user_prefs_sync.task_views_sync() != TaskViewsSync::Synced {
            return;
        }
        if let Some(list) = self.user_prefs_sync.find_synced_task_views() {
            let list = list.to_vec();
            self.take_server_task_views(list, cx);
        }
    }

    /// A list from the backend. Changes made on this Mac before it was
    /// synced are merged with it (`views::merge_views`), not replaced, and
    /// the merge goes up once it's synced.
    pub(crate) fn take_server_task_views(&mut self, server: Vec<TaskView>, cx: &mut Context<Self>) {
        let Some(base) = self.settings.saved.task_views_base.clone() else {
            self.adopt_task_views(server, cx);
            return;
        };
        let merged = views::merge_views(&base, self.list_task_views(), &server);
        if merged == server {
            self.settings.saved.task_views_base = None;
            self.adopt_task_views(server, cx);
            self.save_settings_soon(cx);
            return;
        }
        let synced = self.user_prefs_sync.task_views_sync() == TaskViewsSync::Synced;
        // Not synced yet: merged against this list next time.
        self.settings.saved.task_views_base = (!synced).then(|| server.clone());
        self.adopt_task_views(merged, cx);
        self.save_settings_soon(cx);
        if synced {
            self.save_task_views_up(server, false, cx);
        }
    }

    /// Changes made on this Mac before the list was synced, where the
    /// backend has no list: they go up as the first one (`onlyIfUnset`), and
    /// the base stays until the backend's answer is merged.
    pub(crate) fn send_unsynced_task_views(&mut self, cx: &mut Context<Self>) {
        // After the starters (make_starter_views_once calls this too), so
        // they go up with the changes rather than never being made.
        if self.user_prefs_sync.task_views_sync() == TaskViewsSync::Synced
            && self.settings.saved.task_view_starters == Some(true)
            && self.settings.saved.task_views_base.is_some()
            && self.user_prefs_sync.find_synced_task_views().is_none()
        {
            self.save_task_views_up(Vec::new(), true, cx);
        }
    }

    /// A list from the backend (another device's, or this one's put back
    /// after a refused save) replaces this one. It counts as having had the
    /// starters, and a view that was open and has gone leaves All tasks.
    pub(crate) fn adopt_task_views(&mut self, list: Vec<TaskView>, cx: &mut Context<Self>) {
        let saved = &mut self.settings.saved;
        if saved.task_views.as_ref() == Some(&list) && saved.task_view_starters == Some(true) {
            return;
        }
        saved.task_views = Some(list);
        saved.task_view_starters = Some(true);
        // Undo would put back a list that's been replaced.
        self.tasks.page.undo = None;
        self.save_settings_soon(cx);
        self.settle_task_filter();
        cx.notify();
    }
}

impl Threadbear {
    pub(crate) fn find_task_view(&self, id: &str) -> Option<&TaskView> {
        self.list_task_views().iter().find(|v| v.id == id)
    }

    /// The starters, once, when the first task list has come (so the tag
    /// views have their tags). After that the list is the user's. A list
    /// from before the mark was kept gets them if it never had them
    /// (`has_had_starters`), ahead of the views he made. Not while the
    /// runner may yet say there's a synced list: that one is adopted
    /// instead (`apply_user_prefs_snapshot`).
    pub(crate) fn make_starter_views_once(&mut self, cx: &mut Context<Self>) {
        if self.user_prefs_sync.task_views_sync() == TaskViewsSync::Asking {
            return;
        }
        if self.settings.saved.task_view_starters == Some(true) {
            self.move_old_pressing_on(cx);
            return;
        }
        self.settings.saved.task_view_starters = Some(true);
        if self.settings.saved.task_views.is_some()
            && views::has_had_starters(self.list_task_views())
        {
            self.save_settings_soon(cx);
            self.move_old_pressing_on(cx);
            return;
        }
        let tasks: Vec<&ProjectTask> = self.tasks.by_project.values().flatten().collect();
        let tags = views::list_open_tags(&tasks);
        let own = self.list_task_views().to_vec();
        self.settings.saved.task_views = Some(views::starters_before(
            own.clone(),
            tags.iter().map(String::as_str),
        ));
        self.save_settings_soon(cx);
        self.save_task_views_up(own, true, cx);
        cx.notify();
    }

    /// A list from before badges came from views has the built-in
    /// Pressing: it becomes an ordinary view showing what this Mac's old
    /// badge rules counted, holding the amber badge, and the list is saved
    /// (and goes up) like any change. Not once any view holds a badge: that
    /// list has moved on already, on another device. Called wherever the
    /// starters might be made, so once it's known whether a synced list is
    /// coming.
    fn move_old_pressing_on(&mut self, cx: &mut Context<Self>) {
        let rules = self.settings.saved.task_badge.clone().unwrap_or_default();
        if let Some(moved) = views::migrate_pressing(self.list_task_views(), &rules) {
            self.write_task_views(|list| *list = moved, cx);
        }
    }

    /// What the list is filtered by now: the left bar's pick (a view since
    /// deleted is All tasks).
    pub(crate) fn task_lens(&self) -> Lens {
        match &self.tasks.page.filter {
            Filter::All => Lens::All,
            Filter::View(id) => self
                .find_task_view(id)
                .map_or(Lens::All, |v| Lens::View(Box::new(v.clone()))),
            Filter::Project(id) => Lens::Project(id.clone()),
        }
    }

    /// Whether a task shows under the left bar's pick, before the switches.
    pub(crate) fn task_lens_matches(&self, task: &ProjectTask) -> bool {
        self.task_lens()
            .matches(task, self.task_status(task), &Clock::local(crate::now_ms()))
    }

    /// Picking a view that's gone, or one in the back/forward history,
    /// shows All tasks.
    pub(crate) fn settle_task_filter(&mut self) {
        let gone = match &self.tasks.page.filter {
            Filter::View(id) => self.find_task_view(id).is_none(),
            _ => false,
        };
        if gone {
            self.tasks.page.filter = Filter::All;
        }
    }

    /// The saved view open now, if a saved view is.
    pub(crate) fn find_open_view(&self) -> Option<&TaskView> {
        match &self.tasks.page.filter {
            Filter::View(id) => self.find_task_view(id),
            _ => None,
        }
    }

    fn new_view_seed(&mut self) -> u64 {
        self.tasks.page.next_view_seed += 1;
        u64::try_from(crate::now_ms())
            .unwrap_or_default()
            .wrapping_mul(31)
            .wrapping_add(self.tasks.page.next_view_seed)
    }

    fn sentence_box(
        &mut self,
        target: Option<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> SentenceBox {
        let placeholder = if target.is_some() {
            "also anything urgent"
        } else {
            "e.g. overdue or due this week, not in the backlog"
        };
        let input = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(2, 6)
                .submit_on_enter(true)
                .placeholder(placeholder)
        });
        // Shift-Return adds a line, and says so with a PressEnter too.
        let sub = cx.subscribe_in(&input, window, |this, _, ev: &InputEvent, window, cx| {
            if let InputEvent::PressEnter { shift: false, .. } = ev {
                this.send_view_sentence(window, cx);
            }
        });
        SentenceBox {
            target,
            input,
            note: None,
            dialog: None,
            _sub: sub,
        }
    }

    /// "＋ New view": the dialog comes up, its box focused.
    pub(crate) fn start_new_view(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if window.has_active_dialog(cx) {
            return;
        }
        if self.list_task_views().len() >= views::VIEWS_MAX {
            self.show_error(
                format!(
                    "There's room for {} views. Delete one to make another.",
                    views::VIEWS_MAX
                ),
                cx,
            );
            return;
        }
        let sentence = self.sentence_box(None, window, cx);
        self.tasks.page.edit = ViewEdit::Typing { sentence };
        self.set_mode(crate::shell::SidebarMode::Tasks, cx);
        self.open_view_dialog(window, cx);
        cx.notify();
    }

    /// Edit, or Edit… on a view's row: that view, and the dialog over it to
    /// say what to change.
    pub(crate) fn start_changing_view(
        &mut self,
        id: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if window.has_active_dialog(cx) || self.find_task_view(id).is_none() {
            return;
        }
        self.tasks.page.filter = Filter::View(id.to_owned());
        let sentence = self.sentence_box(Some(id.to_owned()), window, cx);
        self.tasks.page.edit = ViewEdit::Typing { sentence };
        self.set_mode(crate::shell::SidebarMode::Tasks, cx);
        self.open_view_dialog(window, cx);
        cx.notify();
    }

    /// The dialog went down (Cancel, Escape, a press outside, or a sentence
    /// used). Once one's used the state's already moved on, and this leaves it.
    pub(crate) fn close_view_dialog(&mut self, cx: &mut Context<Self>) {
        if self.tasks.page.edit.find_dialog_sentence().is_some() {
            self.tasks.page.edit = ViewEdit::Idle;
            cx.notify();
        }
    }

    /// "Pick filters by hand", when nothing could be read for a new view:
    /// an empty one called "New view", picked, its name ready to type.
    pub(crate) fn make_view_by_hand(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let ViewEdit::Typing { sentence } = std::mem::take(&mut self.tasks.page.edit) else {
            return;
        };
        let dialog = sentence.dialog;
        self.close_view_dialog_layer(dialog, window, cx);
        let name = views::unique_name("New view", self.list_task_views());
        let view = self.make_empty_view(name);
        let id = view.id.clone();
        if self.add_view(view, cx) {
            // Once the dialog has given the keys back.
            cx.defer_in(window, move |this, window, cx| {
                this.start_renaming_view(&id, window, cx);
            });
        }
    }

    fn make_empty_view(&mut self, name: String) -> TaskView {
        let seed = self.new_view_seed();
        TaskView {
            id: views::new_view_id(seed, self.list_task_views()),
            name,
            prompt: None,
            builtin: None,
            filter: ViewFilter::default(),
            sort: None,
            group: None,
            extra: Default::default(),
        }
    }

    /// A view made: at the end of the list, picked, with Undo to take it
    /// away and go back. False when there's no room.
    fn add_view(&mut self, view: TaskView, cx: &mut Context<Self>) -> bool {
        if self.list_task_views().len() >= views::VIEWS_MAX {
            self.show_error(format!("There's room for {} views.", views::VIEWS_MAX), cx);
            return false;
        }
        let show = Filter::View(view.id.clone());
        self.edit_views(show, |list| list.push(view), cx);
        self.set_mode(crate::shell::SidebarMode::Tasks, cx);
        true
    }

    /// Return in the dialog's box, its button, or an example: asks the
    /// runner to read it, with the view as it is when it's a change.
    pub(crate) fn send_view_sentence(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let ViewEdit::Typing { mut sentence } = std::mem::take(&mut self.tasks.page.edit) else {
            return;
        };
        let said: String = sentence_text(&sentence.input, cx)
            .chars()
            .take(views::PROMPT_CHARS_MAX)
            .collect();
        if said.is_empty() {
            self.tasks.page.edit = ViewEdit::Typing { sentence };
            return;
        }
        let mut params = json!({ "text": said });
        if let Some(view) = sentence
            .target
            .as_deref()
            .and_then(|id| self.find_task_view(id))
        {
            params["current"] = view.as_current();
        }
        sentence.note = None;
        self.tasks.page.next_parse += 1;
        let request = self.tasks.page.next_parse;
        self.tasks.page.edit = ViewEdit::Parsing { sentence, request };
        cx.notify();
        let going = crate::call_action(self.client.clone(), "tasks.parseView", params);
        cx.spawn_in(window, async move |this, cx| {
            let result = going.await;
            this.update_in(cx, |this, window, cx| {
                let parsed = match result {
                    Ok(value) => serde_json::from_value::<ParsedView>(value).unwrap_or_default(),
                    Err(error) => ParsedView {
                        reason: Some(format!("Couldn't read that: {}.", error.message)),
                        ..ParsedView::default()
                    },
                };
                this.land_parsed_view(request, &said, parsed, window, cx);
            })
            .ok();
        })
        .detach();
    }

    /// The runner's answer. Read: the view is made or changed and saved,
    /// the dialog goes, and what couldn't be used is the amber line under
    /// the chips. Not read: the dialog stays up saying why.
    fn land_parsed_view(
        &mut self,
        request: u64,
        said: &str,
        parsed: ParsedView,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !matches!(&self.tasks.page.edit, ViewEdit::Parsing { request: r, .. } if *r == request) {
            return;
        }
        let ViewEdit::Parsing { mut sentence, .. } = std::mem::take(&mut self.tasks.page.edit)
        else {
            return;
        };
        let target = sentence.target.clone();
        // A runner from before changes in words read it as a new view.
        let refused = (target.is_some() && parsed.changed != Some(true))
            .then(|| "The runner needs updating to change a view in words.".to_owned());
        let note = parsed.note();
        let read = match (refused, parsed.view) {
            (None, Some(read)) => read,
            (refused, _) => {
                sentence.note = refused.or(note);
                sentence.input.update(cx, |s, cx| s.focus(window, cx));
                crate::web_panels::keyboard_to_app(window);
                self.tasks.page.edit = ViewEdit::Typing { sentence };
                cx.notify();
                return;
            }
        };
        self.close_view_dialog_layer(sentence.dialog, window, cx);
        let shown = match target {
            Some(id) => {
                if self.find_task_view(&id).is_none() {
                    cx.notify();
                    return;
                }
                let show = Filter::View(id.clone());
                self.edit_views(
                    show.clone(),
                    |list| {
                        if let Some(v) = list.iter_mut().find(|v| v.id == id) {
                            v.take_change(read);
                        }
                    },
                    cx,
                );
                show
            }
            None => {
                let name = views::tidy_name(&read.name)
                    .unwrap_or_else(|| views::unique_name("New view", self.list_task_views()));
                let mut view = self.make_empty_view(name);
                view.filter = read.filter;
                view.sort = read.sort;
                view.group = read.group;
                view.prompt = Some(said.to_owned());
                let show = Filter::View(view.id.clone());
                if !self.add_view(view, cx) {
                    return;
                }
                show
            }
        };
        self.tasks.page.view_note = note.map(|note| (shown, note));
        cx.notify();
    }

    /// Escape or Cancel: nothing changes.
    pub(crate) fn cancel_view_edit(&mut self, cx: &mut Context<Self>) {
        if !matches!(self.tasks.page.edit, ViewEdit::Idle) {
            self.tasks.page.edit = ViewEdit::Idle;
            cx.notify();
        }
    }

    /// The view picked, its name in the page's title a box to type in.
    pub(crate) fn start_renaming_view(
        &mut self,
        id: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(view) = self.find_task_view(id) else {
            return;
        };
        let name = view.name.clone();
        let input = cx.new(|cx| InputState::new(window, cx).default_value(name));
        // Return or a click away saves it; Escape (in the title) doesn't.
        let sub = cx.subscribe_in(&input, window, |this, _, ev: &InputEvent, _, cx| {
            if let InputEvent::PressEnter { .. } | InputEvent::Blur = ev {
                this.commit_view_rename(cx);
            }
        });
        // The whole name selected, so typing replaces it.
        input.update(cx, |s, cx| s.select_all(window, cx));
        let handle = input.read(cx).focus_handle(cx);
        window.focus(&handle, cx);
        crate::web_panels::keyboard_to_app(window);
        self.tasks.page.filter = Filter::View(id.to_owned());
        self.tasks.page.edit = ViewEdit::Renaming {
            id: id.to_owned(),
            input,
            _sub: sub,
        };
        self.set_mode(crate::shell::SidebarMode::Tasks, cx);
        cx.notify();
    }

    fn commit_view_rename(&mut self, cx: &mut Context<Self>) {
        let ViewEdit::Renaming { id, input, .. } = std::mem::take(&mut self.tasks.page.edit) else {
            return;
        };
        let name = views::tidy_name(&input_text(&input, cx));
        let same = self.find_task_view(&id).map(|v| v.name.clone()) == name;
        if let (Some(name), false) = (name, same) {
            self.edit_views(
                Filter::View(id.clone()),
                |list| {
                    if let Some(v) = list.iter_mut().find(|v| v.id == id) {
                        v.name = name;
                    }
                },
                cx,
            );
        }
        cx.notify();
    }

    fn duplicate_view(&mut self, id: &str, cx: &mut Context<Self>) {
        let Some(mut copy) = self.find_task_view(id).cloned() else {
            return;
        };
        if self.list_task_views().len() >= views::VIEWS_MAX {
            return;
        }
        let seed = self.new_view_seed();
        copy.id = views::new_view_id(seed, self.list_task_views());
        copy.name = views::tidy_name(&format!("{} copy", copy.name)).unwrap_or(copy.name);
        // One view holds each badge: the copy has none.
        copy.set_badge(None);
        let new_id = copy.id.clone();
        self.write_task_views(
            |list| {
                let at = list
                    .iter()
                    .position(|v| v.id == id)
                    .map_or(list.len(), |i| i + 1);
                list.insert(at, copy);
            },
            cx,
        );
        self.tasks.page.filter = Filter::View(new_id);
    }

    /// Delete on a view's menu. One holding a Tasks badge asks first, as
    /// that badge goes with it.
    fn ask_to_delete_view(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(view) = self.find_task_view(id) else {
            return;
        };
        let Some(color) = views::find_view_badge(self.list_task_views(), id) else {
            self.delete_view(id, cx);
            return;
        };
        let title = format!("Delete \u{201C}{}\u{201D}?", view.name);
        let description = format!(
            "The {} Tasks badge counts this view. Delete it and that badge goes until you give another view its colour.",
            color.label().to_lowercase()
        );
        let (entity, id) = (cx.entity().downgrade(), id.to_owned());
        window.open_alert_dialog(cx, move |alert, _, _| {
            let (entity, id) = (entity.clone(), id.clone());
            alert
                .title(title.clone())
                .description(description.clone())
                .button_props(
                    gpui_kit::component::dialog::DialogButtonProps::default()
                        .ok_text("Delete")
                        .show_cancel(true),
                )
                .on_ok(move |_, _, cx| {
                    entity.update(cx, |this, cx| this.delete_view(&id, cx)).ok();
                    true
                })
        });
    }

    fn delete_view(&mut self, id: &str, cx: &mut Context<Self>) {
        let editing = match &self.tasks.page.edit {
            ViewEdit::Renaming { id: r, .. } => r == id,
            edit => edit
                .find_dialog_sentence()
                .is_some_and(|s| s.target.as_deref() == Some(id)),
        };
        if editing {
            self.tasks.page.edit = ViewEdit::Idle;
        }
        self.write_task_views(|list| list.retain(|v| v.id != id), cx);
        self.settle_task_filter();
    }

    /// A view row dropped on another takes its place.
    fn move_view(&mut self, dragged: &str, onto: &str, cx: &mut Context<Self>) {
        self.write_task_views(
            |list| {
                let (Some(from), Some(to)) = (
                    list.iter().position(|v| v.id == dragged),
                    list.iter().position(|v| v.id == onto),
                ) else {
                    return;
                };
                let view = list.remove(from);
                list.insert(to, view);
            },
            cx,
        );
    }

    /// A change made from the page's top, saved at once: what was there
    /// before kept for Undo, `show` picked, and the amber line from the
    /// last change gone.
    fn edit_views(
        &mut self,
        show: Filter,
        change: impl FnOnce(&mut Vec<TaskView>),
        cx: &mut Context<Self>,
    ) {
        let undo = ViewUndo {
            views: self.list_task_views().to_vec(),
            filter: self.tasks.page.filter.clone(),
            shown_on: show.clone(),
        };
        self.write_task_views(change, cx);
        self.tasks.page.filter = show;
        self.tasks.page.undo = Some(undo);
        self.tasks.page.view_note = None;
    }

    /// A change to the saved view that's open, as `edit_views`.
    fn change_open_view(&mut self, cx: &mut Context<Self>, change: impl FnOnce(&mut TaskView)) {
        let Some(id) = self.find_open_view().map(|v| v.id.clone()) else {
            return;
        };
        self.edit_views(
            Filter::View(id.clone()),
            |list| {
                if let Some(v) = list.iter_mut().find(|v| v.id == id) {
                    change(v);
                }
            },
            cx,
        );
    }

    /// Undo: the views and the pick as they were before the last change.
    pub(crate) fn undo_view_change(&mut self, cx: &mut Context<Self>) {
        let Some(undo) = self.tasks.page.undo.take() else {
            return;
        };
        self.cancel_view_edit(cx);
        self.write_task_views(|list| *list = undo.views, cx);
        self.tasks.page.filter = undo.filter;
        self.tasks.page.view_note = None;
        self.settle_task_filter();
        cx.notify();
    }

    /// A menu closes on every choice, so after a tick the chip's values
    /// open again where they were, for ticking several in one go. Not when
    /// the last value went and took its condition with it.
    fn reopen_value_menu(
        &mut self,
        at: At,
        position: Point<Pixels>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(menu) = self.find_open_view().and_then(|view| {
            view.filter
                .conditions()
                .find(|(i, _)| *i == at)
                .map(|(_, c)| self.value_menu(at, c, position))
        }) else {
            return;
        };
        // After this menu has finished closing, or its close takes the new one.
        cx.defer_in(window, move |this, window, cx| {
            this.open_menu(None, menu, position, false, window, cx);
        });
    }

    pub(crate) fn run_view_action(
        &mut self,
        action: ViewAction,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match action {
            // Once the menu has closed and given the keys back.
            ViewAction::Rename(id) => cx.defer_in(window, move |this, window, cx| {
                this.start_renaming_view(&id, window, cx);
            }),
            ViewAction::Edit(id) => self.start_changing_view(&id, window, cx),
            ViewAction::Duplicate(id) => self.duplicate_view(&id, cx),
            ViewAction::Delete(id) => self.ask_to_delete_view(&id, window, cx),
            ViewAction::Badge(id, color) => {
                self.write_task_views(|list| views::give_badge(list, &id, color), cx);
            }
            ViewAction::TakeBadge(color) => {
                self.write_task_views(|list| views::take_badge(list, color), cx);
            }
            ViewAction::FlipOp(at) => self.change_open_view(cx, |v| v.filter.flip_op(at)),
            ViewAction::ToggleValue(at, value, position) => {
                let count =
                    |this: &Self| this.find_open_view().map(|v| v.filter.conditions().count());
                let before = count(self);
                self.change_open_view(cx, |v| v.filter.toggle_value(at, &value));
                // A condition gone moves the others along: no menu then.
                if count(self) == before {
                    self.reopen_value_menu(at, position, window, cx);
                }
            }
            ViewAction::RemoveClause(at) => self.change_open_view(cx, |v| v.filter.remove(at)),
            ViewAction::AddClause(field, value) => self.change_open_view(cx, |v| {
                v.filter.add(field, &value);
            }),
            ViewAction::AddChoice(at, field, value) => self.change_open_view(cx, |v| {
                v.filter.add_choice(at, field, &value);
            }),
        }
    }

    /// Sorting or grouping from the page's top while a saved view is open
    /// saves it on that view; elsewhere it's the app's own.
    pub(crate) fn choose_task_order(
        &mut self,
        sort: Option<threadbear_core::task_view::TaskSort>,
        group: Option<threadbear_core::task_view::TaskGroup>,
        cx: &mut Context<Self>,
    ) {
        if self.find_open_view().is_some() {
            self.change_open_view(cx, |v| {
                v.sort = sort.or(v.sort);
                v.group = group.or(v.group);
            });
            return;
        }
        let saved = &mut self.settings.saved;
        saved.task_sort = sort.or(saved.task_sort);
        saved.task_group = group.or(saved.task_group);
        self.save_settings_soon(cx);
        cx.notify();
    }

    /// The layout switch, as sort and group: the open view's own, else the
    /// app's (All tasks and projects).
    pub(crate) fn choose_task_layout(&mut self, layout: TaskLayout, cx: &mut Context<Self>) {
        if self.find_open_view().is_some() {
            self.change_open_view(cx, |v| v.set_layout(layout));
            return;
        }
        self.settings.saved.task_layout = Some(layout);
        self.save_settings_soon(cx);
        cx.notify();
    }
}

fn act(action: ViewAction) -> MenuAction {
    MenuAction::ProjectTask(TaskMenuAction::View(action))
}

// The left bar.
impl Threadbear {
    /// The Tasks button's menu's colours: each a submenu of the views, the
    /// one holding it ticked, then None.
    pub(crate) fn tasks_button_badge_rows(&self, cx: &App) -> Vec<MenuRow> {
        let list = self.list_task_views();
        let held = views::badge_views(list);
        let mut rows = vec![MenuRow::heading("Badges")];
        for color in BadgeColor::ALL {
            let holder = held
                .iter()
                .find(|(c, _)| *c == color)
                .map(|(_, v)| v.id.as_str());
            let mut children: Vec<MenuRow> = list
                .iter()
                .map(|v| {
                    MenuRow::item(
                        v.name.clone(),
                        v.symbol(),
                        act(ViewAction::Badge(v.id.clone(), Some(color))),
                    )
                    .checked(holder == Some(v.id.as_str()))
                })
                .collect();
            if !children.is_empty() {
                children.push(MenuRow::separator());
            }
            children.push(
                MenuRow::item("None", "xmark", act(ViewAction::TakeBadge(color)))
                    .checked(holder.is_none()),
            );
            rows.push(
                MenuRow::submenu(color.label(), "circle.fill", children)
                    .with_tint(style::badge_fill(color, cx)),
            );
        }
        rows
    }

    /// A view's right-click menu's Tasks badge: the three colours, its own
    /// ticked, one another view holds with that view's name dimmed beside
    /// it, then None.
    fn view_badge_menu(&self, view: &TaskView, cx: &App) -> MenuRow {
        let list = self.list_task_views();
        let held = views::badge_views(list);
        let mine = views::find_view_badge(list, &view.id);
        let mut rows: Vec<MenuRow> = BadgeColor::ALL
            .into_iter()
            .map(|color| {
                let other = held
                    .iter()
                    .find(|(c, v)| *c == color && v.id != view.id)
                    .map(|(_, v)| v.name.clone());
                MenuRow::item(
                    color.label(),
                    "circle.fill",
                    act(ViewAction::Badge(view.id.clone(), Some(color))),
                )
                .checked(mine == Some(color))
                .with_tint(style::badge_fill(color, cx))
                .with_shortcut(other)
            })
            .collect();
        rows.push(MenuRow::separator());
        rows.push(
            MenuRow::item(
                "None",
                "xmark",
                act(ViewAction::Badge(view.id.clone(), None)),
            )
            .checked(mine.is_none()),
        );
        MenuRow::submenu("Tasks badge", "bell", rows)
    }

    fn view_menu(&self, view: &TaskView, cx: &App) -> Vec<MenuRow> {
        let id = view.id.clone();
        vec![
            MenuRow::item("Rename", "pencil", act(ViewAction::Rename(id.clone()))),
            MenuRow::item("Edit…", "bubble.left", act(ViewAction::Edit(id.clone()))),
            MenuRow::item(
                "Duplicate",
                "doc.on.doc",
                act(ViewAction::Duplicate(id.clone())),
            ),
            self.view_badge_menu(view, cx),
            MenuRow::separator(),
            MenuRow::item("Delete", "trash", act(ViewAction::Delete(id))),
        ]
    }

    /// The views' rows, in their order, each with its count, then New view.
    pub(crate) fn render_task_view_rows(
        &self,
        count: &dyn Fn(&TaskView) -> usize,
        cx: &mut Context<Self>,
    ) -> Vec<AnyElement> {
        let mut rows: Vec<AnyElement> = self
            .list_task_views()
            .iter()
            .map(|view| self.render_view_row(view, count(view), cx))
            .collect();
        rows.push(self.render_new_view_row(cx));
        rows
    }

    fn render_view_row(&self, view: &TaskView, count: usize, cx: &mut Context<Self>) -> AnyElement {
        let filter = Filter::View(view.id.clone());
        let active = self.tasks.page.filter == filter;
        let symbol = view.symbol();
        let icon = crate::icons::symbol(symbol)
            .with_size(px(14.))
            .text_color(if active {
                style::link_text(cx)
            } else {
                style::secondary_text(cx)
            })
            .into_any_element();
        let menu = self.view_menu(view, cx);
        let badge = views::find_view_badge(self.list_task_views(), &view.id);
        let (id, onto) = (view.id.clone(), view.id.clone());
        let drag = DraggedView {
            id: view.id.clone(),
            name: view.name.clone().into(),
            symbol,
        };
        let slot = style::faint_text(cx);
        let row = crate::task_workspace::render_filter_row(
            &format!("task-view-{}", view.id),
            icon,
            &view.name,
            count,
            badge,
            active,
            cx,
        )
        .on_drag(drag, |drag, _, _, cx| {
            cx.new(|_| ViewGhost {
                name: drag.name.clone(),
                symbol: drag.symbol,
            })
        })
        .drag_over::<DraggedView>(move |s, _, _, _| s.border_1().border_dashed().border_color(slot))
        .on_drop(cx.listener(move |this, drag: &DraggedView, _, cx| {
            this.move_view(&drag.id, &onto, cx);
        }));
        tipped(row, format!("Show {} in Tasks", view.name))
            .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
                this.tasks.page.filter = Filter::View(id.clone());
                this.cancel_view_edit(cx);
                this.set_mode(crate::shell::SidebarMode::Tasks, cx);
            }))
            .on_mouse_down(
                MouseButton::Right,
                cx.listener(move |this, ev: &MouseDownEvent, window, cx| {
                    this.open_menu(None, menu.clone(), ev.position, false, window, cx);
                }),
            )
            .into_any_element()
    }

    /// "＋ New view".
    fn render_new_view_row(&self, cx: &mut Context<Self>) -> AnyElement {
        let hover = style::hover_fill(cx);
        tipped(
            h_flex()
                .id("task-view-new")
                .w_full()
                .gap(px(8.))
                .rounded(px(6.))
                .px(px(8.))
                .py(px(6.))
                .text_size(px(style::size::SIDEBAR_TITLE))
                .cursor_pointer()
                .text_color(style::secondary_text(cx))
                .hover(move |s| s.bg(hover))
                .child(crate::icons::symbol("plus").with_size(px(14.)))
                .child("New view"),
            "Make a view by saying what it shows",
        )
        .on_click(cx.listener(|this, _: &ClickEvent, window, cx| {
            this.start_new_view(window, cx);
        }))
        .into_any_element()
    }
}

// The open view's chips, at the top of the main pane (task_workspace.rs).
impl Threadbear {
    /// The values a chip's menu offers: the field's own, or those in use.
    fn list_field_values(&self, field: Field) -> Vec<String> {
        if let Some(fixed) = field.fixed_values() {
            return fixed.iter().map(|v| (*v).to_owned()).collect();
        }
        let tasks: Vec<&ProjectTask> = self.tasks.by_project.values().flatten().collect();
        let mut out: Vec<String> = Vec::new();
        let mut push = |value: &str| {
            let value = value.trim();
            if !value.is_empty() && !out.iter().any(|v| v.eq_ignore_ascii_case(value)) {
                out.push(value.to_owned());
            }
        };
        match field {
            Field::List => tasks
                .iter()
                .filter_map(|t| t.list.as_deref())
                .for_each(&mut push),
            Field::Tag => tasks
                .iter()
                .flat_map(|t| t.tags.iter())
                .for_each(|t| push(t)),
            Field::Project => self
                .projects
                .list
                .iter()
                .filter(|p| !p.archived)
                .filter(|p| tasks.iter().any(|t| t.memberships().contains(&p.id)))
                .for_each(|p| push(&p.id)),
            _ => {}
        }
        if field != Field::Project {
            out.sort_by_key(|v| v.to_lowercase());
        }
        out.push("none".to_owned());
        out
    }

    fn describe_value(&self, field: Field, value: &str) -> String {
        if field == Field::Project && value != "none" {
            if let Some(p) = self.project(value) {
                return p.title.clone();
            }
        }
        field.value_label(value)
    }

    fn describe_values(&self, c: &Condition) -> String {
        c.values
            .iter()
            .map(|v| self.describe_value(c.field, v))
            .collect::<Vec<_>>()
            .join(", ")
    }

    fn value_menu(&self, at: At, c: &Condition, position: Point<Pixels>) -> Vec<MenuRow> {
        let mut values = self.list_field_values(c.field);
        for v in &c.values {
            if !values.contains(v) {
                values.push(v.clone());
            }
        }
        values
            .into_iter()
            .map(|v| {
                let ticked = c.values.contains(&v);
                MenuRow::item(
                    self.describe_value(c.field, &v),
                    c.field.symbol(),
                    MenuAction::ProjectTask(TaskMenuAction::View(ViewAction::ToggleValue(
                        at, v, position,
                    ))),
                )
                .checked(ticked)
            })
            .chain(
                self.has_room_for_choice(at)
                    .then(|| {
                        vec![
                            MenuRow::separator(),
                            MenuRow::submenu(
                                "Or…",
                                "plus",
                                self.add_condition_menu(|field, v| {
                                    ViewAction::AddChoice(at, field, v)
                                }),
                            ),
                        ]
                    })
                    .into_iter()
                    .flatten(),
            )
            .collect()
    }

    /// Whether the open view's group at `at` (or its plain chip) can take
    /// another choice.
    fn has_room_for_choice(&self, at: At) -> bool {
        match self
            .find_open_view()
            .and_then(|v| v.filter.all.get(at.entry))
        {
            Some(Clause::Group(g)) => g.any.len() < views::GROUP_MAX,
            Some(Clause::Known(_)) => true,
            _ => false,
        }
    }

    /// The fields, each with its values: ＋'s menu, and a chip's Or….
    fn add_condition_menu(&self, act: impl Fn(Field, String) -> ViewAction) -> Vec<MenuRow> {
        Field::PICKABLE
            .into_iter()
            .map(|field| {
                let values = self
                    .list_field_values(field)
                    .into_iter()
                    .map(|v| {
                        MenuRow::item(
                            self.describe_value(field, &v),
                            field.symbol(),
                            MenuAction::ProjectTask(TaskMenuAction::View(act(field, v))),
                        )
                    })
                    .collect();
                MenuRow::submenu(field.label(), field.symbol(), values)
            })
            .collect()
    }

    /// One part of a chip, a hairline before it unless it's the first.
    fn chip_part(&self, id: String, text: String, first: bool, cx: &App) -> Stateful<Div> {
        div()
            .id(SharedString::from(id))
            .px(px(7.))
            .py(px(3.))
            .max_w(px(220.))
            .truncate()
            .when(!first, |el| {
                el.border_l_1().border_color(style::hairline(cx))
            })
            .child(text)
    }

    fn render_condition_chip(&self, at: At, c: &Condition, cx: &mut Context<Self>) -> AnyElement {
        let at_id = match at.choice {
            Some(choice) => format!("{}-{choice}", at.entry),
            None => at.entry.to_string(),
        };
        let values = self.describe_values(c);
        let (op_word, other) = op_words(c.field, c.op);
        let hover = style::hover_fill(cx);
        let secondary = style::secondary_text(cx);
        let label = c.field.label();
        let field = self
            .chip_part(
                format!("view-chip-{at_id}-field"),
                label.to_owned(),
                true,
                cx,
            )
            .text_color(secondary);
        let op = tipped(
            self.chip_part(
                format!("view-chip-{at_id}-op"),
                op_word.to_owned(),
                false,
                cx,
            )
            .text_color(secondary)
            .cursor_pointer()
            .hover(move |s| s.bg(hover)),
            format!("{label} {op_word}: make it {other}"),
        )
        .on_click(cx.listener(move |this, _: &ClickEvent, window, cx| {
            this.run_view_action(ViewAction::FlipOp(at), window, cx);
        }));
        let value_part = self.chip_part(
            format!("view-chip-{at_id}-values"),
            values.clone(),
            false,
            cx,
        );
        // Title text comes from the sentence only.
        let value = if c.field == Field::Title {
            value_part.into_any_element()
        } else {
            let condition = c.clone();
            tipped(
                value_part.cursor_pointer().hover(move |s| s.bg(hover)),
                format!("Choose which {} it shows", label.to_lowercase()),
            )
            .on_click(cx.listener(move |this, ev: &ClickEvent, window, cx| {
                let menu = this.value_menu(at, &condition, ev.position());
                this.open_menu(None, menu, ev.position(), false, window, cx);
            }))
            .into_any_element()
        };
        let remove = tipped(
            self.chip_part(
                format!("view-chip-{at_id}-remove"),
                "×".to_owned(),
                false,
                cx,
            )
            .text_color(secondary)
            .cursor_pointer()
            .hover(move |s| s.bg(hover)),
            format!("Remove {label} {op_word} {values}"),
        )
        .on_click(cx.listener(move |this, _: &ClickEvent, window, cx| {
            this.run_view_action(ViewAction::RemoveClause(at), window, cx);
        }));
        h_flex()
            .flex_none()
            .rounded(px(6.))
            .border_1()
            .border_color(style::hairline(cx))
            .bg(style::chip_fill(cx))
            .text_size(px(style::size::DETAIL))
            .overflow_hidden()
            .child(field)
            .child(op)
            .child(value)
            .child(remove)
            .into_any_element()
    }

    /// An "or" group: its chips in one outline, a dim "or" between them.
    fn render_or_group(
        &self,
        entry: usize,
        filter: &ViewFilter,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let mut group = h_flex()
            .flex_none()
            .flex_wrap()
            .items_center()
            .gap(px(4.))
            .p(px(3.))
            .rounded(px(8.))
            .border_1()
            .border_color(style::hairline(cx));
        let chips = filter.conditions().filter(|(at, _)| at.entry == entry);
        for (n, (at, c)) in chips.enumerate() {
            if n > 0 {
                group = group.child(
                    crate::highlights::tipped_as(
                        div()
                            .id(SharedString::from(format!("view-chip-{entry}-or-{n}")))
                            .px(px(2.))
                            .text_size(px(style::size::DETAIL))
                            .text_color(style::secondary_text(cx)),
                        "A task shows when any of these holds",
                        Role::GenericContainer,
                    )
                    .child("or"),
                );
            }
            group = group.child(self.render_condition_chip(at, c, cx));
        }
        group.into_any_element()
    }

    /// The open view's conditions in plain words, for the dialog that
    /// covers its chips: "Due date is Overdue, Today and Tag is weekend".
    pub(crate) fn describe_view(&self, view: &TaskView) -> String {
        let say = |c: &Condition| {
            format!(
                "{} {} {}",
                c.field.label(),
                op_words(c.field, c.op).0,
                self.describe_values(c)
            )
        };
        let entries: Vec<String> = (0..view.filter.all.len())
            .filter_map(|entry| {
                let choices: Vec<String> = view
                    .filter
                    .conditions()
                    .filter(|(at, _)| at.entry == entry)
                    .map(|(_, c)| say(c))
                    .collect();
                (!choices.is_empty()).then(|| choices.join(" or "))
            })
            .collect();
        if entries.is_empty() {
            "All tasks".to_owned()
        } else {
            entries.join(" and ")
        }
    }

    /// Line 2 of a saved view's top: its chips, ＋, Edit, and Undo while
    /// there's a change to undo. They wrap; nothing else shares the line.
    pub(crate) fn render_view_conditions(
        &self,
        view: &TaskView,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let mut line = h_flex().w_full().flex_wrap().items_center().gap(px(6.));
        for (entry, clause) in view.filter.all.iter().enumerate() {
            match clause {
                Clause::Known(c) => {
                    line = line.child(self.render_condition_chip(At::plain(entry), c, cx));
                }
                Clause::Group(_) => {
                    line = line.child(self.render_or_group(entry, &view.filter, cx));
                }
                Clause::Unknown(_) => {}
            }
        }
        let hover = style::hover_fill(cx);
        let can_add = view.filter.all.len() < views::CLAUSES_MAX;
        let add = tipped(
            div()
                .id("view-chip-add")
                .flex_none()
                .px(px(8.))
                .py(px(3.))
                .rounded(px(6.))
                .border_1()
                .border_dashed()
                .border_color(style::hairline(cx))
                .text_size(px(style::size::DETAIL))
                .text_color(style::secondary_text(cx))
                .when(can_add, |el| {
                    el.cursor_pointer().hover(move |s| s.bg(hover))
                })
                .when(!can_add, |el| el.opacity(0.5))
                .child("＋"),
            if can_add {
                "Add a condition"
            } else {
                "There's room for no more conditions"
            },
        );
        let menu = can_add.then(|| self.add_condition_menu(ViewAction::AddClause));
        let add = add.on_click(cx.listener(move |this, ev: &ClickEvent, window, cx| {
            if let Some(menu) = menu.clone() {
                this.open_menu(None, menu, ev.position(), false, window, cx);
            }
        }));
        let id = view.id.clone();
        let edit = tipped(
            h_flex()
                .id("task-view-edit")
                .flex_none()
                .items_center()
                .gap(px(5.))
                .px(px(8.))
                .py(px(3.))
                .rounded(px(6.))
                .text_size(px(style::size::DETAIL))
                .text_color(style::secondary_text(cx))
                .cursor_pointer()
                .hover(move |s| s.bg(hover))
                .child(crate::icons::symbol("bubble.left").with_size(px(12.)))
                .child("Edit"),
            "Say what to change",
        )
        .on_click(cx.listener(move |this, _: &ClickEvent, window, cx| {
            this.start_changing_view(&id, window, cx);
        }));
        let undo = self
            .tasks
            .page
            .undo
            .as_ref()
            .filter(|u| u.shown_on == self.tasks.page.filter)
            .map(|_| {
                tipped(
                    div()
                        .id("task-view-undo")
                        .flex_none()
                        .px(px(6.))
                        .py(px(3.))
                        .rounded(px(6.))
                        .text_size(px(style::size::DETAIL))
                        .text_color(style::link_text(cx))
                        .cursor_pointer()
                        .hover(move |s| s.bg(hover))
                        .child("Undo"),
                    "Put the views back as they were before that change",
                )
                .on_click(cx.listener(|this, _: &ClickEvent, _, cx| {
                    this.undo_view_change(cx);
                }))
            });
        line.child(add)
            .child(edit)
            .children(undo)
            .into_any_element()
    }

    /// The one amber line under the chips: what the last change in words
    /// couldn't use, until the next change or another pick.
    pub(crate) fn render_view_note(&self, cx: &App) -> Option<AnyElement> {
        let (_, note) = self
            .tasks
            .page
            .view_note
            .as_ref()
            .filter(|(on, _)| *on == self.tasks.page.filter)?;
        Some(
            crate::highlights::tipped_as(
                div()
                    .id("task-view-note")
                    .text_size(px(style::size::DETAIL))
                    .text_color(style::needs_you_text(cx)),
                note.clone(),
                Role::GenericContainer,
            )
            .child(note.clone())
            .into_any_element(),
        )
    }
}

/// A chip's op as it reads, and what a click makes it.
fn op_words(field: Field, op: Op) -> (&'static str, &'static str) {
    match (field, op) {
        (Field::Title, Op::Is) => ("contains", "doesn't contain"),
        (Field::Title, Op::IsNot) => ("doesn't contain", "contains"),
        (_, Op::Is) => ("is", "is not"),
        (_, Op::IsNot) => ("is not", "is"),
    }
}
