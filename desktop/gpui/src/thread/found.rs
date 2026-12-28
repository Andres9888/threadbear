// A thread opened at a message a search found (inside_threads.rs), as two
// things kept apart. `Arrival` gets there, once: older pages are read until
// the message's row is there ("Finding the message"), the text round it is
// parsed, and the row goes a third of the way down the view, or on to the
// words if they're further down. It alone moves the view, and ends there or
// as soon as anything else moves it. `Highlight` shows where the message is
// until the thread is left: a wash that fades, a bar that stays, the words
// marked and Go to latest. It moves nothing. The website's is
// web/src/found-message.tsx.
use super::ThreadPane;
use crate::rows::message_key;
use crate::rows::metrics::{user_bottom, user_top, GROUP_INDENT};
use crate::style::{self, px, MAX_CONTENT_WIDTH, SIDE_INSET};
use crate::tips::Tip as _;
use gpui_kit::base::{RangeHighlight, RenderedText, TextViewState};
use gpui_kit::component::{h_flex, ActiveTheme as _, Sizable as _};
use gpui_kit::prelude::*;
use gpui_kit::*;
use std::cell::{Cell, RefCell};
use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::hash::{BuildHasher as _, BuildHasherDefault};
use std::ops::Range;
use std::rc::Rc;
use std::time::{Duration, Instant};
use threadbear_core::reducer::{Row, RowContent};
use threadbear_core::said;
use threadbear_core::seek::{Next, Seek, Stopped};

/// How long the wash over the message lasts, and the share of that it holds
/// before it fades.
const WASH: Duration = Duration::from_secs(4);
const WASH_HOLDS: f32 = 0.45;

/// The longest it waits for the text round a message to be parsed.
const SETTLES: Duration = Duration::from_secs(3);

/// On its way to a message.
pub(crate) struct Arrival {
    pub(crate) seek: Seek,
    words: Option<String>,
    phase: Phase,
    /// `TranscriptList::moves` as this left it: more, and something else has
    /// moved the view.
    moves: (u64, u64),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase {
    /// Its row isn't here yet.
    Seeking,
    /// At the top of the view, which is held still, while text is parsed.
    Settling,
    /// At the top still, with everything over it measured a frame from now.
    AtTop,
    /// A third of the way down.
    Lowered,
    /// The user has the view. All that fits in it while text is parsed can't
    /// follow the end as it grows: held till it's `true`, parsed and drawn.
    Left(bool),
}

/// The message it got to.
pub(crate) struct Highlight {
    seq: i64,
    words: Option<FoundWords>,
    since: Instant,
    /// Which opening it is, so the same message opened again washes again.
    serial: u64,
    /// The page the words are marked in, its text then, and what draws the
    /// thread again as that changes.
    page: Option<(Entity<TextViewState>, RenderedText, Subscription)>,
}

/// The words to mark, and what's drawn of them in a tool's output.
#[derive(Clone, Default)]
pub(crate) struct FoundWords {
    words: String,
    /// Where the first line with them was drawn.
    line: Rc<Cell<Option<Bounds<Pixels>>>>,
    /// Where they are in each text drawn, by its hash, as an output's lines
    /// are drawn every frame.
    seen: Rc<RefCell<HashMap<u64, Vec<Range<usize>>>>>,
}

/// Texts kept in `FoundWords::seen`; more than an output has lines drawn, so
/// only one still being printed goes over.
const SEEN_KEPT: usize = 1000;

fn amber() -> Hsla {
    hsla(42. / 360., 0.9, 0.55, 1.)
}

fn highlighted(ranges: Vec<Range<usize>>, cx: &App) -> Vec<(Range<usize>, HighlightStyle)> {
    let background = HighlightStyle {
        background_color: Some(crate::archive_search::mark_colour(cx)),
        ..Default::default()
    };
    ranges.into_iter().map(|r| (r, background)).collect()
}

impl FoundWords {
    fn ranges(&self, text: &str) -> Vec<Range<usize>> {
        let key = BuildHasherDefault::<DefaultHasher>::default().hash_one(text);
        let mut seen = self.seen.borrow_mut();
        if seen.len() >= SEEN_KEPT {
            seen.clear();
        }
        let ranges = seen.entry(key);
        let ranges = ranges.or_insert_with(|| said::marks(text, &self.words));
        ranges.clone()
    }

    pub(crate) fn marks(&self, text: &str, cx: &App) -> Vec<(Range<usize>, HighlightStyle)> {
        highlighted(self.ranges(text), cx)
    }

