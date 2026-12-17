//! The right-click menu on a task's row (the Tasks page, a project's Tasks
//! list and its board), and the field pickers it shares with the task
//! drawer's chips, so a field changes the same way from either place.
use crate::app::Threadbear;
use crate::project_tasks::TaskMenuAction;
use crate::sidebar::{MenuAction, MenuRow};
use gpui_kit::*;
use threadbear_core::project_tasks::{lists_in, Owner, Priority, ProjectTask, State, WorkKind};

pub(crate) const LIST_PRESETS: [&str; 4] = ["Backlog", "Milestone 1", "Milestone 2", "Ideas"];

fn act(action: TaskMenuAction) -> MenuAction {
    MenuAction::ProjectTask(action)
}

/// The Status picker: every state, the task's own ticked.
pub(crate) fn status_rows(task: &ProjectTask) -> Vec<MenuRow> {
    [
        (State::Todo, "To do", "circle"),
        (State::Doing, "In progress", "task.progress"),
        (State::Waiting, "Waiting", "circle.dashed"),
        (State::Done, "Done", "checkmark.circle.fill"),
        (State::Dropped, "Dropped", "minus.circle"),
    ]
    .into_iter()
    .map(|(state, label, symbol)| {
        MenuRow::item(
            label,
            symbol,
            act(TaskMenuAction::SetState {
                project_id: task.project_id.clone(),
                task_id: task.id.clone(),
                state,
            }),
        )
        .checked(task.state == state)
    })
    .collect()
}

/// The Priority picker, with None once one is set.
pub(crate) fn priority_rows(task: &ProjectTask) -> Vec<MenuRow> {
    let set = |priority: Option<Priority>| {
        act(TaskMenuAction::SetPriority {
            project_id: task.project_id.clone(),
            task_id: task.id.clone(),
            priority,
        })
    };
    let mut rows: Vec<MenuRow> = Priority::ALL
        .iter()
        .map(|&p| {
            MenuRow::item(p.label(), p.symbol(), set(Some(p))).checked(task.priority == Some(p))
        })
        .collect();
    if task.priority.is_some() {
        rows.push(MenuRow::separator());
        rows.push(MenuRow::item("None", "minus", set(None)));
    }
    rows
}

/// The Type picker: the kinds of work, plain Task, then Question.
pub(crate) fn type_rows(task: &ProjectTask) -> Vec<MenuRow> {
    let set = |kind: Option<WorkKind>, is_question: bool| {
        act(TaskMenuAction::SetWorkKind {
            project_id: task.project_id.clone(),
            task_id: task.id.clone(),
            kind,
            is_question,
        })
    };
    let question = task.is_question();
    let mut rows: Vec<MenuRow> = WorkKind::ALL
        .iter()
        .map(|&wk| {
            MenuRow::item(wk.label(), wk.symbol(), set(Some(wk), false))
                .checked(!question && task.work_kind == Some(wk))
        })
        .collect();
    rows.push(
        MenuRow::item("Task", "checklist", set(None, false))
            .checked(!question && task.work_kind.is_none()),
    );
    rows.push(MenuRow::separator());
    rows.push(MenuRow::item("Question", "questionmark.circle", set(None, true)).checked(question));
    rows
}

/// The Owner picker.
pub(crate) fn owner_rows(task: &ProjectTask) -> Vec<MenuRow> {
    let set = |owner: Option<Owner>| {
        act(TaskMenuAction::SetOwner {
            project_id: task.project_id.clone(),
            task_id: task.id.clone(),
            owner,
        })
    };
    let is_you = matches!(task.owner, Some(Owner::You));
    let is_agent = matches!(task.owner, Some(Owner::Agent | Owner::Other));
    vec![
        MenuRow::item("You", "person.2", set(Some(Owner::You))).checked(is_you),
        MenuRow::item("Agent", "sparkles", set(Some(Owner::Agent))).checked(is_agent),
        MenuRow::separator(),
        MenuRow::item("Unassigned", "minus", set(None)).checked(task.owner.is_none()),
    ]
}

impl Threadbear {
    /// The List picker: the project's lists and the presets, New list…, and
    /// Clear list once one is set.
    pub(crate) fn task_list_rows(&self, task: &ProjectTask) -> Vec<MenuRow> {
        let mut choices = lists_in(self.tasks_for(&task.project_id));
        for preset in LIST_PRESETS
            .into_iter()
            .chain(self.task_workspace_on().then_some("Up next"))
        {
            if !choices.iter().any(|c| c.eq_ignore_ascii_case(preset)) {
                choices.push(preset.to_owned());
            }
        }
        let set = |list: Option<String>| {
            act(TaskMenuAction::SetList {
                project_id: task.project_id.clone(),
                task_id: task.id.clone(),
                list,
            })
        };
        let mut rows: Vec<MenuRow> = choices
            .into_iter()
            .map(|name| {
                let on = task.list.as_deref() == Some(name.as_str());
                MenuRow::item(name.clone(), "tag", set(Some(name))).checked(on)
            })
            .collect();
        rows.push(MenuRow::separator());
        rows.push(MenuRow::item(
            "New list…",
            "plus",
            act(TaskMenuAction::PromptCustomList {
                project_id: task.project_id.clone(),
                task_id: task.id.clone(),
            }),
        ));
        if task.list.is_some() {
            rows.push(MenuRow::item("Clear list", "xmark", set(None)));
        }
        rows
    }

