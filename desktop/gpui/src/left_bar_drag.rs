//! Dragging a left bar button up or down to put it where you want it, past
//! the gap too (`threadbear_core::left_bar_order` has the places). Andres
//! picked it over dragging rows in Edit left bar and over a move mode,
//! 24 Dec 2026:
//! - A press that moves less than DRAG_THRESHOLD is still the button's click.
//! - Past it the button itself lifts, badge and all, and follows the pointer
//!   while the others slide out of its way.
//! - Letting go saves the order (`leftBarOrder` in desktop-settings.json).
//! - Escape, or the window losing focus, puts it back.
//!
//! The lifted button is the bar's own, moved from its place, and not a GPUI
//! drag, which is drawn outside the window's root and loses the font picked
//! in Settings.

use crate::app::Threadbear;
use crate::style::{self, px};
use gpui_kit::component::ActiveTheme as _;
use gpui_kit::prelude::*;
use gpui_kit::*;
use std::cell::Cell;
use std::collections::HashMap;
use std::rc::Rc;
use std::time::{Duration, Instant};
use threadbear_core::left_bar_order::{self as order, Slots};
use threadbear_core::section_drag::DRAG_THRESHOLD;

/// A button sliding to its place.
const SLIDE: Duration = Duration::from_millis(160);

struct Active {
    key: &'static str,
    /// The order at pickup, and as it would be dropped now.
    original: Vec<&'static str>,
    preview: Vec<&'static str>,
    /// From the button's middle down to where it was grabbed.
    grab: f32,
    pointer: f32,
    started: Instant,
}

/// Owned by `LeftBarState`.
#[derive(Default)]
pub(crate) struct DragState {
    press: Option<(&'static str, Point<Pixels>)>,
    active: Option<Active>,
    escape_watch: Option<Subscription>,
    /// The bar's place in the window, and the buttons in it as last drawn.
    bounds: Rc<Cell<Bounds<Pixels>>>,
    drawn: Vec<&'static str>,
    /// How far each button that moved had to go, and since when.
    slides: HashMap<&'static str, (f32, Instant)>,
}

impl DragState {
    /// Whether a button is held just now (keeps auto-update restarts away).
    pub(crate) fn under_way(&self) -> bool {
        self.active
            .as_ref()
            .is_some_and(|a| a.started.elapsed() < Duration::from_secs(30))
    }

    /// How far from its place a sliding button is now.
    fn slid(&self, key: &str) -> f32 {
        self.slides.get(key).map_or(0., |(from, at)| {
            let t = (at.elapsed().as_secs_f32() / SLIDE.as_secs_f32()).min(1.);
            from * (1. - threadbear_core::juice::ease_out_settle(t))
        })
    }

    /// Notes where the bar is, and keeps it drawing while a button slides.
    pub(crate) fn marker(&self) -> impl IntoElement {
        let bounds = self.bounds.clone();
        let sliding = self.slides.values().any(|(_, at)| at.elapsed() < SLIDE);
        canvas(
            move |now, _, _| bounds.set(now),
            move |_, _, window, _| {
                if sliding {
                    window.request_animation_frame();
                }
            },
        )
        .absolute()
        .top_0()
        .left_0()
        .size_full()
    }
}

impl Threadbear {
    /// The bar's order: as a drag would leave it, or the saved one.
    pub(crate) fn left_bar_order(&self) -> Vec<&'static str> {
        match &self.left_bar.drag.active {
            Some(active) => active.preview.clone(),
            None => order::normalize(self.settings.saved.left_bar_order.as_deref()),
        }
    }