    /// The first line of `text` with the words, counted from 0.
    pub(crate) fn first_line(&self, text: &str) -> Option<usize> {
        let first = self.ranges(text).first()?.start;
        Some(text[..first].matches('\n').count())
    }

    /// The first line of a tool's output with the words: lightly washed, its
    /// place noted for the view to go to.
    pub(crate) fn wash_line(&self, line: impl IntoElement) -> Div {
        let place = self.line.clone();
        div()
            .relative()
            .rounded(px(3.))
            .bg(amber().opacity(0.13))
            .child(line)
            .child(
                canvas(move |bounds, _, _| place.set(Some(bounds)), |_, _, _, _| {})
                    .absolute()
                    .inset_0(),
            )
    }
}

impl ThreadPane {
    // ---- Getting there

    /// Goes to the event at `seq`, which a search for `words` found, once the
    /// thread's been read and its older pages have it. One it doesn't get to
    /// leaves the view where it is and says why. An event with no row of its
    /// own is the row before it (`TranscriptModel::row_at`).
    pub(crate) fn open_at(&mut self, seq: i64, words: Option<String>, cx: &mut Context<Self>) {
        self.leave_found(cx);
        self.rows.pending_place = None;
        self.rows.arrival = Some(Arrival {
            seek: Seek::new(seq),
            words: words.filter(|w| !w.trim().is_empty()),
            phase: Phase::Seeking,
            moves: Default::default(),
        });
        self.seek_on(cx);
        // Its pill, in a thread that's open already too.
        cx.notify();
    }

    /// Looks for the row, or the next page. While the thread is being read,
    /// that's left to `load_ended`.
    pub(super) fn seek_on(&mut self, cx: &mut Context<Self>) {
        self.note_moves(Phase::Seeking, cx);
        let Some(seek) = self.rows.arrival.as_ref().map(|a| a.seek) else {
            return;
        };
        if !self.load.is_shown() || self.load.rereading() {
            return;
        }
        match seek.next(self.feed.model().first_seq(), self.has_more_above()) {
            Next::Page => self.load_older(cx),
            Next::Stop => self.stop_seeking(Stopped::Further, cx),
            Next::Show if self.feed.model().holds(seek.seq) => self.arrive(cx),
            Next::Show => self.stop_seeking(Stopped::Gone, cx),
        }
    }

    pub(super) fn seeking(&self) -> bool {
        let arrival = self.rows.arrival.as_ref();
        arrival.is_some_and(|a| a.phase == Phase::Seeking)
    }

    /// Whether it still has the view to move: not once the user has.
    pub(super) fn arriving(&self) -> bool {
        let arrival = self.rows.arrival.as_ref();
        arrival.is_some_and(|a| !matches!(a.phase, Phase::Left(_)))
    }

    /// The only place a read of the newest page ends, worked or failed: the
    /// message being gone to is looked for afresh, and one it got to is let
    /// go if it isn't in what the pane has now.
    pub(super) fn load_ended(&mut self, cx: &mut Context<Self>) {
        if self.load.is_shown() && self.highlighted_row().is_none() {
            self.drop_highlight(cx);
        }
        if !self.arriving() {
            return;
        }
        if let Some(arrival) = &mut self.rows.arrival {
            arrival.seek = Seek::new(arrival.seek.seq);
            self.seek_on(cx);
        }
    }

    /// Its row is here: opened, marked and put at the top of the view.
    fn arrive(&mut self, cx: &mut Context<Self>) {
        let Some(arrival) = &self.rows.arrival else {
            return;
        };
        let (seq, words) = (arrival.seek.seq, arrival.words.clone());
        let Some((row_id, group)) = self.feed.model().row_at(seq) else {
            return self.stop_seeking(Stopped::Gone, cx);
        };
        self.open_group(group, cx);
        // What the words are in is open to read them.
        if let Some(row) = self.feed.model().row(&row_id).cloned() {
            let folds = match &row.content {
                RowContent::Tool(_) | RowContent::Reasoning(_) => true,
                RowContent::User(message) => self.message_folds(&row, message),
                _ => false,
            };
            if folds && !self.row_open(&row) {
                self.set_open(&row, true, cx);
            }
        }
        self.drop_highlight(cx);
        self.rows.lit_serial += 1;
        self.rows.highlight = Some(Highlight {
            seq,
            words: words.map(|words| FoundWords {
                words,
                ..Default::default()
            }),
            since: Instant::now(),
            serial: self.rows.lit_serial,
            page: None,
        });
        let index = self.feed.model().index_of(&row_id).unwrap_or_default();
        self.scroller.update(cx, |s, cx| {
            s.hold();
            s.scroll_to_row(index, px(0.), cx);
        });
        self.note_moves(Phase::Settling, cx);
        cx.notify();
    }

