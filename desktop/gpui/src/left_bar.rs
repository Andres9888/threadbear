//! Which left-bar buttons show, and when (`threadbear_core::left_bar`):
//! each button's right-click menu (Always Show, Only When It Needs Me, Hide
//! and Edit Left Bar…), and the Edit left bar popover, a three-way switch
//! per button, from that last line or a right-click on the bar itself. Tasks
//! and Updates keep their own right-click popovers, with the same choices at
//! their foot. Mike picked this (B of three), 19 Dec 2026.

use crate::app::Threadbear;
use crate::highlights::tipped;
use crate::icons;
use crate::shell::{self, SidebarMode};
use crate::sidebar::{MenuAction, MenuRow};
use crate::style::{self, px};
use gpui_kit::component::{h_flex, v_flex, ActiveTheme as _, Sizable as _};
use gpui_kit::prelude::*;
use gpui_kit::*;
use threadbear_core::left_bar::{self, Button, Rules, Show};
use threadbear_core::updates::NextVersion;

/// The Edit left bar popover, while it's open: where it was asked for.
#[derive(Default)]
pub(crate) struct LeftBarState {
    pub(crate) popover: Option<Popover>,
    /// Where the last button menu opened, for Edit Left Bar… in it.
    pub(crate) menu_at: Option<Point<Pixels>>,
    /// Hidden until hover, it's out: the pointer came to the left edge.
    out: bool,
}

/// How near the window's left edge brings a hidden bar out.
const EDGE: f32 = 6.;

pub(crate) struct Popover {
    focus: FocusHandle,
    at: Point<Pixels>,
}

impl Threadbear {
    pub(crate) fn set_left_bar_hides(&mut self, on: bool, cx: &mut Context<Self>) {
        self.settings.saved.left_bar_hides = on.then_some(true);
        self.left_bar.out = false;
        self.save_settings_soon(cx);
        // The panels' bars make room for the traffic lights the bar had.
        self.refresh_dock_options(cx);
        cx.notify();
    }

    /// Hide the left bar until hover is on, so the bar takes no room. The
    /// tour points at its buttons, so it's back in its place for that.
    pub(crate) fn left_bar_hides(&self) -> bool {
        self.settings.saved.left_bar_hides == Some(true) && !self.tour.tour.is_on()
    }

    /// The bar's on screen: in its place, or out over the panels. One of its
    /// popovers keeps it out wherever the pointer goes.
    pub(crate) fn left_bar_showing(&self) -> bool {
        !self.left_bar_hides()
            || self.left_bar.out
            || self.left_bar.popover.is_some()
            || self.updates_panel.popover
    }

    /// How far in from the left edge a hidden bar that's out covers the
    /// panels: what the system draws there (a page, a video) steps aside.
    pub(crate) fn left_bar_cover(&self) -> Pixels {
        if self.left_bar_hides() && self.left_bar_showing() {
            px(crate::rails::BAR_WIDTH)
        } else {
            gpui_kit::px(0.)
        }
    }

    pub(crate) fn left_bar_tuck_away(&mut self, cx: &mut Context<Self>) {
        if std::mem::take(&mut self.left_bar.out) {
            cx.notify();
        }
    }

    /// The pointer moved: brings a hidden bar out at the left edge, under the
    /// title bar's strip (the traffic lights are there), and puts it away
    /// once it's off the bar. Not with a button held (a selection or a panel
    /// dragged to the edge) or under a dialog.
    fn left_bar_pointer(
        &mut self,
        e: &MouseMoveEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        use gpui_kit::component::WindowExt as _;
        let at = e.position;
        if self.left_bar.out {
            // A button's menu, open beside it, keeps it out.
            if at.x >= px(crate::rails::BAR_WIDTH) && self.open_menu_at().is_none() {
                self.left_bar_tuck_away(cx);
            }
            return;
        }
        if at.x < gpui_kit::px(0.)
            || at.x >= px(EDGE)
            || at.y < px(crate::header::HEADER_HEIGHT)
            || e.pressed_button.is_some()
        {
            return;
        }
        let busy = self.open_menu_at().is_some()
            || self.share_popover.is_some()
            || self.anything.is_some()
            || self.quilt.is_open()
            || self.hello.at.is_some()
            || self.updates_panel.tour.is_open()
            || self.side.read(cx).viewer.is_open()
            || window.has_active_dialog(cx)
            || window.has_active_sheet(cx);
        if !busy && (window.is_window_active() || crate::thread::input_is_scripted()) {
            self.left_bar.out = true;
            cx.notify();
        }
    }

