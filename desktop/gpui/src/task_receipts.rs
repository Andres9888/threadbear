//! Associate a thread's task changes with visible replies. This is a view
//! over the transcript, never another saved copy of a message.
use crate::highlights::tipped;
use crate::rows::row_wrap;
use crate::style::{self, px};
use crate::task_activity::{Change, Page};
use crate::thread::ThreadPane;
use gpui_kit::component::{h_flex, v_flex};
use gpui_kit::prelude::*;
use gpui_kit::*;
use serde_json::json;
use std::collections::{HashMap, HashSet};
use threadbear_core::inbox::parse_ms;
use threadbear_core::reducer::{Event, Row, RowContent};

#[derive(Default)]
pub(crate) struct Receipts {
    generation: Option<u64>,
    request: u64,
    linked: HashMap<String, u64>,
    loading: bool,
    retry: bool,
    page: Page,
    shape: Option<(usize, usize, i64, i64)>,
    lines: HashMap<usize, Vec<usize>>,
    reveal: Option<String>,
}

// Prefer the last visible agent message. A folded group or a status line
// carries the changes while the turn is running, or if it ended silently.
fn index_replies(rows: &[Row]) -> HashMap<&str, usize> {
    let mut replies = HashMap::new();
    for (ix, row) in rows.iter().enumerate() {
        let Some(turn) = row.turn_id.as_deref() else {
            continue;
        };
        if row.in_group {
            continue;
        }
        match &row.content {
            RowContent::Assistant(_) => {
                replies.insert(turn, ix);
            }
            RowContent::Group(_) | RowContent::Footer(_) | RowContent::Working(_) => {
                replies.entry(turn).or_insert(ix);
            }
            _ => {}
        }
    }
    replies
}

// A librarian can write just after the last event. Associate its changes with
// that turn until the next one starts, never with a later reply.
fn find_source_row(events: &[Event], replies: &HashMap<&str, usize>, at: &str) -> Option<usize> {
    let at_ms = parse_ms(at)?;
    let end = events.partition_point(|e| parse_ms(&e.ts).is_none_or(|ms| ms <= at_ms));
    let turn = events[..end]
        .iter()
        .rev()
        .find_map(|e| e.turn_id.as_deref())?;
    replies.get(turn).copied()
}

fn summary(items: &[&Change]) -> String {
    let mut tasks = HashMap::new();
    for item in items {
        let rank = match item.kind.as_str() {
            "created" => 0,
            "comment" => 2,
            _ => 1,
        };
        let current = tasks.entry(&item.task_id).or_insert(rank);
        *current = rank.min(*current);
    }
    ["created", "updated", "commented"]
        .into_iter()
        .enumerate()
        .filter_map(|(i, label)| {
            let n = tasks.values().filter(|&&rank| rank == i).count();
            (n > 0).then(|| format!("{n} {label}"))
        })
        .collect::<Vec<_>>()
        .join(" · ")
}

impl ThreadPane {
    pub(crate) fn reveal_task_change(
        &mut self,
        at: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let model = self.feed.model();
        if model.events().is_empty() {
            self.rows.task_receipts.reveal = Some(at.to_owned());
        } else if self.has_more_above()
            && model
                .events()
                .first()
                .is_some_and(|event| parse_ms(&event.ts) > parse_ms(at))
        {
            self.rows.task_receipts.reveal = Some(at.to_owned());
            self.load_older(cx);
        } else if let Some(ix) = find_source_row(model.events(), &index_replies(model.rows()), at) {
            let id = model.rows()[ix].id.clone();
            self.reveal_row(&id, window, cx);
        }
    }

