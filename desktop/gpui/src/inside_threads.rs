// "Inside threads" in the sidebar's search (mock-up A, which Mike picked on
// 28 Dec 2026): under the threads whose name matches, those on this computer
// that match on something said in them, each with who said it and a line of
// it. Clicking one opens the thread at that message (thread/found.rs). The
// runner is asked, with the thread search experiment on, once typing pauses
// (threadbear_core::said; docs/protocol/threads.md, "Searching what was
// said"), and its rows come after the threads', so they never move those.
use crate::app::Threadbear;
use crate::archive_search::{mark_colour, with_marks};
use crate::sidebar::{icon, Palette, CORNER, LEADING, TILE, TRAILING};
use crate::spinner::Spinner;
use crate::style::{self, px};
use crate::tips::Tip as _;
use crate::{call, shell};
use gpui_kit::component::{h_flex, v_flex, Sizable as _, StyledExt as _};
use gpui_kit::prelude::*;
use gpui_kit::*;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;
use threadbear_core::archive_search::count_label;
use threadbear_core::inbox::{Section, ThreadSummary};
use threadbear_core::said::{self, Ask, Hit, Said, Then};
use threadbear_core::sidebar as rows;

/// The section's key among the sidebar's headings, and its title.
pub(crate) const HEADING: (&str, &str) = ("inside", "Inside threads");

/// Under the rows, when the runner ran out of time.
const PARTIAL: &str =
    "The search ran out of time, so there may be more. Another word can narrow it down.";

/// In the place of the rows, when the messages couldn't be searched.
const FAILED: &str = "The messages couldn't be searched. Change a word to try again.";

#[derive(Default)]
pub(crate) struct InsideThreads {
    said: Said,
    /// The pause, the question and its second go. Replacing it drops the one before.
    task: Option<Task<()>>,
}

/// What the section shows for the search as it reads now.
pub(crate) enum Inside {
    /// Nothing at all: too few letters, switched off, or nothing said.
    Nothing,
    Searching,
    /// It couldn't be searched, and no name matched either.
    Failed,
    /// `partial`: there may be more.
    Found {
        hits: Vec<Hit>,
        partial: bool,
    },
}

impl Inside {
    pub(crate) fn shows(&self) -> bool {
        !matches!(self, Inside::Nothing)
    }

    fn hits(&self) -> &[Hit] {
        match self {
            Inside::Found { hits, .. } => hits,
            _ => &[],
        }
    }
}

/// What the sidebar's search has for the words in it: the threads it found by
/// name, and under them the ones by what was said. One place works it out,
/// for the rows, the arrow keys, Return and `dump` alike. Empty with nothing
/// in the box.
pub(crate) struct SearchResults<'a> {
    own: HashSet<&'a str>,
    pub(crate) inside: Inside,
}

impl SearchResults<'_> {
    /// One found by what was said in it.
    pub(crate) fn hit(&self, id: &str) -> Option<&Hit> {
        self.inside.hits().iter().find(|h| h.thread_id == id)
    }

    /// Those, in order.
    pub(crate) fn said(&self) -> impl Iterator<Item = &str> {
        self.inside.hits().iter().map(|h| h.thread_id.as_str())
    }

    /// Both kinds: the Agent Archive section leaves them out.
    pub(crate) fn listed(&self) -> HashSet<&str> {
        self.own.iter().copied().chain(self.said()).collect()
    }
}

impl Threadbear {
    /// A new hello: what an older runner couldn't answer is asked again.
    pub(crate) fn inside_threads_hello(&mut self, cx: &mut Context<Self>) {
        self.inside.said.hello();
        self.inside_threads_search_changed(cx);
    }

    /// The search's words changed, or the experiment was switched: the runner
    /// is asked once typing pauses. An answer for words since changed is dropped.
    pub(crate) fn inside_threads_search_changed(&mut self, cx: &mut Context<Self>) {
        let on = self.thread_search_on();
        let query = self.search.read(cx).value();
        if let Some(ask) = self.inside.said.typed(&query, on) {
            self.ask_inside_threads(ask, Duration::from_millis(said::PAUSE_MS), cx);
        } else if !self.inside.said.searching() {
            self.inside.task = None;
        }
    }

    /// The switch is on, and the runner has it: it shows on at once, and the
    /// runner says "off" until the change is there.
    fn thread_search_on(&self) -> bool {
        let id = said::EXPERIMENT;
        self.experiment_on(id)
            && self
                .runner_settings_state
                .confirmed_experiment_on(id)
                .unwrap_or_else(|| self.remote.experiments.iter().any(|e| e == id))
    }