    /// Each frame drawn on the way, once the row is here, asks for the step
    /// after it: what was just put somewhere has its place by then.
    pub(super) fn arrival_drawn(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let phase = self.rows.arrival.as_ref().map(|a| a.phase);
        if let Some(phase) = phase.filter(|p| *p != Phase::Seeking) {
            let pane = cx.weak_entity();
            window.on_next_frame(move |_, cx| {
                pane.update(cx, |this, cx| this.arrival_step(phase, cx))
                    .ok();
            });
        }
    }

    fn arrival_step(&mut self, phase: Phase, cx: &mut Context<Self>) {
        self.end_if_moved(cx);
        if self.rows.arrival.as_ref().is_none_or(|a| a.phase != phase) {
            return;
        }
        let row_id = self.highlighted_row();
        let Some(index) = row_id.and_then(|id| self.feed.model().index_of(&id)) else {
            return self.end_arrival(cx);
        };
        // A long page is parsed off the main thread: no height till then.
        let mut pages = self.rows.documents.values();
        let since = self.highlight().map(|h| h.since.elapsed());
        let parsing = since.is_some_and(|since| since < SETTLES)
            && pages.any(|doc| doc.read(cx).rendered_text().source().is_empty());
        let next = match phase {
            Phase::Seeking => return,
            Phase::Settling if parsing => Phase::Settling,
            Phase::Left(false) => Phase::Left(!parsing),
            Phase::Left(true) => return self.end_arrival(cx),
            Phase::Settling => {
                self.scroller.update(cx, |s, cx| {
                    // The rows over it, for the third of the view they fill.
                    s.remeasure_items(index.saturating_sub(20)..index, cx);
                    s.scroll_to_row(index, px(0.), cx);
                });
                Phase::AtTop
            }
            Phase::AtTop => {
                self.scroller.update(cx, |s, cx| {
                    // Near the end it can't go to the very top.
                    let view = s.viewport();
                    let down = s.item_bounds(index).map(|row| row.top() - view.top());
                    let short = view.size.height / 3. - down.unwrap_or_default();
                    if short > px(0.) {
                        s.back_up(short, cx);
                    }
                });
                Phase::Lowered
            }
            Phase::Lowered => {
                self.reveal_words(cx);
                return self.end_arrival(cx);
            }
        };
        self.note_moves(next, cx);
        cx.notify();
    }

    /// Brings the first marked words into view, when the message is so long
    /// that they aren't with its top a third of the way down.
    fn reveal_words(&mut self, cx: &mut Context<Self>) {
        let Some(found) = self.highlight() else {
            return;
        };
        let words = found.words.clone().unwrap_or_default();
        if let Some((doc, text, _)) = &found.page {
            if let Some(first) = words.ranges(text.as_str()).into_iter().next() {
                let _ = doc.clone().update(cx, |s, cx| s.reveal_range(first, cx));
            }
        } else if let Some(line) = words.line.get() {
            self.scroller.update(cx, |s, cx| {
                let view = s.viewport();
                if line.bottom() > view.bottom() - px(40.) {
                    s.back_up(view.top() + view.size.height / 3. - line.top(), cx);
                }
            });
        }
    }

    /// This has just moved the view, or is about to look for the row.
    fn note_moves(&mut self, phase: Phase, cx: &App) {
        if let Some(arrival) = &mut self.rows.arrival {
            arrival.phase = phase;
            arrival.moves = self.scroller.read(cx).moves();
        }
    }

    /// Something else moved the view (a scroll, Go to latest, a message
    /// sent): it stays where that put it, and nothing here moves it again.
    pub(super) fn end_if_moved(&mut self, cx: &mut Context<Self>) {
        let scroller = self.scroller.read(cx);
        let (moves, following) = (scroller.moves(), scroller.following());
        let arrival = self.rows.arrival.as_ref();
        if arrival.is_none_or(|a| a.moves == moves) {
            return;
        }
        if following || self.seeking() {
            return self.end_arrival(cx);
        }
        self.note_moves(Phase::Left(false), cx);
        cx.notify();
    }

