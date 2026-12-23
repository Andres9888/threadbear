// A thread dragged to a place in the sidebar's Starred section: its row lifts
// under the pointer, a dashed slot opens where it'll go, and letting go puts
// it there. One from another section is starred by it. It's the same drag that
// takes a thread into a message (row_swipe.rs): out of the section it's that
// again, and Escape or leaving the app lets go of it with nothing changed.
//
// A place is a star time between its neighbours' (threadbear_core::star_order).
use crate::app::Threadbear;
use crate::now_ms;
use crate::sidebar::{Palette, CORNER};
use crate::style::{self, px};
use gpui_kit::component::{h_flex, v_flex, ActiveTheme as _, StyledExt as _};
use gpui_kit::prelude::*;
use gpui_kit::*;
use serde_json::json;
use threadbear_core::inbox::{iso_time, parse_ms};
use threadbear_core::sidebar::RowLook;
use threadbear_core::star_order;

/// Past the last starred row, and still over the section.
const FOOT: f32 = 6.;

/// The drag while it's over Starred.
pub(crate) struct StarDrag {
    pub(crate) id: String,
    /// Its place among the other starred threads.
    pub(crate) index: usize,
    /// Its row's height, for the slot.
    height: f32,
    /// Escape, only while there's a slot open.
    _escape: Subscription,
}

impl Threadbear {
    /// The starred threads as listed, or none while the section can't take a
    /// drop: folded, or the list searched.
    fn starred_in_order(&self, cx: &App) -> Vec<String> {
        if self.folded.contains("starred") || !self.search.read(cx).value().trim().is_empty() {
            return vec![];
        }
        self.shown_sections(cx, now_ms())
            .iter()
            .find(|s| s.key == "starred")
            .map(|s| s.rows.iter().map(|t| t.id.clone()).collect())
            .unwrap_or_default()
    }

    /// Whether this thread's row can be given a place: a row of its own (not
    /// one nested under its starter) for a thread on this machine, as another
    /// runner's star time can't be set from here.
    fn can_place(&self, id: &str, cx: &App) -> bool {
        self.threads.get(id).is_some_and(|t| !t.is_remote())
            && self
                .shown_sections(cx, now_ms())
                .iter()
                .any(|s| s.key != "archived" && s.rows.iter().any(|t| t.id == id))
    }

    /// The pointer moved with a thread's row in hand.
    pub(crate) fn star_drag_moved(&mut self, id: &str, at: Point<Pixels>, cx: &mut Context<Self>) {
        let index = self.star_slot_under(id, at, cx);
        if index == self.sidebar.star_drag.as_ref().map(|d| d.index) {
            return;
        }
        match (index, self.sidebar.star_drag.as_mut()) {
            (Some(index), Some(drag)) => drag.index = index,
            (Some(index), None) => {
                let height = self
                    .sidebar
                    .motion
                    .placed(id)
                    .map_or(f32::from(px(50.)), |(_, height)| height);
                let app = cx.entity().downgrade();
                let escape = cx.intercept_keystrokes(move |event, window, cx| {
                    if event.keystroke.key != "escape" {
                        return;
                    }
                    app.update(cx, |this, cx| this.cancel_star_drag(cx)).ok();
                    cx.stop_active_drag(window);
                    cx.stop_propagation();
                });
                self.sidebar.star_drag = Some(StarDrag {
                    id: id.to_owned(),
                    index,
                    height,
                    _escape: escape,
                });
            }
            (None, _) => self.sidebar.star_drag = None,
        }
        self.notify_threads_panel(cx);
        cx.notify();
    }

    /// The place in Starred under the pointer, if it's over the section.
    fn star_slot_under(&self, id: &str, at: Point<Pixels>, cx: &App) -> Option<usize> {
        if !self.sidebar.scroll.bounds().contains(&at) || !self.can_place(id, cx) {
            return None;
        }
        let motion = &self.sidebar.motion;
        let y = f32::from(at.y) - motion.list_top();
        let (top, _) = motion.placed("heading:starred")?;
        let starred = self.starred_in_order(cx);
        let foot = starred
            .iter()
            .map(String::as_str)
            .chain([SLOT_KEY])
            .filter_map(|key| motion.placed(key))
            .map(|(top, height)| top + height)
            .fold(None, |a: Option<f32>, b| Some(a.map_or(b, |a| a.max(b))))?;
        if y < top || y > foot + FOOT {
            return None;
        }
        let rows: Vec<(f32, f32)> = starred
            .iter()
            .filter(|other| *other != id)
            .filter_map(|other| motion.placed(other))
            .collect();
        Some(star_order::slot_at(&rows, y))
    }

