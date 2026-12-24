// The quilt as it hangs: how many squares are on, the switch between the two
// quilts and Share over it, and beside it the swing tag, on a thread from the
// square it's about.
use super::words::{button, heading, line};
use super::{paint, Place, QuiltView, EDGE, MUTED, QUILT};
use crate::highlights::tipped;
use gpui_kit::component::{h_flex, v_flex};
use gpui_kit::prelude::*;
use gpui_kit::*;
use std::time::Instant;
use threadbear_core::quilt::{self as rules, SQUARES};

/// Over the quilt, in points of the mockup's window.
pub(super) const HEADER: f32 = 64.;
/// How far a tag goes from the quilt's edge: the gap, then itself.
const TAG_GAP: f32 = 27.;
const TAG: f32 = 212.;
pub(super) const REACH: f32 = TAG_GAP + TAG;
/// In from the tag's edge to the middle of its hole.
const HOLE: f32 = 15.;

const CLOTH: u32 = 0xefe2bd;
const INK: u32 = 0x2b241a;
const FADED_INK: u32 = 0x5b4e38;
const DONE: u32 = 0x2d8a3c;

/// The tag, on its way between squares.
pub(super) struct Tag {
    pub(super) square: usize,
    /// How far down the quilt it is, in squares.
    down: f32,
    /// When it went on this square, and when it came up on this side.
    since: Instant,
    came: Instant,
}

impl QuiltView {
    /// Takes the tag to the square it's for: along the side it's on, or up
    /// again on the other. Whether it's still moving.
    pub(super) fn move_tag(&mut self, now: Instant, still: bool) -> bool {
        let square = self.tagged();
        let place = rules::on_quilt(square);
        let to = rules::place(place).1 + 0.5;
        let on_left = |square| rules::tag_on_left(rules::on_quilt(square));
        let same_side = |tag: &&mut Tag| {
            rules::quilt_of(tag.square) == self.which && on_left(tag.square) == on_left(square)
        };
        let Some(tag) = self.tag.as_mut().filter(same_side) else {
            self.tag = Some(Tag {
                square,
                down: to,
                since: now,
                came: now,
            });
            return !still;
        };
        if tag.square != square {
            tag.square = square;
            tag.since = now;
        }
        let since = now.duration_since(self.last_frame).as_secs_f32().min(0.1);
        let left = to - tag.down;
        if left.abs() < 0.002 || still {
            tag.down = to;
        } else {
            tag.down += left * (1. - (-since * 15.).exp());
        }
        !still && now.duration_since(tag.since).as_secs_f32() < rules::TAG_STILL
    }

    /// The tag and its thread.
    pub(super) fn tag(&self, now: Instant, still: bool, place: &Place) -> Option<Div> {
        let tag = self.tag.as_ref()?;
        let since = |at: Instant| {
            if still || self.held_at.is_some() {
                9.
            } else {
                now.duration_since(at).as_secs_f32()
            }
        };
        let on = rules::tag_in(since(tag.came));
        let k = place.k;
        // Its words stay big enough to read in a small window.
        let wide = (TAG * k).max(160.);
        let on_left = rules::tag_on_left(rules::on_quilt(tag.square));
        let quilt_edge = if on_left {
            place.left - EDGE * k
        } else {
            place.left + (QUILT + EDGE) * k
        };
        let out = if on_left { -1. } else { 1. };
        // Comes out from behind the quilt's edge.
        let near = quilt_edge + out * (TAG_GAP * k - (1. - on) * 18. * k);
        let left = if on_left { near - wide } else { near };
        let down = place.top + tag.down * place.square;
        let (col, row) = rules::place(rules::on_quilt(tag.square));
        let from = point(px(near + out * HOLE * k), px(down));
        let to = point(
            px(place.left + (col + if on_left { -0.01 } else { 1.01 }) * place.square),
            px(place.top + (row + 0.5) * place.square),
        );
        let sag = rules::thread_sag(since(tag.since)) * place.square;
        let room = 200. * k.max(0.8);
        let words = self.tag_words(tag.square, on_left, k);
        Some(
            div()
                .absolute()
                .top_0()
                .left_0()
                .size_full()
                .child(
                    div()
                        .absolute()
                        .left(px(left))
                        .top(px(down - room / 2.))
                        .w(px(wide))
                        .h(px(room))
                        .flex()
                        .items_center()
                        .opacity(on)
                        .child(words),
                )
                .child(
                    canvas(
                        |_, _, _| {},
                        move |_, _, window, _| {
                            paint::tag_thread(from, to, sag, (2.2 * k).max(1.6), on, window)
                        },
                    )
                    .absolute()
                    .top_0()
                    .left_0()
                    .size_full(),
                ),
        )
    }

