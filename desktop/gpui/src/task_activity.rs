//! One history per task, shared with the compact changes above each reply.
//! The activity is read separately so receiving the task list never loads a
//! project's comments or rewrites a thread's original transcript.
use crate::app::Threadbear;
use crate::highlights::tipped;
use crate::project_tasks::TaskMenuAction;
use crate::sidebar::{MenuAction, MenuRow};
use crate::style::{self, px};
use crate::{call, call_action};
use gpui_kit::component::input::{InputEvent, Textarea, TextareaState};
use gpui_kit::component::{h_flex, v_flex, Sizable as _, StyledExt as _};
use gpui_kit::prelude::*;
use gpui_kit::*;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use threadbear_core::chrono::{DateTime, Local};
use threadbear_core::project_tasks::ProjectTask;
use threadbear_core::task_activity::{actor, fold_changes, said_by, turns, Entry, Row, Turn};

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Change {
    pub(crate) id: String,
    pub(crate) task_id: String,
    pub(crate) kind: String,
    pub(crate) body: String,
    pub(crate) by: String,
    pub(crate) created_at: String,
    pub(crate) thread_id: Option<String>,
    #[serde(default)]
    pub(crate) provider: Option<String>,
    #[serde(default)]
    pub(crate) model: Option<String>,
}

impl Entry for Change {
    fn kind(&self) -> &str {
        &self.kind
    }
    fn by(&self) -> &str {
        &self.by
    }
    fn created_at(&self) -> &str {
        &self.created_at
    }
    fn thread_id(&self) -> Option<&str> {
        self.thread_id.as_deref()
    }
}

#[derive(Default, Deserialize)]
pub(crate) struct Page {
    pub(crate) items: Vec<Change>,
    pub(crate) before: Option<String>,
}

impl Page {
    pub(crate) fn prepend(&mut self, mut older: Self) {
        let ids: HashSet<_> = self.items.iter().map(|i| &i.id).collect();
        older.items.retain(|i| !ids.contains(&i.id));
        older.items.append(&mut self.items);
        *self = older;
    }
}

pub(crate) async fn load_activity(
    client: std::sync::Arc<crate::Client>,
    params: Value,
) -> Result<Page, String> {
    call(client, "tasks.activity", params)
        .await
        .map_err(|e| e.message)
        .and_then(|v| serde_json::from_value(v).map_err(|e| e.to_string()))
}

#[derive(Default)]
pub(crate) struct TaskActivityState {
    task_id: String,
    rev: u64,
    request: u64,
    loading: bool,
    fetching_earlier_activity: bool,
    error: Option<String>,
    page: Page,
    drafts: HashMap<String, (Entity<TextareaState>, Subscription)>,
    sending: HashSet<String>,
    /// The changes in folds that are open, by id: a fold's own changes as
    /// others join it.
    unfolded: HashSet<String>,
}

impl TaskActivityState {
    // Opening the drawer also refreshes comments posted elsewhere, even if
    // the task itself hasn't changed. Drafts belong to their tasks.
    pub(crate) fn reset_timeline(&mut self) {
        self.request += 1;
        self.task_id.clear();
        self.page = Page::default();
        self.error = None;
    }
}

// When the menu is a single task with its subtasks, count the open
// subtasks. The parent is still a destination in the menu.
fn open_task_label(tasks: &[&ProjectTask]) -> String {
    let children = tasks
        .iter()
        .filter_map(|task| task.parent_id.as_deref())
        .collect::<Vec<_>>();
    let subtasks = children.first().is_some_and(|first| {
        tasks.iter().all(|task| {
            task.parent_id
                .as_ref()
                .is_some_and(|id| id.as_str() == *first)
                || task.id == *first
        })
    });
    let (count, noun) = if subtasks {
        (children.len(), "subtask")
    } else {
        (tasks.len(), "task")
    };
    format!("{count} open {noun}{}", if count == 1 { "" } else { "s" })
}

impl Threadbear {
    pub(crate) fn notify_task_panes(&self, cx: &mut Context<Self>) {
        for pane in self.pane.iter().chain(self.thread_panels.panes()) {
            pane.update(cx, |_, cx| cx.notify());
        }
    }