    /// The button came up: puts the thread where the slot is. Says whether
    /// there was one.
    pub(crate) fn star_drag_dropped(&mut self, cx: &mut Context<Self>) -> bool {
        let Some(drag) = self.sidebar.star_drag.take() else {
            return false;
        };
        self.notify_threads_panel(cx);
        cx.notify();
        let starred = self.starred_in_order(cx);
        if starred.iter().position(|id| *id == drag.id) == Some(drag.index) {
            return true;
        }
        let others: Vec<(&str, i64)> = starred
            .iter()
            .filter(|id| **id != drag.id)
            .map(|id| {
                let at = self.threads.get(id).and_then(|t| t.starred_at.as_deref());
                (id.as_str(), at.and_then(parse_ms).unwrap_or(0))
            })
            .collect();
        for (id, at) in star_order::place(&others, &drag.id, drag.index, now_ms()) {
            if self.threads.get(id).is_none_or(|t| t.is_remote()) {
                continue;
            }
            let at = iso_time(at);
            let params = json!({ "starred": true, "starredAt": at });
            self.update_thread(id, move |t| t.starred_at = Some(at), params, cx);
        }
        true
    }

    /// Lets go of the drag where it is, changing nothing.
    pub(crate) fn cancel_star_drag(&mut self, cx: &mut Context<Self>) {
        if self.sidebar.star_drag.take().is_some() {
            self.sidebar.gestures.forget_press();
            self.notify_threads_panel(cx);
            cx.notify();
        }
    }

    /// The dashed slot, the row's own height so nothing shifts as it lands.
    pub(crate) fn render_star_slot(&self, p: &Palette) -> AnyElement {
        let height = self.sidebar.star_drag.as_ref().map_or(0., |d| d.height);
        div()
            .w_full()
            .h(gpui_kit::px(height))
            .p(px(2.))
            .child(
                div()
                    .size_full()
                    .rounded(px(CORNER))
                    .border_1()
                    .border_dashed()
                    .border_color(p.accent.opacity(0.55))
                    .bg(p.accent.opacity(0.09)),
            )
            .into_any_element()
    }

    /// The lifted row under the pointer while it's over Starred, its words as
    /// the row in the list has them (sidebar.rs).
    pub(crate) fn render_star_card(&self, cx: &App) -> Option<AnyElement> {
        let drag = self.sidebar.star_drag.as_ref()?;
        let t = self.threads.get(&drag.id)?;
        let p = crate::sidebar::palette(cx);
        let emphasised = RowLook::of(t, None).emphasised;
        let title = if t.title.is_empty() {
            "Untitled".to_owned()
        } else {
            t.title.clone()
        };
        Some(
            h_flex()
                .w(gpui_kit::px(self.sidebar.gestures.row_width()))
                .h(gpui_kit::px(drag.height))
                .pl(px(crate::sidebar::LEADING))
                .pr(px(crate::sidebar::TRAILING))
                .gap(px(10.))
                .items_center()
                .rounded(px(CORNER))
                .bg(cx.theme().background)
                .border_1()
                .border_color(style::primary_opacity(cx, 0.16))
                .shadow_lg()
                .child(self.mini_tile(t, crate::sidebar::TILE, cx))
                .child(
                    v_flex()
                        .flex_1()
                        .min_w_0()
                        .gap(px(if style::compact() { 1. } else { 3. }))
                        .child(
                            div()
                                .truncate()
                                .text_size(px(style::size::SIDEBAR_TITLE))
                                .line_height(px(17.))
                                .when(emphasised, |s| s.font_semibold())
                                .text_color(p.fg)
                                .child(title),
                        )
                        .child(
                            div()
                                .truncate()
                                .text_size(px(style::size::SIDEBAR_META + 1.))
                                .line_height(px(15.))
                                .text_color(p.secondary)
                                .child(t.place()),
                        ),
                )
                .into_any_element(),
        )
    }
}

/// The slot's key in the list while the thread in hand is still listed in
/// another section. A starred one's slot goes by its own id, so it glides.
pub(crate) const SLOT_KEY: &str = "star-slot";
