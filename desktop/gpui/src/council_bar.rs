// A running council over the message box: a bear per model sitting behind it
// as if it were their table (Mike picked it on 25 Dec 2026 over a round
// table in a card and a small one from above), each with its name and what
// it's doing, and in the box's top the four stages, the minutes so far, and
// Finish now and Stop, which send `/council finish` and `/council stop` as
// typing them would. Drawn from the thread summary's `council`
// (threadbear_core::council_bar), never from the thread being busy: a
// council's thread is parked idle while it runs. The bears themselves are
// council_bears.rs.
use crate::composer::Composer;
use crate::council_bears::{bear_width, Bears, WIDE_SEAT, WIDE_STRIP};
use crate::style::{self, px};
use crate::tips::Tip as _;
use gpui_kit::base::TestSupportExt as _;
use gpui_kit::component::{h_flex, v_flex};
use gpui_kit::prelude::*;
use gpui_kit::*;
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::time::{Duration, Instant};
use threadbear_core::council_bar::{
    Bear, CouncilPress, CouncilProgress, Pose, StageMark, FINISH_TIP, STAGES, STOP_TIP,
};

// A press the runner hasn't shown yet: past this, a send that never went
// (the box says why) gives the buttons back.
const PRESS_HOLDS: Duration = Duration::from_secs(20);
// The minutes tick by themselves: the bar redraws this often while it shows.
const TICK: Duration = Duration::from_secs(20);

thread_local! {
    /// Each thread's press, with the council it was for, by thread id.
    static PRESSED: RefCell<HashMap<String, (CouncilPress, String, Instant)>> = RefCell::new(HashMap::new());
    /// Each thread's row of bears as last drawn, with the council it's of:
    /// what each was doing and since when, so one that moves on hops.
    static ROWS: RefCell<HashMap<String, (String, Vec<Sat>)>> = RefCell::new(HashMap::new());
    /// The composers with a tick on its way.
    static TICKING: RefCell<HashSet<EntityId>> = RefCell::new(HashSet::new());
}

/// A bear, what it's doing, and when it began to, if that was seen.
type Sat = (Bear, Pose, Option<Instant>);

/// The council's bears from left to right. The one in the same place with
/// something new to do began it now; one that has just sat down did too.
fn seat(thread: &str, bar: &CouncilProgress) -> Vec<Sat> {
    ROWS.with_borrow_mut(|rows| {
        let before = rows
            .remove(thread)
            .filter(|(started, _)| *started == bar.started_at)
            .map(|(_, row)| row);
        let mut left = before.clone().unwrap_or_default();
        let row: Vec<Sat> = bar
            .seated()
            .iter()
            .map(|m| {
                let (bear, pose) = (m.bear(), m.pose());
                let judge = |p: Pose| p == Pose::Judging;
                let was = left
                    .iter()
                    .position(|(b, p, _)| *b == bear && judge(*p) == judge(pose))
                    .map(|i| left.remove(i));
                let began = match was {
                    Some((_, p, began)) if p == pose => began,
                    _ => before.is_some().then(Instant::now),
                };
                (bear, pose, began)
            })
            .collect();
        rows.insert(thread.to_owned(), (bar.started_at.clone(), row.clone()));
        row
    })
}

/// The thread's press still standing, dropping one that took or ran out.
fn standing(thread: &str, bar: &CouncilProgress) -> Option<CouncilPress> {
    PRESSED.with_borrow_mut(|map| {
        let (press, started, at) = map.get(thread)?.clone();
        if started != bar.started_at || bar.press_taken(press) || at.elapsed() > PRESS_HOLDS {
            map.remove(thread);
            return None;
        }
        Some(press)
    })
}

impl Composer {
    /// The bar's words for the automation dump (`composer.councilBar`): its
    /// stage labels, the one it's at, each model's line, the minutes or the
    /// press it waits on, and its buttons. Null with no council running.
    #[cfg(feature = "automation")]
    pub(crate) fn council_bar_dump(&self, cx: &App) -> serde_json::Value {
        let Some(bar) = self.pane().and_then(|p| p.read(cx).summary.council.clone()) else {
            return serde_json::Value::Null;
        };
        let pressed = self.thread_id.as_deref().and_then(|t| standing(t, &bar));
        let marks = bar.marks();
        let mut buttons = Vec::new();
        if bar.finish_button(pressed).is_some() {
            buttons.push("Finish now");
        }
        buttons.push("Stop");
        serde_json::json!({
            "stages": (0..STAGES.len()).map(|i| bar.label(i)).collect::<Vec<_>>(),
            "now": marks.iter().position(|m| *m == StageMark::Now).map(|i| bar.label(i)),
            "models": bar.models.iter().map(|m| m.status.clone()).collect::<Vec<_>>(),
            "bears": bar.seated().iter().map(|m| format!("{:?} {:?}", m.bear(), m.pose()).to_lowercase()).collect::<Vec<_>>(),
            "when": bar.pending_words(pressed).map(str::to_owned).unwrap_or_else(|| bar.so_far(crate::now_ms())),
            "buttons": buttons,
        })
    }