    fn ask_inside_threads(&mut self, ask: Ask, after: Duration, cx: &mut Context<Self>) {
        let client = self.client.clone();
        self.inside.task = Some(cx.spawn(async move |this, cx| {
            let mut wait = after;
            loop {
                cx.background_executor().timer(wait).await;
                if !this
                    .read_with(cx, |this, _| this.inside.said.due(&ask))
                    .unwrap_or(false)
                {
                    return;
                }
                let res = call(client.clone(), said::METHOD, ask.params()).await;
                let then = this.update(cx, |this, cx| {
                    let then = this
                        .inside
                        .said
                        .answered(&ask, res.as_ref().map_err(|e| e.code));
                    if then == Then::Shown {
                        this.notify_threads_panel(cx);
                    }
                    then
                });
                match then {
                    Ok(Then::Again) => wait = Duration::from_millis(said::AGAIN_MS),
                    _ => return,
                }
            }
        }));
    }

    /// What the search has among `sections`, as `shown_sections` gives them.
    pub(crate) fn search_results<'a>(
        &self,
        sections: &'a [Section<Arc<ThreadSummary>>],
        cx: &App,
    ) -> SearchResults<'a> {
        let search = self.search.read(cx).value();
        let query = search.trim();
        if query.is_empty() {
            return SearchResults {
                own: HashSet::new(),
                inside: Inside::Nothing,
            };
        }
        let own: HashSet<&str> = sections
            .iter()
            .flat_map(|s| s.rows.iter().map(|t| t.id.as_str()))
            .collect();
        let inside = self.inside_threads(query, &own);
        SearchResults { own, inside }
    }

    fn inside_threads(&self, query: &str, own: &HashSet<&str>) -> Inside {
        let said = &self.inside.said;
        if !self.thread_search_on() {
            return Inside::Nothing;
        }
        if said.searching() {
            return Inside::Searching;
        }
        if said.failed(query) && own.is_empty() {
            return Inside::Failed;
        }
        let hits: Vec<Hit> = said
            .shown(query, own, |id| self.threads.get(id).is_some())
            .into_iter()
            .cloned()
            .collect();
        let partial = said.partial(query);
        if hits.is_empty() && !partial {
            return Inside::Nothing;
        }
        Inside::Found { hits, partial }
    }

    /// Opens the thread at what was said, the search's words marked there.
    pub(crate) fn open_inside_thread(
        &mut self,
        hit: &Hit,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let words = self.search.read(cx).value().trim().to_owned();
        // A thread open already, behind another tab, comes to the front.
        let behind = self.selected.as_deref() == Some(hit.thread_id.as_str())
            && self.pane.is_some()
            && !self.dock.read(cx).is_showing(shell::MAIN);
        if behind {
            self.dock.update(cx, |m, cx| m.select(shell::MAIN, cx));
        }
        self.open_at(hit.thread_id.clone(), hit.seq, Some(words), window, cx);
    }

    /// The section's rows, keyed for the list's motion: its heading, then a
    /// row saying it's searching or the threads, by their own ids.
    pub(crate) fn render_inside_threads(
        &mut self,
        inside: &Inside,
        p: &Palette,
        cx: &mut Context<Self>,
    ) -> Vec<(String, AnyElement)> {
        let count = match inside {
            Inside::Nothing => return Vec::new(),
            Inside::Searching | Inside::Failed => None,
            Inside::Found { hits, partial } => (!hits.is_empty())
                .then(|| count_label(hits.len(), *partial || hits.len() >= said::LIMIT)),
        };
        let mut out = vec![(format!("heading:{}", HEADING.0), render_heading(count, p))];
        match inside {
            Inside::Nothing => {}
            Inside::Searching => out.push(("note:inside".into(), render_searching(p))),
            Inside::Failed => out.push(("note:inside".into(), render_note(FAILED, p.secondary))),
            Inside::Found { hits, partial } => {
                let query = self.search.read(cx).value();
                let now = rows::local_now();
                for hit in hits {
                    if let Some(row) = self.render_inside_thread(hit, &query, &now, p, cx) {
                        out.push((hit.thread_id.clone(), row));
                    }
                }
                if *partial {
                    out.push(("note:inside".into(), render_note(PARTIAL, p.faint)));
                }
            }
        }
        out
    }

    /// A thread's name with the search's words marked, for the rows above
    /// that match by name. None when there's nothing to mark, or with the
    /// thread search experiment off.
    pub(crate) fn marked_name(&self, title: &str, fg: Hsla, cx: &App) -> Option<StyledText> {
        let search = self.search.read(cx).value();
        let query = search.trim();
        if query.is_empty() || !self.thread_search_on() {
            return None;
        }
        let marks = threadbear_core::archive_search::marks(title, query);
        (!marks.is_empty()).then(|| with_marks(title, marks, fg, cx))
    }

    /// One thread: its title, where it is and when this was said, then up to
    /// two lines of it.
    fn render_inside_thread(
        &mut self,
        hit: &Hit,
        query: &str,
        now: &threadbear_core::chrono::DateTime<threadbear_core::chrono::Local>,
        p: &Palette,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        let t = self.threads.get(&hit.thread_id)?.clone();
        let id = hit.thread_id.clone();
        let selected = self.selected.as_deref() == Some(id.as_str())
            && self.home_page().is_none()
            && self.projects.open.is_none();
        let hovered = self
            .sidebar
            .hover_override
            .as_deref()
            .or(self.sidebar.hovered.as_deref())
            == Some(id.as_str());
        let behind = if selected {
            p.tile_ring.blend(p.selected)
        } else if hovered {
            p.tile_ring.blend(p.hover)
        } else {
            p.tile_ring
        };
        // Plain: what the thread is up to isn't what was looked for.
        let tile = self.render_row_tile(&t, &rows::RowLook::PLAIN, behind, TILE, p);
        let tile = tile.into_any_element();
        let title = if t.title.is_empty() {
            "Untitled".to_owned()
        } else {
            t.title.clone()
        };
        let place = match self.runner_label(&t) {
            Some(runner) => format!("{} \u{b7} {runner}", t.place()),
            None => t.place(),
        };
        let when = hit.at.map(|at| rows::relative_short(at, now));
        let tip = format!("{title}\n{place}\nOpens where this was said");
        let said = said_line(hit, query, p.fg, cx);
        let (hover_id, open) = (id.clone(), hit.clone());
        let (bg_hover, bg_sel) = (p.hover, p.selected);
        let row = h_flex()
            .id(ElementId::Name(format!("inside-row-{id}").into()))
            .test_support()
            .role(Role::ListItem)
            .aria_selected(selected)
            .aria_label(title.clone())
            .tip(tip)
            .items_start()
            .gap(px(10.))
            .pt(px(crate::sidebar::row_pad()))
            .pb(px(crate::sidebar::row_pad()))
            .pl(px(LEADING))
            .pr(px(TRAILING))
            .rounded(px(CORNER))
            // Not while it slides here: `selection_marker` draws it then.
            .when(selected && !self.sidebar.selection_sliding, |s| {
                s.bg(bg_sel)
            })
            .when(!selected && hovered, |s| s.bg(bg_hover))
            .on_hover(cx.listener(move |this, over: &bool, _, cx| {
                if *over {
                    this.sidebar.hovered = Some(hover_id.clone());
                } else if this.sidebar.hovered.as_deref() == Some(hover_id.as_str()) {
                    this.sidebar.hovered = None;
                }
                this.notify_threads_panel(cx);
            }))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, _: &MouseDownEvent, window, cx| {
                    this.open_inside_thread(&open, window, cx);
                }),
            )
            .child(tile)
            .child(
                v_flex()
                    .flex_1()
                    .min_w_0()
                    .gap(px(if style::compact() { 1. } else { 3. }))
                    .child(
                        div()
                            .min_w_0()
                            .truncate()
                            .text_size(px(style::size::SIDEBAR_TITLE))
                            .line_height(px(17.))
                            .text_color(p.fg)
                            .child(title),
                    )
                    .child(
                        h_flex()
                            .min_w_0()
                            .gap(px(6.))
                            .text_size(px(style::size::SIDEBAR_META + 1.))
                            .line_height(px(15.))
                            .text_color(p.secondary)
                            .child(div().flex_1().min_w_0().truncate().child(place))
                            .children(when.map(|when| div().flex_none().child(when))),
                    )
                    .child(
                        div()
                            .min_w_0()
                            .line_clamp(2)
                            .overflow_hidden()
                            .text_ellipsis()
                            .text_size(px(style::size::SIDEBAR_PREVIEW))
                            .line_height(px(17.))
                            .text_color(p.secondary)
                            .child(said),
                    ),
            );
        Some(row.into_any_element())
    }

    /// What the search shows of what was said, for `dump`.
    #[cfg(feature = "automation")]
    pub(crate) fn inside_threads_dump(&self, cx: &App) -> Value {
        let sections = self.shown_sections(cx, crate::now_ms());
        let inside = self.search_results(&sections, cx).inside;
        let query = self.search.read(cx).value();
        let now = rows::local_now();
        json!({
            "shown": inside.shows(),
            "searching": matches!(inside, Inside::Searching),
            "failed": matches!(inside, Inside::Failed),
            "partial": matches!(inside, Inside::Found { partial: true, .. }),
            "hits": inside.hits().iter().map(|h| json!({
                "threadId": h.thread_id,
                "title": self.threads.get(&h.thread_id).map(|t| t.title.clone()),
                "who": h.who.map(said::Who::name),
                "line": h.line,
                "when": h.at.map(|at| rows::relative_short(at, &now)),
                "marked": said::marks(&h.line, &query).into_iter().map(|r| h.line[r].to_owned()).collect::<Vec<_>>(),
            })).collect::<Vec<_>>(),
        })
    }
}

