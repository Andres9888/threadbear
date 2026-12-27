//! Slide-over Linear-style inspector drawer for a selected `ProjectTask`.
//! Opened beside the project page or its Tasks workspace when clicking any
//! task row or board card.
use crate::app::Threadbear;
use crate::due_calendar;
use crate::icons;
use crate::project_tasks::{
    list_color, needs_you_badge, priority_color, status_turning, TaskDetailsEdit, TaskMenuAction,
    TaskTitleEdit,
};
use crate::sidebar::{MenuAction, MenuRow};
use crate::style::{self, px};
use gpui_kit::component::input::{Input, InputEvent, InputState, Textarea, TextareaState};
use gpui_kit::component::{h_flex, v_flex, ActiveTheme as _, Sizable as _, StyledExt as _};
use gpui_kit::prelude::*;
use gpui_kit::*;
use serde_json::{json, Map, Value};
use threadbear_core::inbox_priority;
use threadbear_core::project_tasks::{subtasks_of, ProjectTask, Standing, Status, TaskLink};
use threadbear_core::task_capture::{due_label, today, NaiveDate};

/// Finished subtasks fold into one line past this many, or a long task's
/// open ones and its history start below the fold.
const FINISHED_SHOWN: usize = 3;

/// Where the panel has room for a task's fields.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum Room {
    /// In a column beside the rest.
    #[default]
    Wide,
    /// Under the title, two to a line.
    Narrow,
    /// Under the title, one to a line.
    Tight,
}

impl Room {
    fn of(width: Pixels) -> Self {
        if width >= px(620.) {
            Self::Wide
        } else if width >= px(400.) {
            Self::Narrow
        } else {
            Self::Tight
        }
    }
}

/// A field the panel's + starts by typing, rather than from a menu.
#[derive(Clone, Copy, Debug)]
pub(crate) enum EmptyField {
    Tags,
    Link,
}