    /// The council's two parts: the bears, for just over the box, and the
    /// strip for the box's top. `covered`: something of the box's own (the
    /// slash commands) is over the bears. `chips`: where the folder's action
    /// chips on the box's edge were last drawn, with how tall they are.
    pub(crate) fn render_council(
        &mut self,
        covered: bool,
        chips: Option<Rc<Cell<Bounds<Pixels>>>>,
        cx: &mut Context<Self>,
    ) -> Option<(AnyElement, AnyElement)> {
        let thread = self.thread_id.clone()?;
        let pane = self.pane()?;
        let Some(bar) = pane.read(cx).summary.council.clone() else {
            PRESSED.with_borrow_mut(|map| map.remove(&thread));
            ROWS.with_borrow_mut(|map| map.remove(&thread));
            return None;
        };
        self.tick_council_bar(cx);
        let width = self.card_width.get() / style::zoom_scale();
        let strip = self.render_council_strip(&thread, &bar, width >= WIDE_STRIP, cx);
        let bears = self.render_council_bears(&thread, &bar, width, covered, chips, cx);
        Some((bears, strip))
    }

    fn render_council_bears(
        &self,
        thread: &str,
        bar: &CouncilProgress,
        box_width: f32,
        covered: bool,
        chips: Option<Rc<Cell<Bounds<Pixels>>>>,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let row = seat(thread, bar);
        let (green, amber, red) = (
            style::tick_green(cx),
            style::status_warning(cx),
            style::status_failed(cx),
        );
        let (label, secondary) = (style::label_text(cx), style::secondary_text(cx));
        let wide = box_width >= WIDE_SEAT * row.len() as f32;
        let width = bear_width(box_width, row.len());
        let chips_high = chips
            .as_ref()
            .map_or(gpui_kit::px(0.), |c| c.get().size.height);
        // The main panel hosts what the window's layer turns, when this
        // thread is in it. In a panel of its own the bears turn themselves.
        let host = self.app.upgrade().and_then(|app| {
            let app = app.read(cx);
            let elsewhere = app.thread_panel_pane(thread).is_some();
            app.main_view
                .as_ref()
                .filter(|_| !elsewhere)
                .map(|v| v.entity_id())
        });
        let names = bar.seated().into_iter().enumerate().map(|(i, m)| {
            let color = if m.active {
                amber
            } else if m.out {
                red
            } else {
                green
            };
            let dot = div().flex_none().size(px(8.)).rounded_full().bg(color);
            let name = h_flex()
                .max_w_full()
                .gap(px(6.))
                .items_center()
                .text_color(label)
                .font_weight(FontWeight::SEMIBOLD)
                .child(dot)
                .child(div().min_w_0().truncate().child(m.name.clone()));
            let doing = div()
                .w_full()
                .line_clamp(if wide { 3 } else { 2 })
                .text_ellipsis()
                .text_color(secondary)
                .when(!wide, |s| s.text_center())
                .child(m.doing().to_owned());
            let words = v_flex()
                .min_w_0()
                .when(wide, |s| s.flex_1().pl(px(4.)).pb(px(8.) + chips_high))
                .when(!wide, |s| {
                    s.w_full()
                        .items_center()
                        .px(px(3.))
                        .pb(px(width))
                        .text_size(px(style::size::SMALL))
                })
                .child(name)
                .child(doing);
            h_flex()
                .id(("council-bear", i))
                .flex_1()
                .min_w_0()
                .h_full()
                .items_end()
                .test_support()
                .role(Role::ListItem)
                .aria_label(SharedString::from(m.status.clone()))
                .when(wide, |s| s.child(div().flex_none().w(px(width))))
                .child(words)
        });
        let mut bears = Bears {
            row,
            wide,
            width,
            chips: None,
        };
        // Their feet would show in the gap under what covers them.
        let drawn = (!covered).then(|| {
            canvas(
                |_, _, _| {},
                move |bounds, _, window, cx| {
                    bears.chips = chips.as_ref().map(|c| c.get());
                    crate::spinner::place_bears(host, bounds, Rc::new(bears), window, cx);
                },
            )
            .absolute()
            .top_0()
            .bottom_0()
            .left(px(6.))
            .right(px(6.))
        });
        h_flex()
            .id("council-bar")
            .relative()
            .flex_none()
            .w_full()
            .h(px(if wide { width + 2. } else { width + 46. }))
            // The chips on the box's edge come up over the bears' laps.
            .mb(-chips_high)
            .px(px(6.))
            .text_size(px(style::size::LABEL))
            .line_height(px(17.))
            .test_support()
            .role(Role::Group)
            .aria_label("Council progress")
            .children(names)
            .children(drawn)
            .into_any_element()
    }

