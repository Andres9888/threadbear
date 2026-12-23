//! Tasks in the Inbox (docs/guide.md, "The list"): the open tasks of every
//! view with Show in Inbox on, over its threads. Each is listed once however
//! many of those views show it, and not at all while the row of a thread
//! that's in the Inbox already stands for it.
use crate::inbox_priority::{due_day, rank, tier, ThreadTask};
use crate::project_tasks::{ProjectTask, Standing};
use crate::task_views::{Clock, TaskView};
use chrono::NaiveDate;
use std::collections::{HashMap, HashSet};

/// How many show before "Show 4 more tasks", so a broad view can't push the
/// threads out of sight.
pub const TASKS_SHOWN: usize = 5;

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
    let feeding: Vec<&TaskView> = views.iter().filter(|v| v.in_inbox()).collect();
    if feeding.is_empty() {
        return Vec::new();
    }
    let mut taken: HashSet<&str> = inbox
        .into_iter()
        .filter_map(|thread| row_tasks.get(thread))
        .map(|t| t.task_id.as_str())
        .collect();
    let mut out: Vec<&ProjectTask> = Vec::new();
    for (task, standing) in tasks {
        if !task.state.closed()
            && feeding.iter().any(|v| v.matches(task, standing, clock))
            && taken.insert(&task.id)
        {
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

    fn task(id: &str, number: u32, extra: Value) -> ProjectTask {
        let mut v =
            json!({ "id": id, "number": number, "projectId": "p", "title": id, "state": "todo" });
        v.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        serde_json::from_value(v).unwrap()
    }

    fn view(id: &str, priority: &str, inbox: bool) -> TaskView {
        let mut v: TaskView = serde_json::from_value(json!({
            "id": id, "name": id,
            "filter": { "all": [{ "field": "priority", "op": "is", "values": [priority] }] },
        }))
        .unwrap();
        v.set_in_inbox(inbox);
        v
    }

    fn listed(views: &[TaskView], tasks: &[ProjectTask], inbox: &[&'static str]) -> Vec<String> {
        // Noon UTC on 23 Dec 2026.
        let clock = Clock {
            now_ms: 1_798_027_200_000,
            zone: chrono::FixedOffset::east_opt(0).unwrap(),
        };
        let row_tasks = thread_tasks(tasks, clock.today());
        inbox_tasks(
            views,
            tasks.iter().map(|t| (t, t.standing(|_| None))),
            &row_tasks,
            inbox.iter().copied(),
            &clock,
        )
        .iter()
        .map(|t| t.id.clone())
        .collect()
    }

    #[test]
    fn a_task_two_views_show_is_listed_once_and_only_from_views_turned_on() {
        let tasks = [
            task("low", 1, json!({ "priority": "low" })),
            task("high", 2, json!({ "priority": "high" })),
            task("done", 3, json!({ "priority": "high", "state": "done" })),
        ];
        let views = [
            view("a", "high", true),
            view("b", "high", true),
            view("c", "low", false),
        ];
        assert_eq!(listed(&views, &tasks, &[]), ["high"]);
        assert!(listed(&views[2..], &tasks, &[]).is_empty());
    }

    #[test]
    fn a_task_a_thread_in_the_inbox_stands_for_is_left_out() {
        let tasks = [
            task("main", 1, json!({ "priority": "high", "threadIds": ["t"] })),
            // The thread's row shows the one above, so this still needs a row.
            task("also", 2, json!({ "priority": "high", "threadIds": ["t"] })),
        ];
        let views = [view("a", "high", true)];
        assert_eq!(listed(&views, &tasks, &["t"]), ["also"]);
        assert_eq!(listed(&views, &tasks, &["other"]), ["main", "also"]);
    }

    #[test]
    fn the_most_overdue_come_first_and_undated_ones_last() {
        let tasks = [
            task("undated", 1, json!({ "priority": "high" })),
            task(
                "today",
                2,
                json!({ "priority": "high", "due": "2026-12-23" }),
            ),
            task(
                "late",
                3,
                json!({ "priority": "high", "due": "2026-12-20" }),
            ),
        ];
        let views = [view("a", "high", true)];
        assert_eq!(listed(&views, &tasks, &[]), ["late", "today", "undated"]);
    }

    #[test]
    fn one_more_than_fits_is_just_shown() {
        assert_eq!(shown_tasks(6, false), (6, 0));
        assert_eq!(shown_tasks(9, false), (5, 4));
        assert_eq!(shown_tasks(9, true), (9, 0));
    }
}
