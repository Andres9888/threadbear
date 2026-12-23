// A PR's Activity and how its words are drawn. Mike picked "People first,
// bots folded" from three mockups (21 Dec 2026): a rail down the left in
// time order, a person's comment as a card in full, a bot's folded to one
// line that opens on a click, and a bot's run of the same kind of entry
// folded to one row. Which rows those are, and the one-line summaries, are
// threadbear_core::pr_activity's; whether an author is a bot is GitHub's.
// How their words are drawn is body.rs.

use super::entry::{entry_group, new_line};
use super::parts::{avatar, rail_row, words_button, Place, RAIL};
use super::reply::drawn_rows;
use super::PrUi;
use crate::highlights::{icon, tipped, tipped_as, SidePane};
use crate::style::{self, px};
use gpui_kit::component::{h_flex, v_flex, StyledExt as _};
use gpui_kit::prelude::*;
use gpui_kit::*;
use std::sync::Arc;
use threadbear_core::chrono::Local;
use threadbear_core::inbox::parse_ms;
use threadbear_core::pr_activity::{self as act, activity_key, ActivityRow};
use threadbear_core::pr_reply::ActivitySort;
use threadbear_core::pull_requests::{PrActivity, PrView};

/// A bot's picture, smaller, and the height of its one line.
const BOT_PICTURE: f32 = 16.;
const LINE: f32 = 24.;

/// One line of a folded bot entry, a run of them, or an entry in a run.
struct Line {
    key: String,
    name: Option<String>,
    count: Option<String>,
    summary: SharedString,
    age: Option<AnyElement>,
    open: bool,
    tip: String,
}

impl SidePane {
    /// A bot's row is shut until clicked, or open while "Show bots in
    /// full" is on.
    fn is_bot_open(&self, url: &str, key: &str) -> bool {
        is_bot_open(self.prs.ui.get(url), key)
    }

    /// A bot's entry in one line, kept until its words change.
    fn bot_summary(&mut self, url: &str, a: &PrActivity) -> SharedString {
        let key = activity_key(a);
        let ui = self.prs.ui.entry(url.to_owned()).or_default();
        if let Some((was, summary)) = ui.summaries.get(&key) {
            if *was == a.body {
                return summary.clone();
            }
        }
        let summary = SharedString::from(act::summarise_activity_body(a));
        ui.summaries.insert(key, (a.body.clone(), summary.clone()));
        summary
    }

    /// Activity: its heading, then each person's entry in full and each
    /// bot's folded, down a rail in time order.
    pub(super) fn pr_activity(
        &mut self,
        place: Place<'_>,
        pr: &Arc<PrView>,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let sort = self.prs.sort();
        let seen = self.reply(place.url).seen;
        let (rows, line) = drawn_rows(pr, sort, seen);
        let mut col = v_flex().child(self.activity_heading(place, pr, cx));
        // Comments GitHub hasn't given back yet show where they'll be.
        let sent = self.sent_entries(place, pr, rows.is_empty(), cx);
        let newest = sort == ActivitySort::Newest;
        let (above, below) = if newest {
            (sent, Vec::new())
        } else {
            (Vec::new(), sent)
        };
        let (n, more_above, more_below) = (rows.len(), !above.is_empty(), !below.is_empty());
        col = col.children(above);
        for (r, row) in rows.iter().enumerate() {
            if line == Some(r) {
                col = col.child(new_line(sort, cx));
            }
            let ends = (r == 0 && !more_above, r + 1 == n && !more_below);
            let el = match row {
                ActivityRow::Person(i) => match pr.activity.get(*i) {
                    Some(a) => self.person_entry(place, a, ends, cx),
                    None => continue,
                },
                ActivityRow::Bot(run) => {
                    let entries: Vec<PrActivity> = run
                        .iter()
                        .filter_map(|i| pr.activity.get(*i).cloned())
                        .collect();
                    self.bot_entry(place, row.key(&pr.activity), &entries, ends, cx)
                }
            };
            col = col.child(el);
        }
        col.children(below).into_any_element()
    }

