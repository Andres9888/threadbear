// How a plugin looks on the Plugins page and on the sheet you approve: its
// tile, the picture of it in a thread, and a line of what it can do.
//
// The picture is for one with no screenshots (pictures.rs), drawn from its own
// made-up rows (docs/protocol/plugins.md, "The page"), never from a run of
// it: nothing on the page has run any of the plugin.
use crate::icons;
use crate::sidebar::icon;
use crate::style::{self, px};
use gpui_kit::component::{h_flex, v_flex, ActiveTheme as _, Icon, Sizable as _, StyledExt as _};
use gpui_kit::prelude::*;
use gpui_kit::*;
use threadbear_core::highlights::PanelItem;
use threadbear_core::plugins_page::{
    self as rules, Line, Mark, Section, Sketch, SketchPanel, Tile, Tint,
};

/// What the page's words are drawn in.
const TEXT: f32 = 13.;
const TEXT_LINE: f32 = 19.;
const SKETCH_HEIGHT: f32 = 300.;

/// White reads on all of them, in the light look too.
fn tint(of: Tint) -> Hsla {
    rgb(match of {
        Tint::Blue => 0x2f5d8c,
        Tint::Green => 0x3d6b52,
        Tint::Orange => 0x8f5a2b,
        Tint::Pink => 0x8a3d63,
        Tint::Purple => 0x5f4a8f,
        Tint::Red => 0x8c3f3f,
        Tint::Teal => 0x2f6b70,
        Tint::Grey => 0x55585e,
    })
    .into()
}

/// A symbol a plugin named, or `plain` for one this app hasn't got.
fn named(symbol: &str, plain: &'static str) -> Icon {
    icons::try_symbol(symbol)
        .or_else(|| icons::try_symbol(symbol.trim_end_matches(".fill")))
        .unwrap_or_else(|| icons::symbol(plain))
}

pub(super) fn tile(of: &Tile, size: f32) -> Div {
    div()
        .flex_none()
        .size(px(size))
        .rounded(px(size * 0.24))
        .bg(tint(of.tint))
        .flex()
        .items_center()
        .justify_center()
        .child(
            named(&of.icon, "shippingbox")
                .with_size(px(size * 0.5))
                .text_color(white()),
        )
}

pub(super) fn quiet(cx: &App) -> Div {
    div()
        .text_size(px(style::size::LABEL))
        .line_height(px(18.))
        .text_color(style::secondary_text(cx))
}

pub(super) fn heading(title: impl Into<SharedString>) -> Div {
    div()
        .pb(px(6.))
        .text_size(px(14.))
        .line_height(px(20.))
        .font_semibold()
        .child(title.into())
}

/// A box for what wants something of you.
pub(super) fn card(cx: &App) -> Div {
    v_flex()
        .w_full()
        .px(px(14.))
        .py(px(12.))
        .gap(px(10.))
        .rounded(px(10.))
        .bg(style::card_background(cx))
        .border_1()
        .border_color(style::card_border(cx))
        .text_size(px(TEXT))
        .line_height(px(TEXT_LINE))
}

/// Something wrong, or the runner's own words for why not.
pub(super) fn problem_line(words: &str, cx: &App) -> AnyElement {
    let color = style::needs_you_text(cx);
    h_flex()
        .items_start()
        .gap(px(6.))
        .text_size(px(style::size::LABEL))
        .line_height(px(18.))
        .text_color(color)
        .child(
            div()
                .flex_none()
                .pt(px(2.))
                .child(icon("exclamationmark.triangle", 13., color)),
        )
        .child(div().min_w_0().child(rules::message(words)))
        .into_any_element()
}

pub(super) fn full_access_box(why: &[String], cx: &App) -> AnyElement {
    v_flex()
        .px(px(14.))
        .py(px(10.))
        .gap(px(4.))
        .rounded(px(8.))
        .bg(style::warning_fill(cx))
        .border_1()
        .border_color(style::needs_you_text(cx).opacity(0.35))
        .text_size(px(TEXT))
        .line_height(px(TEXT_LINE))
        .child(div().font_semibold().child(rules::FULL_ACCESS))
        .children(why.iter().map(|w| div().child(w.clone())))
        .into_any_element()
}

// ------------------------------------------------------- what it can do

pub(super) fn section(s: &Section, cx: &App) -> AnyElement {
    v_flex()
        .w_full()
        .child(heading(s.title.clone()))
        .children(s.lines.iter().map(|l| section_line(l, cx)))
        .children(s.notes.iter().map(|n| quiet(cx).pt(px(4.)).child(*n)))
        .into_any_element()
}

