//! The Tasks page's table (its List layout): headings that sort when clicked,
//! and each row's cells lined up under them. Which columns there are, and which
//! fit, is the core's (`task_table.rs`).
use super::list::{render_priority, render_tags};
use super::*;
use threadbear_core::inbox_priority::due_day;
use threadbear_core::task_capture::{due_label, today};
use threadbear_core::task_table::{fit_columns, TaskColumn, COLUMN_GAP, ROW_PAD};

/// Before the first frame has measured the page.
const WIDTH_GUESS: f32 = 1000.;
/// What a heading's hover fill reaches past its words, either side.
const HEADING_REACH: f32 = 6.;

impl Threadbear {
    fn list_task_columns(&self) -> Vec<TaskColumn> {
        let width = match self.tasks.page.table_width.get() {
            0. => WIDTH_GUESS,
            width => width,
        };
        fit_columns(width, self.task_sort(), self.changed_column_on())
    }

    pub(super) fn changed_column_on(&self) -> bool {
        self.settings.saved.task_changed_column.unwrap_or(false)
    }

    /// The headings, over the scrolling rows so they stay put.
    pub(super) fn render_table_headings(&self, cx: &mut Context<Self>) -> AnyElement {
        let sort = self.task_sort();
        let headings: Vec<AnyElement> = self
            .list_task_columns()
            .into_iter()
            .map(|column| self.render_table_heading(column, sort, cx))
            .collect();
        let width = self.tasks.page.table_width.clone();
        let app = cx.entity().downgrade();
        let changed = self.changed_column_on();
        div()
            .flex_none()
            .w_full()
            .px(px(16.))
            .child(
                h_flex()
                    .relative()
                    .w_full()
                    .h(px(31.))
                    .gap(px(COLUMN_GAP))
                    .px(px(ROW_PAD))
                    .border_b_1()
                    .border_color(style::hairline(cx))
                    .children(headings)
                    // The width it was given, for which columns fit; drawn
                    // again only when that changes them.
                    .child(
                        canvas(
                            move |bounds, _, cx| {
                                let now = f32::from(bounds.size.width) / style::zoom_scale();
                                let before = width.replace(now);
                                if fit_columns(before, sort, changed)
                                    != fit_columns(now, sort, changed)
                                {
                                    app.update(cx, |_, cx| cx.notify()).ok();
                                }
                            },
                            |_, _, _, _| {},
                        )
                        .absolute()
                        .top_0()
                        .left_0()
                        .size_full(),
                    ),
            )
            .into_any_element()
    }

