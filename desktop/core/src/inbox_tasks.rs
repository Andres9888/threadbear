//! Tasks in the Inbox (docs/guide.md, "The list"): the open tasks of every
//! view with Show in Inbox on, over its threads. Each is listed once however
//! many of those views show it, and not at all while the row of a thread
//! that's in the Inbox already stands for it, which says so instead. The phones
//! and the website have copies (InboxTasks.swift, InboxTasks.kt,
//! web/src/inbox-tasks.ts), all held to
//! shared/cases/inbox-tasks.json.
use crate::inbox_priority::{due_day, rank, tier, ThreadTask};
use crate::project_tasks::{ProjectTask, Standing};
use crate::task_views::{Clock, TaskView};
use chrono::NaiveDate;
use std::collections::{HashMap, HashSet};

/// How many show before "Show 4 more tasks", so a broad view can't push the
/// threads out of sight.
pub const TASKS_SHOWN: usize = 5;

/// Whether a view with Show in Inbox on shows this task.
pub fn feeds_inbox(
    views: &[TaskView],
    task: &ProjectTask,
    standing: Standing,
    clock: &Clock,
) -> bool {
    !task.state.closed()
        && views
            .iter()
            .any(|v| v.in_inbox() && v.matches(task, standing, clock))
}

/// The tasks to list, most pressing first. `row_tasks` is each thread's own
/// task (`inbox_priority::thread_tasks`) and `inbox` the threads in the
/// Inbox.
pub fn inbox_tasks<'a, 'b>(
    views: &[TaskView],
    tasks: impl IntoIterator<Item = (&'a ProjectTask, Standing)>,
    row_tasks: &HashMap<String, ThreadTask>,
    inbox: impl IntoIterator<Item = &'b str>,
    clock: &Clock,
) -> Vec<&'a ProjectTask> {
    if !views.iter().any(TaskView::in_inbox) {
        return Vec::new();
    }
    let mut taken: HashSet<&str> = inbox
        .into_iter()
        .filter_map(|thread| row_tasks.get(thread))
        .map(|t| t.task_id.as_str())
        .collect();
    let mut out: Vec<&ProjectTask> = Vec::new();
    for (task, standing) in tasks {
        if feeds_inbox(views, task, standing, clock) && taken.insert(&task.id) {
            out.push(task);
        }
    }
    let today = clock.today();
    out.sort_by_key(|t| {
        let due = due_day(t.due.as_deref());
        (
            tier(t.priority, due, today),
            due.unwrap_or(NaiveDate::MAX),
            rank(t.priority),
            t.number,
        )
    });
    out
}

/// How many of `total` are drawn, and how many the line under them offers.
pub fn shown_tasks(total: usize, all: bool) -> (usize, usize) {
    // A line for just one more would take the room that one would.
    if all || total <= TASKS_SHOWN + 1 {
        (total, 0)
    } else {
        (TASKS_SHOWN, total - TASKS_SHOWN)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::inbox_priority::thread_tasks;
    use serde_json::{json, Value};

    /// The cases the iPhone and the website run too, so the three copies
    /// can't drift.
    #[test]
    fn shared_cases_match() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../shared/cases/inbox-tasks.json"
        );
        let file: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let now: chrono::DateTime<chrono::Utc> = file["now"].as_str().unwrap().parse().unwrap();
        let clock = Clock {
            now_ms: now.timestamp_millis(),
            zone: chrono::FixedOffset::east_opt(0).unwrap(),
        };
        let list = |v: &Value| v.as_array().cloned().unwrap_or_default();
        let cases = list(&file["cases"]);
        assert!(cases.len() >= 18);
        for case in &cases {
            let views: Vec<TaskView> = list(&case["views"])
                .into_iter()
                .map(|v| serde_json::from_value(v).unwrap())
                .collect();
            let finished = list(&case["finished"]);
            let tasks: Vec<ProjectTask> = list(&case["tasks"])
                .into_iter()
                .map(|mut task| {
                    if let Some(f) = finished.iter().find(|f| f["taskId"] == task["id"]) {
                        task["closing"] = json!({ "threadId": f["threadId"], "on": false });
                    }
                    serde_json::from_value(task).unwrap()
                })
                .collect();
            let inbox = list(&case["inbox"]);
            let row_tasks = thread_tasks(&tasks, clock.today());
            let got: Vec<&str> = inbox_tasks(
                &views,
                tasks.iter().map(|t| (t, t.standing(|_| None))),
                &row_tasks,
                inbox.iter().map(|id| id.as_str().unwrap()),
                &clock,
            )
            .iter()
            .map(|t| t.id.as_str())
            .collect();
            assert_eq!(json!(got), case["expect"], "{}", case["name"]);
            // What each thread's row says it stands for.
            if let Some(held) = case.get("held") {
                let got: HashMap<&str, &str> = inbox
                    .iter()
                    .filter_map(|id| {
                        let id = id.as_str().unwrap();
                        let own = row_tasks.get(id)?;
                        let task = tasks.iter().find(|t| t.id == own.task_id)?;
                        feeds_inbox(&views, task, task.standing(|_| None), &clock)
                            .then_some((id, task.id.as_str()))
                    })
                    .collect();
                assert_eq!(&json!(got), held, "{}", case["name"]);
            }
        }
    }

    #[test]
    fn one_more_than_fits_is_just_shown() {
        assert_eq!(shown_tasks(6, false), (6, 0));
        assert_eq!(shown_tasks(9, false), (5, 4));
        assert_eq!(shown_tasks(9, true), (9, 0));
    }
}