    /// There, or given up: the list has the view again.
    pub(super) fn end_arrival(&mut self, cx: &mut Context<Self>) {
        if self.rows.arrival.take().is_some() {
            self.scroller.update(cx, |s, cx| s.let_go(cx));
            cx.notify();
        }
    }

    /// Gives up a message it hasn't got to, saying why.
    pub(super) fn stop_seeking(&mut self, why: Stopped, cx: &mut Context<Self>) {
        if let Some(arrival) = self.rows.arrival.as_ref().filter(|_| self.seeking()) {
            self.rows.stopped = Some((arrival.seek.seq, arrival.words.clone(), why));
            self.end_arrival(cx);
        }
    }

    /// Something else is in front of the thread now: got to there, a message
    /// would move a thread opened again to read its end.
    pub(crate) fn drop_seek(&mut self, cx: &mut Context<Self>) {
        self.end_arrival(cx);
        if self.rows.stopped.take().is_some() {
            cx.notify();
        }
    }

    /// The thread is left: it's to open the usual way next time.
    pub(super) fn leave_found(&mut self, cx: &mut Context<Self>) {
        self.drop_seek(cx);
        self.drop_highlight(cx);
    }

    /// The thread was deleted, or `moved` to another runner: no older page
    /// will come from here.
    pub(crate) fn thread_gone(&mut self, moved: bool, cx: &mut Context<Self>) {
        self.older.trimmed();
        self.rows.older_retry = None;
        if !moved {
            self.stop_seeking(Stopped::Gone, cx);
        }
        self.end_arrival(cx);
    }

    /// "finding" the message, or why it stopped short of it, if either.
    pub(crate) fn seek_state(&self) -> Option<&'static str> {
        let stopped = || self.stopped().map(Stopped::name);
        self.seeking().then_some("finding").or_else(stopped)
    }

    /// Why it stopped short, until the message is here after all, with an
    /// older page scrolled up to.
    fn stopped(&self) -> Option<Stopped> {
        let (seq, _, why) = self.rows.stopped.as_ref()?;
        (!self.feed.model().holds(*seq)).then_some(*why)
    }

    // ---- The message

    fn highlight(&self) -> Option<&Highlight> {
        self.rows.highlight.as_ref()
    }

    /// The row it's in, unless an edit has cut it.
    fn highlighted_row(&self) -> Option<String> {
        let (seq, model) = (self.highlight()?.seq, self.feed.model());
        model.holds(seq).then(|| model.row_at(seq))?.map(|r| r.0)
    }

    /// The highlight, if it's `row`'s.
    fn highlight_on(&self, row_id: &str) -> Option<&Highlight> {
        self.highlight()
            .filter(|_| self.highlighted_row().as_deref() == Some(row_id))
    }

    fn drop_highlight(&mut self, cx: &mut Context<Self>) {
        let Some(highlight) = self.rows.highlight.take() else {
            return;
        };
        if let Some((doc, _, _)) = highlight.page.filter(|_| self.find.is_none()) {
            doc.update(cx, |s, cx| s.clear_range_highlights(cx));
        }
        cx.notify();
    }

    /// Marks the words in the message's page, if `key`'s is its. Called as
    /// each page is drawn, so it does nothing when they're marked already.
    pub(crate) fn mark_found_words(
        &mut self,
        key: &str,
        doc: &Entity<TextViewState>,
        cx: &mut Context<Self>,
    ) {
        let Some(words) = self.highlight().and_then(|h| h.words.clone()) else {
            return;
        };
        let row_id = self.highlighted_row();
        let row = row_id.and_then(|id| self.feed.model().row(&id));
        let its = row.is_some_and(|row| match &row.content {
            RowContent::Assistant(item) => item.item_id == key,
            // `message_key`'s, or a review note's.
            RowContent::User(_) => key.ends_with(&row.id),
            _ => false,
        });
        let Some(highlight) = self.rows.highlight.as_mut().filter(|_| its) else {
            return;
        };
        let text = doc.read(cx).rendered_text();
        let watch = match highlight.page.take() {
            Some(page) if page.0 == *doc && page.1 == text => {
                highlight.page = Some(page);
                return;
            }
            Some((was, _, watch)) if was == *doc => watch,
            _ => cx.observe(doc, |_, _, cx| cx.notify()),
        };
        let colour = crate::archive_search::mark_colour(cx);
        let marks = said::marks(text.as_str(), &words.words)
            .into_iter()
            .map(|r| RangeHighlight::new(r, colour));
        doc.update(cx, |s, cx| {
            let _ = s.set_range_highlights(marks, cx);
        });
        highlight.page = Some((doc.clone(), text, watch));
    }

