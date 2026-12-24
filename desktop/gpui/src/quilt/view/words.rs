// The words beside the quilt as a new square's sewn on, and the buttons.
use super::{QuiltView, BLUE, MUTED};
use crate::highlights::tipped;
use gpui_kit::component::{h_flex, v_flex};
use gpui_kit::prelude::*;
use gpui_kit::*;
use threadbear_core::quilt::{self as rules, beat};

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
}

pub(super) fn heading(text: String, size: f32, k: f32) -> Div {
    div()
        .text_size(px(size * k))
        .line_height(px(size * 1.1 * k))
        .font_weight(FontWeight::BOLD)
        .whitespace_nowrap()
        .child(text)
}

/// A line of the words, on its way up into place: the `nth` of them, `above`
/// points under the last.
pub(super) fn line(since: f32, nth: usize, above: f32, k: f32) -> Div {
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