    /// The box's top: the stages, the minutes, Finish now and Stop, on one
    /// line, or two in a narrow box.
    fn render_council_strip(
        &self,
        thread: &str,
        bar: &CouncilProgress,
        wide: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let pressed = standing(thread, bar);
        let marks = bar.marks();
        let (green, amber) = (style::tick_green(cx), style::status_warning(cx));
        let (label, secondary, tertiary, hairline) = (
            style::label_text(cx),
            style::secondary_text(cx),
            style::tertiary_label(cx),
            style::hairline(cx),
        );
        let mut steps = h_flex().w_full().items_center();
        for (i, mark) in marks.iter().enumerate() {
            if i > 0 {
                let lit = *mark != StageMark::Ahead;
                steps = steps.child(
                    div()
                        .flex_1()
                        .min_w(px(6.))
                        .h(px(2.))
                        .mx(px(6.))
                        .bg(if lit { green } else { hairline }),
                );
            }
            let (fill, edge, text) = match mark {
                StageMark::Done => (Some(green), green, secondary),
                StageMark::Now => (Some(amber), amber, label),
                StageMark::Ahead => (None, tertiary, tertiary),
            };
            let dot = div()
                .flex_none()
                .size(px(10.))
                .rounded_full()
                .border_2()
                .border_color(edge)
                .when_some(fill, |d, f| d.bg(f));
            steps = steps.child(
                // A narrow window shortens the labels rather than run off the edge.
                h_flex()
                    .min_w_0()
                    .gap(px(6.))
                    .items_center()
                    .text_color(text)
                    .when(*mark == StageMark::Now, |s| {
                        s.font_weight(FontWeight::SEMIBOLD)
                    })
                    .child(dot)
                    .child(div().min_w_0().truncate().child(bar.label(i))),
            );
        }

        let when = bar
            .pending_words(pressed)
            .map(str::to_owned)
            .unwrap_or_else(|| bar.so_far(crate::now_ms()));
        let finish = bar.finish_button(pressed).map(|live| {
            self.council_button(
                "council-finish",
                "Finish now",
                FINISH_TIP,
                CouncilPress::Finish,
                live,
                thread,
                bar,
                cx,
            )
        });
        let stop = self.council_button(
            "council-stop",
            "Stop",
            STOP_TIP,
            CouncilPress::Stop,
            pressed.is_none(),
            thread,
            bar,
            cx,
        );

        let when = div()
            .flex_none()
            .whitespace_nowrap()
            .text_color(tertiary)
            .child(when);
        let strip = div()
            .id("council-strip")
            .w_full()
            .px(px(12.))
            .py(px(9.))
            .border_b_1()
            .border_color(hairline)
            .text_size(px(style::size::LABEL));
        if wide {
            strip
                .flex()
                .items_center()
                .gap(px(8.))
                .child(steps.flex_1().min_w_0().mr(px(8.)))
                .child(when)
                .children(finish)
                .child(stop)
                .into_any_element()
        } else {
            strip
                .flex()
                .flex_col()
                .gap(px(8.))
                .child(steps)
                .child(
                    h_flex()
                        .w_full()
                        .gap(px(8.))
                        .items_center()
                        .child(when)
                        .child(div().flex_1())
                        .children(finish)
                        .child(stop),
                )
                .into_any_element()
        }
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "one button's look, words and what it sends"
    )]
    fn council_button(
        &self,
        id: &'static str,
        title: &'static str,
        tip: &'static str,
        press: CouncilPress,
        live: bool,
        thread: &str,
        bar: &CouncilProgress,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let thread = thread.to_owned();
        let started = bar.started_at.clone();
        div()
            .id(id)
            .flex_none()
            .px(px(10.))
            .py(px(4.))
            .rounded(px(6.))
            .bg(style::primary_opacity(cx, 0.1))
            .test_support()
            .role(Role::Button)
            .aria_label(tip)
            .tip(tip)
            .child(title)
            .when(!live, |s| s.opacity(0.5))
            .when(live, |s| {
                s.cursor_pointer()
                    .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
                        cx.stop_propagation();
                        PRESSED.with_borrow_mut(|map| {
                            map.insert(thread.clone(), (press, started.clone(), Instant::now()))
                        });
                        if let Some(pane) = this.pane() {
                            pane.update(cx, |pane, cx| {
                                pane.send(press.command().to_owned(), None, cx)
                            });
                        }
                        cx.notify();
                    }))
            })
            .into_any_element()
    }

    /// Redraws the bar in a while, for its minutes and a press running out.
    fn tick_council_bar(&self, cx: &mut Context<Self>) {
        let me = cx.entity_id();
        if !TICKING.with_borrow_mut(|set| set.insert(me)) {
            return;
        }
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(TICK).await;
            TICKING.with_borrow_mut(|set| set.remove(&me));
            this.update(cx, |_, cx| cx.notify()).ok();
        })
        .detach();
    }
}