    fn tag_words(&self, square: usize, hole_on_right: bool, k: f32) -> impl IntoElement {
        let design = rules::DESIGNS[square];
        let sewn = self.quilt.sewn_on(self.which, &self.played)[rules::on_quilt(square)];
        let progress = self.quilt.squares[square]
            .progress
            .filter(|p| p.of > 0 && !sewn);
        let foot = |words: String| {
            div()
                .mt(px(5. * k))
                .text_size(px((10.5 * k).max(10.5)))
                .font_weight(FontWeight::SEMIBOLD)
                .child(words)
        };
        let (hole_side, far_side) = (px(28. * k), px(14. * k));
        let words = v_flex()
            .child(
                div()
                    .text_size(px((15. * k).max(13.)))
                    .line_height(relative(1.2))
                    .font_weight(FontWeight::BOLD)
                    .child(design.name),
            )
            .child(
                div()
                    .mt(px(2. * k))
                    .text_size(px((11.5 * k).max(11.)))
                    .line_height(relative(1.35))
                    .text_color(rgb(FADED_INK))
                    .child(design.how),
            )
            .children(progress.map(|p| {
                let (have, of) = (rules::with_commas(p.have), rules::with_commas(p.of));
                v_flex()
                    .child(
                        div()
                            .mt(px(9. * k))
                            .w_full()
                            .h(px((5. * k).max(4.)))
                            .rounded_full()
                            .bg(rgba(0x00000026))
                            .child(
                                div()
                                    .h_full()
                                    .w(relative(p.part().max(0.03)))
                                    .rounded_full()
                                    .bg(rgb(DONE)),
                            ),
                    )
                    .child(foot(format!("{have} of {of}")))
            }))
            .when(sewn, |s| {
                s.child(foot("Sewn on".to_owned()).text_color(rgb(DONE)))
            });
        div()
            .id("quilt-tag")
            .relative()
            .w_full()
            .py(px(12. * k))
            .when(hole_on_right, |s| s.pl(far_side).pr(hole_side))
            .when(!hole_on_right, |s| s.pl(hole_side).pr(far_side))
            .rounded(px(9. * k))
            .bg(rgb(CLOTH))
            .shadow_lg()
            .text_color(rgb(INK))
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .child(words)
    }

    /// Over the quilt: how many are on it, which quilt it is, and Share.
    pub(super) fn header(&self, t: f32, place: &Place, cx: &mut Context<Self>) -> impl IntoElement {
        // It stays put while the quilts turn.
        let since = if cx.reduce_motion() || self.turned.is_some() {
            9.
        } else {
            t
        };
        let k = place.k;
        let sewn = self.quilt.sewn_on(self.which, &self.played);
        let count = sewn.iter().filter(|on| **on).count();
        let share = (count > 0).then(|| {
            button("quilt-to-share", "Share", "Share your quilt", true)
                .on_click(cx.listener(|this, _, _, cx| this.share(cx)))
        });
        div()
            .id("quilt-header")
            .absolute()
            .left(px(place.left - EDGE * k))
            .top(px(place.top - EDGE * k - 14. * k - 36.))
            .w(px((QUILT + 2. * EDGE) * k))
            .h(px(36.))
            .text_color(rgb(super::WHITE))
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .child(
                line(since, 0, 0., k).child(
                    h_flex()
                        .h(px(36.))
                        .justify_between()
                        .child(
                            h_flex()
                                .items_baseline()
                                .gap(px(8.))
                                .child(heading(format!("{count} of {SQUARES}"), 25., k.max(0.8)))
                                .when(k > 0.8, |s| {
                                    s.child(
                                        div()
                                            .text_size(px(12. * k))
                                            .text_color(rgb(MUTED))
                                            .child("sewn on"),
                                    )
                                }),
                        )
                        .child(
                            h_flex()
                                .gap(px(12.))
                                .children(self.which_quilt(cx))
                                .children(share),
                        ),
                ),
            )
    }

    /// The switch between the two quilts.
    fn which_quilt(&self, cx: &mut Context<Self>) -> Option<Div> {
        if self.quilt.quilts() < 2 {
            return None;
        }
        let choices = [
            ("quilt-first", "First quilt", "Your first quilt"),
            ("quilt-second", "Second quilt", "Your second quilt"),
        ];
        let choices = choices
            .into_iter()
            .enumerate()
            .map(|(quilt, (id, label, tip))| {
                let on = quilt == self.which;
                tipped(
                    div()
                        .id(id)
                        .h(px(30.))
                        .px(px(12.))
                        .flex()
                        .items_center()
                        .rounded(px(7.))
                        .text_size(px(13.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .whitespace_nowrap()
                        .text_color(if on { white() } else { rgb(MUTED).into() })
                        .when(on, |s| s.bg(rgb(0x3a3a3d)))
                        .when(!on, |s| s.cursor_pointer().hover(|s| s.text_color(white())))
                        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                        .child(label),
                    tip,
                )
                .on_click(cx.listener(move |this, _, _, cx| this.turn_to(quilt, cx)))
            });
        Some(
            h_flex()
                .p(px(3.))
                .gap(px(3.))
                .rounded(px(9.))
                .bg(rgb(0x1d1e1f))
                .children(choices),
        )
    }
}
