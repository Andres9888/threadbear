// A plugin's screenshots, on its page (docs/protocol/plugins.md, "The page"):
// one big, and the rest small under it to swap in. They're files a repo or an
// agent can write, so they're read and decoded the guarded way a project's
// icon is (fit_picture.rs), and what they show is only ever its author's.
use super::Pick;
use crate::app::Threadbear;
use crate::fit_picture::shot_source;
use crate::sidebar::tipped;
use crate::style::{self, px};
use crate::viewer::{self, Place, Places};
use gpui_kit::component::{h_flex, v_flex};
use gpui_kit::prelude::*;
use gpui_kit::*;
use threadbear_core::plugins_page::{pictures_ratio, Picture};
use threadbear_core::reducer::ImageRef;

/// The longest side one is drawn at, in points, which it's shrunk to first:
/// the page's column, and a small one that's cut to fill its box.
const BIG: f32 = 708.;
const SMALL: f32 = 360.;
/// A third of the column, less the gaps.
const SMALL_WIDTH: f32 = 228.;

impl Threadbear {
    pub(super) fn render_plugin_pictures(
        &self,
        pick: &Pick,
        of: &[Picture],
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        let at = self.plugins_page.big_picture(pick, of.len());
        let shown = of.get(at)?;
        let ratio = pictures_ratio(of);
        // By its file, so one plugin's never carries on as another's.
        let id = |size: &str, p: &Picture| SharedString::from(format!("plugin {size} {}", p.path));
        let edge = style::card_border(cx);
        let ink = style::secondary_text(cx);
        let place = Place::default();
        let (places, images) = (
            Places::only(at, place.clone()),
            of.iter()
                .map(|p| ImageRef::new(&p.path, ""))
                .collect::<Vec<_>>(),
        );
        let big = tipped!(
            div()
                .relative()
                .w_full()
                .aspect_ratio(ratio)
                .rounded(px(12.))
                .bg(style::card_background(cx))
                .cursor_pointer(),
            "plugin-picture",
            viewer::TILE_TIP
        )
        .on_click(move |_, window, cx| {
            let (places, images) = (places.clone(), images.clone());
            window.defer(cx, move |window, cx| {
                viewer::open_from_tile(&images, at, &places, None, window, cx)
            });
        })
        .child(
            img(shot_source(&shown.path, BIG))
                .id(id("big", shown))
                .absolute()
                .inset_0()
                .size_full()
                .rounded(px(12.))
                .object_fit(ObjectFit::Contain)
                .with_fallback(move || {
                    div()
                        .size_full()
                        .flex()
                        .items_center()
                        .justify_center()
                        .text_size(px(style::size::LABEL))
                        .text_color(ink)
                        .child("This picture can't be shown")
                        .into_any_element()
                }),
        )
        .child(place.tracker())
        // Over the picture, so a light one has an edge on a light page.
        .child(
            div()
                .absolute()
                .inset_0()
                .rounded(px(12.))
                .border_1()
                .border_color(edge),
        );
        let small = (of.len() > 1).then(|| {
            h_flex()
                .w_full()
                .pt(px(4.))
                .gap(px(12.))
                .items_start()
                .justify_center()
                .children(of.iter().enumerate().map(|(i, p)| {
                    let edge = if i == at {
                        style::control_accent(cx)
                    } else {
                        edge
                    };
                    let pick = pick.clone();
                    tipped!(
                        div()
                            .relative()
                            .overflow_hidden()
                            .flex_1()
                            .min_w_0()
                            .max_w(px(SMALL_WIDTH))
                            .aspect_ratio(ratio)
                            .rounded(px(9.))
                            .border_2()
                            .border_color(edge)
                            .bg(style::card_background(cx))
                            .cursor_pointer(),
                        ("plugin-picture-small", i),
                        format!("Show \u{201C}{}\u{201D}", p.text),
                        Role::Tab
                    )
                    .aria_selected(i == at)
                    .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
                        this.plugins_page.picture = Some((pick.clone(), i));
                        cx.notify();
                    }))
                    .child(
                        img(shot_source(&p.path, SMALL))
                            .id(id("small", p))
                            .absolute()
                            .inset_0()
                            .size_full()
                            .rounded(px(7.))
                            .object_fit(ObjectFit::Cover),
                    )
                }))
        });
        Some(
            v_flex()
                .w_full()
                .pt(px(4.))
                .gap(px(8.))
                .child(big)
                .child(
                    div()
                        .text_center()
                        .text_size(px(style::size::LABEL))
                        .line_height(px(18.))
                        .text_color(ink)
                        .child(shown.text.clone()),
                )
                .children(small)
                .into_any_element(),
        )
    }
}