    /// One heading: a click sorts by it, another turns that round. Its tip
    /// says the order a click gives.
    fn render_table_heading(
        &self,
        column: TaskColumn,
        sort: TaskSort,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let on = TaskColumn::of(sort) == column;
        let next = column.click(sort);
        let hover = style::hover_fill(cx);
        let group = SharedString::from(format!("task-heading-{}", column.heading()));
        let arrow = div()
            .flex_none()
            .child(crate::icons::symbol(if on { sort } else { next }.arrow()).with_size(px(10.)))
            .when(on, |el| el.text_color(style::control_accent(cx)))
            .when(!on, |el| {
                el.invisible().group_hover(group.clone(), |s| s.visible())
            });
        let heading = tipped(
            h_flex()
                .id(group.clone())
                .group(group)
                .h(px(23.))
                .mx(px(-HEADING_REACH))
                .px(px(HEADING_REACH))
                .gap(px(3.))
                .rounded(px(5.))
                .cursor_pointer()
                .whitespace_nowrap()
                .text_size(px(style::size::DETAIL))
                .when(on, |el| el.font_weight(FontWeight::SEMIBOLD))
                .when(!on, |el| el.text_color(style::secondary_text(cx)))
                .hover(move |s| s.bg(hover))
                .child(column.heading())
                .child(arrow),
            format!("Sort by {}", next.describe()),
        )
        .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
            this.choose_task_order(Some(column.click(this.task_sort())), None, cx);
        }));
        lay_cell(column).child(heading).into_any_element()
    }

    /// A row under the headings: `lead` (its fold arrow and status) and
    /// the title in the Task column, then a cell for each of the others.
    /// Priority and Needs you matter too much to go with their columns in
    /// a narrow pane: they move in beside the title.
    pub(super) fn render_table_cells(
        &self,
        line: &Line,
        lead: Vec<AnyElement>,
        title: Div,
        cx: &App,
    ) -> Vec<AnyElement> {
        // The Task column's own, which there's always one of.
        let mut task_cell = Some((lead, title));
        let columns = self.list_task_columns();
        let hidden = |column| !columns.contains(&column);
        let mut priority =
            hidden(TaskColumn::Priority).then(|| render_priority(line.task.priority, cx));
        let mut asks = hidden(TaskColumn::Status)
            .then(|| row_asks(line, cx))
            .flatten();
        columns
            .into_iter()
            .map(|column| {
                let cell = lay_cell(column)
                    .overflow_hidden()
                    .text_size(px(style::size::DETAIL))
                    .text_color(style::secondary_text(cx));
                if let Some((lead, title)) = task_cell.take_if(|_| column == TaskColumn::Task) {
                    // Not the quiet colour of the other cells: the title sets its own.
                    let title = title_cell(line, title, cx);
                    return lay_cell(column)
                        .gap(px(10.))
                        .children(lead)
                        .children(priority.take())
                        .child(title)
                        .children(asks.take())
                        .into_any_element();
                }
                cell.children(self.render_table_cell(line, column, cx))
                    .into_any_element()
            })
            .collect()
    }

    /// What a cell holds: nothing where the task has nothing.
    fn render_table_cell(&self, line: &Line, column: TaskColumn, cx: &App) -> Option<AnyElement> {
        let task = line.task;
        let when = |sort| task_view::when(task, sort, crate::now_ms()).into_any_element();
        match column {
            TaskColumn::Task => None,
            TaskColumn::Priority => Some(render_priority(task.priority, cx)),
            TaskColumn::Status => row_asks(line, cx)
                .or_else(|| Some(line.standing.status.heading().into_any_element())),
            TaskColumn::Tags if !task.tags.is_empty() => Some(render_tags(&task.tags, cx)),
            TaskColumn::Tags => task.filling("tags").then(|| {
                crate::project_tasks::filling_bar(
                    SharedString::from(format!("task-filling-tags-{}", task.id)),
                    64.,
                    crate::project_tasks::filling_look(cx),
                )
                .into_any_element()
            }),
            TaskColumn::Project => (!task.memberships().is_empty()).then(|| {
                // A guess the model may still change: faint until it answers.
                div()
                    .min_w_0()
                    .when(task.filling("projects"), |el| el.opacity(0.45))
                    .child(self.render_list_project(task, cx))
                    .into_any_element()
            }),
            TaskColumn::Due => {
                let day = due_day(task.due.as_deref())?;
                let now = today();
                Some(
                    div()
                        .truncate()
                        .when(day == now, |el| el.text_color(style::needs_you_text(cx)))
                        .when(day < now && !task.state.closed(), |el| {
                            el.text_color(style::removed_text(cx))
                        })
                        .child(due_label(day, now))
                        .into_any_element(),
                )
            }
            TaskColumn::Threads => match task.thread_ids.len() {
                0 => None,
                n => Some(n.to_string().into_any_element()),
            },
            TaskColumn::Added => Some(when(TaskSort::Added)),
            TaskColumn::Changed => Some(when(TaskSort::Changed)),
        }
    }
}

/// What a task wants of you, said in place of its status: Needs you, or that
/// an agent says it's finished.
fn row_asks(line: &Line, cx: &App) -> Option<AnyElement> {
    if line.standing.needs_you {
        return Some(needs_you_badge(&line.task.id, cx));
    }
    line.task
        .agent_finished()
        .then(|| crate::project_tasks::agent_finished_mark(line.task, cx))
}

/// A column's place in a row: as wide as it's set to be, the Task column
/// whatever is left.
fn lay_cell(column: TaskColumn) -> Div {
    match column.width() {
        Some(width) => h_flex().flex_none().w(px(width)),
        None => h_flex().flex_1().min_w_0(),
    }
}

/// The title on one line, then how many of its subtasks are done.
fn title_cell(line: &Line, title: Div, cx: &App) -> Div {
    h_flex()
        .flex_1()
        .min_w_0()
        .gap(px(9.))
        .child(title.min_w_0().truncate())
        .children(line.subtasks.map(|(done, total)| {
            div()
                .flex_none()
                .text_size(px(style::size::SMALL))
                .text_color(style::secondary_text(cx))
                .child(format!("{done} of {total}"))
        }))
}