/// Its icon, its words, its code under them in a box, and a note under that.
/// All of it wraps and none of it is ever cut.
pub(super) fn section_line(l: &Line, cx: &App) -> AnyElement {
    let theme = cx.theme();
    let color = if l.new {
        style::added_text(cx)
    } else {
        style::label_text(cx)
    };
    let mut text = String::new();
    let mut runs: Vec<TextRun> = Vec::new();
    let mut add = |words: &str, face: Font| {
        let words = if text.is_empty() {
            words.to_owned()
        } else {
            format!(" {words}")
        };
        text.push_str(&words);
        runs.push(TextRun {
            len: words.len(),
            font: face,
            color,
            background_color: None,
            underline: None,
            strikethrough: None,
        });
    };
    let base = font(theme.font_family.clone());
    if !l.text.is_empty() {
        add(&l.text, base.clone());
    }
    if let Some(strong) = &l.strong {
        add(strong, base.bold());
    }
    let mark = if l.new { Some("plus") } else { l.icon };
    let ink = if l.new {
        color
    } else {
        style::secondary_text(cx)
    };
    h_flex()
        .w_full()
        .items_start()
        .gap(px(10.))
        .py(px(5.))
        .text_size(px(TEXT))
        .line_height(px(TEXT_LINE))
        .child(
            div()
                .flex_none()
                .w(px(16.))
                .pt(px(2.))
                .children(mark.map(|m| icon(m, 15., ink))),
        )
        .child(
            v_flex()
                .flex_1()
                .min_w_0()
                .child(StyledText::new(text).with_runs(runs))
                .children(l.code.as_ref().map(|c| code(c, l.block, cx)))
                .children(l.note.clone().map(|n| quiet(cx).child(n))),
        )
        .into_any_element()
}

/// A command, host or page hugs its words. A message has the whole width, so
/// it's plain where it ends.
fn code(words: &str, block: bool, cx: &App) -> Div {
    let words = div()
        .min_w_0()
        .rounded(px(4.))
        .bg(style::code_background(cx))
        .font_family(cx.theme().mono_font_family.clone())
        .text_size(px(12.))
        .line_height(px(18.))
        .child(words.to_owned());
    h_flex().w_full().pt(px(2.)).child(if block {
        words.flex_1().px(px(10.)).py(px(7.))
    } else {
        words.px(px(5.))
    })
}