    /// With the bar hidden until hover: what watches for the pointer, and the
    /// bar over the panels while it's out.
    pub(crate) fn render_hidden_left_bar(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        if !self.left_bar_hides() {
            return None;
        }
        let app = cx.entity().downgrade();
        let watch = canvas(
            |_, _, _| {},
            move |_, _, window, _| {
                let moved = app.clone();
                // The capture phase hears moves whatever they're over.
                window.on_mouse_event(move |e: &MouseMoveEvent, phase, window, cx| {
                    if phase.capture() {
                        moved
                            .update(cx, |this, cx| this.left_bar_pointer(e, window, cx))
                            .ok();
                    }
                });
                window.on_mouse_event(move |_: &MouseExitEvent, phase, _, cx| {
                    if phase.capture() {
                        app.update(cx, |this, cx| {
                            if this.open_menu_at().is_none() {
                                this.left_bar_tuck_away(cx);
                            }
                        })
                        .ok();
                    }
                });
            },
        )
        .absolute()
        .size_0();
        let bar = self.left_bar_showing().then(|| {
            div()
                .id("left-bar-out")
                .absolute()
                .left_0()
                .top_0()
                .bottom_0()
                .bg(cx.theme().background)
                .occlude()
                .child(self.render_activity_bar(window, cx))
        });
        Some(
            div()
                .absolute()
                .inset_0()
                .child(watch)
                .children(bar)
                .into_any_element(),
        )
    }

    pub(crate) fn left_bar_rules(&self) -> Rules {
        self.settings.saved.left_bar.clone().unwrap_or_default()
    }

    pub(crate) fn set_left_bar_rule(&mut self, button: Button, show: Show, cx: &mut Context<Self>) {
        let mut rules = self.left_bar_rules();
        rules.set(button, show);
        self.settings.saved.left_bar = (rules != Rules::default()).then_some(rules);
        // Its own popover goes with it, or would float beside nothing.
        if show != Show::Always && button == Button::Updates {
            self.updates_panel.popover = false;
        }
        self.save_settings_soon(cx);
        cx.notify();
    }

    /// Whether the button's accent dot or star is lit: what Only When It
    /// Needs Me waits for. Tasks counts its badges too (the views holding them)
    /// and Updates its green Restart to Update, which isn't the dot.
    pub(crate) fn left_bar_needs_you(&self, button: Button) -> bool {
        match button {
            Button::Tasks => self.tasks_badge_showing(),
            Button::Librarian => self.memory_vault.proposal_count() > 0,
            Button::Recipes => self
                .recipes
                .list
                .as_ref()
                .is_some_and(|l| threadbear_core::recipes::attention_count(l) > 0),
            Button::Updates => {
                self.updates_dot() || matches!(self.next_version(), NextVersion::Ready)
            }
            Button::Usage => {
                threadbear_core::usage::usage_dot(&self.logins.accounts, crate::now_ms())
            }
            Button::Quilt => self.has_new_square(),
            Button::Plugins => self.plugins_needing_you() > 0,
            Button::Scheduled | Button::Projects | Button::LivePages => false,
        }
    }

    /// Whether the button's page, panel or popover is on show, which keeps
    /// it in the bar whatever its rule.
    fn left_bar_open(&self, button: Button, cx: &App) -> bool {
        let page = |mode: SidebarMode| self.mode == mode;
        match button {
            Button::Tasks => page(SidebarMode::Tasks),
            Button::Scheduled => page(SidebarMode::Scheduled),
            Button::Projects => page(SidebarMode::Projects),
            Button::Librarian => page(SidebarMode::Librarian),
            Button::Recipes => page(SidebarMode::Recipes),
            Button::LivePages => page(SidebarMode::LivePages),
            Button::Quilt => self.quilt.is_open(),
            Button::Plugins => page(SidebarMode::Plugins),
            Button::Updates => {
                self.updates_panel.popover || self.activity_panel_showing(shell::UPDATES, cx)
            }
            Button::Usage => self.activity_panel_showing(shell::USAGE, cx),
        }
    }

    /// Whether the button is in the bar just now.
    pub(crate) fn left_bar_shows(&self, button: Button, cx: &App) -> bool {
        let show = self.left_bar_rules().get(button);
        // Most buttons are Always: skip working out the rest.
        show == Show::Always
            || left_bar::shows(
                show,
                show == Show::NeedsYou && self.left_bar_needs_you(button),
                self.left_bar_open(button, cx),
            )
    }