    pub(crate) fn render_thread_tasks(
        &self,
        id: &str,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        if !self.task_workspace_on() {
            return None;
        }
        let mut linked: Vec<_> = self
            .tasks
            .by_project
            .values()
            .flatten()
            .filter(|t| !t.state.closed() && t.thread_ids.iter().any(|key| key == id))
            .collect();
        if linked.is_empty() {
            return None;
        }
        linked.sort_by_key(|t| {
            (
                &t.project_id,
                t.parent_id.as_ref().unwrap_or(&t.id),
                t.parent_id.is_some(),
                t.number,
            )
        });
        let label = open_task_label(&linked);
        let mut rows = vec![MenuRow::heading("Open in this thread")];
        for task in linked {
            let indent = if task.parent_id.is_some() { "    " } else { "" };
            let standing = self.task_standing(task);
            rows.push(
                MenuRow::item(
                    format!("{indent}#{}  {}", task.number, task.title),
                    standing.status.symbol(),
                    MenuAction::ProjectTask(TaskMenuAction::OpenTask(task.id.clone())),
                )
                .with_detail(if standing.needs_you {
                    "Needs you"
                } else {
                    standing.status.heading()
                }),
            );
        }
        let hover = style::hover_fill(cx);
        Some(
            tipped(
                h_flex()
                    .id("thread-open-tasks")
                    .flex_none()
                    .gap(px(4.))
                    .px(px(7.))
                    .py(px(2.))
                    .rounded(px(5.))
                    .text_size(px(style::size::SMALL))
                    .text_color(style::tick_green(cx))
                    .bg(style::chip_fill(cx))
                    .cursor_pointer()
                    .hover(move |s| s.bg(hover))
                    .child(format!("{label}  ⌄"))
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation()),
                "Show open tasks in this thread",
            )
            .on_click(cx.listener(move |this, ev: &ClickEvent, window, cx| {
                let at = ev.position();
                this.open_menu(
                    None,
                    rows.clone(),
                    point(at.x, at.y + px(12.)),
                    false,
                    window,
                    cx,
                );
            }))
            .into_any_element(),
        )
    }

    fn load_task_activity(&mut self, older: bool, cx: &mut Context<Self>) {
        let state = &mut self.tasks.activity;
        let mut params = json!({"taskId":state.task_id});
        if older {
            params["before"] = json!(state.page.before);
        }
        state.loading = true;
        state.fetching_earlier_activity = older;
        state.error = None;
        state.request += 1;
        let request = state.request;
        let client = self.client.clone();
        cx.spawn(async move |this, cx| {
            let result = load_activity(client, params).await;
            this.update(cx, |this, cx| {
                let state = &mut this.tasks.activity;
                if request != state.request {
                    return;
                }
                state.loading = false;
                match result {
                    Ok(page) if older => state.page.prepend(page),
                    Ok(page) => state.page = page,
                    Err(message) => state.error = Some(message),
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    fn post_task_comment(&mut self, id: &str, cx: &mut Context<Self>) {
        let state = &mut self.tasks.activity;
        let Some((input, _)) = state.drafts.get(id) else {
            return;
        };
        let text = input.read(cx).value().to_string();
        if text.trim().is_empty() || !state.sending.insert(id.to_owned()) {
            return;
        }
        let id = id.to_owned();
        let action = call_action(
            self.client.clone(),
            "tasks.update",
            json!({"taskId":id,"comment":text.trim()}),
        );
        cx.notify();
        cx.spawn(async move |this, cx| {
            let result = action.await;
            this.update(cx, |this, cx| {
                let state = &mut this.tasks.activity;
                state.sending.remove(&id);
                if let Err(error) = result {
                    this.show_error(error.message, cx);
                } else {
                    if state
                        .drafts
                        .get(&id)
                        .is_some_and(|(input, _)| input.read(cx).value().as_str() == text)
                    {
                        state.drafts.remove(&id);
                    }
                    if state.task_id == id {
                        this.load_task_activity(false, cx);
                    }
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    pub(crate) fn render_task_activity(
        &mut self,
        task: &ProjectTask,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        if !self.task_workspace_on() || task.id.starts_with("pending:") {
            return None;
        }
        let state = &mut self.tasks.activity;
        if state.task_id != task.id || state.rev != task.rev {
            if state.task_id != task.id {
                state.page = Page::default();
                state.task_id.clone_from(&task.id);
                state
                    .drafts
                    .retain(|_, (input, _)| !input.read(cx).value().is_empty());
            }
            state.rev = task.rev;
            self.load_task_activity(false, cx);
        }
        let state = &self.tasks.activity;
        let mut col = v_flex()
            .gap(px(8.))
            .w_full()
            .border_t_1()
            .border_color(style::hairline(cx))
            .pt(px(14.))
            .text_size(px(style::size::LABEL))
            .line_height(px(18.));
        if state.loading {
            col = col.child(
                div()
                    .text_color(style::secondary_text(cx))
                    .child("Loading activity…"),
            );
        } else if state.error.is_some() || state.page.before.is_some() {
            let label = if state.error.is_some() {
                "Retry loading activity"
            } else {
                "Show earlier activity"
            };
            let older = state.error.is_none() || state.fetching_earlier_activity;
            col = col
                .children(state.error.clone().map(|error| div().child(error)))
                .child(
                    tipped(
                        div()
                            .id("task-older")
                            .cursor_pointer()
                            .text_color(style::link_text(cx))
                            .child(label),
                        label,
                    )
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.load_task_activity(older, cx);
                        cx.notify();
                    })),
                );
        }
        let now_ms = crate::now_ms();
        let rows = fold_changes(turns(&state.page.items));
        let last = rows.len().saturating_sub(1);
        let mut list = v_flex().w_full();
        for (i, row) in rows.iter().enumerate() {
            list = match row {
                Row::One(turn) => list.child(self.render_activity_turn(turn, now_ms, cx)),
                Row::Folded(run) => {
                    list.child(self.render_folded_changes(run, i == last, now_ms, cx))
                }
            };
        }
        col = col.child(list);
        if state.page.items.is_empty() && !state.loading && state.error.is_none() {
            col = col.child(
                div()
                    .text_color(style::faint_text(cx))
                    .child("No activity yet"),
            );
        }
        Some(
            col.child(self.render_comment_box(task, window, cx))
                .into_any_element(),
        )
    }

    fn render_activity_source(&self, item: &Change, cx: &mut Context<Self>) -> Option<AnyElement> {
        let id = item.thread_id.clone()?;
        let when = item.created_at.clone();
        Some(
            tipped(
                div()
                    .id(SharedString::from(format!("task-source-{}", item.id)))
                    .flex_none()
                    .cursor_pointer()
                    .text_color(style::secondary_text(cx))
                    .child("↗"),
                "View the source thread",
            )
            .on_click(cx.listener(move |this, _, window, cx| {
                if let Some((pid, _)) = this.tasks.active_drawer.clone() {
                    this.select_project_task(&pid, None, cx);
                }
                this.open_thread_link(&id, window, cx);
                if let Some(pane) = this.pane_for(&id, cx) {
                    pane.update(cx, |p, cx| p.reveal_task_change(&when, window, cx));
                }
            }))
            .into_any_element(),
        )
    }

    /// Changes in a row with nothing said between them: one row that opens.
    /// The newest one says what it was.
    fn render_folded_changes(
        &self,
        run: &[Turn<'_, Change>],
        newest: bool,
        now_ms: i64,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let ids: Vec<String> = run
            .iter()
            .filter_map(|turn| turn.change.map(|c| c.id.clone()))
            .collect();
        let open = ids
            .iter()
            .any(|id| self.tasks.activity.unfolded.contains(id));
        let mut label = format!("{} changes", run.len());
        if let Some(last) = run.last().and_then(|t| t.change).filter(|_| newest) {
            let ago = DateTime::parse_from_rfc3339(&last.created_at)
                .map(|at| threadbear_core::highlights::run_ago(at.timestamp_millis(), now_ms));
            let did = said_by(&last.by, &last.body)
                .first()
                .map(|p| match &p.value {
                    Some((value, _)) => format!("{} {value}", p.verb),
                    None => p.verb.clone(),
                });
            if let (Ok(ago), Some(did)) = (ago, did) {
                let who = match last.by.as_str() {
                    "you" => "you".to_owned(),
                    by => actor(by, last.provider.as_deref(), last.model.as_deref()),
                };
                label.push_str(&format!(", last one {ago}: {who} {did}"));
            }
        }
        let fg = style::label_text(cx);
        let count = run.len();
        let head = tipped(
            h_flex()
                .id(SharedString::from(format!(
                    "task-changes-{}",
                    ids.first().map_or("", String::as_str)
                )))
                .w_full()
                .min_w_0()
                .gap(px(8.))
                .py(px(5.))
                .items_center()
                .cursor_pointer()
                .text_color(style::secondary_text(cx))
                .hover(move |s| s.text_color(fg))
                .child(crate::icons::symbol("clock").with_size(px(13.)))
                .child(div().min_w_0().truncate().child(label))
                .child(
                    crate::icons::symbol(if open {
                        "chevron.down"
                    } else {
                        "chevron.right"
                    })
                    .with_size(px(12.)),
                ),
            if open {
                format!("Hide {count} changes")
            } else {
                format!("Show {count} changes")
            },
        )
        .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
            let unfolded = &mut this.tasks.activity.unfolded;
            if open {
                unfolded.retain(|id| !ids.contains(id));
            } else {
                unfolded.extend(ids.iter().cloned());
            }
            cx.notify();
        }));
        v_flex()
            .w_full()
            .child(head)
            .when(open, |s| {
                s.child(
                    v_flex().w_full().pl(px(21.)).children(
                        run.iter()
                            .map(|turn| self.render_activity_turn(turn, now_ms, cx)),
                    ),
                )
            })
            .into_any_element()
    }

    /// One entry: a sentence saying who did what, and the comment written
    /// with it underneath.
    fn render_activity_turn(
        &self,
        turn: &Turn<'_, Change>,
        now_ms: i64,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let Some(head) = turn.change.or(turn.comment) else {
            return div().into_any_element();
        };
        let who = actor(&head.by, head.provider.as_deref(), head.model.as_deref());
        let when = DateTime::parse_from_rfc3339(&head.created_at)
            .ok()
            .map(|at| {
                let ms = at.timestamp_millis();
                crate::highlights::tipped_as(
                    div()
                        .id(SharedString::from(format!("task-time-{}", head.id)))
                        .flex_none()
                        .text_size(px(style::size::DETAIL))
                        .text_color(style::secondary_text(cx))
                        .child(threadbear_core::highlights::run_ago(ms, now_ms)),
                    threadbear_core::schedules::full_time(ms, &Local),
                    Role::GenericContainer,
                )
            });
        let mut words = h_flex()
            .flex_1()
            .min_w_0()
            .flex_wrap()
            .gap_x(px(4.))
            .text_color(style::secondary_text(cx))
            .child(
                div()
                    .font_semibold()
                    .text_color(style::label_text(cx))
                    .child(who),
            );
        let said = turn
            .change
            .map(|c| said_by(&c.by, &c.body))
            .unwrap_or_default();
        for (i, phrase) in said.iter().enumerate() {
            if i > 0 {
                words = words.child(div().text_color(style::faint_text(cx)).child("·"));
            }
            words = words.child(phrase.verb.clone());
            if let Some((value, _)) = &phrase.value {
                words = words.child(div().text_color(style::label_text(cx)).child(value.clone()));
            }
            words = words.children(phrase.rest.clone());
        }
        if turn.comment.is_some() {
            words = words.child(if said.is_empty() {
                "commented"
            } else {
                "and commented"
            });
        }
        let header = h_flex()
            .items_start()
            .gap(px(8.))
            .w_full()
            .child(words)
            .children(self.render_activity_source(turn.comment.unwrap_or(head), cx))
            .children(when);
        let comment = turn.comment.map(|c| {
            div()
                .w_full()
                .mt(px(3.))
                .pl(px(12.))
                .border_l_2()
                .border_color(style::hairline(cx))
                .text_size(px(style::size::WORK))
                .line_height(px(21.))
                .text_color(style::label_text(cx))
                .child(c.body.clone())
        });
        v_flex()
            .w_full()
            .py(px(5.))
            .child(header)
            .children(comment)
            .into_any_element()
    }

    fn render_comment_box(
        &mut self,
        task: &ProjectTask,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let state = &mut self.tasks.activity;
        let id = task.id.clone();
        let (input, _) = state.drafts.entry(id.clone()).or_insert_with(|| {
            let input = cx.new(|cx| {
                TextareaState::new(window, cx)
                    .auto_grow(1, 6)
                    .placeholder("Add a comment…")
                    .submit_on_enter(true)
            });
            // Return posts, as in the message box; Shift-Return is a new line.
            let task = id.clone();
            let sub = cx.subscribe(&input, move |this, _, ev: &InputEvent, cx| {
                if let InputEvent::PressEnter { shift: false, .. } = ev {
                    this.post_task_comment(&task, cx);
                }
                cx.notify();
            });
            (input, sub)
        });
        let sending = state.sending.contains(&id);
        let enabled = !sending && !input.read(cx).value().trim().is_empty();
        let post = tipped(
            div()
                .id("task-post")
                .flex_none()
                .px(px(9.))
                .py(px(4.))
                .rounded(px(5.))
                .bg(style::chip_fill(cx))
                .when(enabled, |s| {
                    s.cursor_pointer().text_color(style::link_text(cx))
                })
                .when(!enabled, |s| s.text_color(style::faint_text(cx)))
                .child(if sending { "Posting…" } else { "Comment" }),
            "Post a task comment, without starting or waking a thread",
        )
        .on_click(cx.listener(move |this, _, _, cx| {
            if enabled {
                this.post_task_comment(&id, cx);
            }
        }));
        v_flex()
            .w_full()
            .gap(px(6.))
            .px(px(12.))
            .py(px(10.))
            .rounded(px(9.))
            .bg(style::hover_fill(cx))
            .child(
                crate::highlights::tipped_as(
                    div().id("task-comment-input").w_full(),
                    "Write a task comment",
                    Role::GenericContainer,
                )
                .child(
                    crate::composer::bare_textarea(Textarea::new(input))
                        .text_size(px(style::size::WORK))
                        .line_height(px(20.)),
                ),
            )
            // Nothing to press until there's something to post.
            .when(enabled || sending, |s| {
                s.child(h_flex().w_full().justify_end().child(post))
            })
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::{open_task_label, Page};
    use serde_json::json;
    use threadbear_core::project_tasks::ProjectTask;

    #[test]
    fn the_badge_counts_a_parent_and_children_by_open_subtasks() {
        let load = |id: &str, parent: Option<&str>| {
            serde_json::from_value::<ProjectTask>(json!({
                "id":id,"projectId":"p","title":"Task","number":1,"state":"todo","parentId":parent
            }))
            .unwrap()
        };
        let (root, a, b, c) = (
            load("r", None),
            load("a", Some("r")),
            load("b", Some("r")),
            load("c", None),
        );
        assert_eq!(open_task_label(&[&root]), "1 open task");
        assert_eq!(open_task_label(&[&root, &a, &b]), "2 open subtasks");
        assert_eq!(open_task_label(&[&root, &a]), "1 open subtask");
        assert_eq!(open_task_label(&[&root, &c]), "2 open tasks");
    }

    #[test]
    fn duplicate_page_boundary_does_not_repeat_a_comment() {
        let entry = json!({"id":"a","taskId":"t","kind":"comment","body":"A","by":"you","createdAt":"2026-01-03T00:00:00Z"});
        let mut feed: Page = serde_json::from_value(json!({"items":[entry],"before":"b"})).unwrap();
        feed.prepend(serde_json::from_value(json!({"items":[entry]})).unwrap());
        assert_eq!(feed.items.len(), 1);
        assert!(feed.before.is_none());
    }
}
