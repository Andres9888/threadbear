//! The Tasks experiment. All views share the project drawer and its revisioned writes.
use crate::app::Threadbear;
use crate::highlights::{tipped, tipped_as};
use crate::project_tasks::{status_icon, TaskMenuAction};
use crate::sidebar::{MenuAction, MenuRow};
use crate::style::{self, px};
use gpui_kit::component::input::{Input, InputEvent, InputState};
use gpui_kit::component::{h_flex, v_flex, ActiveTheme as _, Sizable as _, WindowExt as _};
use gpui_kit::prelude::*;
use gpui_kit::*;
use serde_json::{json, Map};
use std::collections::BTreeSet;
use threadbear_core::inbox::parse_ms;
use threadbear_core::project_tasks::{ProjectTask, Status};
use threadbear_core::task_view::{self, Counts, Line, Show, TaskGroup, TaskSort};

/// A switch in the Tasks page's filter menu.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Shown {
    Closed,
    SubtaskRows,
    AgentAdded,
}

/// The board's columns, left to right.
const BOARD_ORDER: [&str; 8] = [
    "Backlog",
    "To do",
    "Up next",
    "In progress",
    "Needs you",
    "Waiting",
    "Done",
    "Dropped",
];

const TASKS_MORE: &str = "Save work for later and see what your threads are doing about it. Saving a task never starts a thread.";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
enum Filter {
    #[default]
    All,
    NeedsYou,
    Next,
    Backlog,
    Unfiled,
    Project(String),
    Tag(String),
}

impl Workspace {
    pub(crate) fn matches(&self, task: &ProjectTask, status: Status) -> bool {
        self.filter.matches(task, status)
    }
}

impl Filter {
    fn matches(&self, task: &ProjectTask, status: Status) -> bool {
        match self {
            Self::All => true,
            Self::NeedsYou => status == Status::NeedsYou,
            Self::Next => task.workspace_group(status) == "Up next",
            Self::Backlog => task.workspace_group(status) == "Backlog",
            Self::Unfiled => task.memberships().is_empty(),
            Self::Project(id) => task.memberships().contains(id),
            Self::Tag(tag) => task.tags.contains(tag),
        }
    }

    fn label(&self, app: &Threadbear) -> String {
        match self {
            Self::All => "All tasks",
            Self::NeedsYou => "Needs you",
            Self::Next => "Up next",
            Self::Backlog => "Backlog",
            Self::Unfiled => "No project",
            Self::Project(id) => app.project(id).map_or(id.as_str(), |p| &p.title),
            Self::Tag(tag) => tag,
        }
        .to_owned()
    }
}