    fn activity_heading(
        &mut self,
        place: Place<'_>,
        pr: &PrView,
        cx: &mut Context<Self>,
    ) -> impl IntoElement {
        let p = place.p;
        let full = self.prs.ui.get(place.url).is_some_and(|u| u.bots_full);
        let url = place.url.to_owned();
        let toggle = act::has_bots(&pr.activity).then(|| {
            tipped(
                div()
                    .id("pr-bots-full")
                    .flex_none()
                    .cursor_pointer()
                    .text_size(px(style::size::DETAIL))
                    .text_color(p.secondary)
                    .hover(move |s| s.text_color(p.fg))
                    .child(if full {
                        "Fold bots"
                    } else {
                        "Show bots in full"
                    }),
                if full {
                    "Fold every bot's comments and reviews to a line"
                } else {
                    "Open every bot's comments and reviews"
                },
            )
            .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
                let ui = this.prs.ui.entry(url.clone()).or_default();
                ui.bots_full = !ui.bots_full;
                // Rows clicked open or shut go with it; details stay as
                // they were.
                ui.flipped.retain(|k| k.contains('#'));
                cx.notify();
            }))
        });
        let sort = self.prs.sort();
        let sorter = (pr.activity.len() > 1).then(|| {
            words_button(
                "pr-activity-sort",
                sort.title(),
                match sort {
                    ActivitySort::Oldest => "Show the newest first, on every pull request",
                    ActivitySort::Newest => "Show the oldest first, on every pull request",
                },
                p,
            )
            .child(icon("arrow.up.arrow.down", 10., p.faint))
            .on_click(cx.listener(|this, _: &ClickEvent, _, cx| this.switch_sort(cx)))
        });
        let at = self.reply(place.url).heading.clone();
        h_flex()
            .relative()
            .mt(px(18.))
            .pt(px(14.))
            .mb(px(8.))
            .gap(px(7.))
            .flex_wrap()
            .border_t_1()
            .border_color(p.hairline)
            // Where it is, for a new comment to scroll to.
            .child(
                canvas(move |bounds, _, _| at.set(Some(bounds)), |_, _, _, _| {})
                    .absolute()
                    .inset_0(),
            )
            .items_center()
            .child(
                div()
                    .text_size(px(style::size::LABEL))
                    .font_semibold()
                    .text_color(p.fg)
                    .child("Activity"),
            )
            .child(
                div()
                    .px(px(6.))
                    .rounded_full()
                    .bg(style::chip_fill(cx))
                    .text_size(px(style::size::SMALL))
                    .line_height(px(16.))
                    .text_color(p.secondary)
                    .child(pr.activity.len().to_string()),
            )
            // On a line of their own when the pane's too narrow for both.
            .child(
                h_flex()
                    .flex_none()
                    .ml_auto()
                    .gap(px(7.))
                    .children(sorter)
                    .children(toggle),
            )
    }

    /// A person's entry: a card with who, what they did and when, and all
    /// they said.
    fn person_entry(
        &mut self,
        place: Place<'_>,
        a: &PrActivity,
        ends: (bool, bool),
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let p = place.p;
        let key = activity_key(a);
        let verdict = act::verdict_words(a);
        let verdict_colour = match a.review.as_deref() {
            Some("approved") => style::added_text(cx),
            Some("changes") => style::failed_text(cx),
            _ => p.secondary,
        };
        let header = h_flex()
            .gap(px(6.))
            .items_center()
            .text_size(px(style::size::LABEL))
            .child(
                div()
                    .font_semibold()
                    .text_color(p.fg)
                    .child(a.author.clone()),
            )
            .child(
                div()
                    .min_w_0()
                    .truncate()
                    .text_color(verdict_colour)
                    .child(verdict),
            )
            .children(age(place, &key, &a.at, &a.at).map(|t| {
                h_flex()
                    .flex_none()
                    .gap(px(6.))
                    .child(div().text_color(p.faint).child("·"))
                    .child(t)
            }));
        // Its buttons over the heading's end as they come on hover, so they
        // take no room from the words.
        let tools = div()
            .absolute()
            .top(px(8.))
            .right(px(8.))
            .child(self.entry_tools(place, a, cx));
        let body = (!a.body.trim().is_empty()).then(|| {
            let words = self.pr_body(place, &key, &a.body, 0, cx);
            self.selectable(place.url, Some(&key), words, cx).mt(px(6.))
        });
        let reactions = self.reaction_chips(place, a, cx);
        // The one being answered, or changed, is outlined.
        let reply = self.reply(place.url);
        let picked = match &reply.editing {
            Some(e) => e.comment.key == key,
            None => reply.to.as_ref().is_some_and(|to| to.key == key),
        };
        let card = v_flex()
            .relative()
            .group(entry_group(&key))
            .rounded(px(10.))
            .border_1()
            .border_color(if picked {
                style::link_text(cx)
            } else {
                p.card_border
            })
            .bg(p.card)
            .px(px(14.))
            .pt(px(9.))
            .pb(px(12.))
            .child(header)
            .children(body)
            .children(reactions)
            .child(tools);
        rail_row(avatar(a, RAIL, true), 9., ends, card, 10., cx)
    }

    /// A bot's entry, or its run of entries, folded to a line; open, the
    /// entry in full, or the run's entries a line each.
    fn bot_entry(
        &mut self,
        place: Place<'_>,
        key: String,
        entries: &[PrActivity],
        ends: (bool, bool),
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let (Some(head), Some(latest)) = (entries.first(), entries.last()) else {
            return div().into_any_element();
        };
        let noun = if head.kind == "review" {
            "review"
        } else {
            "comment"
        };
        let open = self.is_bot_open(place.url, &key);
        let summary = self.bot_summary(place.url, latest);
        let shown = if open { "Fold" } else { "Show" };
        let line = if entries.len() == 1 {
            Line {
                tip: format!("{shown} {}'s {noun}", head.author),
                name: Some(head.author.clone()),
                count: None,
                summary,
                age: age(place, &key, &head.at, &head.at),
                open,
                key,
            }
        } else {
            Line {
                tip: format!("{shown} {}'s {} {noun}s", head.author, entries.len()),
                name: Some(head.author.clone()),
                count: Some(act::describe_run(head, entries.len())),
                summary,
                age: age(place, &key, &head.at, &latest.at),
                open,
                key,
            }
        };
        let mut content = v_flex().child(self.bot_line(place, line, cx));
        if open && entries.len() == 1 {
            content = content.child(self.bot_body(place, head, false, cx));
        } else if open {
            let mut list = v_flex()
                .mt(px(4.))
                .mb(px(6.))
                .px(px(8.))
                .py(px(4.))
                .rounded(px(9.))
                .border_1()
                .border_color(place.p.card_border);
            let newest = self.prs.sort() == ActivitySort::Newest;
            let order: Vec<&PrActivity> = if newest {
                entries.iter().rev().collect()
            } else {
                entries.iter().collect()
            };
            for e in order {
                let k = activity_key(e);
                let open = self.is_bot_open(place.url, &k);
                let line = Line {
                    tip: format!("{} this {noun}", if open { "Fold" } else { "Show" }),
                    name: None,
                    count: None,
                    summary: self.bot_summary(place.url, e),
                    age: age(place, &k, &e.at, &e.at),
                    open,
                    key: k,
                };
                list = list.child(self.bot_line(place, line, cx));
                if open {
                    list = list.child(self.bot_body(place, e, true, cx));
                }
            }
            content = content.child(list);
        }
        rail_row(
            avatar(head, BOT_PICTURE, false),
            (LINE - RAIL) / 2.,
            ends,
            content,
            2.,
            cx,
        )
    }

    /// A bot's entry opened: all it said, in a box under its line; in a
    /// run's box, under its line without one of its own, so a narrow pane
    /// keeps its width.
    fn bot_body(
        &mut self,
        place: Place<'_>,
        a: &PrActivity,
        in_run: bool,
        cx: &mut Context<Self>,
    ) -> impl IntoElement {
        let body = if a.body.trim().is_empty() {
            div()
                .text_size(px(style::size::LABEL))
                .text_color(place.p.secondary)
                .child(act::summarise_activity_body(a))
                .into_any_element()
        } else {
            let key = activity_key(a);
            let words = self.pr_body(place, &key, &a.body, 0, cx);
            self.selectable(place.url, Some(&key), words, cx)
                .into_any_element()
        };
        // Its buttons over the words' top right, as they come on hover.
        let tools = self.entry_tools(place, a, cx);
        let reactions = self.reaction_chips(place, a, cx);
        let group = entry_group(&activity_key(a));
        let body = v_flex()
            .relative()
            .child(body)
            .children(reactions)
            .child(div().absolute().top(px(-4.)).right(px(-4.)).child(tools));
        if in_run {
            // Under its summary's words, past the chevron.
            return div()
                .group(group)
                .pl(px(20.))
                .pr(px(4.))
                .pt(px(2.))
                .pb(px(8.))
                .child(body);
        }
        div()
            .group(group)
            .mt(px(4.))
            .mb(px(6.))
            .px(px(12.))
            .py(px(10.))
            .rounded(px(9.))
            .border_1()
            .border_color(place.p.card_border)
            .child(body)
    }

    /// The line a bot's entry folds to; the whole line opens and shuts it.
    fn bot_line(&mut self, place: Place<'_>, line: Line, cx: &mut Context<Self>) -> AnyElement {
        let p = place.p;
        let (url, key) = (place.url.to_owned(), line.key.clone());
        let row = h_flex()
            .id(SharedString::from(format!(
                "pr-act-{}-{}",
                place.url, line.key
            )))
            .h(px(LINE))
            .px(px(4.))
            .gap(px(6.))
            .items_center()
            .rounded(px(5.))
            .cursor_pointer()
            .hover(move |s| s.bg(p.hover))
            .text_size(px(style::size::LABEL))
            .child(icon(
                if line.open {
                    "chevron.down"
                } else {
                    "chevron.right"
                },
                10.,
                p.faint,
            ))
            .children(line.name.map(|name| {
                div()
                    .flex_none()
                    .font_semibold()
                    .text_color(p.fg)
                    .child(name)
            }))
            // A run's size and its summary as one, so a narrow pane cuts
            // them short together rather than leaving a stray "·".
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .text_color(p.secondary)
                    .child(match line.count {
                        Some(count) => SharedString::from(format!("{count} · {}", line.summary)),
                        None => line.summary,
                    }),
            )
            .children(line.age);
        tipped(row, line.tip)
            .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
                this.flip_pr_open(&url, &key);
                cx.notify();
            }))
            .into_any_element()
    }
}

