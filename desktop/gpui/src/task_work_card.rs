//! The band across the top of the task panel (Mike picked it on 26 Dec 2026):
//! whose move the task is, in its colour, with the buttons for that move.
//! Start sets an agent on the task in the background and the panel stays put.
//! The band then says what the agent is doing, asks its question, and offers
//! its result. What it shows is worked out in threadbear_core::task_work; this
//! draws it and makes its calls.
use crate::app::Threadbear;
use crate::highlights::tipped;
use crate::icons;
use crate::project_tasks::TaskMenuAction;
use crate::sidebar::{MenuAction, MenuRow};
use crate::spinner::Spinner;
use crate::style::{self, px};
use crate::{call_action, now_ms};
use gpui_kit::component::{h_flex, v_flex, Icon, Sizable as _, StyledExt as _};
use gpui_kit::prelude::*;
use gpui_kit::*;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;
use threadbear_core::composer::model_title;
use threadbear_core::inbox::ThreadSummary;
use threadbear_core::inbox_priority;
use threadbear_core::new_thread::{short_folder, Draft, NewThreadPicks};
use threadbear_core::project_tasks::{ProjectTask, Standing, ThreadLive};
use threadbear_core::sidebar::preview_plain;
use threadbear_core::task_activity::actor;
use threadbear_core::task_capture::today;
use threadbear_core::task_work::{
    answer_text, hold, thread_on_card, whose_turn, work, Question, Turn, Work,
};

/// How long an answer the runner took keeps its spinner if the thread's turn
/// is slow to show as started.
const ANSWER_SETTLES: Duration = Duration::from_secs(5);

/// The card's own part of the state: presses the runner hasn't answered yet,
/// and a folder picked for a task's next thread.
#[derive(Default)]
pub(crate) struct TaskWorkState {
    starting: HashSet<String>,
    /// By thread: the card answered (`asks_seq`) and the answer pressed.
    answering: HashMap<String, (Option<u64>, String)>,
    stopping: HashSet<String>,
    folders: HashMap<String, String>,
}

fn act(action: TaskMenuAction) -> MenuAction {
    MenuAction::ProjectTask(action)
}

impl Threadbear {
    /// Where Start runs: the folder picked for this task, else its first
    /// project's, else (None) the default folder.
    fn task_start_folder(&self, task: &ProjectTask) -> Option<String> {
        self.tasks.work.folders.get(&task.id).cloned().or_else(|| {
            task.memberships()
                .iter()
                .find_map(|id| self.project(id))
                .and_then(|p| p.folders.first().cloned())
        })
    }

    /// `threads.create`'s params for this task: the same login, model, effort
    /// and permission a new thread there would start with, on this Mac.
    /// Leaves the new-thread page and any draft in it alone.
    fn task_start_params(&self, task: &ProjectTask) -> Value {
        let picks = NewThreadPicks {
            cwd: self.task_start_folder(task),
            ..Default::default()
        };
        let home = std::env::var("HOME").unwrap_or_default();
        let draft = Draft {
            logins: &self.logins,
            picks: &picks,
            mem: &self.new_thread.prefs.remembered,
            home: &home,
            now_ms: now_ms(),
        };
        let chip = threadbear_core::inline_chips::task_reference(
            &task.id,
            task.number.into(),
            &task.title,
        );
        // The chip, not a copy of its words: the agent reads the rest,
        // comments included, with list_tasks.
        let text = if task.is_question() {
            format!("Help me settle {chip}")
        } else {
            format!("Start work on {chip}")
        };
        let mut params = draft.create_params(&text, Vec::new(), false);
        params["title"] = json!(task.title);
        if let Some(project) = task
            .memberships()
            .iter()
            .find(|id| self.project(id).is_some())
        {
            params["projectIds"] = json!([project]);
        }
        params
    }

    /// Whether Start would do something: not while it's starting, or an agent
    /// is already on it (the card's ⋯ starts another on purpose).
    pub(crate) fn can_start_task(&self, task: &ProjectTask) -> bool {
        hold(task, self.can_act()).is_none()
            && matches!(
                self.task_work(task),
                Work::Ready(None) | Work::Stopped { .. }
            )
    }

