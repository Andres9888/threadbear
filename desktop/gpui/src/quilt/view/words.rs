// The words beside the quilt: what a new square's for, what's left to earn,
// and the two small quilts to turn between.
use super::{QuiltView, BLUE, GREEN, MUTED};
use crate::highlights::tipped;
use crate::quilt::art::SMALL_BINDING;
use gpui_kit::component::{h_flex, v_flex};
use gpui_kit::prelude::*;
use gpui_kit::*;
use threadbear_core::quilt::{self as rules, beat, SQUARES};

/// A square of a small quilt, in points of the mockup's window.
const LITTLE: f32 = 22.;

impl QuiltView {
    /// The words beside the quilt once the thread's tight, and on the last
    /// square to go on, the buttons.
    pub(super) fn celebration_words(
        &self,
        square: usize,
        t: f32,
        k: f32,
        last: bool,
        cx: &mut Context<Self>,
    ) -> Div {
        let since = if cx.reduce_motion() {
            9.
        } else {
            t - beat::TIGHT
        };
        let stats = self.quilt.stats;
        let stat = |n: u64, what: &'static str| {
            (n > 1).then(|| {
                v_flex()
                    .child(
                        div()
                            .text_size(px(24. * k))
                            .line_height(px(30. * k))
                            .font_weight(FontWeight::BOLD)
                            .child(rules::with_commas(n)),
                    )
                    .child(
                        div()
                            .text_size(px(13. * k))
                            .text_color(rgb(MUTED))
                            .child(what),
                    )
            })
        };
        let buttons = h_flex()
            .gap(px(10.))
            .child(
                button("quilt-to-share", "Share", "Share your quilt", true)
                    .on_click(cx.listener(|this, _, _, cx| this.share(cx))),
            )
            .child(
                button("quilt-to-hanging", "My quilt", "See every square", false)
                    .on_click(cx.listener(|this, _, _, cx| this.hang(cx))),
            );
        let Some(threads) = rules::count_of(square) else {
            let design = rules::DESIGNS[square];
            return v_flex()
                .child(line(since, 0, 0., k).child(heading(
                    design.name.to_owned(),
                    44. * rules::heading_scale(since),
                    k,
                )))
                .child(
                    line(since, 1, 10., k)
                        .text_size(px(16. * k))
                        .text_color(rgb(MUTED))
                        .child(design.how),
                )
                .when(last, |s| s.child(line(since, 2, 28., k).child(buttons)));
        };
        v_flex()
            .child(line(since, 0, 0., k).child(heading(
                format!("{} threads", rules::with_commas(threads)),
                44. * rules::heading_scale(since),
                k,
            )))
            .child(
                line(since, 1, 10., k)
                    .text_size(px(16. * k))
                    .text_color(rgb(MUTED))
                    .child(rules::line_for(threads)),
            )
            .child(
                line(since, 2, 26., k).child(
                    h_flex()
                        .gap(px(30. * k))
                        .children(stat(stats.days_in_a_row, "days in a row"))
                        .children(stat(stats.most_in_a_day, "in one day"))
                        .children(stat(stats.agents, "different agents")),
                ),
            )
            .when(last, |s| s.child(line(since, 3, 28., k).child(buttons)))
    }

    pub(super) fn hanging_words(&self, t: f32, k: f32, cx: &mut Context<Self>) -> Div {
        if let Some(square) = self.pointed() {
            let design = rules::DESIGNS[square];
            let progress = self.quilt.squares[square].progress;
            return v_flex()
                .child(heading(design.name.to_owned(), 34., k))
                .child(
                    div()
                        .mt(px(8. * k))
                        .text_size(px(16. * k))
                        .text_color(rgb(MUTED))
                        .child(design.how),
                )
                .children(progress.filter(|p| p.of > 0).map(|p| {
                    let part = (p.have as f32 / p.of as f32).clamp(0., 1.);
                    div()
                        .mt(px(16. * k))
                        .w(px(240. * k))
                        .h(px(4. * k))
                        .rounded_full()
                        .bg(rgb(0x444444))
                        .child(
                            div()
                                .h_full()
                                .w(relative(part))
                                .rounded_full()
                                .bg(rgb(GREEN)),
                        )
                }));
        }
        let since = if cx.reduce_motion() { 9. } else { t };
        let left: Vec<usize> = rules::squares_of(self.which)
            .filter(|i| !self.quilt.is_earned(*i))
            .collect();
        // A nearly empty quilt's list is close to as tall as the quilt.
        let (gap, tall) = if left.len() > 8 {
            (5., 18.)
        } else {
            (13., 23.)
        };
        let rows = left.iter().map(|i| {
            let so_far = self.quilt.squares[*i].progress;
            h_flex()
                .justify_between()
                .text_size(px(14. * k))
                .line_height(px(tall * k))
                .child(
                    div()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(rules::DESIGNS[*i].how),
                )
                .children(so_far.map(|p| {
                    div()
                        .text_color(rgb(MUTED))
                        .child(format!("{} so far", rules::with_commas(p.have)))
                }))
        });
        let count = self.quilt.earned_on(self.which);
        v_flex()
            .child(line(since, 0, 0., k).child(heading(format!("{count} of {SQUARES}"), 38., k)))
            .child(
                line(since, 1, 20., k)
                    .w(px(340. * k))
                    .child(v_flex().gap(px(gap * k)).children(rows)),
            )
            .when(count > 0, |s| {
                s.child(
                    line(since, 2, 28., k).child(
                        h_flex().child(
                            button("quilt-to-share", "Share", "Share your quilt", true)
                                .on_click(cx.listener(|this, _, _, cx| this.share(cx))),
                        ),
                    ),
                )
            })
            .children(self.little_quilts(k, cx))
    }

    /// Both quilts, small, to turn to the other by.
    fn little_quilts(&self, k: f32, cx: &mut Context<Self>) -> Option<Div> {
        if self.quilt.quilts() < 2 {
            return None;
        }
        // They stay put while the words change.
        let since = if self.turned.is_some() || cx.reduce_motion() {
            9.
        } else {
            self.seconds(std::time::Instant::now())
        };
        let across = LITTLE * (rules::SIDE as f32 + 2. * SMALL_BINDING) * k;
        let drawn = [&self.up, &self.other];
        let quilts = (0..self.quilt.quilts()).map(|quilt| {
            let on = quilt == self.which;
            let small = drawn
                .into_iter()
                .flatten()
                .find(|p| p.quilt == quilt)
                .map(|p| p.sprites.small.clone());
            let (id, tip) = [
                ("quilt-first", "Your first quilt"),
                ("quilt-second", "Your second quilt"),
            ][quilt];
            tipped(
                div()
                    .id(id)
                    .p(px(5. * k))
                    .rounded(px(9. * k))
                    .border_2()
                    .border_color(if on { rgb(BLUE) } else { rgba(0) })
                    .when(!on, |s| {
                        s.opacity(0.55).cursor_pointer().hover(|s| s.opacity(0.85))
                    })
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .child(
                        div()
                            .size(px(across))
                            .children(small.map(|small| img(small).size_full())),
                    ),
                tip,
            )
            .on_click(cx.listener(move |this, _, _, cx| this.turn_to(quilt, cx)))
        });
        Some(line(since, 3, 24., k).child(h_flex().gap(px(16. * k)).children(quilts)))
    }
}