    /// A button's right-click menu: its rule, and the whole bar's.
    pub(crate) fn left_bar_menu_rows(&self, button: Button) -> Vec<MenuRow> {
        let now = self.left_bar_rules().get(button);
        let mut rows = vec![MenuRow::heading(button.label())];
        for show in Show::ALL {
            let row = MenuRow::item(
                show.menu_label(),
                show_symbol(show),
                MenuAction::LeftBar(button, show),
            )
            .checked(now == show);
            rows.push(if show == Show::NeedsYou && !button.can_need_you() {
                row.disabled()
            } else {
                row
            });
        }
        rows.push(MenuRow::separator());
        rows.push(MenuRow::item(
            "Edit Left Bar…",
            "slider.horizontal.3",
            MenuAction::EditLeftBar,
        ));
        rows
    }

    /// `button` with its right-click menu. Threads and Settings (`None`),
    /// which always show, open Edit left bar straight away.
    pub(crate) fn with_left_bar_menu(
        &mut self,
        el: AnyElement,
        id: &'static str,
        button: Option<Button>,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        div()
            .id(id)
            .flex_none()
            .on_mouse_down(
                MouseButton::Right,
                cx.listener(move |this, e: &MouseDownEvent, window, cx| {
                    cx.stop_propagation();
                    match button {
                        Some(button) => {
                            this.left_bar.menu_at = Some(e.position);
                            let rows = this.left_bar_menu_rows(button);
                            this.open_menu(None, rows, e.position, false, window, cx);
                        }
                        None => this.open_left_bar_popover(e.position, window, cx),
                    }
                }),
            )
            .child(el)
            .into_any_element()
    }

    pub(crate) fn run_left_bar_menu(
        &mut self,
        action: MenuAction,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match action {
            MenuAction::LeftBar(button, show) => self.set_left_bar_rule(button, show, cx),
            MenuAction::EditLeftBar => {
                let at = self
                    .left_bar
                    .menu_at
                    .unwrap_or_else(|| window.mouse_position());
                self.open_left_bar_popover(at, window, cx);
            }
            _ => {}
        }
    }

    pub(crate) fn open_left_bar_popover(
        &mut self,
        at: Point<Pixels>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.updates_panel.popover = false;
        let focus = cx.focus_handle();
        window.focus(&focus, cx);
        crate::web_panels::keyboard_to_app(window);
        // Beside the bar, not over the buttons it's about.
        let at = point(at.x.max(px(crate::rails::BAR_WIDTH + 6.)), at.y);
        self.left_bar.popover = Some(Popover { focus, at });
        cx.notify();
    }

    fn close_left_bar_popover(&mut self, cx: &mut Context<Self>) {
        self.left_bar.popover = None;
        cx.notify();
    }

    /// Edit left bar: a line per button, its icon and name and a switch of
    /// Always, Needs me and Hidden, at the right-click.
    pub(crate) fn render_left_bar_popover(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let popover = self.left_bar.popover.as_ref()?;
        let rules = self.left_bar_rules();
        let mut list = v_flex().gap(px(2.));
        for button in Button::ALL.into_iter().filter(|b| self.left_bar_offers(*b)) {
            list = list.child(
                h_flex()
                    .gap(px(8.))
                    .px(px(8.))
                    .py(px(3.))
                    .items_center()
                    .child(
                        icons::symbol(button.symbol())
                            .with_size(px(14.))
                            .text_color(style::secondary_text(cx)),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .text_size(px(12.))
                            .child(button.label()),
                    )
                    .child(self.left_bar_switch(button, rules.get(button), cx)),
            );
        }
        let (bg, border) = (cx.theme().popover, cx.theme().border);
        let body = v_flex()
            .id("left-bar-popover")
            .occlude()
            .w(px(340.))
            .p(px(6.))
            .gap(px(4.))
            .rounded(px(10.))
            .bg(bg)
            .border_1()
            .border_color(border)
            .shadow_lg()
            .track_focus(&popover.focus)
            .on_key_down(cx.listener(|this, ev: &KeyDownEvent, _, cx| {
                if ev.keystroke.key == "escape" {
                    this.close_left_bar_popover(cx);
                }
            }))
            .on_mouse_down_out(cx.listener(|this, _: &MouseDownEvent, _, cx| {
                this.close_left_bar_popover(cx);
            }))
            .child(list);
        Some(
            deferred(
                anchored()
                    .position(popover.at)
                    .snap_to_window_with_margin(px(8.))
                    .child(body),
            )
            .with_priority(2)
            .into_any_element(),
        )
    }