    /// Starts a thread on the task without opening it. A second press while
    /// the first is on its way does nothing.
    pub(crate) fn start_task_in_background(&mut self, task: &ProjectTask, cx: &mut Context<Self>) {
        if hold(task, self.can_act()).is_some() || !self.tasks.work.starting.insert(task.id.clone())
        {
            return;
        }
        let task_id = task.id.clone();
        let client = self.client.clone();
        let creating = call_action(
            client.clone(),
            "threads.create",
            self.task_start_params(task),
        );
        self.notify_task_panes(cx);
        cx.notify();
        cx.spawn(async move |this, cx| {
            let created = creating.await.and_then(|v| {
                serde_json::from_value::<ThreadSummary>(v["thread"].clone())
                    .ok()
                    .filter(|t| !t.id.is_empty())
                    .ok_or_else(|| threadbear_client::runner::RpcError {
                        code: -1,
                        message: "The runner didn't say what it made.".into(),
                        data: None,
                    })
            });
            let thread = match created {
                Ok(thread) => thread,
                Err(error) => {
                    this.update(cx, |this, cx| {
                        this.tasks.work.starting.remove(&task_id);
                        this.show_error(format!("Couldn’t start it. {}", error.message), cx);
                    })
                    .ok();
                    return;
                }
            };
            let thread_id = thread.id.clone();
            this.update(cx, |this, cx| {
                // Unless a newer thread.updated got here first.
                if !this.threads.contains_key(&thread.id) {
                    this.store_reply_summary(thread);
                }
                cx.notify();
            })
            .ok();
            let link = json!({ "taskId": task_id, "addThread": thread_id, "state": "doing" });
            let mut linked = call_action(client.clone(), "tasks.update", link.clone()).await;
            // The thread is already working: one more try before saying it
            // couldn't be tied to its task.
            if linked.is_err() {
                linked = call_action(client, "tasks.update", link).await;
            }
            this.update(cx, |this, cx| {
                this.tasks.work.starting.remove(&task_id);
                this.tasks.work.folders.remove(&task_id);
                match linked {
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
                this.notify_task_panes(cx);
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    /// Sends one answer to the thread, as its own card would.
    fn answer_task_question(
        &mut self,
        thread_id: &str,
        question: &Question,
        choice: &str,
        cx: &mut Context<Self>,
    ) {
        let Some(thread) = self.threads.get(thread_id).cloned() else {
            return;
        };
        if !self.can_act() || self.task_answer_going(&thread).is_some() {
            return;
        }
        let sent = (thread.asks_seq, choice.to_owned());
        self.tasks
            .work
            .answering
            .insert(thread_id.to_owned(), sent.clone());
        let options: Vec<&str> = question.choices.iter().map(|(l, _)| l.as_str()).collect();
        let going = call_action(
            self.client.clone(),
            "threads.send",
            json!({
                "threadId": thread_id,
                "text": answer_text(question, choice),
                "runnerId": thread.runner_id,
                "answers": [{ "action": question.action, "answer": choice, "options": options }],
            }),
        );
        let thread_id = thread_id.to_owned();
        cx.notify();
        cx.spawn(async move |this, cx| {
            let result = going.await;
            if let Err(error) = &result {
                let message = error.message.clone();
                this.update(cx, |this, cx| this.show_error(message, cx))
                    .ok();
            } else {
                cx.background_executor().timer(ANSWER_SETTLES).await;
            }
            this.update(cx, |this, cx| {
                // Only its own mark: a newer card may have been answered since.
                if this.tasks.work.answering.get(&thread_id) == Some(&sent) {
                    this.tasks.work.answering.remove(&thread_id);
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    /// The answer on its way to the card this thread has open now.
    fn task_answer_going(&self, thread: &ThreadSummary) -> Option<&str> {
        self.tasks
            .work
            .answering
            .get(&thread.id)
            .filter(|(seq, _)| *seq == thread.asks_seq)
            .map(|(_, choice)| choice.as_str())
    }

    fn stop_task_thread(&mut self, thread_id: &str, cx: &mut Context<Self>) {
        if !self.tasks.work.stopping.insert(thread_id.to_owned()) {
            return;
        }
        let going = call_action(
            self.client.clone(),
            "threads.interrupt",
            json!({ "threadId": thread_id }),
        );
        let thread_id = thread_id.to_owned();
        cx.notify();
        cx.spawn(async move |this, cx| {
            let result = going.await;
            this.update(cx, |this, cx| {
                this.tasks.work.stopping.remove(&thread_id);
                if let Err(error) = result {
                    this.show_error(error.message, cx);
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    pub(crate) fn unlink_task_thread(
        &mut self,
        task: &ProjectTask,
        thread_id: &str,
        cx: &mut Context<Self>,
    ) {
        let unlink = thread_id.to_owned();
        let fields = Map::from_iter([("removeThread".into(), json!(unlink))]);
        self.patch_project_task(
            task,
            |t| {
                t.thread_ids.retain(|id| id != &unlink);
                t.unlinked_thread_ids.push(unlink.clone());
            },
            fields,
            cx,
        );
        self.notify_task_panes(cx);
    }

    pub(crate) fn pick_task_folder(
        &mut self,
        task_id: String,
        folder: String,
        cx: &mut Context<Self>,
    ) {
        self.tasks.work.folders.insert(task_id, folder);
        cx.notify();
    }

    /// What the panel's own menus do: Start, its threads and its empty fields.
    pub(crate) fn run_task_panel_menu(
        &mut self,
        action: TaskMenuAction,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match action {
            TaskMenuAction::Start {
                project_id,
                task_id,
            } => {
                if let Some(task) = self.task_for(&project_id, &task_id) {
                    self.start_task_in_background(&task, cx);
                }
            }
            TaskMenuAction::StartIn { task_id, folder } => {
                self.pick_task_folder(task_id, folder, cx)
            }
            TaskMenuAction::OpenThread(id) => self.open_thread_from_page(id, window, cx),
            TaskMenuAction::UnlinkThread {
                project_id,
                task_id,
                thread_id,
            } => {
                if let Some(task) = self.task_for(&project_id, &task_id) {
                    self.unlink_task_thread(&task, &thread_id, cx);
                }
            }
            TaskMenuAction::Fill(field, project_id, task_id) => {
                if let Some(task) = self.task_for(&project_id, &task_id) {
                    self.fill_task_field(field, &task, window, cx);
                }
            }
            _ => {}
        }
    }

    /// The thread the card is about, and how its task's status reads it.
    fn task_card_thread(&self, task: &ProjectTask) -> Option<(Arc<ThreadSummary>, ThreadLive)> {
        let shown = thread_on_card(
            task,
            |id| self.threads.get(id).map(|t| &**t),
            |id| self.task_thread_live(id),
        )?;
        let live = self.task_thread_live(&shown.id)?;
        self.threads.get(&shown.id).cloned().map(|t| (t, live))
    }

    /// What the card shows for an open task.
    pub(crate) fn task_work(&self, task: &ProjectTask) -> Work {
        let thread = self.task_card_thread(task);
        work(
            task,
            thread.as_ref().map(|(t, live)| (&**t, *live)),
            self.tasks.work.starting.contains(&task.id),
            self.can_act(),
        )
    }

    /// The folder and model beside Start, and the folders to pick from.
    fn render_start_place(&self, task: &ProjectTask, cx: &mut Context<Self>) -> AnyElement {
        let params = self.task_start_params(task);
        let folder = short_folder(params["cwd"].as_str().unwrap_or_default());
        let account = params["accountId"]
            .as_str()
            .or_else(|| {
                let pool = self.logins.pool(params["poolId"].as_str()?)?;
                pool.account_ids.first().map(String::as_str)
            })
            .and_then(|id| self.logins.account(id));
        let model = params["model"]
            .as_str()
            .or_else(|| {
                let provider = params["provider"]
                    .as_str()
                    .or_else(|| account.map(|a| a.provider_id()))?;
                self.logins.defaults.model_for(provider)
            })
            .or_else(|| account.and_then(|a| a.default_model.as_deref()));
        let label = match model {
            Some(model) => format!("{folder} · {}", model_title(Some(model))),
            None => folder,
        };
        let task = task.clone();
        tipped(
            band_button("task-start-place", label, cx)
                .flex_shrink_1()
                .min_w_0()
                .child(icons::symbol("chevron.down").with_size(px(9.))),
            "Choose the folder it starts in",
        )
        .on_click(cx.listener(move |this, ev: &ClickEvent, window, cx| {
            let rows = this.task_folder_rows(&task);
            let at = ev.position();
            this.open_menu(None, rows, point(at.x, at.y + px(12.)), false, window, cx);
        }))
        .into_any_element()
    }

    /// The folders it can start in: its projects', the default, then the
    /// ones used most recently, eight at most. Another model is a draft's job.
    fn task_folder_rows(&self, task: &ProjectTask) -> Vec<MenuRow> {
        let default = self.logins.defaults.cwd.clone();
        let current = self
            .task_start_folder(task)
            .unwrap_or_else(|| default.clone());
        let mut recent: Vec<&Arc<ThreadSummary>> = self
            .threads
            .values()
            .filter(|t| t.runner_id.is_none() && t.worktree.is_none())
            .collect();
        recent.sort_by_cached_key(|t| std::cmp::Reverse(t.activity_ms()));
        let mut folders: Vec<String> = Vec::new();
        let projects = task
            .memberships()
            .iter()
            .filter_map(|id| self.project(id))
            .flat_map(|p| p.folders.iter().cloned());
        for folder in std::iter::once(current.clone())
            .chain(projects)
            .chain(std::iter::once(default))
            .chain(recent.into_iter().map(|t| t.cwd.clone()))
        {
            if !folder.is_empty() && !folders.contains(&folder) {
                folders.push(folder);
            }
            if folders.len() == 8 {
                break;
            }
        }
        let home = std::env::var("HOME").unwrap_or_default();
        let mut rows: Vec<MenuRow> = folders
            .into_iter()
            .map(|folder| {
                MenuRow::item(
                    threadbear_core::new_thread::abbreviate_home(&folder, &home),
                    "folder",
                    act(TaskMenuAction::StartIn {
                        task_id: task.id.clone(),
                        folder: folder.clone(),
                    }),
                )
                .checked(folder == current)
            })
            .collect();
        if self.task_workspace_on() {
            rows.push(MenuRow::separator());
            rows.push(MenuRow::item(
                "Pick another model in a draft…",
                "square.and.pencil",
                act(TaskMenuAction::Discuss {
                    project_id: task.project_id.clone(),
                    task_id: task.id.clone(),
                }),
            ));
        }
        rows
    }

    /// The card's ⋯: every thread on the task, to open or unlink, and another
    /// one. None with no thread yet.
    fn render_task_threads_button(
        &self,
        task: &ProjectTask,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        if task.thread_ids.is_empty() {
            return None;
        }
        let task = task.clone();
        Some(
            tipped(
                icon_button("task-work-threads", cx)
                    .child(icons::symbol("ellipsis").with_size(px(14.))),
                "This task’s threads",
            )
            .on_click(cx.listener(move |this, ev: &ClickEvent, window, cx| {
                let rows = this.task_thread_rows(&task);
                let at = ev.position();
                this.open_menu(None, rows, point(at.x, at.y + px(12.)), false, window, cx);
            }))
            .into_any_element(),
        )
    }

    fn task_thread_rows(&self, task: &ProjectTask) -> Vec<MenuRow> {
        let mut rows: Vec<MenuRow> = task
            .thread_ids
            .iter()
            .rev()
            .map(|id| {
                let thread = self.threads.get(id);
                let title = match thread {
                    Some(t) if t.title.is_empty() => "Untitled".to_owned(),
                    Some(t) => t.title.clone(),
                    None => format!("Unavailable thread · {id}"),
                };
                let mut actions = Vec::new();
                if thread.is_some() {
                    actions.push(MenuRow::item(
                        "Open",
                        "arrow.up.right",
                        act(TaskMenuAction::OpenThread(id.clone())),
                    ));
                }
                actions.push(MenuRow::item(
                    "Unlink from this task",
                    "xmark",
                    act(TaskMenuAction::UnlinkThread {
                        project_id: task.project_id.clone(),
                        task_id: task.id.clone(),
                        thread_id: id.clone(),
                    }),
                ));
                MenuRow::submenu(title, "bubble.left.and.bubble.right", actions)
            })
            .collect();
        if !task.state.closed() {
            let start = MenuRow::item(
                "Start another thread",
                "plus",
                act(TaskMenuAction::Start {
                    project_id: task.project_id.clone(),
                    task_id: task.id.clone(),
                }),
            );
            rows.push(MenuRow::separator());
            rows.push(if hold(task, self.can_act()).is_some() {
                start.disabled()
            } else {
                start
            });
        }
        rows
    }

    fn render_open_thread(
        &self,
        thread_id: &str,
        primary: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let id = thread_id.to_owned();
        let button = if primary {
            fill_button("task-work-open", style::needs_you(cx), true, cx).child("Open thread")
        } else {
            band_button("task-work-open", "Open thread", cx)
        };
        tipped(button, "Open its thread")
            .on_click(cx.listener(move |this, _: &ClickEvent, window, cx| {
                this.open_thread_from_page(id.clone(), window, cx);
            }))
            .into_any_element()
    }

    fn render_start_button(
        &self,
        task: &ProjectTask,
        label: &'static str,
        primary: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let held = hold(task, self.can_act());
        let start = task.clone();
        let mark = icons::symbol("play").with_size(px(11.));
        let button = if primary {
            fill_button(
                "task-work-start",
                style::control_accent(cx),
                held.is_none(),
                cx,
            )
            .child(mark)
            .child(label)
        } else {
            icon_band_button("task-work-start", mark, label, cx)
                .when(held.is_some(), |s| s.opacity(0.5))
        };
        tipped(
            button,
            match held {
                Some(held) => held.tip().to_owned(),
                None => format!("Start work on #{} and stay here", task.number),
            },
        )
        .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
            this.start_task_in_background(&start, cx);
        }))
        .into_any_element()
    }

    /// Mark complete, or Reopen on a closed task. `fill` when it's the move
    /// the band is asking for.
    fn render_complete_button(
        &self,
        task: &ProjectTask,
        fill: Option<Hsla>,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let task = task.clone();
        let closed = task.state.closed();
        let going = self.tasks.closing_going.contains(&task.id);
        // The done card's own tick, when that's what it's waiting for.
        let ticks = task.agent_finished() && matches!(self.task_work(&task), Work::Finished { .. });
        let label = if closed {
            "Reopen"
        } else if task.is_question() {
            "Mark settled"
        } else {
            "Mark complete"
        };
        let mark = icons::symbol(if closed {
            "arrow.uturn.backward"
        } else {
            "checkmark"
        })
        .with_size(px(13.));
        let button = match fill {
            Some(fill) => fill_button("task-drawer-complete", fill, !going, cx)
                .child(mark)
                .child(label),
            None => icon_band_button("task-drawer-complete", mark, label, cx)
                .when(going, |s| s.opacity(0.5)),
        };
        tipped(
            button,
            if closed {
                "Reopen this task"
            } else {
                "Mark this task complete"
            },
        )
        .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
            if task.state.closed() {
                this.reopen_task(&task, cx);
            } else if ticks {
                this.set_task_closing(&task.id, true, cx);
            } else {
                this.resolve_task(&task, None, cx);
            }
        }))
        .into_any_element()
    }

    fn render_draft_button(
        &self,
        task: &ProjectTask,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        self.task_workspace_on().then(|| {
            let (pid, task) = (task.project_id.clone(), task.clone());
            tipped(
                band_button("task-drawer-start-thread", "Draft…", cx),
                format!("Draft a thread for #{}", task.number),
            )
            .on_click(cx.listener(move |this, _: &ClickEvent, window, cx| {
                this.discuss_project_task(&pid, &task, window, cx);
            }))
            .into_any_element()
        })
    }

    fn render_stop_button(
        &self,
        thread: &ThreadSummary,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        thread.busy().then(|| {
            let going = self.tasks.work.stopping.contains(&thread.id);
            let id = thread.id.clone();
            tipped(
                band_button(
                    "task-work-stop",
                    if going { "Stopping…" } else { "Stop" },
                    cx,
                )
                .when(going, |s| s.opacity(0.5)),
                if going {
                    "Stopping…"
                } else {
                    "Stop the agent"
                },
            )
            .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
                this.stop_task_thread(&id, cx);
            }))
            .into_any_element()
        })
    }

    /// The band: whose move it is, then the buttons for that move, with the
    /// panel's own (Ask librarian, ⋯ and close) at its right.
    pub(crate) fn render_turn_band(
        &self,
        task: &ProjectTask,
        standing: Standing,
        narrow: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let closed = task.state.closed();
        let shown = self.task_work(task);
        let thread = if closed {
            // Whichever it had last, to read what was done.
            task.thread_ids
                .iter()
                .rev()
                .find_map(|id| self.threads.get(id))
                .cloned()
        } else {
            self.task_card_thread(task).map(|(t, _)| t)
        };
        let who = thread.as_ref().map_or_else(String::new, |t| {
            let model = t.model_in_use.as_deref().or(t.model.as_deref());
            actor("agent", Some(&t.provider), model)
        });
        let (turn, mut label) = whose_turn(
            task,
            &shown,
            standing.status,
            standing.needs_you,
            &who,
            late_days(task),
        );
        if let (Work::Working { .. }, Some(t)) = (&shown, &thread) {
            if t.busy() {
                let now = now_ms();
                label.extend(
                    threadbear_core::task_work::working_for(now - t.working_since_ms(now))
                        .map(|time| format!(", {time}")),
                );
            }
        }
        let color = turn_color(turn, cx);
        let mark = match turn {
            Turn::Agents => Some(progress(cx).into_any_element()),
            Turn::Yours => Some(turn_mark("hand.raised", color)),
            Turn::Finished => Some(turn_mark("checkmark", color)),
            Turn::Nobodys if closed => Some(crate::project_tasks::status_icon(standing.status, cx)),
            Turn::Nobodys => None,
        };
        let head = h_flex()
            .w_full()
            .items_start()
            .gap(px(10.))
            .child(
                h_flex()
                    .flex_1()
                    .min_w_0()
                    .min_h(px(28.))
                    .gap(px(9.))
                    .items_center()
                    .children(mark)
                    .child(
                        div()
                            .min_w_0()
                            .text_size(px(style::size::HEADER))
                            .line_height(px(20.))
                            .font_semibold()
                            .text_color(color)
                            .child(label),
                    )
                    .child(
                        div()
                            .flex_none()
                            .text_size(px(style::size::LABEL))
                            .text_color(style::secondary_text(cx))
                            .child(format!("#{}", task.number)),
                    ),
            )
            .child(self.render_panel_tools(task, cx));

        let more = self.render_task_threads_button(task, cx);
        let open = |this: &Self, primary, cx: &mut Context<Self>| {
            thread
                .as_ref()
                .map(|t| this.render_open_thread(&t.id, primary, cx))
        };
        let moves = h_flex()
            .w_full()
            .flex_wrap()
            .items_center()
            .gap(px(8.))
            .mt(px(6.));
        let (said, moves) = if closed {
            let moves = moves
                .child(self.render_complete_button(task, None, cx))
                .children(open(self, false, cx))
                .children(more);
            (None, Some(moves))
        } else {
            match &shown {
                Work::Starting => (None, None),
                Work::Ready(_) => {
                    // An agent's own task is there to be started; anyone
                    // else's to be ticked off.
                    let agents = matches!(
                        task.owner,
                        Some(threadbear_core::project_tasks::Owner::Agent)
                    ) && turn != Turn::Yours;
                    let fill = (turn == Turn::Yours).then(|| style::needs_you(cx));
                    // On the last line by itself in a narrow panel otherwise.
                    let (beside, after) = if narrow { (more, None) } else { (None, more) };
                    let start = h_flex()
                        .min_w_0()
                        .flex_wrap()
                        .gap(px(8.))
                        .items_center()
                        .when(!agents && !narrow, |s| s.child(or_words(cx)))
                        .child(self.render_start_place(task, cx))
                        .child(self.render_start_button(task, "Start", agents, cx))
                        .children(self.render_draft_button(task, cx))
                        .children(after);
                    let complete = self.render_complete_button(task, fill, cx);
                    let moves = if agents {
                        moves
                            .child(start)
                            .child(div().flex_1())
                            .child(complete)
                            .children(beside)
                    } else {
                        moves.child(complete).children(beside).child(start)
                    };
                    (None, Some(moves))
                }
                Work::Working { doing } => {
                    let stop = thread.as_ref().and_then(|t| self.render_stop_button(t, cx));
                    let moves = moves
                        .children(open(self, false, cx))
                        .children(stop)
                        .children(more)
                        .child(div().flex_1())
                        .child(self.render_complete_button(task, None, cx));
                    (words(doing), Some(moves))
                }
                Work::Asking(question) => {
                    let answers = thread
                        .as_ref()
                        .map(|t| self.render_answers(t, question, cx))
                        .unwrap_or_default();
                    let moves = moves
                        .children(answers)
                        .child(div().flex_1())
                        .children(open(self, false, cx))
                        .children(more);
                    (Some(asked(&question.action)), Some(moves))
                }
                Work::NeedsThread { why } => {
                    let moves = moves.children(open(self, true, cx)).children(more);
                    (Some(asked(why)), Some(moves))
                }
                Work::Finished { said } => {
                    let fill = style::control_accent(cx);
                    let moves = moves
                        .child(self.render_complete_button(task, Some(fill), cx))
                        .children(open(self, false, cx))
                        .children(more);
                    (words(said), Some(moves))
                }
                Work::Stopped { said, .. } => {
                    let moves = moves
                        .child(self.render_start_button(task, "Start again", true, cx))
                        .children(open(self, false, cx))
                        .children(more)
                        .child(div().flex_1())
                        .child(self.render_complete_button(task, None, cx));
                    (words(said), Some(moves))
                }
            }
        };
        v_flex()
            .flex_none()
            .w_full()
            .px(px(if narrow { 16. } else { 24. }))
            .pt(px(8.))
            .pb(px(if moves.is_some() { 14. } else { 8. }))
            .gap(px(3.))
            .border_b_1()
            .border_color(style::hairline(cx))
            .when(turn != Turn::Nobodys, |s| s.bg(color.opacity(0.09)))
            .child(head)
            .children(said)
            .children(moves)
            .into_any_element()
    }

    /// Ask librarian, the task's ⋯ and close.
    fn render_panel_tools(&self, task: &ProjectTask, cx: &mut Context<Self>) -> AnyElement {
        let menu_task = task.clone();
        let close_pid = task.project_id.clone();
        h_flex()
            .flex_none()
            .gap(px(2.))
            .mr(px(-8.))
            .children(self.render_librarian_button(task, cx))
            .child(
                tipped(
                    icon_button("task-drawer-more", cx)
                        .child(icons::symbol("ellipsis").with_size(px(15.))),
                    "More for this task",
                )
                .on_click(cx.listener(move |this, ev: &ClickEvent, window, cx| {
                    let Some(task) = this.task_for(&menu_task.project_id, &menu_task.id) else {
                        return;
                    };
                    // Its first line opens this panel.
                    let rows = this.task_row_menu(&task).split_off(1);
                    let at = ev.position();
                    this.open_menu(None, rows, point(at.x, at.y + px(12.)), false, window, cx);
                })),
            )
            .child(
                tipped(
                    icon_button("task-drawer-close", cx)
                        .child(icons::symbol("xmark").with_size(px(15.))),
                    "Close task details (Esc)",
                )
                .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
                    this.select_project_task(&close_pid, None, cx);
                })),
            )
            .into_any_element()
    }

    /// A button for each answer to the agent's question.
    fn render_answers(
        &self,
        thread: &ThreadSummary,
        question: &Question,
        cx: &mut Context<Self>,
    ) -> Vec<AnyElement> {
        let sending = self.task_answer_going(thread).map(str::to_owned);
        let mut answers = Vec::new();
        for (i, (label, note)) in question.choices.iter().enumerate() {
            let (id, asked, choice) = (thread.id.clone(), question.clone(), label.clone());
            let going = sending.as_deref() == Some(label.as_str());
            let suggested = question.suggested == Some(i);
            let tip = match note {
                Some(note) => format!("Answer “{label}”: {note}"),
                None => format!("Answer “{label}”"),
            };
            answers.push(
                tipped(
                    band_button(("task-work-answer", i), label.clone(), cx)
                        .max_w_full()
                        .when(suggested, |s| s.border_color(style::needs_you(cx)))
                        .when(sending.is_some() && !going, |s| s.opacity(0.5))
                        .when(going, |s| s.child(progress(cx))),
                    tip,
                )
                .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
                    this.answer_task_question(&id, &asked, &choice, cx);
                }))
                .into_any_element(),
            );
        }
        answers
    }
}

/// How many days ago an open task was due, 0 for today.
pub(crate) fn late_days(task: &ProjectTask) -> Option<i64> {
    let day = inbox_priority::due_day(task.due.as_deref())?;
    Some((today() - day).num_days()).filter(|days| *days >= 0 && !task.state.closed())
}

fn turn_color(turn: Turn, cx: &App) -> Hsla {
    match turn {
        Turn::Yours => style::needs_you(cx),
        Turn::Agents => style::status_progress(cx),
        Turn::Finished => style::tick_green(cx),
        Turn::Nobodys => style::secondary_text(cx),
    }
}

fn turn_mark(symbol: &'static str, color: Hsla) -> AnyElement {
    icons::symbol(symbol)
        .with_size(px(15.))
        .text_color(color)
        .into_any_element()
}

fn or_words(cx: &App) -> Div {
    div()
        .flex_none()
        .ml(px(6.))
        .text_size(px(style::size::LABEL))
        .text_color(style::secondary_text(cx))
        .child("or hand it to")
}

/// The agent's question. Whole, however long: it's what he's answering.
fn asked(question: &str) -> Div {
    div()
        .w_full()
        .text_size(px(style::size::WORK))
        .line_height(px(20.))
        .child(preview_plain(question))
}

/// A button in the band: filled, with no edge until something picks it out.
fn band_button(
    id: impl Into<ElementId>,
    label: impl Into<SharedString>,
    cx: &App,
) -> Stateful<Div> {
    band_frame(id, cx).child(div().min_w_0().truncate().child(label.into()))
}

fn icon_band_button(id: &'static str, mark: Icon, label: &'static str, cx: &App) -> Stateful<Div> {
    band_frame(id, cx).child(mark).child(label)
}

fn band_frame(id: impl Into<ElementId>, cx: &App) -> Stateful<Div> {
    let hover = style::hover_fill(cx);
    h_flex()
        .id(id)
        .role(Role::Button)
        .flex_none()
        .h(px(28.))
        .gap(px(6.))
        .px(px(11.))
        .rounded(px(7.))
        .border_1()
        .border_color(transparent_black())
        .bg(style::chip_fill(cx))
        .cursor_pointer()
        .hover(move |s| s.bg(hover))
        .text_size(px(style::size::LABEL))
        .font_medium()
        .whitespace_nowrap()
}

/// The band's main move, in the colour that asks for it.
fn fill_button(id: &'static str, fill: Hsla, enabled: bool, cx: &App) -> Stateful<Div> {
    let ink = if fill == style::control_accent(cx) {
        style::on_accent_text(cx)
    } else {
        style::text_on_fill(fill)
    };
    h_flex()
        .id(id)
        .role(Role::Button)
        .flex_none()
        .h(px(28.))
        .gap(px(6.))
        .px(px(13.))
        .rounded(px(7.))
        .bg(fill)
        .text_color(ink)
        .text_size(px(style::size::LABEL))
        .font_semibold()
        .whitespace_nowrap()
        .when(enabled, |s| {
            s.cursor_pointer().hover(move |s| s.bg(fill.opacity(0.88)))
        })
        .when(!enabled, |s| s.opacity(0.5))
}

pub(crate) fn progress(cx: &App) -> Spinner {
    Spinner::new()
        .color(style::status_progress(cx))
        .with_size(px(12.))
}

/// The agent's latest words, over the buttons.
fn words(said: &str) -> Option<Div> {
    let said = preview_plain(said);
    (!said.is_empty()).then(|| {
        div()
            .w_full()
            .line_clamp(2)
            .text_size(px(style::size::WORK))
            .line_height(px(20.))
            .child(said)
    })
}

pub(crate) fn text_button(
    id: impl Into<ElementId>,
    label: impl Into<SharedString>,
    cx: &App,
) -> Stateful<Div> {
    let hover = style::hover_fill(cx);
    h_flex()
        .id(id)
        .role(Role::Button)
        .flex_none()
        .px(px(9.))
        .py(px(4.))
        .rounded(px(6.))
        .border_1()
        .border_color(style::card_border(cx))
        .bg(style::button_fill(cx))
        .cursor_pointer()
        .hover(move |s| s.bg(hover))
        .text_size(px(style::size::SMALL))
        .font_medium()
        .child(div().min_w_0().truncate().child(label.into()))
}

pub(crate) fn icon_button(id: &'static str, cx: &App) -> Stateful<Div> {
    let hover = style::hover_fill(cx);
    div()
        .id(id)
        .role(Role::Button)
        .flex_none()
        .size(px(28.))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(6.))
        .cursor_pointer()
        .text_color(style::secondary_text(cx))
        .hover(move |s| s.bg(hover))
}