fn heading(text: String, size: f32, k: f32) -> Div {
    div()
        .text_size(px(size * k))
        .line_height(px(size * 1.1 * k))
        .font_weight(FontWeight::BOLD)
        .whitespace_nowrap()
        .child(text)
}

/// A line of the words, on its way up into place: the `nth` of them, `above`
/// points under the last.
fn line(since: f32, nth: usize, above: f32, k: f32) -> Div {
    let on = rules::line_in(since, nth);
    div()
        .mt(px(above * k))
        .relative()
        .top(px((1. - on) * 14. * k))
        .opacity(rules::along(since - nth as f32 * 0.08, 0., 0.3))
}

pub(super) fn button(
    id: &'static str,
    label: &'static str,
    tip: &'static str,
    main: bool,
) -> gpui_kit::base::ObservedElement<Stateful<Div>> {
    let fill: Hsla = if main { rgb(BLUE) } else { rgb(0x3a3a3d) }.into();
    let lit = Hsla {
        l: (fill.l * 1.15).min(1.),
        ..fill
    };
    tipped(
        div()
            .id(id)
            .h(px(36.))
            .px(px(18.))
            .flex()
            .items_center()
            .rounded(px(9.))
            .bg(fill)
            .hover(move |s| s.bg(lit))
            .active(|s| s.opacity(0.8))
            .cursor_pointer()
            .text_size(px(14.))
            .text_color(white())
            .font_weight(FontWeight::SEMIBOLD)
            .whitespace_nowrap()
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .child(label),
        tip,
    )
}