/// "It can't", under what it can.
pub(super) fn cannot_line(words: &str, notes: &[&'static str], cx: &App) -> AnyElement {
    let ink = style::secondary_text(cx);
    h_flex()
        .w_full()
        .items_start()
        .gap(px(10.))
        .py(px(5.))
        .child(
            div()
                .flex_none()
                .w(px(16.))
                .pt(px(2.))
                .child(icon("lock", 14., ink)),
        )
        .child(
            v_flex()
                .flex_1()
                .min_w_0()
                .gap(px(4.))
                .child(quiet(cx).child(words.to_owned()))
                .children(notes.iter().map(|n| quiet(cx).child(*n))),
        )
        .into_any_element()
}

// ------------------------------------------------------------ the picture

fn bar(width: f32, cx: &App) -> Div {
    div()
        .h(px(7.))
        .w(relative(width))
        .rounded_full()
        .bg(style::primary_opacity(cx, 0.06))
}

fn sketch_button(title: &str, cx: &App) -> Div {
    div()
        .min_w_0()
        .truncate()
        .px(px(10.))
        .py(px(3.))
        .rounded_full()
        .border_1()
        .border_color(style::card_border(cx))
        .bg(style::card_background(cx))
        .text_size(px(11.))
        .line_height(px(16.))
        .child(title.to_owned())
}

/// A thread with its buttons over the message box and its panel beside it.
pub(super) fn sketch(of: &Sketch, tile: &Tile, cx: &App) -> AnyElement {
    let line = style::card_border(cx);
    let buttons = of.buttons.iter().map(|b| sketch_button(b, cx));
    let thread = v_flex()
        .flex_1()
        .min_w_0()
        .h_full()
        .px(px(24.))
        .pt(px(18.))
        .pb(px(17.))
        .child(
            h_flex().justify_end().child(
                div()
                    .px(px(11.))
                    .py(px(7.))
                    .rounded(px(10.))
                    .bg(style::bubble_background(cx))
                    .text_size(px(12.))
                    .line_height(px(17.))
                    .text_color(style::secondary_text(cx))
                    .child(if of.panel.is_some() {
                        "What's left to do here?"
                    } else {
                        "Fix the login button"
                    }),
            ),
        )
        .child(
            v_flex()
                .flex_1()
                .min_h_0()
                .overflow_hidden()
                .pt(px(16.))
                .gap(px(9.))
                .child(bar(0.88, cx))
                .child(bar(0.94, cx))
                .child(bar(0.61, cx))
                .child(bar(0.8, cx).mt(px(6.)))
                .child(bar(0.47, cx))
                .children(of.checks.iter().enumerate().map(|(i, title)| {
                    h_flex()
                        .gap(px(7.))
                        .when(i == 0, |s| s.pt(px(8.)))
                        .text_size(px(12.))
                        .line_height(px(17.))
                        .text_color(style::secondary_text(cx))
                        .child(icon("checkmark", 11., style::status_progress(cx)))
                        .child(div().min_w_0().truncate().child(title.clone()))
                        .child(div().flex_none().child("after the turn"))
                })),
        )
        .when(!of.buttons.is_empty(), |s| {
            s.child(h_flex().gap(px(6.)).pb(px(8.)).children(buttons))
        })
        .child(
            div()
                .flex_none()
                .h(px(38.))
                .rounded(px(10.))
                .border_1()
                .border_color(line),
        );
    h_flex()
        .w_full()
        .h(px(SKETCH_HEIGHT))
        .items_start()
        .rounded(px(12.))
        .overflow_hidden()
        .border_1()
        .border_color(line)
        .child(thread)
        .children(of.panel.as_ref().map(|p| sketch_panel(p, tile, cx)))
        .into_any_element()
}

fn sketch_panel(of: &SketchPanel, tile: &Tile, cx: &App) -> Div {
    panel_inside(of, tile, cx)
        .flex_none()
        .w(relative(0.38))
        .h_full()
        .border_l_1()
        .border_color(style::card_border(cx))
        .bg(style::card_background(cx))
}

/// The top of a card for one of other people's: a bit of what it adds, on its
/// colour. Only the picture's own words are in it, and nothing's been run.
pub(super) fn peek(of: Option<&Sketch>, tile: &Tile, cx: &App) -> AnyElement {
    let line = style::card_border(cx);
    let sheet = || {
        v_flex()
            .w_full()
            .h_full()
            .rounded_t(px(9.))
            .overflow_hidden()
            .border_1()
            .border_b_0()
            .border_color(line)
            .bg(cx.theme().background)
    };
    let inside = match of {
        Some(Sketch { panel: Some(p), .. }) => sheet().child(panel_inside(p, tile, cx)),
        // A button or a check: the foot of a thread, with it there.
        _ => sheet()
            .px(px(14.))
            .pt(px(14.))
            .gap(px(8.))
            .child(bar(0.9, cx))
            .child(bar(0.6, cx))
            .children(of.and_then(|s| s.checks.first()).map(|title| {
                h_flex()
                    .gap(px(7.))
                    .pt(px(6.))
                    .text_size(px(12.))
                    .line_height(px(17.))
                    .text_color(style::secondary_text(cx))
                    .child(icon("checkmark", 11., style::status_progress(cx)))
                    .child(div().min_w_0().truncate().child(title.clone()))
            }))
            .children(
                of.and_then(|s| s.buttons.first())
                    .map(|title| h_flex().pt(px(6.)).child(sketch_button(title, cx))),
            ),
    };
    div()
        .flex_none()
        .w_full()
        .h(px(140.))
        .px(px(20.))
        .pt(px(18.))
        .bg(tint(tile.tint).opacity(0.45))
        // A pixel in from the card's, which doesn't cut what's in it to its corners.
        .rounded_t(px(11.))
        .child(inside)
        .into_any_element()
}

fn panel_inside(of: &SketchPanel, tile: &Tile, cx: &App) -> Div {
    let ink = style::secondary_text(cx);
    let headings = PanelItem::headings(&of.items);
    let small = || {
        div()
            .text_size(px(11.))
            .line_height(px(15.))
            .text_color(ink)
    };
    let head = h_flex()
        .gap(px(7.))
        .items_center()
        .text_size(px(12.))
        .line_height(px(16.))
        .child(
            named(&tile.icon, "sidebar.right")
                .with_size(px(12.))
                .text_color(ink),
        )
        .child(
            div()
                .min_w_0()
                .truncate()
                .font_semibold()
                .child(of.title.clone()),
        );
    let rows = of.items.iter().zip(headings).map(|(item, section)| {
        v_flex()
            .children(section.map(|s| small().px(px(12.)).pt(px(8.)).child(s)))
            .child(sketch_row(item, cx))
    });
    v_flex()
        .overflow_hidden()
        .child(
            v_flex()
                .flex_none()
                .px(px(12.))
                .pt(px(14.))
                .pb(px(9.))
                .gap(px(6.))
                .child(head)
                .children(of.summary.clone().map(|s| small().child(s))),
        )
        .children(rows)
        .when(of.items.is_empty(), |s| {
            s.child(
                v_flex()
                    .flex_1()
                    .items_center()
                    .justify_center()
                    .gap(px(8.))
                    .px(px(12.))
                    .pb(px(30.))
                    .child(
                        named(&tile.icon, "sidebar.right")
                            .with_size(px(22.))
                            .text_color(style::faint_icon(cx)),
                    )
                    .children(
                        of.shows
                            .clone()
                            .map(|s| small().text_center().child(capital(&s))),
                    ),
            )
        })
}

/// A row as a panel's list draws one (patches.rs, `list_row`), smaller.
fn sketch_row(item: &PanelItem, cx: &App) -> Div {
    let quiet = style::secondary_text(cx);
    let tone = match item.tone_kind() {
        Some("attention") => style::needs_you_text(cx),
        Some("failed") => style::status_failed(cx),
        Some("warning") => style::status_warning(cx),
        Some("working" | "done") => style::status_progress(cx),
        _ => quiet,
    };
    let mark = |symbol: &str, ink: Hsla| {
        named(symbol, "square.dashed")
            .with_size(px(12.))
            .text_color(ink)
    };
    h_flex()
        .items_start()
        .gap(px(8.))
        .px(px(12.))
        .py(px(6.))
        .border_t_1()
        .border_color(style::hairline(cx))
        .children(
            item.symbol()
                .map(|s| div().flex_none().pt(px(2.)).child(mark(s, tone))),
        )
        .child(
            v_flex()
                .flex_1()
                .min_w_0()
                .child(
                    div()
                        .truncate()
                        .text_size(px(12.))
                        .line_height(px(16.))
                        .child(item.title.clone()),
                )
                .children(item.detail.clone().map(|d| {
                    div()
                        .truncate()
                        .text_size(px(11.))
                        .line_height(px(15.))
                        .text_color(quiet)
                        .child(d)
                })),
        )
        .children(item.trailing.clone().map(|t| {
            div()
                .flex_none()
                .text_size(px(11.))
                .line_height(px(16.))
                .text_color(quiet)
                .child(t)
        }))
        // One with an icon of its own has its tone's shape at the end.
        .children(
            item.own_icon()
                .and(item.tone_symbol())
                .map(|s| div().flex_none().pt(px(2.)).child(mark(s, tone))),
        )
}

fn capital(words: &str) -> String {
    let mut chars = words.chars();
    chars
        .next()
        .map_or_else(String::new, |c| c.to_uppercase().chain(chars).collect())
}

// --------------------------------------------------------- what it says

/// One of its paragraphs, with its code and its bold drawn so.
fn paragraph(text: &str, cx: &App) -> Div {
    let theme = cx.theme();
    let base = font(theme.font_family.clone());
    let mut words = String::new();
    let mut runs: Vec<TextRun> = Vec::new();
    for (mark, bit) in rules::marked(text) {
        words.push_str(bit);
        runs.push(TextRun {
            len: bit.len(),
            font: match mark {
                Mark::Plain => base.clone(),
                Mark::Bold => Font {
                    weight: FontWeight::SEMIBOLD,
                    ..base.clone()
                },
                Mark::Code => font(theme.mono_font_family.clone()),
            },
            color: style::label_text(cx),
            background_color: (mark == Mark::Code).then(|| style::code_background(cx)),
            underline: None,
            strikethrough: None,
        });
    }
    div()
        .min_w_0()
        .text_size(px(14.))
        .line_height(px(21.))
        .child(StyledText::new(words).with_runs(runs))
}

/// What it's for, or how it works.
pub(super) fn paragraphs<'a>(
    title: &'static str,
    of: impl IntoIterator<Item = &'a String>,
    cx: &App,
) -> AnyElement {
    v_flex()
        .w_full()
        .child(heading(title))
        .child(
            v_flex()
                .w_full()
                .gap(px(8.))
                .children(of.into_iter().map(|p| paragraph(p, cx))),
        )
        .into_any_element()
}

/// How you use it, a step at a time.
pub(super) fn steps(title: &'static str, of: &[String], cx: &App) -> AnyElement {
    v_flex()
        .w_full()
        .child(heading(title))
        .children(of.iter().enumerate().map(|(i, step)| {
            h_flex()
                .w_full()
                .items_start()
                .gap(px(12.))
                .py(px(4.))
                .child(
                    div()
                        .flex_none()
                        .size(px(21.))
                        .rounded_full()
                        .bg(style::primary_opacity(cx, 0.1))
                        .flex()
                        .items_center()
                        .justify_center()
                        .text_size(px(11.))
                        .line_height(px(14.))
                        .font_semibold()
                        .child((i + 1).to_string()),
                )
                .child(paragraph(step, cx).flex_1())
        }))
        .into_any_element()
}