#[derive(Default)]
pub(crate) struct Workspace {
    filter: Filter,
    projects_folded: bool,
    /// Status columns in place of the list.
    board: bool,
    quick: Option<Entity<TaskCapture>>,
    tags: Option<(String, Vec<String>, Entity<InputState>, Subscription)>,
    pub(crate) seen: BTreeSet<String>,
    pub(crate) dismissing: BTreeSet<String>,
    /// The headings folded away, by section key ("status:Backlog").
    collapsed: BTreeSet<String>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ProjectSort {
    #[default]
    ProjectOrder,
    Updated,
    Open,
    Name,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ProjectFilter {
    #[default]
    All,
    HasTasks,
    Open,
    NeedsYou,
}

#[derive(Default)]
struct ProjectStats {
    total: usize,
    open: usize,
    needs_you: usize,
    latest: Option<i64>,
}

impl ProjectStats {
    fn matches(&self, filter: ProjectFilter) -> bool {
        match filter {
            ProjectFilter::All => true,
            ProjectFilter::HasTasks => self.total > 0,
            ProjectFilter::Open => self.open > 0,
            ProjectFilter::NeedsYou => self.needs_you > 0,
        }
    }

    /// The number beside a project row: the tasks the filter is about, as
    /// the list beside it counts them (open ones, until done ones show).
    fn count(&self, filter: ProjectFilter, closed: bool) -> usize {
        match filter {
            ProjectFilter::All | ProjectFilter::HasTasks if closed => self.total,
            ProjectFilter::All | ProjectFilter::HasTasks | ProjectFilter::Open => self.open,
            ProjectFilter::NeedsYou => self.needs_you,
        }
    }
}

impl Threadbear {
    fn task_project_rows(&self) -> Vec<(String, usize)> {
        // Count every membership once, including secondary projects. Keep
        // the current selection accessible even if its last task was closed.
        let mut stats = std::collections::HashMap::new();
        for task in self.tasks.by_project.values().flatten() {
            let needs_you = self.task_status(task) == Status::NeedsYou;
            let updated = task.updated_at.as_deref().and_then(parse_ms);
            for id in task.memberships() {
                let s = stats.entry(id).or_insert_with(ProjectStats::default);
                s.total += 1;
                s.open += usize::from(!task.state.closed());
                s.needs_you += usize::from(needs_you);
                s.latest = s.latest.max(updated);
            }
        }
        let filter = self.settings.saved.task_project_filter.unwrap_or_default();
        let sort = self.settings.saved.task_project_sort.unwrap_or_default();
        let closed = self.task_show().closed;
        let empty = ProjectStats::default();
        let mut projects: Vec<_> = self
            .projects
            .list
            .iter()
            .filter(|p| !p.archived)
            .filter_map(|p| {
                let s = stats.get(&p.id).unwrap_or(&empty);
                let selected =
                    matches!(&self.tasks.page.filter, Filter::Project(id) if id == &p.id);
                (selected || s.matches(filter)).then(|| (p.id.clone(), p.title.to_lowercase(), s))
            })
            .collect();
        if sort != ProjectSort::ProjectOrder {
            projects.sort_by(|(_, a, x), (_, b, y)| {
                match sort {
                    ProjectSort::Open => y.open.cmp(&x.open),
                    ProjectSort::Updated => y.latest.cmp(&x.latest),
                    _ => std::cmp::Ordering::Equal,
                }
                .then_with(|| a.cmp(b))
            });
        }
        projects
            .into_iter()
            .map(|(id, _, s)| (id, s.count(filter, closed)))
            .collect()
    }

    fn task_project_sort_menu(&self) -> Vec<MenuRow> {
        let selected = self.settings.saved.task_project_sort.unwrap_or_default();
        let mut rows = vec![MenuRow::heading("Sort projects by")];
        for (sort, label, icon) in [
            (ProjectSort::ProjectOrder, "Project order", "folder"),
            (ProjectSort::Updated, "Recent task activity", "clock"),
            (ProjectSort::Open, "Most open tasks", "checklist"),
            (ProjectSort::Name, "Name", "textformat"),
        ] {
            rows.push(
                MenuRow::item(
                    label,
                    icon,
                    MenuAction::ProjectTask(TaskMenuAction::SortProjects(sort)),
                )
                .checked(sort == selected),
            );
        }
        rows
    }

    fn task_project_filter_menu(&self) -> Vec<MenuRow> {
        let selected = self.settings.saved.task_project_filter.unwrap_or_default();
        let mut rows = vec![MenuRow::heading("Show projects")];
        for (filter, label, icon) in [
            (ProjectFilter::All, "All projects", "folder"),
            (ProjectFilter::HasTasks, "With tasks", "checklist"),
            (ProjectFilter::Open, "With open tasks", "circle"),
            (
                ProjectFilter::NeedsYou,
                "With tasks needing you",
                "questionmark.circle",
            ),
        ] {
            rows.push(
                MenuRow::item(
                    label,
                    icon,
                    MenuAction::ProjectTask(TaskMenuAction::FilterProjects(filter)),
                )
                .checked(filter == selected),
            );
        }
        rows
    }

    fn task_project_heading(&mut self, count: usize, cx: &mut Context<Self>) -> AnyElement {
        let p = crate::sidebar::palette(cx);
        let actions = h_flex()
            .flex_none()
            .items_start()
            .gap(px(6.))
            .child(self.render_inbox_menu_button(
                "task-project-filter",
                "line.3.horizontal.decrease",
                "Filter projects in Tasks".into(),
                self.settings.saved.task_project_filter.unwrap_or_default() != ProjectFilter::All,
                Default::default(),
                Self::task_project_filter_menu,
                &p,
                cx,
            ))
            .child(self.render_inbox_menu_button(
                "task-project-sort",
                "arrow.up.arrow.down",
                "Sort projects in Tasks".into(),
                self.settings.saved.task_project_sort.unwrap_or_default()
                    != ProjectSort::ProjectOrder,
                Default::default(),
                Self::task_project_sort_menu,
                &p,
                cx,
            ));
        self.section_heading(
            "task-projects",
            "Projects",
            "folder",
            count,
            self.tasks.page.projects_folded,
            true,
            Some(actions.into_any_element()),
            &p,
            |this, cx| {
                this.tasks.page.projects_folded = !this.tasks.page.projects_folded;
                cx.notify();
            },
            cx,
        )
    }
}

impl Threadbear {
    pub(crate) fn task_workspace_on(&self) -> bool {
        self.tasks.workspace
    }

    pub(crate) fn open_workspace_task(
        &mut self,
        id: &str,
        _window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.task_workspace_on() {
            return;
        }
        if let Some(task) = self
            .tasks
            .by_project
            .values()
            .flatten()
            .find(|t| t.id == id)
        {
            let pid = task.project_id.clone();
            self.select_project_task(&pid, Some(id.to_owned()), cx);
        }
    }

    pub(crate) fn render_task_filters(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let projects = self.task_project_rows();
        let project_heading = self.task_project_heading(projects.len(), cx);
        let tasks = self
            .tasks
            .by_project
            .values()
            .flatten()
            .map(|t| (t, self.task_status(t)))
            .collect::<Vec<_>>();
        let tags = tasks
            .iter()
            .flat_map(|(t, _)| t.tags.iter())
            .collect::<BTreeSet<_>>();
        let mut rows = v_flex().w_full().p(px(10.)).gap(px(3.));
        let counted_row = |filter: Filter, icon: &'static str, count: usize| {
            let label = filter.label(self);
            let hover = style::hover_fill(cx);
            let active = filter == self.tasks.page.filter;
            tipped(
                h_flex()
                    .id(SharedString::from(format!("task-filter-{filter:?}")))
                    .w_full()
                    .gap(px(8.))
                    .rounded(px(6.))
                    .px(px(8.))
                    .py(px(6.))
                    .text_size(px(style::size::SIDEBAR_TITLE))
                    .cursor_pointer()
                    .when(active, |el| el.bg(style::sidebar_selected(cx)))
                    .when(!active, |el| el.hover(move |s| s.bg(hover)))
                    .child(if let Filter::Project(id) = &filter {
                        crate::projects::project_icon(self.project(id), &label, 14., cx)
                    } else {
                        crate::icons::symbol(icon)
                            .with_size(px(14.))
                            .text_color(if active {
                                style::link_text(cx)
                            } else {
                                style::secondary_text(cx)
                            })
                            .into_any_element()
                    })
                    .child(div().flex_1().min_w_0().truncate().child(label.clone()))
                    .child(
                        div()
                            .text_size(px(style::size::DETAIL))
                            .text_color(style::secondary_text(cx))
                            .child(count.to_string()),
                    ),
                format!("Show {label} in Tasks"),
            )
            .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
                this.tasks.page.filter = filter.clone();
                this.set_mode(crate::shell::SidebarMode::Tasks, cx);
            }))
        };
        let closed = self.task_show().closed;
        let row = |filter: Filter, icon: &'static str| {
            let count = tasks
                .iter()
                .filter(|(task, status)| filter.matches(task, *status))
                .filter(|(task, _)| closed || !task.state.closed())
                .count();
            counted_row(filter, icon, count)
        };
        let heading = |title: &'static str| {
            div()
                .pt(px(14.))
                .px(px(8.))
                .pb(px(4.))
                .text_size(px(style::size::LABEL))
                .text_color(style::secondary_text(cx))
                .font_weight(FontWeight::SEMIBOLD)
                .child(title)
        };
        rows = rows
            .child(row(Filter::All, "checklist"))
            .child(row(Filter::NeedsYou, "questionmark.circle"))
            .child(row(Filter::Next, "arrow.right.circle"))
            .child(row(Filter::Backlog, "tray"))
            .child(row(Filter::Unfiled, "square"))
            .child(project_heading);
        if !self.tasks.page.projects_folded {
            for (id, total) in projects {
                rows = rows.child(counted_row(Filter::Project(id), "folder", total));
            }
        }
        if !tags.is_empty() {
            rows = rows.child(heading("Tags"));
            for tag in tags {
                rows = rows.child(row(Filter::Tag(tag.clone()), "tag"));
            }
        }
        v_flex()
            .size_full()
            .child(
                div()
                    .pt(px(14.))
                    .px(px(18.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .child("Tasks"),
            )
            .child(
                div()
                    .id("task-filter-scroll")
                    .min_h_0()
                    .flex_1()
                    .overflow_y_scroll()
                    .child(rows),
            )
            .into_any_element()
    }

    pub(crate) fn task_projects_label(&self, task: &ProjectTask) -> String {
        if task.memberships().is_empty() {
            return "No project".into();
        }
        task.memberships()
            .iter()
            .map(|id| self.project(id).map_or(id.as_str(), |p| &p.title))
            .collect::<Vec<_>>()
            .join(" + ")
    }

    fn task_show(&self) -> Show {
        let saved = &self.settings.saved;
        Show {
            closed: saved.task_show_closed.unwrap_or(false),
            subtask_rows: saved.task_subtask_rows.unwrap_or(false),
            agent_added: !saved.task_hide_agent_added.unwrap_or(false),
        }
    }

    fn task_sort(&self) -> TaskSort {
        self.settings.saved.task_sort.unwrap_or_default()
    }

    fn task_group(&self) -> TaskGroup {
        self.settings.saved.task_group.unwrap_or_default()
    }

    fn task_sort_menu(&self) -> Vec<MenuRow> {
        let selected = self.task_sort();
        std::iter::once(MenuRow::heading("Sort tasks by"))
            .chain(TaskSort::ALL.into_iter().map(|sort| {
                MenuRow::item(
                    sort.title(),
                    sort.symbol(),
                    MenuAction::ProjectTask(TaskMenuAction::SortTasks(sort)),
                )
                .checked(sort == selected)
            }))
            .collect()
    }

    fn task_group_menu(&self) -> Vec<MenuRow> {
        let selected = self.task_group();
        std::iter::once(MenuRow::heading("Group tasks by"))
            .chain(TaskGroup::ALL.into_iter().map(|group| {
                MenuRow::item(
                    group.title(),
                    group.symbol(),
                    MenuAction::ProjectTask(TaskMenuAction::GroupTasks(group)),
                )
                .checked(group == selected)
            }))
            .collect()
    }

    fn task_shown_menu(&self) -> Vec<MenuRow> {
        let show = self.task_show();
        let row = |title: &'static str, symbol: &'static str, shown: Shown, on: bool| {
            MenuRow::item(
                title,
                symbol,
                MenuAction::ProjectTask(TaskMenuAction::ToggleShown(shown)),
            )
            .checked(on)
        };
        vec![
            MenuRow::heading("Show"),
            row(
                "Done and dropped",
                "checkmark.circle.fill",
                Shown::Closed,
                show.closed,
            ),
            row(
                "Subtasks as their own rows",
                "arrow.turn.down.right",
                Shown::SubtaskRows,
                show.subtask_rows,
            ),
            row(
                "Tasks agents added",
                "sparkle",
                Shown::AgentAdded,
                show.agent_added,
            ),
        ]
    }

    /// One of the small icons beside the add box. Blue once it's off its
    /// default, as the Inbox's sort and group icons brighten.
    fn render_task_tool(
        &self,
        id: &'static str,
        symbol: &'static str,
        tip: String,
        changed: bool,
        cx: &mut Context<Self>,
    ) -> gpui_kit::base::ObservedElement<Stateful<Div>> {
        let hover = style::hover_fill(cx);
        let color = if changed {
            style::link_text(cx)
        } else {
            style::secondary_text(cx)
        };
        tipped(
            div()
                .id(id)
                .relative()
                .flex_none()
                .size(px(28.))
                .rounded(px(6.))
                .flex()
                .items_center()
                .justify_center()
                .cursor_pointer()
                .text_color(color)
                .hover(move |s| s.bg(hover)),
            tip,
        )
        .child(crate::icons::symbol(symbol).with_size(px(15.)))
    }

    /// A tool that opens a menu hung under it.
    fn render_task_menu_tool(
        &self,
        id: &'static str,
        symbol: &'static str,
        tip: String,
        changed: bool,
        rows: fn(&Self) -> Vec<MenuRow>,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let placed: std::rc::Rc<std::cell::Cell<Bounds<Pixels>>> = Default::default();
        let anchor = placed.clone();
        self.render_task_tool(id, symbol, tip, changed, cx)
            .on_click(cx.listener(move |this, _: &ClickEvent, window, cx| {
                let button = anchor.get();
                let at = point(button.left(), button.bottom() + px(6.));
                this.open_menu(None, rows(this), at, false, window, cx);
            }))
            .child(
                canvas(move |bounds, _, _| placed.set(bounds), |_, _, _, _| {})
                    .absolute()
                    .top_0()
                    .left_0()
                    .size_full(),
            )
            .into_any_element()
    }

    /// The icons beside the add box: what shows, the sort, the grouping, and
    /// the board.
    fn render_task_tools(&self, cx: &mut Context<Self>) -> AnyElement {
        let (show, sort, group) = (self.task_show(), self.task_sort(), self.task_group());
        let board = self.tasks.page.board;
        h_flex()
            .flex_none()
            .gap(px(2.))
            .child(self.render_task_menu_tool(
                "task-shown",
                "line.3.horizontal.decrease",
                "Choose which tasks show".into(),
                show != Show::default(),
                Self::task_shown_menu,
                cx,
            ))
            .child(self.render_task_menu_tool(
                "task-sort",
                "arrow.up.arrow.down",
                "Sort tasks".into(),
                sort != TaskSort::default(),
                Self::task_sort_menu,
                cx,
            ))
            .child(self.render_task_menu_tool(
                "task-group",
                "rectangle.3.group",
                "Group tasks".into(),
                group != TaskGroup::default(),
                Self::task_group_menu,
                cx,
            ))
            .child(
                self.render_task_tool(
                    "task-board",
                    "square.grid.2x2",
                    if board {
                        "Show the task list"
                    } else {
                        "Show task columns"
                    }
                    .into(),
                    board,
                    cx,
                )
                .on_click(cx.listener(|this, _: &ClickEvent, _, cx| {
                    this.tasks.page.board = !this.tasks.page.board;
                    cx.notify();
                })),
            )
            .into_any_element()
    }

    fn render_workspace_task(
        &self,
        line: &Line,
        section: &str,
        sort: TaskSort,
        by_status: bool,
        cx: &Context<Self>,
    ) -> AnyElement {
        let (task, status) = (line.task, line.status);
        let board = self.tasks.page.board;
        let selected = self
            .tasks
            .active_drawer
            .as_ref()
            .is_some_and(|(_, id)| id == &task.id);
        let hover = style::hover_fill(cx);
        let mut secondary = vec![self.task_projects_label(task)];
        // Under a status heading or in its column, the heading says it.
        if !by_status {
            secondary.push(task.workspace_group(status).to_owned());
        }
        if !task.tags.is_empty() {
            secondary.push(task.tags.join(", "));
        }
        if let Some(parent) = task
            .parent_id
            .as_deref()
            .and_then(|id| self.task_for(&task.project_id, id))
        {
            secondary.push(format!("Subtask of {}", parent.title));
        } else if let Some(note) = task
            .details
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .and_then(|s| s.lines().next())
        {
            secondary.push(note.chars().take(128).collect());
        }
        let when = task_view::when(task, sort, crate::now_ms());
        let id = task.id.clone();
        let faint = |symbol: &'static str, text: String| {
            h_flex()
                .flex_none()
                .gap(px(4.))
                .text_color(style::secondary_text(cx))
                .text_size(px(style::size::SMALL))
                .child(crate::icons::symbol(symbol).with_size(px(11.)))
                .child(text)
        };
        let mut row = h_flex()
            .id(SharedString::from(format!("workspace-{section}-{id}")))
            .w_full()
            .gap(px(10.))
            .border_color(style::hairline(cx))
            .border_b_1()
            .px(px(9.))
            .py(px(8.))
            .cursor_pointer()
            .when(board, |el| {
                el.rounded(px(7.))
                    .bg(style::chip_fill(cx))
                    .border_1()
                    .items_start()
            })
            .when(selected, |el| el.bg(style::sidebar_selected(cx)))
            .hover(move |s| s.bg(hover))
            .child(status_icon(status, cx))
            .child(
                v_flex()
                    .flex_1()
                    .min_w_0()
                    .gap(px(3.))
                    .child(
                        div()
                            .text_size(px(style::size::WORK))
                            .font_weight(FontWeight::MEDIUM)
                            .when(task.state.closed(), |el| {
                                el.text_color(style::secondary_text(cx))
                            })
                            .when(!board, |el| el.truncate())
                            .child(task.title.clone()),
                    )
                    .child(
                        div()
                            .truncate()
                            .text_size(px(style::size::DETAIL))
                            .text_color(style::secondary_text(cx))
                            .child(secondary.join(" · ")),
                    ),
            );
        if let Some((done, total)) = line.subtasks {
            row = row.child(faint("arrow.turn.down.right", format!("{done}/{total}")));
        }
        if !task.thread_ids.is_empty() {
            row = row.child(faint("bubble.left", task.thread_ids.len().to_string()));
        }
        tipped(
            row.child(
                div()
                    .flex_none()
                    .text_size(px(style::size::SMALL))
                    .text_color(style::secondary_text(cx))
                    .child(when),
            ),
            format!("Open task {}", task.title),
        )
        .on_click(cx.listener(move |this, _: &ClickEvent, window, cx| {
            this.open_workspace_task(&id, window, cx)
        }))
        .into_any_element()
    }

    pub(crate) fn reveal_ready_tasks(&mut self) {
        if self.has_unread_tasks() {
            self.tasks.page.filter = Filter::All;
            self.tasks.page.board = false;
        }
    }

    /// The top of the page: the bear, the view's name and its numbers.
    fn render_tasks_band(&mut self, counts: Counts, cx: &mut Context<Self>) -> AnyElement {
        // The picture a home page shows, at six sevenths: 240 by 180.
        let picture = self.render_home_picture(crate::home_page::Art::Tasks, 6. / 7., cx);
        let title = match &self.tasks.page.filter {
            Filter::All => "Tasks".to_owned(),
            filter => filter.label(self),
        };
        let count = |id: &'static str, value: usize, label: &'static str, tip: &'static str| {
            tipped_as(
                h_flex()
                    .id(id)
                    .flex_none()
                    .items_baseline()
                    .gap(px(6.))
                    .rounded(px(9.))
                    .px(px(12.))
                    .py(px(8.))
                    .bg(style::primary_opacity(cx, 0.04)),
                tip,
                Role::GenericContainer,
            )
            .child(
                div()
                    .text_size(px(17.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(value.to_string()),
            )
            .child(
                div()
                    .text_size(px(style::size::LABEL))
                    .text_color(style::secondary_text(cx))
                    .child(label),
            )
        };
        h_flex()
            .flex_none()
            .w_full()
            .items_center()
            .gap(px(26.))
            .px(px(28.))
            .pt(px(18.))
            // Room under the picture for what it says when it's poked.
            .pb(px(26.))
            .child(picture)
            .child(
                v_flex()
                    .min_w_0()
                    .flex_1()
                    .gap(px(16.))
                    .child(
                        h_flex()
                            .items_center()
                            .gap(px(8.))
                            .child(
                                div()
                                    .min_w_0()
                                    .truncate()
                                    .text_size(px(24.))
                                    .line_height(px(29.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .child(title),
                            )
                            .child(crate::home_page::info_tip("tasks-more", TASKS_MORE, cx)),
                    )
                    .child(
                        h_flex()
                            .flex_wrap()
                            .gap(px(10.))
                            .child(count(
                                "tasks-open",
                                counts.open,
                                "open",
                                "Tasks here that aren't done or dropped",
                            ))
                            .child(count(
                                "tasks-need-you",
                                counts.needs_you,
                                if counts.needs_you == 1 {
                                    "needs you"
                                } else {
                                    "need you"
                                },
                                "Open tasks here waiting on you",
                            ))
                            .child(count(
                                "tasks-added",
                                counts.added_this_week,
                                "added this week",
                                "Tasks here added in the last 7 days",
                            )),
                    ),
            )
            .into_any_element()
    }

    pub(crate) fn render_all_tasks(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        if !self.task_workspace_on() {
            return div().into_any_element();
        }
        let board = self.tasks.page.board;
        let (show, sort) = (self.task_show(), self.task_sort());
        let group = if board {
            TaskGroup::Status
        } else {
            self.task_group()
        };
        let app = cx.weak_entity();
        let quick = self
            .tasks
            .page
            .quick
            .get_or_insert_with(|| cx.new(|cx| TaskCapture::new(app, false, window, cx)))
            .clone();
        let ready = self.render_ready_tasks(cx);
        let counts = {
            let here: Vec<_> = self
                .tasks
                .by_project
                .values()
                .flatten()
                .map(|t| (t, self.task_status(t)))
                .filter(|(t, s)| self.tasks.page.matches(t, *s))
                .collect();
            task_view::counts(&here, crate::now_ms())
        };
        let band = self.render_tasks_band(counts, cx);
        let tools = self.render_task_tools(cx);
        let all: Vec<_> = self
            .tasks
            .by_project
            .values()
            .flatten()
            .map(|t| (t, self.task_status(t)))
            .collect();
        let matching: Vec<_> = all
            .iter()
            .copied()
            .filter(|(t, s)| self.tasks.page.matches(t, *s) && !self.is_ready_task(t))
            .collect();
        let hidden = if show.closed {
            0
        } else {
            matching.iter().filter(|(t, _)| t.state.closed()).count()
        };
        let projects: Vec<(String, String)> = self
            .projects
            .list
            .iter()
            .map(|p| (p.id.clone(), p.title.clone()))
            .collect();
        let lines = task_view::lines(&matching, &all, show, sort);
        let empty = lines.is_empty();
        let mut sections = task_view::sections(lines, group, &projects);
        if board {
            sections.sort_by_key(|s| {
                BOARD_ORDER
                    .iter()
                    .position(|name| s.title == *name)
                    .unwrap_or(BOARD_ORDER.len())
            });
        }
        let by_status = group == TaskGroup::Status;
        let mut rows = if board {
            h_flex().items_start().gap(px(14.))
        } else {
            v_flex().w_full()
        };
        if empty && hidden == 0 && ready.is_none() {
            rows = rows.child(
                div()
                    .p(px(16.))
                    .text_color(style::secondary_text(cx))
                    .child("No tasks here yet"),
            );
        }
        for section in &sections {
            let mut column = v_flex()
                .flex_none()
                .when(board, |el| el.w(px(272.)).gap(px(6.)))
                .when(!board, |el| el.w_full());
            let collapsed =
                !section.title.is_empty() && self.tasks.page.collapsed.contains(&section.key);
            if !section.title.is_empty() {
                let key = section.key.clone();
                column = column.child(
                    tipped(
                        h_flex()
                            .id(SharedString::from(format!("task-section-{key}")))
                            .gap(px(7.))
                            .cursor_pointer()
                            .py(px(10.))
                            .text_size(px(style::size::LABEL))
                            .child(
                                crate::icons::symbol(if collapsed {
                                    "chevron.right"
                                } else {
                                    "chevron.down"
                                })
                                .with_size(px(10.)),
                            )
                            .child(
                                div()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .child(section.title.clone()),
                            )
                            .child(
                                div()
                                    .text_color(style::secondary_text(cx))
                                    .child(section.lines.len().to_string()),
                            ),
                        format!(
                            "{} {} tasks",
                            if collapsed { "Show" } else { "Hide" },
                            section.title
                        ),
                    )
                    .on_click(cx.listener(
                        move |this, _: &ClickEvent, _, cx| {
                            if !this.tasks.page.collapsed.remove(&key) {
                                this.tasks.page.collapsed.insert(key.clone());
                            }
                            cx.notify();
                        },
                    )),
                );
            }
            if !collapsed {
                for line in &section.lines {
                    column = column.child(self.render_workspace_task(
                        line,
                        &section.key,
                        sort,
                        by_status,
                        cx,
                    ));
                }
            }
            rows = rows.child(column);
        }
        // Finished work stays out of a newest-first list until it's asked for.
        let closed = (hidden > 0).then(|| {
            let hover = cx.theme().foreground;
            tipped(
                div()
                    .id("task-show-closed")
                    .px(px(9.))
                    .py(px(12.))
                    .cursor_pointer()
                    .text_size(px(style::size::LABEL))
                    .text_color(style::secondary_text(cx))
                    .hover(move |s| s.text_color(hover))
                    .child(format!("{hidden} done or dropped")),
                "Show done and dropped tasks",
            )
            .on_click(cx.listener(|this, _: &ClickEvent, window, cx| {
                this.run_project_task_menu(TaskMenuAction::ToggleShown(Shown::Closed), window, cx);
            }))
        });
        v_flex()
            .size_full()
            .bg(cx.theme().background)
            .child(band)
            .child(
                h_flex()
                    .flex_none()
                    .w_full()
                    .items_start()
                    .gap(px(8.))
                    .px(px(16.))
                    .pb(px(10.))
                    .child(div().min_w_0().flex_1().child(quick))
                    .child(tools),
            )
            .child(
                div()
                    .id("workspace-list")
                    .min_h_0()
                    .flex_1()
                    .w_full()
                    .overflow_y_scroll()
                    .when(board, |el| el.overflow_x_scroll())
                    .px(px(16.))
                    .pb(px(16.))
                    .children(ready)
                    .child(rows)
                    .children(closed),
            )
            .into_any_element()
    }

    pub(crate) fn render_task_memberships(
        &self,
        task: &ProjectTask,
        cx: &Context<Self>,
    ) -> AnyElement {
        let id = task.id.clone();
        let pid = task.project_id.clone();
        tipped(
            div()
                .id("task-projects")
                .min_w_0()
                .truncate()
                .rounded(px(5.))
                .px(px(7.))
                .py(px(4.))
                .bg(style::chip_fill(cx))
                .text_size(px(style::size::DETAIL))
                .cursor_pointer()
                .child(format!("{}  +", self.task_projects_label(task))),
            "Add or remove projects",
        )
        .on_click(cx.listener(move |this, ev: &ClickEvent, window, cx| {
            let Some(task) = this.task_for(&pid, &id) else {
                return;
            };
            let rows = this
                .projects
                .list
                .iter()
                .filter(|p| !p.archived || task.memberships().contains(&p.id))
                .map(|p| {
                    MenuRow::item(
                        p.title.clone(),
                        if task.memberships().contains(&p.id) {
                            "checkmark"
                        } else {
                            "folder"
                        },
                        MenuAction::ProjectTask(TaskMenuAction::ToggleProject {
                            project_id: pid.clone(),
                            task_id: id.clone(),
                            member: p.id.clone(),
                        }),
                    )
                })
                .collect();
            this.open_menu(None, rows, ev.position(), false, window, cx);
        }))
        .into_any_element()
    }

    pub(crate) fn render_task_tags(
        &mut self,
        task: &ProjectTask,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        if !self
            .tasks
            .page
            .tags
            .as_ref()
            .is_some_and(|(id, tags, _, _)| id == &task.id && tags == &task.tags)
        {
            let input = cx.new(|cx| InputState::new(window, cx).placeholder("Add tags"));
            input.update(cx, |state, cx| {
                state.set_value(task.tags.join(", "), window, cx)
            });
            let pid = task.project_id.clone();
            let id = task.id.clone();
            let sub = cx.subscribe_in(&input, window, move |this, input, event, _, cx| {
                if let InputEvent::PressEnter { .. } = event {
                    let Some(task) = this.task_for(&pid, &id) else {
                        return;
                    };
                    let tags = parse_tags(input.read(cx).value().as_ref());
                    if tags != task.tags {
                        let fields = Map::from_iter([("tags".into(), json!(&tags))]);
                        this.patch_project_task(&task, move |t| t.tags = tags, fields, cx);
                    }
                }
            });
            self.tasks.page.tags = Some((task.id.clone(), task.tags.clone(), input, sub));
        }
        let Some((_, _, input, _)) = self.tasks.page.tags.as_ref() else {
            return div().into_any_element();
        };
        tipped_as(
            div().id("task-tags").min_w_0().flex_1(),
            "Separate tags with commas and press Return to save",
            Role::GenericContainer,
        )
        .child(Input::new(input).small())
        .into_any_element()
    }
}

fn parse_tags(text: &str) -> Vec<String> {
    let mut seen = BTreeSet::new();
    text.split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty() && seen.insert(s.to_lowercase()))
        .map(str::to_owned)
        .collect()
}

/// Both entry points create a task only. A failed write leaves the title and
/// selections intact so they can be corrected or retried.
struct TaskCapture {
    app: WeakEntity<Threadbear>,
    modal: bool,
    dialog_focus: Option<FocusHandle>,
    details: Option<String>,
    input: Entity<InputState>,
    tags: Entity<InputState>,
    projects: Vec<String>,
    _subs: Vec<Subscription>,
    saving: bool,
    error: Option<String>,
    choosing: bool,
}

impl TaskCapture {
    fn new(
        app: WeakEntity<Threadbear>,
        modal: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let placeholder = if modal {
            "What do you want to come back to?"
        } else {
            "Add a task for later…"
        };
        let input = cx.new(|cx| InputState::new(window, cx).placeholder(placeholder));
        let tags = cx.new(|cx| InputState::new(window, cx).placeholder("Add tags"));
        let subs = [&input, &tags]
            .into_iter()
            .map(|field| {
                cx.subscribe_in(field, window, |this, _, event, window, cx| match event {
                    InputEvent::PressEnter { .. } => this.save(window, cx),
                    // The box's end swaps between the shortcut and Save.
                    InputEvent::Change => cx.notify(),
                    _ => {}
                })
            })
            .collect();
        Self {
            app,
            modal,
            dialog_focus: None,
            details: None,
            input,
            tags,
            projects: Vec::new(),
            _subs: subs,
            saving: false,
            error: None,
            choosing: false,
        }
    }

    fn save(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let title = self.input.read(cx).value().trim().to_owned();
        if self.saving || title.is_empty() {
            return;
        }
        let Some(app) = self.app.upgrade() else {
            return;
        };
        if !app.read(cx).task_workspace_on() {
            return;
        }
        let mut projects = self.projects.clone();
        let mut tags = parse_tags(self.tags.read(cx).value().as_ref());
        if !self.modal {
            match &app.read(cx).tasks.page.filter {
                Filter::Project(id) => projects.push(id.clone()),
                Filter::Tag(tag) => tags.push(tag.clone()),
                _ => {}
            }
        }
        let mut params = json!({"title":title,"list":"Backlog","projectIds":projects,"tags":tags});
        if let Some(details) = &self.details {
            params["details"] = json!(details);
        }
        let going = crate::call_action(app.read(cx).client.clone(), "tasks.create", params);
        self.saving = true;
        self.error = None;
        cx.notify();
        cx.spawn_in(window, async move |this, cx| {
            let result = going.await;
            this.update_in(cx, |this, window, cx| {
                this.saving = false;
                match result {
                    Ok(value) => {
                        this.input.update(cx, |s, cx| s.set_value("", window, cx));
                        app.update(cx, |app, cx| {
                            if let Ok(task) =
                                serde_json::from_value::<ProjectTask>(value["task"].clone())
                            {
                                app.replace_task_if_newer(task.clone());
                                if !this.modal {
                                    app.tasks.page.collapsed.remove("status:Backlog");
                                    if !app.tasks.page.filter.matches(&task, app.task_status(&task))
                                    {
                                        app.tasks.page.filter = Filter::All;
                                    }
                                    app.open_workspace_task(&task.id, window, cx);
                                }
                            }
                            app.flash_done("Saved to Backlog", cx);
                            cx.notify();
                        });
                        // A second dialog can open above this one during the save.
                        if this
                            .dialog_focus
                            .as_ref()
                            .is_some_and(|focus| focus.contains_focused(window, cx))
                        {
                            window.close_dialog(cx);
                        } else if this.modal {
                            // The covered form stays open as a fresh capture.
                            this.details = None;
                            this.projects.clear();
                            this.choosing = false;
                            this.tags.update(cx, |s, cx| s.set_value("", window, cx));
                        }
                    }
                    Err(error) => this.error = Some(error.message),
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }
}

impl Render for TaskCapture {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let hover = style::hover_fill(cx);
        let mut content = v_flex().w_full().gap(px(10.));
        let title = tipped_as(
            div().id("task-capture-title").min_w_0().flex_1(),
            "Type a task and press Return to save to Backlog",
            Role::GenericContainer,
        )
        .child(Input::new(&self.input).disabled(self.saving));
        let mut line = h_flex().w_full().gap(px(8.));
        if self.modal {
            content = content
                .child(div().font_weight(FontWeight::SEMIBOLD).child("New task"))
                .child(h_flex().w_full().child(title))
                .when_some(self.details.as_ref(), |el, _| {
                    el.child(
                        div()
                            .text_size(px(style::size::DETAIL))
                            .text_color(style::secondary_text(cx))
                            .child("The full suggestion will be saved in the description."),
                    )
                });
            let label = if self.projects.is_empty() {
                "No project".to_owned()
            } else {
                format!("Projects ({})", self.projects.len())
            };
            line = line
                .child(
                    div()
                        .text_size(px(style::size::LABEL))
                        .text_color(style::secondary_text(cx))
                        .child("Backlog"),
                )
                .child(
                    tipped(
                        div()
                            .id("task-capture-project")
                            .rounded(px(6.))
                            .p(px(6.))
                            .bg(style::chip_fill(cx))
                            .cursor_pointer()
                            .text_size(px(style::size::LABEL))
                            .child(label),
                        "Choose projects for this task",
                    )
                    .on_click(cx.listener(|this, _: &ClickEvent, _, cx| {
                        this.choosing = !this.choosing;
                        cx.notify();
                    })),
                )
                .child(
                    tipped_as(
                        div().id("task-capture-tags").min_w_0().flex_1(),
                        "Separate tags with commas",
                        Role::GenericContainer,
                    )
                    .child(Input::new(&self.tags).small().disabled(self.saving)),
                );
        } else {
            line = line.child(title);
        }
        // The page's box saves on Return, so until something is typed its
        // end offers the full form.
        let typed = !self.input.read(cx).value().trim().is_empty();
        if !self.modal && !typed && !self.saving {
            let key = self.app.upgrade().and_then(|app| {
                app.read(cx)
                    .shortcut_display(threadbear_core::shortcuts::ShortcutCommand::NewTask)
            });
            return content
                .child(
                    line.child(
                        tipped(
                            div()
                                .id("new-workspace-task")
                                .rounded(px(6.))
                                .px(px(8.))
                                .py(px(6.))
                                .bg(style::chip_fill(cx))
                                .cursor_pointer()
                                .hover(move |s| s.bg(hover))
                                .text_size(px(style::size::DETAIL))
                                .text_color(style::secondary_text(cx))
                                .child(key.unwrap_or_else(|| "+".to_owned())),
                            "New task from anywhere",
                        )
                        .on_click(cx.listener(
                            |this, _: &ClickEvent, window, cx| {
                                if let Some(app) = this.app.upgrade() {
                                    app.update(cx, |app, cx| app.open_task_capture(window, cx));
                                }
                            },
                        )),
                    ),
                )
                .when_some(self.error.clone(), |el, error| {
                    el.child(div().text_color(cx.theme().danger).child(error))
                });
        }
        content = content.child(
            line.child(
                tipped(
                    div()
                        .id("task-capture-save")
                        .rounded(px(6.))
                        .px(px(12.))
                        .py(px(6.))
                        .cursor_pointer()
                        .bg(style::sidebar_selected(cx))
                        .hover(move |s| s.bg(hover))
                        .text_size(px(style::size::LABEL))
                        .child(if self.saving {
                            "Saving…"
                        } else if self.modal {
                            "Save task ↵"
                        } else {
                            "Save ↵"
                        }),
                    "Save to Backlog without starting a thread",
                )
                .on_click(cx.listener(|this, _: &ClickEvent, window, cx| this.save(window, cx))),
            ),
        );
        if self.choosing {
            if let Some(app) = self.app.upgrade() {
                let mut choices = v_flex()
                    .id("capture-projects")
                    .max_h(px(200.))
                    .overflow_y_scroll();
                for p in app.read(cx).projects.list.iter().filter(|p| !p.archived) {
                    let id = p.id.clone();
                    let selected = self.projects.contains(&id);
                    choices = choices.child(
                        tipped(
                            div()
                                .id(SharedString::from(format!("capture-{id}")))
                                .cursor_pointer()
                                .p(px(6.))
                                .text_size(px(style::size::LABEL))
                                .hover(move |s| s.bg(hover))
                                .child(format!(
                                    "{}  {}",
                                    if selected { "✓" } else { "+" },
                                    p.title
                                )),
                            format!("Toggle {}", p.title),
                        )
                        .on_click(cx.listener(
                            move |this, _: &ClickEvent, _, cx| {
                                if this.saving {
                                    return;
                                }
                                if selected {
                                    this.projects.retain(|p| p != &id);
                                } else {
                                    this.projects.push(id.clone());
                                }
                                cx.notify();
                            },
                        )),
                    );
                }
                content = content.child(choices);
            }
        }
        content.when_some(self.error.clone(), |el, error| {
            el.child(div().text_color(cx.theme().danger).child(error))
        })
    }
}

// Task titles have an 80 UTF-16 unit limit on the runner. The complete
// suggestion goes into details when it is longer than the editable title.
fn suggestion_title(text: &str) -> String {
    let mut units = 0;
    text.chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= 80
        })
        .collect::<String>()
        .trim_end()
        .to_string()
}

impl Threadbear {
    pub(crate) fn capture_follow_up(
        &mut self,
        thread_id: &str,
        text: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(thread) = self.threads.get(thread_id).filter(|t| !t.is_remote()) else {
            return;
        };
        let projects = thread
            .projects
            .iter()
            .flatten()
            .filter(|p| self.project(&p.id).is_some_and(|p| !p.archived))
            .map(|p| p.id.clone())
            .take(12)
            .collect();
        self.show_task_capture(text, projects, window, cx);
    }

    pub(crate) fn open_task_capture(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.show_task_capture("", Vec::new(), window, cx);
    }

    fn show_task_capture(
        &mut self,
        text: &str,
        projects: Vec<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.task_workspace_on() || window.has_active_dialog(cx) {
            return;
        }
        let app = cx.weak_entity();
        let view = cx.new(|cx| {
            let mut form = TaskCapture::new(app, true, window, cx);
            form.projects = projects;
            if !text.is_empty() {
                let title = suggestion_title(text);
                if text != title {
                    form.details = Some(text.to_owned());
                }
                form.input
                    .update(cx, |input, cx| input.set_value(title, window, cx));
            }
            form
        });
        let input = view.read(cx).input.clone();
        let opened = view.clone();
        window.open_dialog(cx, move |dialog, _, _| {
            let submit = view.clone();
            dialog
                .w(px(540.))
                .child(view.clone())
                .footer(div())
                // Inputs submit through PressEnter. Auto-closing on Confirm would
                // drop the form before it receives that event with Reduce Motion.
                .on_ok(move |_, window, cx| {
                    let form = submit.read(cx);
                    let title = form.input.read(cx).focus_handle(cx);
                    let tags = form.tags.read(cx).focus_handle(cx);
                    // Return over either field, its padding or the dialog itself
                    // saves once (save guards against a second PressEnter).
                    // The separate Close button keeps its default action.
                    if !title.within_focused(window, cx) && !tags.within_focused(window, cx) {
                        return true;
                    }
                    submit.update(cx, |form, cx| form.save(window, cx));
                    false
                })
        });
        // open_dialog focuses the host synchronously, before we focus the input.
        opened.update(cx, |form, cx| form.dialog_focus = window.focused(cx));
        window.defer(cx, move |window, cx| {
            input.update(cx, |s, cx| s.focus(window, cx));
            crate::web_panels::keyboard_to_app(window);
        });
    }

    pub(crate) fn stage_task_thread(
        &mut self,
        task: &ProjectTask,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.new_thread.creating {
            return;
        }
        let composer = self.ensure_new_composer(window, cx);
        if composer.read(cx).holds_anything(cx) {
            self.show_error(
                "There’s an unsent new thread. Send or clear that draft first.".to_owned(),
                cx,
            );
            return;
        }
        let mut words = task.title.clone();
        if let Some(details) = &task.details {
            words.push_str(&format!("\n\n{details}"));
        }
        for child in self
            .storage_tasks_for(&task.project_id)
            .iter()
            .filter(|t| t.parent_id.as_deref() == Some(task.id.as_str()) && !t.state.closed())
        {
            words.push_str(&format!("\n• {}", child.title));
        }
        let project = task
            .memberships()
            .iter()
            .find_map(|id| self.project(id))
            .cloned();
        self.start_thread_about(words, window, cx);
        self.choose_new_thread_runner(None, true, cx);
        self.new_thread.picks.project = project.as_ref().map(|p| p.id.clone());
        self.new_thread.picks.cwd = project.as_ref().and_then(|p| p.folders.first().cloned());
        self.new_thread.task = Some((task.id.clone(), task.title.clone()));
        cx.notify();
    }

    pub(crate) fn link_sent_task(&mut self, id: String, thread_id: &str, cx: &mut Context<Self>) {
        let going = crate::call_action(
            self.client.clone(),
            "tasks.update",
            json!({"taskId":id,"addThread":thread_id,"state":"doing"}),
        );
        cx.spawn(async move |this, cx| {
            let result = going.await;
            this.update(cx, |this, cx| {
                match result {
                    Ok(value) => {
                        if let Ok(task) =
                            serde_json::from_value::<ProjectTask>(value["task"].clone())
                        {
                            this.replace_task_if_newer(task);
                        }
                    }
                    Err(error) => this.show_error(
                        format!(
                            "Started the thread, but couldn’t link the task. {}",
                            error.message
                        ),
                        cx,
                    ),
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }
}

#[cfg(test)]
mod tests {
    use super::{parse_tags, suggestion_title, Filter, ProjectFilter, ProjectStats};
    use serde_json::json;
    use threadbear_core::project_tasks::decode_list;
    use threadbear_core::project_tasks::Status;

    #[test]
    fn a_long_follow_up_respects_the_runner_title_limit() {
        let prefix = "a".repeat(79);
        assert_eq!(suggestion_title(&format!("{prefix}🌱 next")), prefix);
        assert_eq!(suggestion_title("Research 🌱"), "Research 🌱");
    }

    #[test]
    fn filters_use_live_status_and_all_memberships() {
        let tasks = decode_list(&json!([{
            "id":"t","number":1,"projectId":"old","projectIds":["new","also"],
            "title":"Test","state":"todo","tags":["Design"],"list":"Up next"
        }]));
        let task = &tasks[0];
        assert!(Filter::Next.matches(task, Status::Todo));
        assert!(!Filter::Next.matches(task, Status::Doing));
        assert!(Filter::NeedsYou.matches(task, Status::NeedsYou));
        assert!(Filter::Project("also".to_owned()).matches(task, Status::Todo));
        assert!(!Filter::Project("old".to_owned()).matches(task, Status::Todo));
        assert!(Filter::Tag("Design".to_owned()).matches(task, Status::Todo));
        assert!(!Filter::Unfiled.matches(task, Status::Todo));
    }

    #[test]
    fn a_project_row_counts_the_tasks_its_filter_shows() {
        let stats = ProjectStats {
            total: 5,
            open: 1,
            needs_you: 1,
            latest: None,
        };
        assert_eq!(stats.count(ProjectFilter::All, true), 5);
        assert_eq!(stats.count(ProjectFilter::HasTasks, true), 5);
        assert_eq!(stats.count(ProjectFilter::All, false), 1);
        assert_eq!(stats.count(ProjectFilter::HasTasks, false), 1);
        assert_eq!(stats.count(ProjectFilter::Open, true), 1);
        assert_eq!(stats.count(ProjectFilter::NeedsYou, false), 1);
        assert!(!ProjectStats::default().matches(ProjectFilter::NeedsYou));
    }

    #[test]
    fn capture_and_drawer_parse_the_same_tags() {
        assert_eq!(parse_tags(" Design, idea, DESIGN,, "), ["Design", "idea"]);
        assert!(parse_tags(" ,").is_empty());
    }
}
