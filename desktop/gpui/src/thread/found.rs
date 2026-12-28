// A thread opened at a message a search found (inside_threads.rs): the older
// pages come in until its row is there ("Finding the message"), then the row
// is put a third of the way down the view, opened if it folds, with an amber
// wash that fades, a thin amber bar that stays and the words searched for
// marked. What stops it short is said in the same place. The bar goes when
// the thread does; Go to latest is there while the thread's end is out of
// view. The website's is web/src/found-message.tsx.
use super::ThreadPane;
use crate::rows::metrics::{user_bottom, user_top, GROUP_INDENT};
use crate::rows::{message_key, Place};
use crate::style::{self, px, MAX_CONTENT_WIDTH, SIDE_INSET};
use crate::tips::Tip as _;
use gpui_kit::base::{RangeHighlight, RenderedText, TextViewState};
use gpui_kit::component::{h_flex, ActiveTheme as _, Sizable as _};
use gpui_kit::prelude::*;
use gpui_kit::*;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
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

/// A message to go to, and the words that found it.
#[derive(Clone, Debug)]
pub(crate) struct Sought {
    pub(crate) seek: Seek,
    pub(crate) words: Option<String>,
}

impl Sought {
    pub(crate) fn started_over(self) -> Self {
        Sought {
            seek: Seek::new(self.seek.seq),
            words: self.words,
        }
    }
}

/// Where opening a thread at a message ended up. On its way, it's
/// `RowsState::pending_place`.
pub(crate) enum OpenedAt {
    Stopped { sought: Sought, why: Stopped },
    Found(Found),
}

pub(crate) struct Found {
    seq: i64,
    row_id: String,
    words: Option<String>,
    since: Instant,
    /// Which opening it is, so the same message opened again washes again.
    serial: u64,
    marked: Option<Marked>,
    reveal: Reveal,
    tool: FoundWords,
}

/// The page the words are marked in, its text when they were, and the watch
/// that marks them again when that changes. A page made afresh isn't this
/// one, so it's marked and watched in turn.
struct Marked {
    doc: Entity<TextViewState>,
    text: RenderedText,
    watch: Subscription,
}

/// Bringing the first marked words into view.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Reveal {
    /// The row is still being put in its place.
    Placing,
    /// It's there, and its text isn't: a long reply is parsed off the main
    /// thread.
    Parsing,
    Done,
}

/// The words to mark in a tool's output.
#[derive(Clone)]
pub(crate) struct FoundWords {
    words: String,
    /// Where the first line with them was drawn.
    line: Rc<Cell<Option<Bounds<Pixels>>>>,
    /// Where they are in each text looked at, as it's drawn every frame.
    seen: Rc<RefCell<HashMap<String, Vec<Range<usize>>>>>,
}