    fn load_receipts(&mut self, older: bool, cx: &mut Context<Self>) {
        let state = &mut self.rows.task_receipts;
        state.retry = false;
        state.loading = true;
        state.request += 1;
        let request = state.request;
        let mut params = json!({"threadId":self.summary.id});
        if older {
            params["before"] = json!(state.page.before);
        }
        let Some(app) = self.app.upgrade() else {
            return;
        };
        let client = app.read(cx).client.clone();
        cx.spawn(async move |this, cx| {
            let result = crate::task_activity::load_activity(client, params).await;
            this.update(cx, |this, cx| {
                let state = &mut this.rows.task_receipts;
                if request != state.request {
                    return;
                }
                state.loading = false;
                match result {
                    Ok(page) if older => state.page.prepend(page),
                    Ok(page) => state.page = page,
                    Err(_) => {
                        // Keep the last page visible until a reconnect or
                        // later task update retries the read.
                        state.retry = true;
                        state.page.before = None;
                    }
                }
                state.shape = None;
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    pub(crate) fn sync_task_receipts(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.subagent_id.is_some() {
            return;
        }
        if !self.feed.model().events().is_empty() {
            if let Some(at) = self.rows.task_receipts.reveal.take() {
                self.reveal_task_change(&at, window, cx);
            }
        }
        let Some(app) = self.app.upgrade() else {
            return;
        };
        let app = app.read(cx);
        let state = &mut self.rows.task_receipts;
        let generation = app.task_workspace_on().then_some(app.tasks.generation);
        if generation != state.generation {
            state.generation = generation;
            let linked = app
                .tasks
                .by_project
                .values()
                .flatten()
                .filter(|task| generation.is_some() && task.thread_ids.contains(&self.summary.id))
                .map(|task| (task.id.clone(), task.rev))
                .collect::<HashMap<_, _>>();
            if !app.task_workspace_on() || linked.is_empty() {
                state.linked.clear();
                state.request += 1;
                state.page = Page::default();
                state.shape = None;
                state.loading = false;
            } else if state.retry || state.linked != linked {
                state.linked = linked;
                self.load_receipts(false, cx);
            }
        }
        let state = &self.rows.task_receipts;
        // Follow pagination only as far back as the loaded transcript.
        if !state.loading
            && state.page.before.is_some()
            && self.feed.model().events().first().is_some_and(|event| {
                state
                    .page
                    .items
                    .first()
                    .is_some_and(|item| parse_ms(&event.ts) <= parse_ms(&item.created_at))
            })
        {
            self.load_receipts(true, cx);
        }
        let state = &mut self.rows.task_receipts;
        if state.page.items.is_empty() && state.lines.is_empty() {
            return;
        }
        let model = self.feed.model();
        let rows = model.rows();
        let events = model.events();
        let shape = (
            rows.len(),
            events.len(),
            events.first().map_or(0, |e| e.seq),
            events.last().map_or(0, |e| e.seq),
        );
        if state.shape == Some(shape) {
            return;
        }
        let refreshed = state.shape.is_none();
        state.shape = Some(shape);
        let previous = std::mem::take(&mut state.lines);
        let replies = index_replies(rows);
        for (n, item) in state.page.items.iter().enumerate() {
            if let Some(ix) = find_source_row(events, &replies, &item.created_at) {
                state.lines.entry(ix).or_default().push(n);
            }
        }
        let changed = previous
            .keys()
            .chain(state.lines.keys())
            .filter(|ix| refreshed || previous.get(*ix) != state.lines.get(*ix))
            .copied()
            .collect::<HashSet<_>>();
        self.scroller.update(cx, |s, cx| {
            for i in changed {
                if i < rows.len() {
                    s.remeasure_items(i..i + 1, cx);
                }
            }
        });
    }

    pub(crate) fn render_task_receipt(
        &self,
        ix: usize,
        row: &Row,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        let state = &self.rows.task_receipts;
        let indices = state.lines.get(&ix)?;
        let app = self.app.upgrade()?;
        let app = app.read(cx);
        if !app.task_workspace_on() {
            return None;
        }
        let items: Vec<_> = indices
            .iter()
            .filter_map(|i| state.page.items.get(*i))
            // An explicit unlink hides this task here, but its own timeline
            // retains the original events and comments.
            .filter(|item| state.linked.contains_key(&item.task_id))
            .collect();
        let mut seen = HashSet::new();
        let tasks: Vec<_> = items
            .iter()
            .filter(|i| seen.insert(&i.task_id))
            .filter_map(|i| {
                app.tasks
                    .by_project
                    .values()
                    .flatten()
                    .find(|t| t.id == i.task_id)
            })
            .collect();
        if tasks.is_empty() {
            return None;
        }
        let key = format!("task-changes-{}", row.id);
        let expanded = self.open_rows.contains(&key);
        let arrow = if expanded { "⌄" } else { "›" };
        let row_id = row.id.clone();
        let hover = style::hover_fill(cx);
        let toggle = tipped(
            div()
                .id(SharedString::from(key.clone()))
                .flex_none()
                .cursor_pointer()
                .text_color(style::tick_green(cx))
                .hover(move |s| s.bg(hover))
                .child(format!("{arrow}  {}", summary(&items))),
            "Changes in this reply",
        )
        .on_click(cx.listener(move |this, _, _, cx| this.toggle_part(&key, &row_id, cx)));
        let mut line = h_flex().w_full().gap(px(6.)).child(toggle);
        let mut details = v_flex().w_full().gap(px(7.));
        for (n, task) in tasks.iter().enumerate() {
            let status = app.task_status(task);
            let tip = format!(
                "Open #{} {} · {}",
                task.number,
                task.title,
                status.heading()
            );
            let id = task.id.clone();
            let open = move |this: &mut ThreadPane,
                             _: &ClickEvent,
                             window: &mut Window,
                             cx: &mut Context<ThreadPane>| {
                let app = this.app.clone();
                let id = id.clone();
                window.defer(cx, move |window, cx| {
                    app.update(cx, |app, cx| app.open_workspace_task(&id, window, cx))
                        .ok();
                });
            };
            if n < 3 {
                line = line.child(
                    tipped(
                        h_flex()
                            .id(SharedString::from(format!("task-chip-{ix}-{n}")))
                            .min_w_0()
                            .gap(px(4.))
                            .cursor_pointer()
                            .rounded(px(5.))
                            .px(px(6.))
                            .py(px(2.))
                            .bg(style::chip_fill(cx))
                            .hover(move |s| s.bg(hover))
                            .child(crate::project_tasks::status_icon(status, cx))
                            .child(div().flex_none().child(format!("#{}", task.number)))
                            .child(div().min_w_0().truncate().child(task.title.clone())),
                        tip.clone(),
                    )
                    .on_click(cx.listener(open.clone())),
                );
            }
            if expanded {
                let edits = items
                    .iter()
                    .filter(|i| i.task_id == task.id)
                    .map(|i| i.body.as_str())
                    .collect::<Vec<_>>()
                    .join("\n");
                details = details.child(
                    tipped(
                        v_flex()
                            .id(SharedString::from(format!("task-detail-{ix}-{n}")))
                            .cursor_pointer()
                            .w_full()
                            .p(px(6.))
                            .gap(px(3.))
                            .rounded(px(5.))
                            .hover(move |s| s.bg(hover))
                            .child(format!(
                                "#{}  {} · {}",
                                task.number,
                                task.title,
                                status.heading()
                            ))
                            .child(div().text_color(style::secondary_text(cx)).child(edits)),
                        tip,
                    )
                    .on_click(cx.listener(open)),
                );
            }
        }
        let col = v_flex()
            .w_full()
            .gap(px(5.))
            .py(px(5.))
            .text_size(px(style::size::SMALL))
            .text_color(style::secondary_text(cx))
            .child(line)
            .when(expanded, |s| {
                s.child(
                    details
                        .border_1()
                        .border_color(style::card_border(cx))
                        .rounded(px(6.))
                        .p(px(6.)),
                )
            });
        Some(row_wrap(row, col))
    }
}

#[cfg(test)]
mod tests {
    use super::{find_source_row, index_replies, summary};
    use crate::task_activity::Change;
    use serde_json::json;
    use threadbear_core::reducer::{Event, EventPayload, Row, RowContent, WorkGroup};

    #[test]
    fn activity_follows_the_reply_even_when_the_work_is_expanded() {
        let event = |seq, turn, second| {
            Event::new(
                seq,
                &format!("2026-01-01T00:00:{second:02}Z"),
                "test",
                Some(turn),
                "turn.started",
                EventPayload::Unknown,
            )
        };
        let group = |seq, turn| {
            Row::new(
                turn,
                seq,
                Some(turn.to_owned()),
                RowContent::Group(WorkGroup::new(vec![], "Worked")),
            )
        };
        let mut inside = group(2, "first");
        inside.in_group = true;
        inside.id = "hidden".into();
        let rows = vec![group(1, "first"), inside, group(3, "second")];
        let events = [
            event(1, "first", 10),
            event(2, "first", 11),
            event(3, "second", 21),
        ];
        let find = |second| {
            find_source_row(
                &events,
                &index_replies(&rows),
                &format!("2026-01-01T00:00:{second:02}Z"),
            )
        };
        assert_eq!(find(1), None);
        assert_eq!(find(12), Some(0));
        assert_eq!(find(24), Some(2));
        assert_eq!(find(21), Some(2));
    }

    #[test]
    fn one_task_edited_twice_and_commented_on_counts_once() {
        let mut items = Vec::new();
        for (id, kind) in [
            ("1", "created"),
            ("1", "updated"),
            ("1", "comment"),
            ("2", "updated"),
        ] {
            items.push(serde_json::from_value::<Change>(json!({"id":"a","taskId":id,"kind":kind,"body":"edit","by":"agent","createdAt":"2026-01-01T00:00:22Z"})).unwrap());
        }
        assert_eq!(
            summary(&items.iter().collect::<Vec<_>>()),
            "1 created · 1 updated"
        );
    }
}