/// "**You:** …what was said", the search's words marked.
fn said_line(hit: &Hit, query: &str, fg: Hsla, cx: &App) -> StyledText {
    let who = hit.who.map(|w| format!("{}:", w.name()));
    let before = who.as_ref().map_or(0, |w| w.len() + 1);
    let text = match &who {
        Some(who) => format!("{who} {}", hit.line),
        None => hit.line.clone(),
    };
    let named = who.map(|w| {
        let style = HighlightStyle {
            color: Some(fg),
            font_weight: Some(FontWeight::MEDIUM),
            ..Default::default()
        };
        (0..w.len(), style)
    });
    let mark = HighlightStyle {
        color: Some(fg),
        background_color: Some(mark_colour(cx)),
        ..Default::default()
    };
    let marks = said::marks(&hit.line, query)
        .into_iter()
        .map(|r| (r.start + before..r.end + before, mark));
    StyledText::new(text).with_highlights(named.into_iter().chain(marks).collect::<Vec<_>>())
}

fn render_heading(count: Option<String>, p: &Palette) -> AnyElement {
    h_flex()
        .id("heading-inside")
        .test_support()
        .role(Role::Heading)
        .aria_label(HEADING.1)
        .tip("Threads on this computer with these words said in them, by you, the agent or a tool")
        .pr(px(TRAILING))
        .pl(px(LEADING))
        .pt(px(18.))
        .pb(px(6.))
        .gap(px(6.))
        .items_center()
        .child(icon("text.bubble", 11., p.secondary).flex_none())
        .child(
            div()
                .flex_none()
                .text_size(px(style::size::SIDEBAR_HEADING))
                .line_height(px(16.))
                .font_semibold()
                .text_color(p.secondary)
                .child(HEADING.1),
        )
        .when_some(count, |s, n| {
            s.child(
                div()
                    .flex_none()
                    .text_size(px(style::size::SIDEBAR_META))
                    .font_medium()
                    .text_color(p.secondary)
                    .child(format!("({n})")),
            )
        })
        .child(div().flex_1().min_w_0().h(px(1.)).mx(px(4.)).bg(p.hairline))
        .into_any_element()
}

/// A line in the place of the rows, or under them.
fn render_note(text: &'static str, colour: Hsla) -> AnyElement {
    div()
        .pl(px(LEADING))
        .pr(px(TRAILING))
        .pt(px(6.))
        .pb(px(6.))
        .text_size(px(style::size::SIDEBAR_META + 1.))
        .line_height(px(15.))
        .text_color(colour)
        .child(text)
        .into_any_element()
}

fn render_searching(p: &Palette) -> AnyElement {
    h_flex()
        .id("inside-searching")
        .test_support()
        .role(Role::ProgressIndicator)
        .aria_label("Searching messages")
        .pl(px(LEADING))
        .pt(px(4.))
        .pb(px(6.))
        .gap(px(8.))
        .items_center()
        .text_size(px(style::size::SIDEBAR_PREVIEW))
        .text_color(p.secondary)
        .child(Spinner::new().color(p.secondary).with_size(px(11.)))
        .child("Searching messages")
        .into_any_element()
}