/// Texts of an output kept in `FoundWords::seen`; more than it has lines
/// drawn, so only one still being printed goes over.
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
    fn new(words: String) -> Self {
        FoundWords {
            words,
            line: Rc::default(),
            seen: Rc::default(),
        }
    }

    fn ranges(&self, text: &str) -> Vec<Range<usize>> {
        let mut seen = self.seen.borrow_mut();
        if let Some(ranges) = seen.get(text) {
            return ranges.clone();
        }
        if seen.len() >= SEEN_KEPT {
            seen.clear();
        }
        let ranges = said::marks(text, &self.words);
        seen.insert(text.to_owned(), ranges.clone());
        ranges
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
    /// Goes to the event at `seq`, which a search for `words` found. One from
    /// before what the pane has waits for the older pages to bring it in, and
    /// one asked for as the thread opens for its first page. One it doesn't
    /// get to leaves the view where it is and says why; asked again, it goes
    /// on. An event with no row of its own is the row before it
    /// (`TranscriptModel::row_at`).
    pub(crate) fn open_at(&mut self, seq: i64, words: Option<String>, cx: &mut Context<Self>) {
        let words = words.filter(|w| !w.trim().is_empty());
        self.go_to_event(
            Sought {
                seek: Seek::new(seq),
                words,
            },
            cx,
        );
    }

    pub(super) fn go_to_event(&mut self, sought: Sought, cx: &mut Context<Self>) {
        self.unmark_found(cx);
        let seek = sought.seek;
        self.rows.pending_place = Some(Place::Event(sought.clone()));
        // Its pill, in a thread that's open already too.
        cx.notify();
        // Not in rows that are about to be replaced: the read that replaces
        // them goes on from here (`load`), or its failing does.
        if !self.load.is_shown() || self.load.rereading() {
            return;
        }
        match seek.next(self.feed.model().first_seq(), self.has_more_above()) {
            Next::Page => self.load_older(cx),
            Next::Stop => self.stop_seeking(Stopped::Further, cx),
            Next::Show if self.feed.model().holds(seek.seq) => {
                self.rows.pending_place = None;
                self.show_found(sought, cx);
            }
            Next::Show => self.stop_seeking(Stopped::Gone, cx),
        }
    }

    fn show_found(&mut self, sought: Sought, cx: &mut Context<Self>) {
        let Some((row_id, group)) = self.feed.model().row_at(sought.seek.seq) else {
            self.rows.opened_at = Some(OpenedAt::Stopped {
                sought,
                why: Stopped::Gone,
            });
            return;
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
        self.rows.lit_serial += 1;
        self.rows.opened_at = Some(OpenedAt::Found(Found {
            seq: sought.seek.seq,
            row_id: row_id.clone(),
            reveal: match sought.words {
                Some(_) => Reveal::Placing,
                None => Reveal::Done,
            },
            tool: FoundWords::new(sought.words.clone().unwrap_or_default()),
            words: sought.words,
            since: Instant::now(),
            serial: self.rows.lit_serial,
            marked: None,
        }));
        self.scroller.update(cx, |s, _| s.hold());
        self.scroll_to_step(&row_id, cx);
        cx.notify();
    }

    /// Gives up the place it was paging back to, saying why if it's a message.
    pub(super) fn stop_seeking(&mut self, why: Stopped, cx: &mut Context<Self>) {
        if let Some(Place::Event(sought)) = self.rows.pending_place.take() {
            self.rows.opened_at = Some(OpenedAt::Stopped { sought, why });
            cx.notify();
        }
    }

    /// Lets go of a message it's still on its way to: something else is in
    /// front of the thread now, and got to there it would move a thread
    /// opened again to read its end.
    pub(crate) fn drop_seek(&mut self, cx: &mut Context<Self>) {
        let seeking = matches!(self.rows.pending_place, Some(Place::Event(_)));
        if seeking {
            self.rows.pending_place = None;
        }
        let stopped = matches!(self.rows.opened_at, Some(OpenedAt::Stopped { .. }));
        if stopped {
            self.rows.opened_at = None;
        }
        if seeking || stopped {
            cx.notify();
        }
    }

    /// The thread is left: it's to open the usual way next time.
    pub(super) fn leave_found(&mut self, cx: &mut Context<Self>) {
        self.drop_seek(cx);
        self.unmark_found(cx);
        self.rows.latest_shown = false;
    }

    /// The thread was deleted: a message it's still on its way to won't come.
    pub(crate) fn thread_gone(&mut self, cx: &mut Context<Self>) {
        if matches!(self.rows.pending_place, Some(Place::Event(_))) {
            self.stop_seeking(Stopped::Gone, cx);
        }
    }

    fn unmark_found(&mut self, cx: &mut Context<Self>) {
        let Some(OpenedAt::Found(found)) = self.rows.opened_at.take() else {
            return;
        };
        self.scroller.update(cx, |s, cx| s.let_go(cx));
        if let Some(marked) = found.marked.filter(|_| self.find.is_none()) {
            marked.doc.update(cx, |s, cx| s.clear_range_highlights(cx));
        }
    }

    /// The rows held changed: read again, or older ones came in. One it
    /// stopped short of may be here now. One it found is looked up afresh,
    /// and let go if an edit has cut it since; while it's further back than
    /// the rows go, it waits for them.
    pub(super) fn found_rows_changed(&mut self, cx: &mut Context<Self>) {
        let model = self.feed.model();
        match &mut self.rows.opened_at {
            Some(OpenedAt::Stopped { sought, .. }) if model.holds(sought.seek.seq) => {
                self.rows.opened_at = None;
            }
            Some(OpenedAt::Found(found)) if found.seq >= model.first_seq() => {
                let row = model
                    .holds(found.seq)
                    .then(|| model.row_at(found.seq))
                    .flatten();
                match row {
                    Some((row_id, _)) => found.row_id = row_id,
                    None => self.leave_found(cx),
                }
            }
            _ => return,
        }
        cx.notify();
    }

    /// Where opening it at a message has got to: "finding" it, or why it
    /// stopped short. None once it's there, or when it wasn't asked.
    pub(crate) fn seek_state(&self) -> Option<&'static str> {
        match (&self.rows.pending_place, &self.rows.opened_at) {
            (Some(Place::Event(_)), _) => Some("finding"),
            (_, Some(OpenedAt::Stopped { why, .. })) => Some(why.name()),
            _ => None,
        }
    }

    fn found(&self) -> Option<&Found> {
        match &self.rows.opened_at {
            Some(OpenedAt::Found(found)) => Some(found),
            _ => None,
        }
    }

    fn found_mut(&mut self) -> Option<&mut Found> {
        match &mut self.rows.opened_at {
            Some(OpenedAt::Found(found)) => Some(found),
            _ => None,
        }
    }

    // ---- The words

    /// The key of the page a message's words are drawn in, when they're
    /// Markdown. A plain message has none under its key.
    fn found_document_key(&self, row_id: &str) -> Option<String> {
        match &self.feed.model().row(row_id)?.content {
            RowContent::Assistant(item) => Some(item.item_id.clone()),
            RowContent::User(_) => Some(message_key(row_id)),
            _ => None,
        }
    }

    /// Marks the words in the found message's page. Called as any page is
    /// drawn and as the found one's text changes, so it does nothing when
    /// it's another's or already marked.
    pub(crate) fn mark_found_words(
        &mut self,
        key: &str,
        doc: &Entity<TextViewState>,
        cx: &mut Context<Self>,
    ) {
        let Some(found) = self.found() else {
            return;
        };
        let Some(words) = found.words.clone() else {
            return;
        };
        if self.found_document_key(&found.row_id).as_deref() != Some(key) {
            return;
        }
        let text = doc.read(cx).rendered_text();
        let same = found.marked.as_ref().filter(|m| m.doc == *doc);
        if same.is_some_and(|m| m.text == text) {
            return;
        }
        let watching = same.is_some();
        let kept = self
            .found_mut()
            .and_then(|f| f.marked.take())
            .filter(|_| watching);
        let watch = kept.map(|m| m.watch).unwrap_or_else(|| {
            let key = key.to_owned();
            cx.observe(doc, move |this: &mut ThreadPane, doc, cx| {
                if this.find.is_none() {
                    this.mark_found_words(&key, &doc, cx);
                }
            })
        });
        let colour = crate::archive_search::mark_colour(cx);
        let marks: Vec<RangeHighlight> = said::marks(text.as_str(), &words)
            .into_iter()
            .map(|r| RangeHighlight::new(r, colour))
            .collect();
        let any = !marks.is_empty();
        if let Some(found) = self.found_mut() {
            found.marked = Some(Marked {
                doc: doc.clone(),
                text,
                watch,
            });
        }
        doc.update(cx, |s, cx| {
            if any {
                let _ = s.set_range_highlights(marks, cx);
            } else {
                s.clear_range_highlights(cx);
            }
        });
        if self.found().is_some_and(|f| f.reveal == Reveal::Parsing) {
            self.reveal_found_words(cx);
        }
    }

    /// The find bar's marks took the place of these: they go back on when
    /// the row's next drawn. Where the view is, is the find bar's say now.
    pub(super) fn found_words_unmarked(&mut self) {
        if let Some(found) = self.found_mut() {
            found.marked = None;
            found.reveal = Reveal::Done;
        }
    }

    /// The words in a found message that's plain text.
    pub(crate) fn found_marks(
        &self,
        row_id: &str,
        text: &str,
        cx: &App,
    ) -> Vec<(Range<usize>, HighlightStyle)> {
        self.found()
            .filter(|f| f.row_id == row_id)
            .and_then(|f| f.words.as_deref())
            .map(|words| highlighted(said::marks(text, words), cx))
            .unwrap_or_default()
    }

    /// The words to mark in a found tool's output.
    pub(crate) fn found_in_tool(&self, row_id: &str) -> Option<FoundWords> {
        let found = self.found().filter(|f| f.row_id == row_id)?;
        found.words.as_ref()?;
        Some(found.tool.clone())
    }

    /// Brings the first marked words into view, when the message is so long
    /// that they aren't with its top a third of the way down. Once it's been
    /// drawn there, so everything has its place, and again as its text comes
    /// in if it wasn't there yet.
    pub(super) fn reveal_found_words(&mut self, cx: &mut Context<Self>) {
        let Some(found) = self.found().filter(|f| f.reveal != Reveal::Done) else {
            return;
        };
        let words = found.words.clone().unwrap_or_default();
        let doc = self
            .found_document_key(&found.row_id)
            .and_then(|key| self.rows.documents.get(&key).cloned());
        let line = found.tool.line.get();
        let parsing = doc
            .as_ref()
            .is_some_and(|doc| doc.read(cx).rendered_text().as_str().is_empty());
        if let Some(found) = self.found_mut() {
            found.reveal = if parsing {
                Reveal::Parsing
            } else {
                Reveal::Done
            };
        }
        if parsing {
            return;
        }
        if let Some(doc) = doc {
            let first = said::marks(doc.read(cx).rendered_text().as_str(), &words)
                .into_iter()
                .next();
            if let Some(first) = first {
                doc.update(cx, |s, cx| {
                    let _ = s.reveal_range(first, cx);
                });
            }
        } else if let Some(line) = line {
            self.scroller.update(cx, |s, cx| {
                let view = s.viewport();
                if line.bottom() > view.bottom() - px(40.) {
                    s.back_up(view.top() + view.size.height / 3. - line.top(), cx);
                }
            });
        }
    }

    // ---- Drawing

    /// Over the message: the bar down its left that stays, and the wash that
    /// fades (none under Reduce Motion).
    pub(crate) fn found_mark(&self, row: &Row, cx: &App) -> Option<Div> {
        let found = self.found().filter(|f| f.row_id == row.id)?;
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
        if self.found().is_some() {
            out.push(self.latest_watch(cx));
            if self.rows.latest_shown {
                out.push(self.latest_pill(cx));
            }
        }
        out
    }

    fn found_pill(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let stopped = match (&self.rows.pending_place, &self.rows.opened_at) {
            (Some(Place::Event(_)), _) => None,
            (_, Some(OpenedAt::Stopped { why, .. })) => Some(*why),
            _ => return None,
        };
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
                        .on_click(cx.listener(|this, _: &ClickEvent, _, cx| this.seek_on(cx)))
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
    fn seek_on(&mut self, cx: &mut Context<Self>) {
        if let Some(OpenedAt::Stopped { sought, .. }) = self.rows.opened_at.take() {
            self.go_to_event(sought.started_over(), cx);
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

    /// Whether the end is out of view, looked at once the list is laid out,
    /// as it's only known then.
    fn latest_watch(&self, cx: &mut Context<Self>) -> AnyElement {
        let pane = cx.weak_entity();
        canvas(
            move |_, window, cx| {
                let Some(pane) = pane.upgrade() else {
                    return;
                };
                let away = !pane.read(cx).scroller.read(cx).at_bottom();
                if away != pane.read(cx).rows.latest_shown {
                    window.defer(cx, move |_, cx| {
                        pane.update(cx, |p, cx| {
                            p.rows.latest_shown = away;
                            // Back at the end, so with what comes next too.
                            if !away && p.found().is_some() {
                                p.scroller.update(cx, |s, cx| s.let_go(cx));
                            }
                            cx.notify();
                        });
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
    pub(super) fn found_dump(&self) -> serde_json::Value {
        let Some(found) = self.found() else {
            return serde_json::Value::Null;
        };
        let words = found.words.as_deref().unwrap_or_default();
        let text = match self.feed.model().row(&found.row_id).map(|r| &r.content) {
            Some(RowContent::Tool(tool)) => tool
                .result
                .as_ref()
                .map(|r| r.text.clone())
                .unwrap_or_default(),
            Some(RowContent::User(message)) if found.marked.is_none() => message.text.clone(),
            // As marked, not as they would be.
            _ => found
                .marked
                .as_ref()
                .map(|m| m.text.as_str().to_owned())
                .unwrap_or_default(),
        };
        serde_json::json!({
            "row": found.row_id,
            "marked": said::marks(&text, words).into_iter().map(|r| text[r].to_owned()).collect::<Vec<_>>(),
            "messagePages": self.rows.documents.keys().filter(|k| k.starts_with(&message_key(""))).count(),
            "latest": self.rows.latest_shown,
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