    /// The find bar's marks took the place of these: they go back on when
    /// the row's next drawn.
    pub(super) fn found_words_unmarked(&mut self) {
        if let Some(highlight) = &mut self.rows.highlight {
            highlight.page = None;
        }
    }

    /// The words in a found message that's plain text.
    pub(crate) fn found_marks(
        &self,
        row_id: &str,
        text: &str,
        cx: &App,
    ) -> Vec<(Range<usize>, HighlightStyle)> {
        self.found_in_tool(row_id)
            .map(|words| words.marks(text, cx))
            .unwrap_or_default()
    }

    /// The words to mark in a found tool's output.
    pub(crate) fn found_in_tool(&self, row_id: &str) -> Option<FoundWords> {
        self.highlight_on(row_id)?.words.clone()
    }

    // ---- Drawing

    /// Over the message: the bar down its left that stays, and the wash that
    /// fades (none under Reduce Motion).
    pub(crate) fn found_mark(&self, row: &Row, cx: &App) -> Option<Div> {
        let found = self.highlight_on(&row.id)?;
        // A message of the user's has a lot of room over and under it.
        let (top, bottom) = match &row.content {
            RowContent::User(_) => (user_top() - 2., user_bottom() - 2.),
            _ => (2., 2.),
        };
        let indent = if row.in_group { GROUP_INDENT } else { 0. };
        let washes = !cx.reduce_motion() && found.since.elapsed() < WASH;
        Some(
            div()
                .absolute()
                .inset_0()
                .px(px(SIDE_INSET))
                .flex()
                .justify_center()
                .child(
                    div()
                        .relative()
                        .w_full()
                        .h_full()
                        .max_w(px(MAX_CONTENT_WIDTH))
                        .child(
                            div()
                                .absolute()
                                .left(px(indent - 14.))
                                .top(px(top))
                                .bottom(px(bottom))
                                .w(px(3.))
                                .rounded(px(2.))
                                .bg(amber()),
                        )
                        .when(washes, |d| {
                            d.child(
                                div()
                                    .absolute()
                                    .left(px(indent - 11.))
                                    .right(px(-11.))
                                    .top(px(top))
                                    .bottom(px(bottom))
                                    .rounded_r(px(6.))
                                    .bg(amber().opacity(0.13))
                                    .with_animation(
                                        ("found-wash", found.serial),
                                        Animation::new(WASH),
                                        |d, t| {
                                            let faded =
                                                (t - WASH_HOLDS).max(0.) / (1. - WASH_HOLDS);
                                            d.opacity(1. - faded)
                                        },
                                    ),
                            )
                        }),
                ),
        )
    }

    /// Over the transcript: "Finding the message" or why it stopped, at the
    /// top, and Go to latest at the bottom.
    pub(super) fn found_overlay(&self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let mut out = Vec::new();
        // While the first page loads, the spinner in its place says so.
        if self.load.is_shown() {
            out.extend(self.found_pill(cx));
        }
        if self.highlighted_row().is_some() {
            let away = !self.scroller.read(cx).at_bottom();
            out.push(self.latest_watch(away, cx));
            if away {
                out.push(self.latest_pill(cx));
            }
        }
        out
    }

    fn found_pill(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        self.seek_state()?;
        let stopped = self.stopped();
        let (label, quiet) = (style::label_text(cx), style::quiet_text(cx));
        let hover = style::hover_fill(cx);
        let line = stopped.map_or("Finding the message", Stopped::line);
        let pill = pill("found-pill", cx)
            .pl(px(13.))
            .pr(px(if stopped.is_some() { 6. } else { 13. }))
            .role(Role::Status)
            .aria_label(line)
            .text_color(quiet)
            .when(stopped.is_none(), |d| d.child(self.spinner(11., cx)))
            .child(line)
            .when_some(stopped.and_then(Stopped::go_on), |d, go_on| {
                d.child(
                    div()
                        .id("found-go-on")
                        .test_support()
                        .role(Role::Button)
                        .aria_label(go_on)
                        .tip("Load more of the older messages")
                        .px(px(7.))
                        .py(px(2.))
                        .rounded(px(5.))
                        .cursor_pointer()
                        .text_color(label)
                        .hover(move |s| s.bg(hover))
                        .on_click(cx.listener(|this, _: &ClickEvent, _, cx| this.keep_looking(cx)))
                        .child(go_on),
                )
            })
            .when(stopped.is_some(), |d| {
                d.child(
                    div()
                        .id("found-close")
                        .test_support()
                        .role(Role::Button)
                        .aria_label("Close")
                        .tip("Close")
                        .p(px(4.))
                        .rounded_full()
                        .cursor_pointer()
                        .hover(move |s| s.bg(hover))
                        .on_click(cx.listener(|this, _: &ClickEvent, _, cx| this.drop_seek(cx)))
                        .child(
                            crate::icons::symbol("xmark")
                                .with_size(px(11.))
                                .text_color(quiet),
                        ),
                )
            });
        Some(centred(pill).top(px(12.)).into_any_element())
    }