pub(super) fn is_bot_open(ui: Option<&PrUi>, key: &str) -> bool {
    let full = ui.is_some_and(|u| u.bots_full);
    full != ui.is_some_and(|u| u.flipped.contains(key))
}

/// How long ago, from `first` to `last` for a run, with the full time on
/// hover.
fn age(place: Place<'_>, key: &str, first: &str, last: &str) -> Option<AnyElement> {
    let words = act::describe_age_range(first, last, place.now);
    if words.is_empty() {
        return None;
    }
    let full = |at: &str| parse_ms(at).map(|ms| threadbear_core::schedules::full_time(ms, &Local));
    let tip = match (full(first), full(last)) {
        (Some(a), Some(b)) if a != b => format!("{a} – {b}"),
        (Some(a), _) | (None, Some(a)) => a,
        (None, None) => words.clone(),
    };
    Some(
        tipped_as(
            div()
                .id(SharedString::from(format!(
                    "pr-act-time-{}-{key}",
                    place.url
                )))
                .flex_none()
                .text_size(px(style::size::DETAIL))
                .text_color(place.p.faint)
                .child(words),
            tip,
            Role::GenericContainer,
        )
        .into_any_element(),
    )
}

/// For the specs: each `<details>` block showing (the description's, and
/// those of the entries drawn in full), with its summary and whether it's
/// open.
#[cfg(feature = "automation")]
pub(super) fn describe_folds(pr: &PrView, ui: Option<&PrUi>) -> serde_json::Value {
    use super::body::DESCRIPTION;
    use serde_json::json;
    use threadbear_core::pr_activity::BodyBlock;
    let mut out = Vec::new();
    let mut add = |key: &str, text: &str| {
        for (n, block) in act::split_body_blocks(text).iter().enumerate() {
            if let BodyBlock::Details { summary, .. } = block {
                let open = ui.is_some_and(|u| u.flipped.contains(&format!("{key}#{n}")));
                out.push(json!({ "summary": summary, "open": open }));
            }
        }
    };
    add(DESCRIPTION, &pr.body);
    for row in act::list_activity_rows(&pr.activity) {
        match &row {
            ActivityRow::Person(i) => {
                if let Some(a) = pr.activity.get(*i) {
                    add(&activity_key(a), &a.body);
                }
            }
            ActivityRow::Bot(run) => {
                let run_open = is_bot_open(ui, &row.key(&pr.activity));
                for a in run.iter().filter_map(|i| pr.activity.get(*i)) {
                    let open = if run.len() == 1 {
                        run_open
                    } else {
                        run_open && is_bot_open(ui, &activity_key(a))
                    };
                    if open {
                        add(&activity_key(a), &a.body);
                    }
                }
            }
        }
    }
    json!(out)
}