impl Threadbear {
    /// Starts editing the selected task's title inline.
    pub(crate) fn start_editing_task_title(
        &mut self,
        task: &ProjectTask,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let input = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder("Task title")
                .default_value(task.title.clone())
        });
        let pid = task.project_id.clone();
        let tid = task.id.clone();
        let sub = cx.subscribe_in(&input, window, move |this, _, ev: &InputEvent, _, cx| {
            if let InputEvent::PressEnter { .. } = ev {
                this.commit_task_title(&pid, &tid, cx);
            }
        });
        input.update(cx, |s, cx| s.focus(window, cx));
        crate::web_panels::keyboard_to_app(window);
        self.tasks.title_edit = Some(TaskTitleEdit {
            task_id: task.id.clone(),
            input,
            _sub: sub,
        });
        cx.notify();
    }

    pub(crate) fn commit_task_title(
        &mut self,
        project_id: &str,
        task_id: &str,
        cx: &mut Context<Self>,
    ) {
        let Some(edit) = self.tasks.title_edit.take() else {
            return;
        };
        if edit.task_id != task_id {
            cx.notify();
            return;
        }
        let next = edit.input.read(cx).value().trim().to_owned();
        let Some(task) = self.task_for(project_id, task_id) else {
            cx.notify();
            return;
        };
        if next.is_empty() || next == task.title {
            cx.notify();
            return;
        }
        let mut fields = Map::new();
        fields.insert("title".into(), json!(next.clone()));
        self.patch_project_task(
            &task,
            move |t| {
                t.title = next;
            },
            fields,
            cx,
        );
    }

    pub(crate) fn cancel_task_title(&mut self, cx: &mut Context<Self>) {
        if self.tasks.title_edit.take().is_some() {
            cx.notify();
        }
    }

    /// Starts editing the selected task's Markdown description.
    pub(crate) fn start_editing_task_details(
        &mut self,
        task: &ProjectTask,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let current = task.details.clone().unwrap_or_default();
        let input = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(4, 14)
                .default_value(current)
        });
        let pid = task.project_id.clone();
        let tid = task.id.clone();
        let sub = cx.subscribe_in(&input, window, move |this, _, ev: &InputEvent, _, cx| {
            if let InputEvent::PressEnter {
                secondary: true, ..
            } = ev
            {
                this.commit_task_details(&pid, &tid, cx);
            }
        });
        input.update(cx, |s, cx| s.focus(window, cx));
        crate::web_panels::keyboard_to_app(window);
        self.tasks.details_edit = Some(TaskDetailsEdit {
            task_id: task.id.clone(),
            input,
            _sub: sub,
        });
        cx.notify();
    }

    pub(crate) fn commit_task_details(
        &mut self,
        project_id: &str,
        task_id: &str,
        cx: &mut Context<Self>,
    ) {
        let Some(edit) = self.tasks.details_edit.take() else {
            return;
        };
        if edit.task_id != task_id {
            cx.notify();
            return;
        }
        let raw = edit.input.read(cx).value().to_string();
        let next = (!raw.trim().is_empty()).then_some(raw);
        let Some(task) = self.task_for(project_id, task_id) else {
            cx.notify();
            return;
        };
        if next == task.details {
            cx.notify();
            return;
        }
        let mut fields = Map::new();
        fields.insert(
            "details".into(),
            match &next {
                Some(s) => json!(s),
                None => Value::Null,
            },
        );
        self.patch_project_task(
            &task,
            move |t| {
                t.details = next;
            },
            fields,
            cx,
        );
    }

    pub(crate) fn cancel_task_details(&mut self, cx: &mut Context<Self>) {
        if self.tasks.details_edit.take().is_some() {
            cx.notify();
        }
    }

    pub(crate) fn start_custom_task_list(
        &mut self,
        project_id: &str,
        task_id: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let current = self
            .task_for(project_id, task_id)
            .and_then(|t| t.list)
            .unwrap_or_default();
        let input = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder("List name (e.g. Milestone 2)")
                .default_value(current)
        });
        let pid = project_id.to_owned();
        let tid = task_id.to_owned();
        let sub = cx.subscribe_in(&input, window, move |this, _, ev: &InputEvent, _, cx| {
            if let InputEvent::PressEnter { .. } = ev {
                this.commit_custom_task_list(&pid, &tid, cx);
            }
        });
        input.update(cx, |s, cx| s.focus(window, cx));
        crate::web_panels::keyboard_to_app(window);
        self.tasks.custom_list_input = Some((task_id.to_owned(), input, sub));
        cx.notify();
    }

    fn commit_custom_task_list(&mut self, project_id: &str, task_id: &str, cx: &mut Context<Self>) {
        let Some((id, input, _)) = self.tasks.custom_list_input.take() else {
            return;
        };
        if id != task_id {
            cx.notify();
            return;
        }
        let raw = input.read(cx).value().trim().to_owned();
        let next = (!raw.is_empty()).then_some(raw);
        let Some(task) = self.task_for(project_id, task_id) else {
            cx.notify();
            return;
        };
        self.set_task_list(&task, next, cx);
    }

    /// Opens the Due date's calendar card, or closes it when it's open.
    fn toggle_task_due_picker(
        &mut self,
        task: &ProjectTask,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.tasks.due_closed_outside.just_closed(&task.id) {
            return;
        }
        if self.tasks.due_picker.take().is_some() {
            cx.notify();
            return;
        }
        let current = inbox_priority::due_day(task.due.as_deref());
        let state = due_calendar::new_state(current, window, cx);
        let pid = task.project_id.clone();
        let tid = task.id.clone();
        let picked = cx.subscribe_in(&state, window, move |this, _, ev, _, cx| {
            if let Some(day) = due_calendar::picked_day(ev) {
                this.set_task_due(&pid, &tid, Some(day), cx);
            }
        });
        state
            .update(cx, |s, _| s.focus_handle.clone())
            .focus(window, cx);
        crate::web_panels::keyboard_to_app(window);
        self.tasks.due_picker = Some(due_calendar::DuePicker {
            task_id: task.id.clone(),
            state,
            _picked: picked,
        });
        cx.notify();
    }

    /// Sets or clears a task's due date (a plain day), closing the picker.
    fn set_task_due(
        &mut self,
        project_id: &str,
        task_id: &str,
        day: Option<NaiveDate>,
        cx: &mut Context<Self>,
    ) {
        self.tasks.due_picker = None;
        let Some(task) = self.task_for(project_id, task_id) else {
            cx.notify();
            return;
        };
        let next = day.map(|d| d.format("%Y-%m-%d").to_string());
        if next == task.due {
            cx.notify();
            return;
        }
        let mut fields = Map::new();
        fields.insert(
            "due".into(),
            match &next {
                Some(s) => json!(s),
                None => Value::Null,
            },
        );
        self.patch_project_task(
            &task,
            move |t| {
                t.due = next;
            },
            fields,
            cx,
        );
    }

    fn start_adding_task_link(
        &mut self,
        task: &ProjectTask,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let input = cx.new(|cx| InputState::new(window, cx).placeholder("https://..."));
        let pid = task.project_id.clone();
        let tid = task.id.clone();
        let sub = cx.subscribe_in(&input, window, move |this, _, ev: &InputEvent, _, cx| {
            if let InputEvent::PressEnter { .. } = ev {
                this.commit_adding_task_link(&pid, &tid, cx);
            }
        });
        input.update(cx, |s, cx| s.focus(window, cx));
        crate::web_panels::keyboard_to_app(window);
        self.tasks.link_input = Some((task.id.clone(), input, sub));
        cx.notify();
    }

    fn commit_adding_task_link(&mut self, project_id: &str, task_id: &str, cx: &mut Context<Self>) {
        let Some((id, input, _)) = self.tasks.link_input.take() else {
            return;
        };
        if id != task_id {
            cx.notify();
            return;
        }
        let url = input.read(cx).value().trim().to_owned();
        if url.is_empty() {
            cx.notify();
            return;
        }
        let Some(task) = self.task_for(project_id, task_id) else {
            cx.notify();
            return;
        };
        let mut next = task.links.clone();
        if !next.iter().any(|l| l.url == url) {
            next.push(TaskLink { title: None, url });
        }
        self.set_task_links(&task, next, cx);
    }

    fn remove_task_link(&mut self, task: &ProjectTask, index: usize, cx: &mut Context<Self>) {
        if index >= task.links.len() {
            return;
        }
        let mut next = task.links.clone();
        next.remove(index);
        self.set_task_links(task, next, cx);
    }

    fn set_task_links(&mut self, task: &ProjectTask, links: Vec<TaskLink>, cx: &mut Context<Self>) {
        let wire = if links.is_empty() {
            Value::Null
        } else {
            json!(links
                .iter()
                .map(|l| match &l.title {
                    Some(title) => json!({ "title": title, "url": l.url }),
                    None => json!({ "url": l.url }),
                })
                .collect::<Vec<_>>())
        };
        let mut fields = Map::new();
        fields.insert("links".into(), wire);
        self.patch_project_task(
            task,
            move |t| {
                t.links = links;
            },
            fields,
            cx,
        );
    }

    fn ensure_subtask_input(
        &mut self,
        task: &ProjectTask,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Entity<InputState> {
        if let Some((input, _)) = self.tasks.subtask_inputs.get(&task.id) {
            return input.clone();
        }
        let input = cx.new(|cx| InputState::new(window, cx).placeholder("Add subtask"));
        let pid = task.project_id.clone();
        let parent_id = task.id.clone();
        let parent_list = task.list.clone();
        let sub = cx.subscribe_in(
            &input,
            window,
            move |this, input, ev: &InputEvent, window, cx| {
                if let InputEvent::PressEnter { .. } = ev {
                    let title = input.read(cx).value().to_string();
                    if title.trim().is_empty() {
                        return;
                    }
                    input.update(cx, |s, cx| s.set_value("", window, cx));
                    let live_list = this
                        .task_for(&pid, &parent_id)
                        .and_then(|t| t.list)
                        .or_else(|| parent_list.clone());
                    this.add_project_task_in(&pid, &title, live_list, Some(parent_id.clone()), cx);
                }
            },
        );
        self.tasks
            .subtask_inputs
            .insert(task.id.clone(), (input.clone(), sub));
        input
    }

    /// Renders the right-hand slide-over Task Detail Drawer for `project_id`
    /// if a task is currently selected.
    pub(crate) fn render_project_task_drawer(
        &mut self,
        project_id: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        let task = self.selected_project_task(project_id)?;
        let standing = self.task_standing(&task);
        let room = self.tasks.drawer_room.get();
        let narrow = room != Room::Wide;

        let band = self.render_turn_band(&task, standing, narrow, cx);
        let librarian = self.render_librarian_box(&task, window, cx);
        let title = self.render_drawer_title(&task, cx);
        let resolution = self.render_drawer_resolution(&task, window, cx);
        let fields = self.render_drawer_properties(&task, standing, room, window, cx);
        let description = self.render_drawer_description(&task, cx);
        let links = self.render_prop_links(&task, cx);
        let subtasks = self.render_drawer_subtasks(&task, window, cx);
        let activity = self.render_task_activity(&task, window, cx);

        // Side by side with room for it; under the title without.
        let content = if narrow {
            v_flex()
                .w_full()
                .px(px(16.))
                .py(px(18.))
                .gap(px(16.))
                .child(title)
                .child(fields)
                .children(resolution)
                .child(description)
                .children(links)
                .child(subtasks)
                .children(activity)
        } else {
            h_flex()
                .w_full()
                .items_start()
                .p(px(24.))
                .gap(px(36.))
                .child(
                    v_flex()
                        .flex_1()
                        .min_w_0()
                        .gap(px(10.))
                        .child(title)
                        .children(resolution)
                        .child(description)
                        .children(links)
                        .child(div().w_full().pt(px(8.)).child(subtasks))
                        .children(activity.map(|a| div().w_full().pt(px(12.)).child(a))),
                )
                .child(div().flex_none().w(px(224.)).mr(px(-10.)).child(fields))
        };
        let body = div()
            .id(SharedString::from(format!("task-drawer-body-{}", task.id)))
            .flex_1()
            .min_h_0()
            .w_full()
            .overflow_y_scroll()
            .track_scroll(&self.tasks.drawer_scroll)
            .child(content);

        let measured = self.tasks.drawer_room.clone();
        Some(
            v_flex()
                .id("project-task-drawer")
                .relative()
                .size_full()
                .bg(cx.theme().background)
                .child(
                    canvas(
                        move |bounds, window, _| {
                            let room = Room::of(bounds.size.width);
                            // On the next frame: GPUI drops a refresh asked
                            // for while it's drawing.
                            if measured.replace(room) != room {
                                window.request_animation_frame();
                            }
                        },
                        |_, _, _, _| {},
                    )
                    .absolute()
                    .inset_0()
                    .size_full(),
                )
                .child(band)
                .children(librarian)
                .child(body)
                .into_any_element(),
        )
    }

    /// Dock panel entry point for `shell::TASK_DETAIL` in the right sidebar.
    pub(crate) fn render_task_detail_panel(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let Some((pid, _)) = self.tasks.active_drawer.clone() else {
            return div()
                .size_full()
                .bg(cx.theme().background)
                .into_any_element();
        };
        self.render_project_task_drawer(&pid, window, cx)
            .unwrap_or_else(|| {
                div()
                    .size_full()
                    .bg(cx.theme().background)
                    .into_any_element()
            })
    }

    fn render_drawer_title(&mut self, task: &ProjectTask, cx: &mut Context<Self>) -> AnyElement {
        let editing_title = self
            .tasks
            .title_edit
            .as_ref()
            .filter(|e| e.task_id == task.id)
            .map(|e| e.input.clone());
        let faint = style::faint_text(cx);
        let edit_task = task.clone();
        let pid = task.project_id.clone();
        let tid = task.id.clone();

        let title_el: AnyElement = if let Some(input) = editing_title {
            div()
                .w_full()
                .capture_key_down(cx.listener(|this, ev: &KeyDownEvent, _, cx| {
                    if ev.keystroke.key == "escape" {
                        this.cancel_task_title(cx);
                        cx.stop_propagation();
                    }
                }))
                .child(
                    h_flex()
                        .gap(px(6.))
                        .items_center()
                        .child(div().flex_1().min_w_0().child(Input::new(&input).small()))
                        .child(
                            crate::highlights::tipped(
                                div()
                                    .id("task-title-save")
                                    .role(Role::Button)
                                    .px(px(7.))
                                    .py(px(3.))
                                    .rounded(px(5.))
                                    .bg(style::button_fill(cx))
                                    .cursor_pointer()
                                    .text_size(px(style::size::SMALL))
                                    .child("Save"),
                                "Save title",
                            )
                            .on_click(cx.listener(
                                move |this, _: &ClickEvent, _, cx| {
                                    this.commit_task_title(&pid, &tid, cx);
                                },
                            )),
                        ),
                )
                .into_any_element()
        } else {
            crate::highlights::tipped(
                div()
                    .id(SharedString::from(format!("task-drawer-title-{}", task.id)))
                    .role(Role::Button)
                    .w_full()
                    .cursor_pointer()
                    .rounded(px(5.))
                    .px(px(4.))
                    .mx(px(-4.))
                    .py(px(2.))
                    .hover(|s| s.bg(style::hover_fill(cx)))
                    .text_size(px(20.))
                    .line_height(px(26.))
                    .font_semibold()
                    .when(task.state.closed(), |s| s.text_color(faint).line_through())
                    .when(task.filling("title"), |s| s.text_color(faint).italic())
                    .child(task.title.clone()),
                "Click to rename this task",
            )
            .on_click(cx.listener(move |this, _: &ClickEvent, window, cx| {
                this.start_editing_task_title(&edit_task, window, cx);
            }))
            .into_any_element()
        };

        title_el
    }

    /// The task's fields, each with its name: the ones with something in
    /// them, the status, due date and projects (where Start runs) always, and
    /// a + for the rest. A value in blue was filled in by the runner's small
    /// model from what was typed (task-autofill.ts), until it's changed.
    fn render_drawer_properties(
        &mut self,
        task: &ProjectTask,
        standing: Standing,
        room: Room,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let filling_look = crate::project_tasks::filling_look(cx);
        // Still on its way from the model: a pulsing grey bar where it will go.
        let filling = |field: &str, width: f32| {
            task.filling(field).then(|| {
                crate::highlights::tipped(
                    div()
                        .id(SharedString::from(format!("task-filling-{field}")))
                        .px(px(6.))
                        .py(px(4.))
                        .child(crate::project_tasks::filling_bar(
                            SharedString::from(format!("task-filling-bar-{field}")),
                            width,
                            filling_look,
                        )),
                    "Filling in from what you wrote",
                )
                .into_any_element()
            })
        };
        let workspace = self.task_workspace_on();
        let naming_list = self
            .tasks
            .custom_list_input
            .as_ref()
            .is_some_and(|(id, _, _)| id == &task.id);
        let editing_tags =
            workspace && self.tasks.tags_editing.as_deref() == Some(task.id.as_str());

        let mut fields: Vec<(&'static str, AnyElement)> = vec![
            ("Status", self.render_prop_status(task, standing.status, cx)),
            (
                "Due",
                filling("due", 90.).unwrap_or_else(|| self.render_prop_due(task, cx)),
            ),
        ];
        let priority = filling("priority", 70.).or_else(|| {
            task.priority
                .is_some()
                .then(|| self.render_prop_priority(task, cx))
        });
        fields.extend(priority.map(|el| ("Priority", el)));
        if task.owner.is_some() {
            fields.push(("Owner", self.render_prop_owner(task, cx)));
        }
        let kind = filling("kind", 70.).or_else(|| {
            (task.is_question() || task.work_kind.is_some())
                .then(|| self.render_prop_type(task, cx))
        });
        fields.extend(kind.map(|el| ("Type", el)));
        let list = filling("list", 70.).or_else(|| {
            (task.own_list().is_some() && !naming_list).then(|| self.render_prop_list(task, cx))
        });
        fields.extend(list.map(|el| ("List", el)));
        if workspace {
            let tags = filling("tags", 110.).or_else(|| {
                (!task.tags.is_empty() && !editing_tags).then(|| self.render_prop_tags(task, cx))
            });
            fields.extend(tags.map(|el| ("Tags", el)));
            let projects =
                filling("projects", 110.).unwrap_or_else(|| self.render_task_memberships(task, cx));
            fields.push(("Project", projects));
        }

        let more_task = task.clone();
        let add = crate::highlights::tipped(
            field_button("task-prop-more", cx)
                .text_color(style::secondary_text(cx))
                .child(icons::symbol("plus").with_size(px(12.)))
                .child("Add field"),
            "Add another field",
        )
        .on_click(cx.listener(move |this, ev: &ClickEvent, window, cx| {
            let Some(task) = this.task_for(&more_task.project_id, &more_task.id) else {
                return;
            };
            let rows = this.empty_field_rows(&task);
            let at = ev.position();
            this.open_menu(None, rows, point(at.x, at.y + px(12.)), false, window, cx);
        }));

        let label_color = style::secondary_text(cx);
        let cell = move || {
            h_flex().min_w_0().items_start().map(|s| {
                if room == Room::Narrow {
                    s.w(relative(0.5)).pr(px(6.))
                } else {
                    s.w_full()
                }
            })
        };
        let rows = fields.into_iter().map(|(name, value)| {
            cell()
                .child(
                    div()
                        .flex_none()
                        .w(px(64.))
                        .py(px(4.))
                        .text_size(px(style::size::LABEL))
                        .line_height(px(18.))
                        .text_color(label_color)
                        .child(name),
                )
                .child(h_flex().flex_1().min_w_0().child(value))
        });
        let grid = h_flex()
            .w_full()
            .flex_wrap()
            .items_start()
            .gap_y(px(3.))
            .children(rows)
            .child(cell().ml(px(-6.)).child(add));

        // What's typed gets the whole width, under the fields.
        v_flex()
            .w_full()
            .gap(px(8.))
            .child(grid)
            .when(naming_list, |el| el.child(self.render_prop_list(task, cx)))
            .when(editing_tags, |el| {
                el.child(self.render_tags_box(task, window, cx))
            })
            .into_any_element()
    }

    /// The text of a field's value: blue while it's the model's guess.
    pub(crate) fn chip_ink(task: &ProjectTask, field: &str, cx: &App) -> Hsla {
        if task.auto_filled.iter().any(|f| f == field) {
            style::link_text(cx)
        } else {
            cx.theme().foreground
        }
    }

    /// A value's tooltip, saying so when the model filled it in.
    pub(crate) fn chip_tip(task: &ProjectTask, field: &str, tip: &str) -> String {
        if task.auto_filled.iter().any(|f| f == field) {
            format!("{tip}. Filled in from what you wrote")
        } else {
            tip.to_owned()
        }
    }

    fn render_prop_tags(&self, task: &ProjectTask, cx: &mut Context<Self>) -> AnyElement {
        let tid = task.id.clone();
        crate::highlights::tipped(
            field_button("task-prop-tags", cx)
                .text_color(Self::chip_ink(task, "tags", cx))
                .child(div().min_w_0().child(task.tags.join(", "))),
            Self::chip_tip(task, "tags", "Change the tags"),
        )
        .on_click(cx.listener(move |this, _: &ClickEvent, window, cx| {
            this.edit_task_tags(tid.clone(), window, cx);
        }))
        .into_any_element()
    }

    fn edit_task_tags(&mut self, task_id: String, window: &mut Window, cx: &mut Context<Self>) {
        self.tasks.tags_editing = Some(task_id);
        // The box is made as it's drawn; typing goes to it from the start.
        cx.defer_in(window, |this, window, cx| {
            this.focus_task_tags(window, cx);
        });
        cx.notify();
    }

    fn render_tags_box(
        &mut self,
        task: &ProjectTask,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        h_flex()
            .w_full()
            .capture_key_down(cx.listener(|this, ev: &KeyDownEvent, _, cx| {
                if ev.keystroke.key == "escape" {
                    this.tasks.tags_editing = None;
                    this.forget_task_tags_box();
                    cx.notify();
                    cx.stop_propagation();
                }
            }))
            .child(self.render_task_tags(task, window, cx))
            .into_any_element()
    }

    /// What the + offers: every field that's empty.
    fn empty_field_rows(&self, task: &ProjectTask) -> Vec<MenuRow> {
        let fill = |field| {
            MenuAction::ProjectTask(TaskMenuAction::Fill(
                field,
                task.project_id.clone(),
                task.id.clone(),
            ))
        };
        let mut rows = Vec::new();
        if task.priority.is_none() {
            rows.push(MenuRow::submenu(
                "Priority",
                "flag",
                crate::task_row_menu::priority_rows(task),
            ));
        }
        if task.tags.is_empty() && self.task_workspace_on() {
            rows.push(MenuRow::item("Tags", "number", fill(EmptyField::Tags)));
        }
        if task.own_list().is_none() {
            rows.push(MenuRow::submenu("List", "tag", self.task_list_rows(task)));
        }
        if task.owner.is_none() {
            rows.push(MenuRow::submenu(
                "Owner",
                "person.2",
                crate::task_row_menu::owner_rows(task),
            ));
        }
        if task.work_kind.is_none() && !task.is_question() {
            rows.push(MenuRow::submenu(
                "Type",
                "checklist",
                crate::task_row_menu::type_rows(task),
            ));
        }
        rows.push(MenuRow::item("Link", "link", fill(EmptyField::Link)));
        rows
    }

    pub(crate) fn fill_task_field(
        &mut self,
        field: EmptyField,
        task: &ProjectTask,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match field {
            EmptyField::Tags => self.edit_task_tags(task.id.clone(), window, cx),
            EmptyField::Link => self.start_adding_task_link(task, window, cx),
        }
    }

    fn render_prop_list(&self, task: &ProjectTask, cx: &mut Context<Self>) -> AnyElement {
        if let Some((id, input, _)) = self
            .tasks
            .custom_list_input
            .as_ref()
            .filter(|(id, _, _)| id == &task.id)
        {
            let input = input.clone();
            let _ = id;
            let pid = task.project_id.clone();
            let tid = task.id.clone();
            h_flex()
                .w_full()
                .gap(px(5.))
                .items_center()
                .capture_key_down(cx.listener(|this, ev: &KeyDownEvent, _, cx| {
                    if ev.keystroke.key == "escape" {
                        this.tasks.custom_list_input = None;
                        cx.notify();
                        cx.stop_propagation();
                    }
                }))
                .child(div().flex_1().min_w_0().child(Input::new(&input).small()))
                .child(
                    crate::highlights::tipped(
                        div()
                            .id("task-custom-list-save")
                            .role(Role::Button)
                            .px(px(6.))
                            .py(px(3.))
                            .rounded(px(5.))
                            .bg(style::button_fill(cx))
                            .cursor_pointer()
                            .text_size(px(style::size::SMALL))
                            .child("Set"),
                        "Save list name",
                    )
                    .on_click(cx.listener(
                        move |this, _: &ClickEvent, _, cx| {
                            this.commit_custom_task_list(&pid, &tid, cx);
                        },
                    )),
                )
                .into_any_element()
        } else {
            let pid = task.project_id.clone();
            let tid = task.id.clone();
            let list = task.own_list().unwrap_or_default().to_owned();
            let dot = list_color(&list, cx);
            crate::highlights::tipped(
                field_button("task-prop-list", cx)
                    .text_color(Self::chip_ink(task, "list", cx))
                    .child(
                        div()
                            .size(px(7.))
                            .rounded_full()
                            .border(px(1.5))
                            .border_color(dot),
                    )
                    .child(list),
                Self::chip_tip(task, "list", "Change this task's list"),
            )
            .on_click(cx.listener(move |this, ev: &ClickEvent, window, cx| {
                let Some(task) = this.task_for(&pid, &tid) else {
                    return;
                };
                let rows = this.task_list_rows(&task);
                let at = ev.position();
                this.open_menu(None, rows, point(at.x, at.y + px(12.)), false, window, cx);
            }))
            .into_any_element()
        }
    }

    fn render_prop_type(&self, task: &ProjectTask, cx: &mut Context<Self>) -> AnyElement {
        let secondary = style::secondary_text(cx);
        let (type_symbol, type_label) = if task.is_question() {
            ("questionmark.circle", "Question")
        } else if let Some(wk) = task.work_kind {
            (wk.symbol(), wk.label())
        } else {
            ("checklist", "Task")
        };
        let type_task = task.clone();
        crate::highlights::tipped(
            field_button("task-prop-type", cx)
                .text_color(Self::chip_ink(task, "kind", cx))
                .child(
                    icons::symbol(type_symbol)
                        .with_size(px(11.))
                        .text_color(secondary),
                )
                .child(type_label),
            Self::chip_tip(task, "kind", "Change task type"),
        )
        .on_click(cx.listener(move |this, ev: &ClickEvent, window, cx| {
            let rows = crate::task_row_menu::type_rows(&type_task);
            let at = ev.position();
            this.open_menu(None, rows, point(at.x, at.y + px(12.)), false, window, cx);
        }))
        .into_any_element()
    }

    fn render_prop_status(
        &self,
        task: &ProjectTask,
        status: Status,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let status_task = task.clone();
        crate::highlights::tipped(
            field_button("task-prop-status", cx)
                .child(status_turning(status, cx))
                .child(status.heading()),
            "Change task status",
        )
        .on_click(cx.listener(move |this, ev: &ClickEvent, window, cx| {
            let rows = crate::task_row_menu::status_rows(&status_task);
            let at = ev.position();
            this.open_menu(None, rows, point(at.x, at.y + px(12.)), false, window, cx);
        }))
        .into_any_element()
    }

    fn render_prop_priority(&self, task: &ProjectTask, cx: &mut Context<Self>) -> AnyElement {
        let priority_task = task.clone();
        crate::highlights::tipped(
            field_button("task-prop-priority", cx)
                .text_color(Self::chip_ink(task, "priority", cx))
                .when_some(task.priority, |el, p| {
                    el.child(
                        icons::symbol(p.symbol())
                            .with_size(px(11.))
                            .text_color(priority_color(p, cx)),
                    )
                    .child(p.label())
                }),
            Self::chip_tip(task, "priority", "Change priority"),
        )
        .on_click(cx.listener(move |this, ev: &ClickEvent, window, cx| {
            let rows = crate::task_row_menu::priority_rows(&priority_task);
            let at = ev.position();
            this.open_menu(None, rows, point(at.x, at.y + px(12.)), false, window, cx);
        }))
        .into_any_element()
    }

    fn render_prop_owner(&self, task: &ProjectTask, cx: &mut Context<Self>) -> AnyElement {
        let owner_task = task.clone();
        let owner_label = task
            .owner
            .as_ref()
            .map(|o| o.label().to_owned())
            .unwrap_or_default();
        crate::highlights::tipped(
            field_button("task-prop-owner", cx).child(owner_label),
            "Change owner",
        )
        .on_click(cx.listener(move |this, ev: &ClickEvent, window, cx| {
            let rows = crate::task_row_menu::owner_rows(&owner_task);
            let at = ev.position();
            this.open_menu(None, rows, point(at.x, at.y + px(12.)), false, window, cx);
        }))
        .into_any_element()
    }

    fn render_prop_due(&self, task: &ProjectTask, cx: &mut Context<Self>) -> AnyElement {
        let faint = style::faint_text(cx);
        let hover = style::hover_fill(cx);
        let day = inbox_priority::due_day(task.due.as_deref());
        let label = match (day, task.due.as_deref()) {
            (Some(d), _) => due_label(d, today()),
            (None, Some(raw)) => raw.to_owned(),
            (None, None) => "Add a date".to_owned(),
        };
        let has_due = task.due.is_some();
        let open_task = task.clone();
        let chip = crate::highlights::tipped(
            field_button("task-prop-due", cx)
                .group("task-due")
                .text_color(if crate::task_work_card::late_days(task).is_some() {
                    style::needs_you(cx)
                } else if has_due {
                    Self::chip_ink(task, "due", cx)
                } else {
                    faint
                })
                .child(label)
                .when(has_due, |el| {
                    let pid = task.project_id.clone();
                    let tid = task.id.clone();
                    el.child(
                        crate::highlights::tipped(
                            div()
                                .id("task-prop-due-clear")
                                .role(Role::Button)
                                .opacity(0.45)
                                .group_hover("task-due", |s| s.opacity(1.))
                                .ml(px(2.))
                                .px(px(2.))
                                .rounded(px(3.))
                                .hover(move |s| s.bg(hover))
                                .child(icons::symbol("xmark").with_size(px(9.)).text_color(faint)),
                            "Clear the due date",
                        )
                        .on_click(cx.listener(
                            move |this, _: &ClickEvent, _, cx| {
                                cx.stop_propagation();
                                this.set_task_due(&pid, &tid, None, cx);
                            },
                        )),
                    )
                }),
            if has_due {
                Self::chip_tip(task, "due", "Change the due date")
            } else {
                "Set a due date".to_owned()
            },
        )
        .on_click(cx.listener(move |this, _: &ClickEvent, window, cx| {
            this.toggle_task_due_picker(&open_task, window, cx);
        }));
        let Some(picker) = self
            .tasks
            .due_picker
            .as_ref()
            .filter(|p| p.task_id == task.id)
        else {
            return chip.into_any_element();
        };
        let me = cx.entity().downgrade();
        let pid = task.project_id.clone();
        let tid = task.id.clone();
        let pick = move |day: Option<NaiveDate>, _: &mut Window, cx: &mut App| {
            me.update(cx, |this, cx| this.set_task_due(&pid, &tid, day, cx))
                .ok();
        };
        let close_tid = task.id.clone();
        let card = div()
            .id("task-due-picker")
            .capture_key_down(cx.listener(|this, ev: &KeyDownEvent, _, cx| {
                if ev.keystroke.key == "escape" {
                    this.tasks.due_picker = None;
                    cx.notify();
                    cx.stop_propagation();
                }
            }))
            .on_mouse_down_out(cx.listener(move |this, _: &MouseDownEvent, _, cx| {
                if this.tasks.due_picker.take().is_some() {
                    this.tasks.due_closed_outside.note(&close_tid);
                    cx.notify();
                }
            }))
            .child(due_calendar::card(&picker.state, day, pick, cx));
        div()
            .relative()
            .child(chip)
            .child(crate::chips::under(26., card.into_any_element()))
            .into_any_element()
    }

    /// Its links on a line of their own, and the box to type another in.
    fn render_prop_links(&self, task: &ProjectTask, cx: &mut Context<Self>) -> Option<AnyElement> {
        let typing = self
            .tasks
            .link_input
            .as_ref()
            .is_some_and(|(id, _, _)| id == &task.id);
        if task.links.is_empty() && !typing {
            return None;
        }
        let faint = style::faint_text(cx);
        let hover = style::hover_fill(cx);
        let link_color = style::link_text(cx);
        let mut links = h_flex().w_full().flex_wrap().gap_x(px(12.)).gap_y(px(4.));
        for (i, link) in task.links.iter().enumerate() {
            let url = link.url.clone();
            let label = link.label().to_owned();
            let rm_task = task.clone();
            links = links.child(
                h_flex()
                    .group("task-link")
                    .min_w_0()
                    .max_w_full()
                    .gap(px(3.))
                    .items_center()
                    .child(
                        crate::highlights::tipped(
                            h_flex()
                                .id(("task-link-open", i))
                                .role(Role::Button)
                                .min_w_0()
                                .gap(px(6.))
                                .items_center()
                                .cursor_pointer()
                                .text_size(px(style::size::LABEL))
                                .text_color(link_color)
                                .hover(|s| s.underline())
                                .child(icons::symbol("link").with_size(px(13.)))
                                .child(div().min_w_0().truncate().child(label)),
                            url.clone(),
                        )
                        .on_click(move |_, _, cx| {
                            crate::open_gate::open_web(&url, cx);
                        }),
                    )
                    .child(
                        crate::highlights::tipped(
                            div()
                                .id(("task-link-remove", i))
                                .role(Role::Button)
                                .flex_none()
                                .size(px(18.))
                                .flex()
                                .items_center()
                                .justify_center()
                                .rounded(px(4.))
                                .cursor_pointer()
                                .text_color(faint)
                                .opacity(0.45)
                                .group_hover("task-link", |s| s.opacity(1.))
                                .hover(move |s| s.bg(hover))
                                .child(icons::symbol("xmark").with_size(px(9.))),
                            "Remove link",
                        )
                        .on_click(cx.listener(
                            move |this, _: &ClickEvent, _, cx| {
                                this.remove_task_link(&rm_task, i, cx);
                            },
                        )),
                    ),
            );
        }
        let mut links_col = v_flex()
            .w_full()
            .gap(px(6.))
            .when(!task.links.is_empty(), |s| s.child(links));
        if let Some((_, input, _)) = self
            .tasks
            .link_input
            .as_ref()
            .filter(|(id, _, _)| id == &task.id)
        {
            let input = input.clone();
            let pid = task.project_id.clone();
            let tid = task.id.clone();
            links_col = links_col.child(
                h_flex()
                    .w_full()
                    .gap(px(5.))
                    .items_center()
                    .capture_key_down(cx.listener(|this, ev: &KeyDownEvent, _, cx| {
                        if ev.keystroke.key == "escape" {
                            this.tasks.link_input = None;
                            cx.notify();
                            cx.stop_propagation();
                        }
                    }))
                    .child(div().flex_1().min_w_0().child(Input::new(&input).small()))
                    .child(
                        crate::highlights::tipped(
                            div()
                                .id("task-link-add-save")
                                .role(Role::Button)
                                .px(px(6.))
                                .py(px(3.))
                                .rounded(px(5.))
                                .bg(style::button_fill(cx))
                                .cursor_pointer()
                                .text_size(px(style::size::SMALL))
                                .child("Add"),
                            "Save link",
                        )
                        .on_click(cx.listener(
                            move |this, _: &ClickEvent, _, cx| {
                                this.commit_adding_task_link(&pid, &tid, cx);
                            },
                        )),
                    ),
            );
        }
        Some(links_col.into_any_element())
    }

    fn render_drawer_resolution(
        &mut self,
        task: &ProjectTask,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        let answer = task
            .answer
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if !task.is_question() && answer.is_none() {
            return None;
        }
        let mut block = v_flex()
            .w_full()
            .gap(px(8.))
            .pb(px(14.))
            .border_b_1()
            .border_color(style::hairline(cx));
        if let Some(answer) = answer {
            block = block.child(
                div()
                    .w_full()
                    .text_size(px(style::size::DETAIL))
                    .line_height(px(17.))
                    .text_color(style::added_text(cx))
                    .child(format!("Resolution: {answer}")),
            );
        }
        if task.is_question() && !task.state.closed() {
            let input = self.ensure_page_answer_input(task, window, cx);
            let resolve_task = task.clone();
            let resolve_input = input.clone();
            let bg = style::needs_you(cx);
            let fg = style::text_on_fill(bg);
            block = block.child(
                h_flex()
                    .w_full()
                    .gap(px(6.))
                    .items_center()
                    .child(
                        crate::highlights::tipped_as(
                            div()
                                .id(SharedString::from(format!("drawer-ans-{}", task.id)))
                                .flex_1()
                                .min_w_0(),
                            "Optional resolution note; press Return to resolve",
                            Role::GenericContainer,
                        )
                        .child(Input::new(&input).small()),
                    )
                    .child(
                        crate::highlights::tipped(
                            div()
                                .id("drawer-resolve-btn")
                                .role(Role::Button)
                                .px(px(9.))
                                .py(px(4.))
                                .rounded(px(5.))
                                .bg(bg)
                                .text_color(fg)
                                .cursor_pointer()
                                .text_size(px(style::size::SMALL))
                                .font_semibold()
                                .child("Resolve"),
                            "Mark this question resolved with the note",
                        )
                        .on_click(cx.listener(
                            move |this, _: &ClickEvent, window, cx| {
                                let val = resolve_input.read(cx).value().to_string();
                                resolve_input.update(cx, |s, cx| s.set_value("", window, cx));
                                this.resolve_task(&resolve_task, Some(val), cx);
                            },
                        )),
                    ),
            );
        }
        Some(block.into_any_element())
    }

    fn render_drawer_description(
        &mut self,
        task: &ProjectTask,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let editing = self
            .tasks
            .details_edit
            .as_ref()
            .filter(|e| e.task_id == task.id)
            .map(|e| e.input.clone());
        let faint = style::faint_text(cx);
        let hover = style::hover_fill(cx);
        let edit_task = task.clone();
        let pid = task.project_id.clone();
        let tid = task.id.clone();

        if let Some(input) = editing {
            v_flex()
                .w_full()
                .gap(px(8.))
                .items_end()
                .child(
                    div()
                        .w_full()
                        .min_h(px(90.))
                        .p(px(6.))
                        .rounded(px(6.))
                        .bg(style::primary_opacity(cx, 0.035))
                        .border_1()
                        .border_color(style::card_border(cx))
                        .capture_key_down(cx.listener(|this, ev: &KeyDownEvent, _, cx| {
                            if ev.keystroke.key == "escape" {
                                this.cancel_task_details(cx);
                                cx.stop_propagation();
                            }
                        }))
                        .child(
                            crate::composer::bare_textarea(Textarea::new(&input))
                                .text_size(px(style::size::WORK))
                                .line_height(px(21.)),
                        ),
                )
                .child(
                    h_flex()
                        .gap(px(6.))
                        .child(
                            crate::highlights::tipped(
                                div()
                                    .id("task-desc-cancel")
                                    .role(Role::Button)
                                    .px(px(8.))
                                    .py(px(4.))
                                    .rounded(px(5.))
                                    .bg(style::button_fill(cx))
                                    .cursor_pointer()
                                    .text_size(px(style::size::SMALL))
                                    .child("Cancel"),
                                "Discard description changes (Esc)",
                            )
                            .on_click(cx.listener(
                                |this, _: &ClickEvent, _, cx| {
                                    this.cancel_task_details(cx);
                                },
                            )),
                        )
                        .child(
                            crate::highlights::tipped(
                                div()
                                    .id("task-desc-save")
                                    .role(Role::Button)
                                    .px(px(8.))
                                    .py(px(4.))
                                    .rounded(px(5.))
                                    .bg(style::accent(cx))
                                    .text_color(style::text_on_fill(style::accent(cx)))
                                    .cursor_pointer()
                                    .text_size(px(style::size::SMALL))
                                    .font_semibold()
                                    .child("Save"),
                                "Save description (⌘Return)",
                            )
                            .on_click(cx.listener(
                                move |this, _: &ClickEvent, _, cx| {
                                    this.commit_task_details(&pid, &tid, cx);
                                },
                            )),
                        ),
                )
                .into_any_element()
        } else if let Some(details) = task
            .details
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            crate::highlights::tipped(
                div()
                    .id(SharedString::from(format!("task-desc-body-{}", task.id)))
                    .role(Role::Button)
                    .w_full()
                    // Lines up with the title; the hover shows it's editable.
                    .mx(px(-6.))
                    .px(px(6.))
                    .py(px(4.))
                    .rounded(px(6.))
                    .cursor_pointer()
                    .hover(move |s| s.bg(hover))
                    .text_size(px(style::size::WORK))
                    .line_height(px(21.))
                    .child(details.to_owned()),
                "Click to edit description",
            )
            .on_click(cx.listener(move |this, _: &ClickEvent, window, cx| {
                this.start_editing_task_details(&edit_task, window, cx);
            }))
            .into_any_element()
        } else {
            crate::highlights::tipped(
                div()
                    .id(SharedString::from(format!("task-desc-empty-{}", task.id)))
                    .role(Role::Button)
                    .w_full()
                    .mx(px(-6.))
                    .px(px(6.))
                    .py(px(4.))
                    .rounded(px(6.))
                    .cursor_pointer()
                    .hover(move |s| s.bg(hover))
                    .text_size(px(style::size::WORK))
                    .line_height(px(21.))
                    .text_color(faint)
                    .child("Add description…"),
                "Click to add a description",
            )
            .on_click(cx.listener(move |this, _: &ClickEvent, window, cx| {
                this.start_editing_task_details(&edit_task, window, cx);
            }))
            .into_any_element()
        }
    }

    fn render_drawer_subtasks(
        &mut self,
        task: &ProjectTask,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let mut kids: Vec<ProjectTask> =
            subtasks_of(self.storage_tasks_for(&task.project_id), &task.id)
                .into_iter()
                .cloned()
                .collect();
        let faint = style::faint_text(cx);
        let hover = style::hover_fill(cx);
        let input = self.ensure_subtask_input(task, window, cx);

        let mut col = v_flex().w_full().gap(px(1.));
        let finished = kids.iter().filter(|k| k.state.closed()).count();
        let folds = finished > FINISHED_SHOWN;
        let unfolded = self.tasks.finished_open.contains(&task.id);
        if folds {
            // The open ones first, then the line, then what it opens.
            kids.sort_by_key(|k| k.state.closed());
            if !unfolded {
                kids.truncate(kids.len() - finished);
            }
        }
        let mut fold = folds.then(|| self.render_finished_fold(&task.id, finished, unfolded, cx));

        for kid in kids {
            if kid.state.closed() {
                col = col.children(fold.take());
            }
            let kid_standing = self.task_standing(&kid);
            let tick_kid = kid.clone();
            let open_pid = kid.project_id.clone();
            let open_id = kid.id.clone();
            let closed = kid.state.closed();
            let due = inbox_priority::due_day(kid.due.as_deref()).filter(|_| !closed);
            col = col.child(
                crate::highlights::tipped(
                    h_flex()
                        .id(SharedString::from(format!("drawer-subtask-{}", kid.id)))
                        .role(Role::Button)
                        .w_full()
                        .gap(px(10.))
                        .items_center()
                        .mx(px(-8.))
                        .px(px(8.))
                        .min_h(px(32.))
                        .py(px(5.))
                        .rounded(px(7.))
                        .cursor_pointer()
                        .hover(move |s| s.bg(hover))
                        .child(
                            crate::highlights::tipped(
                                div()
                                    .id(SharedString::from(format!("drawer-subtick-{}", kid.id)))
                                    .flex_none()
                                    .cursor_pointer()
                                    .child(status_turning(kid_standing.status, cx)),
                                if closed {
                                    "Open subtask again"
                                } else {
                                    "Mark subtask done"
                                },
                            )
                            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                            .on_click(cx.listener(
                                move |this, _: &ClickEvent, _, cx| {
                                    cx.stop_propagation();
                                    if tick_kid.state.closed() {
                                        this.reopen_task(&tick_kid, cx);
                                    } else {
                                        this.resolve_task(&tick_kid, None, cx);
                                    }
                                },
                            )),
                        )
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .text_size(px(style::size::WORK))
                                .line_height(px(19.))
                                .when(closed, |s| s.text_color(faint).line_through())
                                .child(kid.title.clone()),
                        )
                        .when(kid_standing.needs_you, |el| {
                            el.child(needs_you_badge(&kid.id, cx))
                        })
                        .children(due.map(|day| {
                            div()
                                .flex_none()
                                .text_size(px(style::size::DETAIL))
                                .text_color(if day <= today() {
                                    style::needs_you(cx)
                                } else {
                                    style::secondary_text(cx)
                                })
                                .child(due_label(day, today()))
                        })),
                    format!("Open subtask #{}", kid.number),
                )
                .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
                    this.select_project_task(&open_pid, Some(open_id.clone()), cx);
                })),
            );
        }

        col.children(fold)
            .child(
                crate::highlights::tipped_as(
                    h_flex()
                        .id(SharedString::from(format!(
                            "drawer-subtask-new-{}",
                            task.id
                        )))
                        .w_full()
                        .min_h(px(32.))
                        .gap(px(8.)),
                    "Add a subtask: type it and press Return",
                    Role::GenericContainer,
                )
                .child(
                    icons::symbol("plus")
                        .with_size(px(14.))
                        .text_color(style::secondary_text(cx)),
                )
                .child(
                    Input::new(&input)
                        .appearance(false)
                        .pl(px(0.))
                        .text_size(px(style::size::WORK)),
                ),
            )
            .into_any_element()
    }

    fn render_finished_fold(
        &self,
        task_id: &str,
        count: usize,
        open: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let id = task_id.to_owned();
        let fg = style::label_text(cx);
        crate::highlights::tipped(
            h_flex()
                .id("drawer-finished-subtasks")
                .role(Role::Button)
                .min_h(px(32.))
                .gap(px(8.))
                .items_center()
                .cursor_pointer()
                .text_size(px(style::size::WORK))
                .text_color(style::secondary_text(cx))
                .hover(move |s| s.text_color(fg))
                .child(
                    icons::symbol(if open {
                        "chevron.down"
                    } else {
                        "chevron.right"
                    })
                    .with_size(px(14.)),
                )
                .child(format!("{count} finished")),
            if open {
                format!("Hide {count} finished subtasks")
            } else {
                format!("Show {count} finished subtasks")
            },
        )
        .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
            if !this.tasks.finished_open.remove(&id) {
                this.tasks.finished_open.insert(id.clone());
            }
            cx.notify();
        }))
        .into_any_element()
    }
}

/// A field's value, a button that changes it: only words until the pointer is
/// on it.
pub(crate) fn field_button(id: &'static str, cx: &App) -> Stateful<Div> {
    let hover = style::hover_fill(cx);
    h_flex()
        .id(id)
        .role(Role::Button)
        .min_w_0()
        .max_w_full()
        .gap(px(6.))
        .items_center()
        .px(px(6.))
        .py(px(4.))
        .rounded(px(6.))
        .cursor_pointer()
        .hover(move |s| s.bg(hover))
        .text_size(px(style::size::LABEL))
        .line_height(px(18.))
}