    /// The Projects picker: each live project (and any archived one the task
    /// is in), ticked when the task is in it.
    pub(crate) fn task_membership_rows(&self, task: &ProjectTask) -> Vec<MenuRow> {
        let members = task.memberships();
        self.projects
            .list
            .iter()
            .filter(|p| !p.archived || members.contains(&p.id))
            .map(|p| {
                MenuRow::item(
                    p.title.clone(),
                    if members.contains(&p.id) {
                        "checkmark"
                    } else {
                        "folder"
                    },
                    act(TaskMenuAction::ToggleProject {
                        project_id: task.project_id.clone(),
                        task_id: task.id.clone(),
                        member: p.id.clone(),
                    }),
                )
            })
            .collect()
    }

    /// Everything a task's row offers on a right-click: open it, start a
    /// thread, tick it, each field the drawer has, copy, and Delete (the
    /// row's drop, with Undo; nothing deletes a task for good).
    pub(crate) fn task_row_menu(&self, task: &ProjectTask) -> Vec<MenuRow> {
        let ids = || (task.project_id.clone(), task.id.clone());
        let closed = task.state.closed();
        let (pid, tid) = ids();
        let mut rows = vec![MenuRow::item(
            "Open",
            "sidebar.right",
            act(TaskMenuAction::OpenRow {
                project_id: pid,
                task_id: tid,
            }),
        )];
        let (pid, tid) = ids();
        let thread = MenuRow::item(
            if self.task_workspace_on() {
                "Draft a thread for it"
            } else {
                "Start a thread for it"
            },
            "bubble.left.and.bubble.right",
            act(TaskMenuAction::Discuss {
                project_id: pid,
                task_id: tid,
            }),
        );
        rows.push(if self.tasks.discussing.is_some() {
            thread.disabled()
        } else {
            thread
        });
        let (pid, tid) = ids();
        rows.push(MenuRow::item(
            if closed {
                "Open it again"
            } else if task.is_question() {
                "Mark it settled"
            } else {
                "Mark done"
            },
            if closed {
                "arrow.uturn.backward"
            } else {
                "checkmark.circle.fill"
            },
            act(TaskMenuAction::SetState {
                project_id: pid,
                task_id: tid,
                state: if closed { State::Todo } else { State::Done },
            }),
        ));
        rows.push(MenuRow::separator());
        rows.push(MenuRow::submenu("Status", "circle", status_rows(task)));
        rows.push(MenuRow::submenu("Priority", "flag", priority_rows(task)));
        rows.push(MenuRow::submenu("List", "tag", self.task_list_rows(task)));
        let projects = self.task_membership_rows(task);
        if !projects.is_empty() {
            rows.push(MenuRow::submenu("Projects", "folder", projects));
        }
        rows.push(MenuRow::submenu("Owner", "person.2", owner_rows(task)));
        rows.push(MenuRow::submenu("Type", "checklist", type_rows(task)));
        rows.push(MenuRow::separator());
        rows.push(MenuRow::item(
            "Copy title",
            "doc.on.doc",
            act(TaskMenuAction::Copy(task.title.clone())),
        ));
        rows.push(MenuRow::item(
            format!("Copy #{}", task.number),
            "number",
            act(TaskMenuAction::Copy(format!("#{}", task.number))),
        ));
        if !closed {
            let (pid, tid) = ids();
            rows.push(MenuRow::separator());
            rows.push(MenuRow::item(
                "Delete",
                "trash",
                act(TaskMenuAction::SetState {
                    project_id: pid,
                    task_id: tid,
                    state: State::Dropped,
                }),
            ));
        }
        rows
    }

    /// Opens a task row's right-click menu, owning the press so the dock
    /// panel's own menu (Hide Title, Open in New Window) stays shut.
    pub(crate) fn open_task_row_menu(
        &mut self,
        project_id: &str,
        task_id: &str,
        position: Point<Pixels>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        cx.stop_propagation();
        if task_id.starts_with("pending:") {
            return;
        }
        let Some(task) = self.task_for(project_id, task_id) else {
            return;
        };
        let rows = self.task_row_menu(&task);
        self.open_menu(None, rows, position, false, window, cx);
    }
}