    /// Whether the button is one this window has at all (Tasks only with
    /// the task workspace, Projects and Librarian with projects, and so on).
    pub(crate) fn left_bar_offers(&self, button: Button) -> bool {
        match button {
            Button::Tasks => self.task_workspace_on(),
            Button::Scheduled => self.schedules_supported,
            Button::Projects | Button::Librarian => self.projects_supported,
            Button::LivePages => self.live_pages.on,
            Button::Quilt => self.quilt_on(),
            Button::Plugins => self.plugins_page.on,
            Button::Recipes | Button::Updates | Button::Usage => true,
        }
    }

    /// The three-way switch for one button. Needs me is greyed out on a
    /// button that never needs Mike.
    fn left_bar_switch(&self, button: Button, now: Show, cx: &mut Context<Self>) -> AnyElement {
        let accent = style::control_accent(cx);
        let secondary = style::secondary_text(cx);
        let border = cx.theme().border;
        let mut switch = h_flex()
            .flex_none()
            .rounded(px(6.))
            .border_1()
            .border_color(border)
            .overflow_hidden();
        for show in Show::ALL {
            let on = now == show;
            let can = show != Show::NeedsYou || button.can_need_you();
            let tip = match (can, show) {
                (false, _) => format!("{} never needs you", button.label()),
                (true, Show::Always) => format!("Always show {}", button.label()),
                (true, Show::NeedsYou) => {
                    format!("Show {} only when it needs you", button.label())
                }
                (true, Show::Hidden) => {
                    format!("Hide {}. Its shortcut and ⌘K still open it", button.label())
                }
            };
            let part = tipped(
                div()
                    .id(SharedString::from(format!(
                        "left-bar-{}-{}",
                        button.key(),
                        show.key()
                    )))
                    .px(px(7.))
                    .py(px(3.))
                    .text_size(px(11.))
                    .when(on, |s| s.bg(accent).text_color(gpui_kit::white()))
                    .when(!on && can, |s| {
                        s.text_color(secondary)
                            .cursor_pointer()
                            .hover(|s| s.bg(style::hover_fill(cx)))
                    })
                    .when(!can, |s| s.text_color(secondary.opacity(0.4)))
                    .child(show.short_label()),
                tip,
            );
            switch = switch.child(if can && !on {
                part.on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
                    this.set_left_bar_rule(button, show, cx);
                }))
                .into_any_element()
            } else {
                part.into_any_element()
            });
        }
        switch.into_any_element()
    }

    /// The same choices at the foot of Tasks' and Updates' own popovers.
    pub(crate) fn left_bar_popover_foot(
        &self,
        button: Button,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let now = self.left_bar_rules().get(button);
        let secondary = style::secondary_text(cx);
        let mut foot = v_flex()
            .gap(px(1.))
            .child(
                div()
                    .h(px(1.))
                    .mx(px(8.))
                    .mb(px(3.))
                    .bg(style::hairline(cx)),
            )
            .child(
                h_flex()
                    .px(px(8.))
                    .py(px(2.))
                    .justify_between()
                    .items_center()
                    .child(
                        div()
                            .text_size(px(11.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(secondary)
                            .child("In the left bar"),
                    )
                    .child(self.left_bar_switch(button, now, cx)),
            );
        let edit = tipped(
            h_flex()
                .id(SharedString::from(format!(
                    "left-bar-edit-{}",
                    button.key()
                )))
                .px(px(8.))
                .py(px(4.))
                .rounded(px(6.))
                .text_size(px(12.))
                .text_color(style::control_accent(cx))
                .cursor_pointer()
                .hover(|s| s.bg(style::hover_fill(cx)))
                .child("Edit Left Bar…"),
            "Choose which buttons the left bar shows, and when",
        )
        .on_click(cx.listener(|this, e: &ClickEvent, window, cx| {
            let at = e.position();
            this.open_left_bar_popover(at, window, cx);
        }));
        foot = foot.child(edit);
        foot.into_any_element()
    }
}

fn show_symbol(show: Show) -> &'static str {
    match show {
        Show::Always => "eye",
        Show::NeedsYou => "bell",
        Show::Hidden => "eye.slash",
    }
}