    /// The bar's buttons in their order, split at the gap, each one to drag.
    pub(crate) fn place_left_bar(
        &mut self,
        mut buttons: Vec<(&'static str, AnyElement)>,
        cx: &mut Context<Self>,
    ) -> (Vec<AnyElement>, Vec<AnyElement>) {
        let order = self.left_bar_order();
        let rank = |key: &str| order.iter().position(|k| *k == key);
        buttons.sort_by_key(|(key, _)| rank(key));
        self.left_bar.drag.drawn = buttons.iter().map(|(key, _)| *key).collect();
        self.left_bar
            .drag
            .slides
            .retain(|_, (_, at)| at.elapsed() < SLIDE);
        let gap = rank(order::GAP);
        let (mut views, mut foot) = (vec![], vec![]);
        for (key, el) in buttons {
            let group = if rank(key) < gap {
                &mut views
            } else {
                &mut foot
            };
            group.push(self.left_bar_place(key, el, cx));
        }
        (views, foot)
    }

    /// A button in its place, off it while it's held or sliding.
    fn left_bar_place(
        &self,
        key: &'static str,
        el: AnyElement,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let drag = &self.left_bar.drag;
        let place = div().flex_none().on_mouse_down(
            MouseButton::Left,
            cx.listener(move |this, e: &MouseDownEvent, _, _| {
                if this.left_bar.drag.active.is_none() {
                    this.left_bar.drag.press = Some((key, e.position));
                }
            }),
        );
        let held = drag.active.as_ref().filter(|a| a.key == key);
        let Some(active) = held else {
            let off = drag.slid(key);
            return place
                .when(off != 0., |s| s.relative().top(gpui_kit::px(off)))
                .child(el)
                .into_any_element();
        };
        let middle = self.left_bar_middle(&active.preview, key);
        let off = active.pointer - active.grab - middle;
        let lifted = div()
            .relative()
            .top(gpui_kit::px(off))
            .occlude()
            .cursor(CursorStyle::ClosedHand)
            .rounded(px(style::RAIL_CORNER))
            .bg(cx.theme().background)
            .shadow_lg()
            .child(
                div()
                    .absolute()
                    .inset_0()
                    .rounded(px(style::RAIL_CORNER))
                    .bg(style::primary_opacity(cx, 0.08)),
            )
            .child(el);
        // Over the buttons it passes.
        place
            .child(deferred(lifted).with_priority(1))
            .into_any_element()
    }

    /// The middle of `key`'s place, with the bar in `order`.
    fn left_bar_middle(&self, order: &[&'static str], key: &str) -> f32 {
        self.left_bar_middles(order).get(key).copied().unwrap_or(0.)
    }

    fn left_bar_middles(&self, order: &[&'static str]) -> HashMap<&'static str, f32> {
        let shown: Vec<&'static str> = order
            .iter()
            .copied()
            .filter(|k| *k == order::GAP || self.left_bar.drag.drawn.contains(k))
            .collect();
        self.left_bar_slots().middles(&shown).into_iter().collect()
    }

    fn left_bar_slots(&self) -> Slots {
        let drag = &self.left_bar.drag;
        crate::rails::bar_slots(drag.bounds.get(), drag.drawn.len())
    }

    /// Changes the order on show, sliding each button from where it is now
    /// (`held` from under the pointer). Under Reduce Motion they jump.
    fn slide_left_bar(
        &mut self,
        from: &[&'static str],
        to: &[&'static str],
        held: Option<(&'static str, f32)>,
        cx: &App,
    ) {
        if cx.reduce_motion() {
            self.left_bar.drag.slides.clear();
            return;
        }
        let (before, after) = (self.left_bar_middles(from), self.left_bar_middles(to));
        let now = Instant::now();
        for (key, middle) in after {
            let was = match held {
                Some((k, at)) if k == key => at,
                _ => before.get(key).copied().unwrap_or(middle) + self.left_bar.drag.slid(key),
            };
            // One already on its way there carries on as it was.
            if before.get(key) == Some(&middle) && held.is_none_or(|(k, _)| k != key) {
                continue;
            }
            self.left_bar.drag.slides.insert(key, (was - middle, now));
        }
    }

    /// A mouse move with the left button down. `true` while a button is held.
    fn left_bar_drag_moved(&mut self, at: Point<Pixels>, cx: &mut Context<Self>) -> bool {
        if self.left_bar.drag.active.is_none() {
            let Some((key, start)) = self.left_bar.drag.press else {
                return false;
            };
            let (dx, dy) = (f32::from(at.x - start.x), f32::from(at.y - start.y));
            if dx.hypot(dy) < DRAG_THRESHOLD {
                return false;
            }
            self.left_bar.drag.press = None;
            let original = self.left_bar_order();
            let middle = self.left_bar_middle(&original, key);
            self.left_bar.drag.slides.clear();
            self.left_bar.drag.active = Some(Active {
                key,
                preview: original.clone(),
                original,
                grab: f32::from(start.y) - middle,
                pointer: f32::from(at.y),
                started: Instant::now(),
            });
            let app = cx.entity().downgrade();
            self.left_bar.drag.escape_watch = Some(cx.intercept_keystrokes(move |event, _, cx| {
                if event.keystroke.key == "escape"
                    && app
                        .update(cx, |this, cx| this.cancel_left_bar_drag(cx))
                        .unwrap_or(false)
                {
                    cx.stop_propagation();
                }
            }));
        }
        let slots = self.left_bar_slots();
        let drag = &mut self.left_bar.drag;
        let Some(active) = drag.active.as_mut() else {
            return false;
        };
        active.pointer = f32::from(at.y);
        let middle = active.pointer - active.grab;
        let next = order::dropped(&active.original, active.key, &drag.drawn, slots, middle);
        if next != active.preview {
            let held = (active.key, middle);
            let last = std::mem::replace(&mut active.preview, next.clone());
            self.slide_left_bar(&last, &next, Some(held), cx);
            // The held one follows the pointer, not a slide.
            self.left_bar.drag.slides.remove(held.0);
        }
        cx.notify();
        true
    }

    /// The left button let go: saves the order if one was held, and `true`
    /// then, so it isn't the button's click as well.
    fn left_bar_drag_released(&mut self, cx: &mut Context<Self>) -> bool {
        let Some(active) = self.end_left_bar_drag() else {
            return false;
        };
        let held = (active.key, active.pointer - active.grab);
        self.slide_left_bar(&active.preview, &active.preview, Some(held), cx);
        if active.preview != active.original {
            self.settings.saved.left_bar_order = order::to_save(&active.preview);
            self.save_settings_soon(cx);
        }
        cx.notify();
        true
    }

    /// Escape, or the window losing focus: the button goes back.
    pub(crate) fn cancel_left_bar_drag(&mut self, cx: &mut Context<Self>) -> bool {
        let Some(active) = self.end_left_bar_drag() else {
            return false;
        };
        let held = (active.key, active.pointer - active.grab);
        self.slide_left_bar(&active.preview, &active.original, Some(held), cx);
        cx.notify();
        true
    }

    fn end_left_bar_drag(&mut self) -> Option<Active> {
        let drag = &mut self.left_bar.drag;
        drag.press = None;
        drag.escape_watch = None;
        drag.active.take()
    }

    /// Hears the mouse before the rest of the window does while a button is
    /// pressed or held, beside `section_drag_watch` in `shell.rs`.
    pub(crate) fn left_bar_drag_watch(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let app = cx.entity().downgrade();
        canvas(
            |_, _, _| {},
            move |_, _, window, _| {
                let (moved, released) = (app.clone(), app);
                window.on_mouse_event(move |event: &MouseMoveEvent, phase, _, cx| {
                    if phase != DispatchPhase::Capture {
                        return;
                    }
                    let handled = if event.pressed_button == Some(MouseButton::Left) {
                        moved.update(cx, |this, cx| this.left_bar_drag_moved(event.position, cx))
                    } else {
                        // Let go outside the window, which can say so only now.
                        moved.update(cx, |this, cx| this.left_bar_drag_released(cx))
                    };
                    if handled.unwrap_or(false) {
                        cx.stop_propagation();
                    }
                });
                window.on_mouse_event(move |event: &MouseUpEvent, phase, _, cx| {
                    if phase == DispatchPhase::Capture
                        && event.button == MouseButton::Left
                        && released
                            .update(cx, |this, cx| this.left_bar_drag_released(cx))
                            .unwrap_or(false)
                    {
                        cx.stop_propagation();
                    }
                });
            },
        )
        .absolute()
        .size_0()
    }
}

/// `left-bar-drag`: drags a left bar button onto another's place through real
/// GPUI pointer events (`{"from": "librarian", "to": "tasks"}`, by their keys
/// in `left_bar_order::DEFAULT`). `"cancel": true` presses Escape instead of
/// letting go, and `"drop": false` leaves it held for a picture, until a
/// call with only `"finish": true`.
#[cfg(feature = "automation")]
pub(crate) async fn left_bar_drag_command(
    app: &WeakEntity<Threadbear>,
    window: AnyWindowHandle,
    cmd: &serde_json::Value,
    cx: &mut AsyncApp,
) -> Result<serde_json::Value, String> {
    use gpui_kit::test::{TestEventExt as _, TestWindowExt as _};
    let app = app.upgrade().ok_or("the app has gone")?;
    let act = |cx: &mut AsyncApp, step: &dyn Fn(&mut Window, &mut App)| {
        cx.update_window(window, |_, window, cx| {
            crate::thread::scripted_input(|| {
                step(window, cx);
                window.render_frame(cx);
            });
        })
        .map_err(|e| e.to_string())
    };
    act(cx, &|_, _| {})?;
    let x = app.read_with(cx, |t, _| t.left_bar.drag.bounds.get().center().x);
    let end = if cmd["finish"].as_bool() == Some(true) {
        let y = app
            .read_with(cx, |t, _| {
                t.left_bar.drag.active.as_ref().map(|a| a.pointer)
            })
            .ok_or("no left bar button is held")?;
        point(x, gpui_kit::px(y))
    } else {
        let middles = app.read_with(cx, |t, _| t.left_bar_middles(&t.left_bar_order()));
        let middle = |name: &str| {
            let key = cmd[name]
                .as_str()
                .ok_or_else(|| format!("{name} must name a button"))?;
            middles
                .get(key)
                .map(|y| point(x, gpui_kit::px(*y)))
                .ok_or_else(|| format!("no {key:?} in the left bar"))
        };
        let (from, to) = (middle("from")?, middle("to")?);
        act(cx, &|window, cx| {
            window.pointer_move(from, None, cx);
            window.pointer_down(from, MouseButton::Left, cx);
        })?;
        for step in 1..=12u8 {
            let at = point(x, from.y + (to.y - from.y) * (f32::from(step) / 12.));
            act(cx, &|window, cx| {
                window.pointer_move(at, Some(MouseButton::Left), cx);
            })?;
            cx.background_executor()
                .timer(Duration::from_millis(16))
                .await;
        }
        to
    };
    if cmd["drop"].as_bool() != Some(false) {
        let cancel = cmd["cancel"].as_bool() == Some(true);
        act(cx, &|window, cx| {
            if cancel {
                window.press("escape", cx);
            }
            window.pointer_up(end, MouseButton::Left, cx);
        })?;
    }
    cx.background_executor()
        .timer(SLIDE + Duration::from_millis(40))
        .await;
    act(cx, &|_, _| {})?;
    Ok(serde_json::json!("ok"))
}