    /// Keep looking, or Try again: on from the pages it has.
    fn keep_looking(&mut self, cx: &mut Context<Self>) {
        if let Some((seq, words, _)) = self.rows.stopped.take() {
            self.open_at(seq, words, cx);
        }
    }

    fn latest_pill(&self, cx: &mut Context<Self>) -> AnyElement {
        let hover = style::hover_fill(cx);
        let label = style::label_text(cx);
        let pill = pill("go-to-latest", cx)
            .test_support()
            .px(px(13.))
            .role(Role::Button)
            .aria_label("Go to latest")
            .tip("Go to the newest message")
            .cursor_pointer()
            .text_color(label)
            .on_click(cx.listener(|this, _: &ClickEvent, _, cx| {
                this.scroller.update(cx, |s, cx| s.scroll_to_end(cx));
                cx.notify();
            }))
            .child("Go to latest")
            .child(crate::icons::symbol("arrow.down").with_size(px(12.)))
            .child(
                div()
                    .absolute()
                    .inset_0()
                    .rounded_full()
                    .hover(move |s| s.bg(hover)),
            );
        centred(pill).bottom(px(10.)).into_any_element()
    }

    /// Draws it again when the end has come into view or gone out of it since
    /// `away` was looked at: that's only known once the list is laid out.
    fn latest_watch(&self, away: bool, cx: &mut Context<Self>) -> AnyElement {
        let pane = cx.weak_entity();
        canvas(
            move |_, window, cx| {
                let now = pane
                    .upgrade()
                    .map(|p| !p.read(cx).scroller.read(cx).at_bottom());
                if now.is_some_and(|now| now != away) {
                    window.defer(cx, move |_, cx| {
                        pane.update(cx, |_, cx| cx.notify()).ok();
                    });
                }
            },
            |_, _, _, _| {},
        )
        .absolute()
        .size_0()
        .into_any_element()
    }

    /// The found message for `dump`: its row, the words marked in it, how many
    /// pages the thread has for messages like it, and whether Go to latest is
    /// up.
    pub(super) fn found_dump(&self, cx: &App) -> serde_json::Value {
        let row = self
            .highlighted_row()
            .and_then(|id| self.feed.model().row(&id));
        let (Some(found), Some(row)) = (self.highlight(), row) else {
            return serde_json::Value::Null;
        };
        let text = match (&row.content, &found.page) {
            // As marked, not as they would be.
            (_, Some((_, text, _))) => text.as_str().to_owned(),
            (RowContent::Tool(tool), _) => tool
                .result
                .as_ref()
                .map(|r| r.text.clone())
                .unwrap_or_default(),
            (RowContent::User(message), _) => message.text.clone(),
            _ => String::new(),
        };
        let words = found.words.as_ref().map_or("", |w| w.words.as_str());
        serde_json::json!({
            "row": row.id,
            "marked": said::marks(&text, words).into_iter().map(|r| text[r].to_owned()).collect::<Vec<_>>(),
            "messagePages": self.rows.documents.keys().filter(|k| k.starts_with(&message_key(""))).count(),
            "latest": !self.scroller.read(cx).at_bottom(),
        })
    }
}

/// Something small floating over the transcript.
fn pill(id: &'static str, cx: &App) -> Stateful<Div> {
    h_flex()
        .id(id)
        .relative()
        .occlude()
        .h(px(30.))
        .gap(px(8.))
        .items_center()
        .rounded_full()
        .bg(cx.theme().popover)
        .border_1()
        .border_color(style::card_border(cx))
        .shadow_lg()
        .text_size(px(style::size::LABEL))
        .whitespace_nowrap()
}

fn centred(pill: impl IntoElement) -> Div {
    div()
        .absolute()
        .left_0()
        .right_0()
        .flex()
        .justify_center()
        .child(pill)
}
