// The window that sets Cloud up (docs/cloud-runner.md): its steps down the
// left, the one it's at on the right. Mike picked it in Dec 2026 over a card on
// the message box, a panel beside it and a page of its own: it's a big step,
// and may have more places than Fly to choose from one day. It opens from
// Set up… in Runs on, the link under the new-thread box and a waiting thread's
// card (cloud_card.rs, where the calls its buttons make are). What it says is
// threadbear_core::cloud's `setup`, from how Cloud is, so closing it loses
// nothing: it opens again where it was.
use crate::a11y::A11yRole as _;
use crate::app::Threadbear;
use crate::cloud_card::cloud_button;
use crate::style::{self, px};
use crate::tips::Tip as _;
use gpui_kit::base::TestSupportExt as _;
use gpui_kit::component::dialog::DialogEntrance;
use gpui_kit::component::input::{Input, InputEvent, InputState};
use gpui_kit::component::{
    h_flex, v_flex, ActiveTheme as _, Sizable as _, StyledExt as _, WindowExt as _,
};
use gpui_kit::prelude::*;
use gpui_kit::*;
use std::sync::{Arc, OnceLock};
use std::time::Instant;
use threadbear_core::cloud::{self, Body, Mark, Page, Press, Row, Setup, Size, STEPS};

const CLOSE_TIP: &str = "Close. It opens again where you left it";

/// The bear's picture at the foot of the steps, in points: its files are
/// twice this, all in one frame, standing on its bottom edge.
const BEAR: (f32, f32) = (166., 124.);
/// Shorter than this, the window has no room for it under the steps.
const BEAR_NEEDS: f32 = 400.;

/// What the bear's up to at each step.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Bear {
    Cloud,
    Map,
    Plug,
    Coins,
    Keys,
    Spanner,
    Asleep,
    Dizzy,
}

impl Bear {
    fn at(setup: &Setup) -> Bear {
        if setup.card.mark == Mark::Trouble {
            return Bear::Dizzy;
        }
        match setup.at {
            0 => Bear::Cloud,
            1 => Bear::Map,
            2 => Bear::Plug,
            3 => Bear::Coins,
            4 => Bear::Keys,
            5 => Bear::Spanner,
            _ => Bear::Asleep,
        }
    }

    /// Every picture, in the order of `Bear`.
    fn pictures() -> &'static [Arc<Image>] {
        static BEARS: OnceLock<Vec<Arc<Image>>> = OnceLock::new();
        BEARS.get_or_init(|| {
            [
                &include_bytes!("../../../shared/art/cloud/what.png")[..],
                &include_bytes!("../../../shared/art/cloud/where.png")[..],
                &include_bytes!("../../../shared/art/cloud/connect.png")[..],
                &include_bytes!("../../../shared/art/cloud/pays.png")[..],
                &include_bytes!("../../../shared/art/cloud/logins.png")[..],
                &include_bytes!("../../../shared/art/cloud/create.png")[..],
                &include_bytes!("../../../shared/art/cloud/ready.png")[..],
                &include_bytes!("../../../shared/art/cloud/trouble.png")[..],
            ]
            .into_iter()
            .map(|bytes| Arc::new(Image::from_bytes(ImageFormat::Png, bytes.to_vec())))
            .collect()
        })
    }

    fn image(self) -> Arc<Image> {
        Bear::pictures()[self as usize].clone()
    }

    fn label(self) -> &'static str {
        match self {
            Bear::Cloud => "The green bear working on a laptop, sitting on a cloud",
            Bear::Map => "The green bear reading a map with a pin in it",
            Bear::Plug => "The green bear plugging a cable into a cloud",
            Bear::Coins => "The green bear dropping a coin in a jar",
            Bear::Keys => "The green bear holding up a ring of keys",
            Bear::Spanner => "The green bear in a hard hat, tightening a bolt on a machine",
            Bear::Asleep => "The green bear asleep on a cloud",
            Bear::Dizzy => "The green bear, dizzy, beside a machine that broke down",
        }
    }
}

struct SetupWindow {
    app: WeakEntity<Threadbear>,
    focus: FocusHandle,
    focused: bool,
    /// The other provider's name, on the pages that ask for one.
    provider: Entity<InputState>,
    /// The page the keyboard was last put right for.
    page: Page,
    bear: Option<Bear>,
    /// When the bear last wobbled: at each new step, and when it's poked.
    wobbled: Option<Instant>,
    _changes: [Subscription; 2],
}

impl Threadbear {
    /// Opens it. `for_thread`: from a thread that waits for Cloud, not the
    /// new-thread box.
    pub(crate) fn open_cloud_setup(
        &mut self,
        for_thread: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if window.has_active_dialog(cx) {
            return;
        }
        self.cloud.setup = Some(for_thread);
        self.load_cloud(cx);
        let app = cx.entity();
        let (typed, page) = (self.cloud.picks.provider.clone(), self.cloud.picks.page);
        let provider = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder("Which provider? Hetzner, say")
                .default_value(typed)
        });
        let view = cx.new(|cx| SetupWindow {
            app: app.downgrade(),
            focus: cx.focus_handle(),
            focused: false,
            page,
            bear: None,
            wobbled: None,
            _changes: [
                cx.observe(&app, |_, _, cx| cx.notify()),
                cx.subscribe(
                    &provider,
                    |this: &mut SetupWindow, input, ev: &InputEvent, cx| {
                        if matches!(ev, InputEvent::Change) {
                            let name = input.read(cx).value().to_string();
                            this.app
                                .update(cx, |t, cx| {
                                    t.cloud.picks.provider = name;
                                    cx.notify();
                                })
                                .ok();
                        }
                    },
                ),
            ],
            provider,
        });
        let app = app.downgrade();
        window.open_dialog(cx, move |dialog, _, cx| {
            let app = app.clone();
            dialog
                .w(px(720.))
                .centered()
                .entrance(DialogEntrance::FadeSlide)
                .p(px(0.))
                .bg(cx.theme().popover)
                .border_1()
                .border_color(style::card_border(cx))
                .rounded(px(14.))
                .overflow_hidden()
                .close_button(false)
                // The second press of a double click lands out here.
                .overlay_closable(false)
                .child(view.clone())
                // Return never presses anything: some of it costs money.
                .on_ok(|_, _, _| false)
                // Escape, and every other way out.
                .on_close(move |_, _, cx| {
                    app.update(cx, |t, cx| {
                        t.cloud.setup = None;
                        cx.notify();
                    })
                    .ok();
                })
        });
        crate::web_panels::keyboard_to_app(window);
        cx.notify();
    }

    pub(crate) fn close_cloud_setup(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.cloud.setup.take().is_some() {
            window.close_dialog(cx);
            cx.notify();
        }
    }

    /// What it shows, while it's open.
    pub(crate) fn cloud_setup_shown(&self) -> Option<Setup> {
        let for_thread = self.cloud.setup?;
        let mut setup = cloud::setup(&self.cloud.answer, &self.cloud.picks, for_thread);
        // Nowhere for an agent to do it.
        if self.own_checkout().is_none() {
            setup.links.retain(|l| l.press != Press::Go(Page::Agent));
        }
        Some(setup)
    }
}

impl Render for SetupWindow {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if !self.focused {
            self.focused = true;
            self.focus.focus(window, cx);
            crate::web_panels::keyboard_to_app(window);
            // Decoded now, or each step's bear is gone for a frame or two
            // while GPUI reads its picture the first time.
            for picture in Bear::pictures() {
                picture.clone().get_render_image(window, cx);
            }
        }
        let shown = self.app.upgrade().and_then(|app| {
            let t = app.read(cx);
            Some((
                t.cloud_setup_shown()?,
                t.cloud.picks.page,
                t.cloud.busy.clone(),
                t.cloud.error.clone(),
            ))
        });
        // On its way out.
        let Some((setup, page, busy, error)) = shown else {
            return div().into_any_element();
        };
        if self.page != page {
            self.page = page;
            // To the name on a page that asks for one, and off it after.
            if matches!(page, Page::Request | Page::Agent) {
                self.provider.update(cx, |p, cx| p.focus(window, cx));
                crate::web_panels::keyboard_to_app(window);
            } else {
                self.focus.focus(window, cx);
                crate::web_panels::keyboard_to_app(window);
            }
        }
        let bear = Bear::at(&setup);
        if self.bear != Some(bear) {
            // Not on opening: the window's own entrance is enough.
            if self.bear.replace(bear).is_some() {
                self.wobble(cx);
            }
        }
        // The same height at every step, so its buttons stay where they are.
        let height = px(420.).min((window.viewport_size().height - px(80.)).max(px(200.)));
        let bear = (height >= px(BEAR_NEEDS)).then(|| self.render_bear(bear, cx));
        h_flex()
            .id("cloud-setup")
            .track_focus(&self.focus)
            .w_full()
            .h(height)
            .items_stretch()
            .text_size(px(style::size::LABEL))
            .line_height(px(18.))
            .text_color(style::label_text(cx))
            .child(render_steps(&setup, bear, cx))
            .child(self.render_step(&setup, busy.as_ref(), error, cx))
            .into_any_element()
    }
}

fn render_steps(setup: &Setup, bear: Option<AnyElement>, cx: &App) -> AnyElement {
    let mut rail = v_flex()
        .id("cloud-setup-steps")
        .flex_none()
        .w(px(190.))
        .px(px(12.))
        .py(px(20.))
        .gap(px(2.))
        // The window's own corners: what's in it isn't cut to them.
        .rounded_l(px(13.))
        .bg(cx.theme().background)
        .border_r_1()
        .border_color(style::hairline(cx))
        .child(
            h_flex()
                .gap(px(8.))
                .px(px(8.))
                .pb(px(12.))
                .text_size(px(14.))
                .font_semibold()
                .child(
                    crate::icons::symbol(crate::icons::VIRTUAL_RUNNER)
                        .with_size(px(16.))
                        .text_color(style::accent(cx)),
                )
                .child("Set up Cloud"),
        );
    for (ix, name) in STEPS.iter().enumerate() {
        let (done, now) = (ix < setup.at, ix == setup.at);
        let ring = div()
            .flex_none()
            .size(px(18.))
            .rounded_full()
            .flex()
            .items_center()
            .justify_center()
            .text_size(px(11.))
            .line_height(px(14.));
        let ring = if done {
            ring.child(
                crate::icons::symbol("checkmark")
                    .with_size(px(12.))
                    .text_color(cx.theme().success),
            )
        } else if now {
            ring.bg(style::accent(cx))
                .text_color(style::on_accent_text(cx))
                .child((ix + 1).to_string())
        } else {
            ring.border_1()
                .border_color(style::faint_text(cx))
                .child((ix + 1).to_string())
        };
        rail = rail.child(
            h_flex()
                .gap(px(9.))
                .px(px(8.))
                .py(px(7.))
                .rounded(px(7.))
                .when(now, |s| s.bg(style::hover_fill(cx)))
                .when(!now, |s| s.text_color(style::secondary_text(cx)))
                .child(ring)
                .child(*name),
        );
    }
    rail.when_some(bear, |s, bear| {
        s.child(div().flex_1()).child(bear).pb(px(12.))
    })
    .into_any_element()
}

impl SetupWindow {
    fn wobble(&mut self, cx: &App) {
        if !cx.reduce_motion() {
            self.wobbled = Some(Instant::now());
        }
    }

    fn render_bear(&self, bear: Bear, cx: &mut Context<Self>) -> AnyElement {
        div()
            .id("cloud-setup-bear")
            .test_support()
            .role(Role::Image)
            .aria_label(bear.label())
            .flex_none()
            .w(px(BEAR.0))
            .h(px(BEAR.1))
            .on_click(cx.listener(|this, _: &ClickEvent, _, cx| {
                this.wobble(cx);
                cx.notify();
            }))
            .child(crate::home_page::wobbling(bear.image(), BEAR, self.wobbled))
            .into_any_element()
    }

    /// Fly, the one there is, and how big a machine.
    fn render_provider(&self, size: Option<Size>, busy: bool, cx: &App) -> AnyElement {
        let secondary = style::secondary_text(cx);
        let fly = h_flex()
            .id("cloud-provider-fly")
            .gap(px(11.))
            .px(px(13.))
            .py(px(10.))
            .rounded(px(9.))
            .border_1()
            .border_color(style::accent(cx))
            .child(crate::composer_card::radio_circle(true, cx))
            .child(
                v_flex().child(div().font_medium().child("Fly.io")).child(
                    div()
                        .text_color(secondary)
                        .child("In your own Fly account, in the region nearest you."),
                ),
            );
        let paid = |what: String| div().text_color(secondary).child(what);
        let col = v_flex().gap(px(8.)).child(fly);
        let Some(picked) = size else {
            return col.child(paid(Size::Small.cost())).into_any_element();
        };
        let mut sizes = h_flex()
            .id("cloud-sizes")
            .a11y_role(Role::RadioGroup)
            .aria_label("Machine size")
            .gap(px(8.));
        for size in Size::ALL {
            let (app, on) = (self.app.clone(), size == picked);
            sizes = sizes.child(
                v_flex()
                    .id(SharedString::from(format!("cloud-size-{}", size.id())))
                    .test_support()
                    .role(Role::RadioButton)
                    .aria_label(size.name())
                    .aria_selected(on)
                    .flex_1()
                    .min_w_0()
                    .px(px(11.))
                    .py(px(8.))
                    .rounded(px(9.))
                    .border_1()
                    .border_color(if on {
                        style::accent(cx)
                    } else {
                        style::hairline(cx)
                    })
                    .child(div().font_medium().child(size.name()))
                    .child(div().text_color(secondary).child(size.machine()))
                    .child(div().text_color(secondary).child(size.rate()))
                    .tip(format!(
                        "{} shared CPUs and memory, {}",
                        size.machine(),
                        size.rate()
                    ))
                    .when(!busy, |s| {
                        s.cursor_pointer()
                            .hover(|s| s.bg(style::chip_hover_fill(cx)))
                            .on_click(move |_, _, cx| {
                                app.update(cx, |t, cx| t.pick_cloud_size(size, cx)).ok();
                            })
                    }),
            );
        }
        col.child(paid("Machine size".to_owned()).pt(px(4.)))
            .child(sizes)
            .child(paid(
                "You pay Fly while it's awake, plus US$1.50 a month for its disk.".to_owned(),
            ))
            .into_any_element()
    }

    /// The provider's name, and what goes out with it.
    fn render_ask(&self, words: &[String], cx: &App) -> AnyElement {
        v_flex()
            .gap(px(12.))
            .child(
                div()
                    .id("cloud-provider-name")
                    .tip("The provider's name")
                    .child(Input::new(&self.provider).small()),
            )
            .child(
                v_flex()
                    .px(px(13.))
                    .py(px(11.))
                    .gap(px(4.))
                    .rounded(px(9.))
                    .border_1()
                    .border_color(style::hairline(cx))
                    .bg(cx.theme().background)
                    .children(words.iter().enumerate().map(|(ix, w)| {
                        div()
                            // A title, then its words.
                            .when(ix == 0 && words.len() > 1, |s| s.font_medium())
                            .child(w.clone())
                    })),
            )
            .into_any_element()
    }

    /// The quieter ways on, after a question they answer.
    fn render_links(&self, setup: &Setup, busy: bool, cx: &App) -> AnyElement {
        let mut line = h_flex()
            .pt(px(11.))
            .gap(px(14.))
            .border_t_1()
            .border_color(style::hairline(cx))
            .child(
                div()
                    .flex_1()
                    .text_color(style::secondary_text(cx))
                    .child("Want it somewhere else?"),
            );
        for (ix, link) in setup.links.iter().enumerate() {
            let (app, press) = (self.app.clone(), link.press.clone());
            line = line.child(
                div()
                    .id(("cloud-link", ix))
                    .test_support()
                    .role(Role::Button)
                    .aria_label(link.label.clone())
                    .flex_none()
                    .text_color(style::accent(cx))
                    .child(link.label.clone())
                    .tip(link.tip.clone())
                    .when(!busy, |s| {
                        s.cursor_pointer().hover(|s| s.opacity(0.8)).on_click(
                            move |_, window, cx| {
                                app.update(cx, |t, cx| {
                                    t.press_cloud(None, press.clone(), window, cx)
                                })
                                .ok();
                            },
                        )
                    }),
            );
        }
        line.into_any_element()
    }

    fn render_step(
        &self,
        setup: &Setup,
        busy: Option<&Press>,
        error: Option<String>,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let card = &setup.card;
        let secondary = style::secondary_text(cx);
        let mark = match card.mark {
            // Its steps have their own.
            Mark::Spinner if setup.rows.is_empty() => Some(
                crate::spinner::Spinner::new()
                    .color(secondary)
                    .with_size(px(15.))
                    .into_any_element(),
            ),
            Mark::Trouble => Some(
                crate::icons::symbol("exclamationmark.triangle")
                    .with_size(px(16.))
                    .text_color(style::needs_you(cx))
                    .into_any_element(),
            ),
            _ => None,
        };
        let app = self.app.clone();
        let close = div()
            .id("cloud-setup-close")
            .test_support()
            .role(Role::Button)
            .aria_label("Close")
            .flex_none()
            .size(px(24.))
            .flex()
            .items_center()
            .justify_center()
            .rounded(px(6.))
            .cursor_pointer()
            .hover(|s| s.bg(style::hover_fill(cx)))
            .child(
                crate::icons::symbol("xmark")
                    .with_size(px(14.))
                    .text_color(secondary),
            )
            .tip(CLOSE_TIP)
            .on_click(move |_, window, cx| {
                app.update(cx, |t, cx| t.close_cloud_setup(window, cx)).ok();
            });
        let head = h_flex()
            .flex_none()
            .items_start()
            .gap(px(9.))
            .children(mark.map(|m| div().flex_none().pt(px(4.)).child(m)))
            .child(
                div()
                    .id("cloud-setup-title")
                    .flex_1()
                    .min_w_0()
                    .text_size(px(18.))
                    .line_height(px(24.))
                    .font_semibold()
                    .child(card.title.clone()),
            )
            .child(close);
        let body = v_flex()
            .id("cloud-setup-body")
            .flex_1()
            .min_h_0()
            .overflow_y_scroll()
            .gap(px(14.))
            .when(!card.text.is_empty(), |s| {
                s.child(div().text_color(secondary).child(card.text.clone()))
            })
            .when(!card.orgs.is_empty(), |s| {
                s.child(self.render_orgs(setup, busy.is_some(), cx))
            })
            .map(|s| match &setup.body {
                Body::Plain => s,
                Body::Compare => s.child(render_compare(cx)),
                Body::Provider(size) => s.child(self.render_provider(*size, busy.is_some(), cx)),
                Body::Ask(words) => s.child(self.render_ask(words, cx)),
            })
            .when(!setup.rows.is_empty(), |s| {
                s.child(render_rows(&setup.rows, cx))
            })
            .when(!setup.links.is_empty(), |s| {
                s.child(self.render_links(setup, busy.is_some(), cx))
            })
            .when_some(error, |s, e| {
                s.child(
                    div()
                        .id("cloud-setup-error")
                        .text_color(cx.theme().danger)
                        .child(e),
                )
            });
        // Back on the left, the way on at the right.
        let is_back = |p: &Press| matches!(p, Press::Back | Press::Cancel);
        let mut foot = h_flex().flex_none().flex_wrap().gap(px(8.)).items_center();
        let mut pushed = false;
        for (ix, b) in card.buttons.iter().enumerate() {
            if !pushed && !is_back(&b.press) {
                foot = foot.child(div().flex_1());
                pushed = true;
            }
            foot = foot.child(cloud_button(&self.app, ix, b, None, busy));
        }
        v_flex()
            .flex_1()
            .min_w_0()
            .pl(px(26.))
            .pr(px(20.))
            .pt(px(20.))
            .pb(px(18.))
            .gap(px(8.))
            .child(head)
            .child(body)
            .child(foot)
            .into_any_element()
    }

    /// Who pays: a radio row each, the ones with no card on file off.
    fn render_orgs(&self, setup: &Setup, busy: bool, cx: &App) -> AnyElement {
        let mut rows = v_flex()
            .id("cloud-orgs")
            .a11y_role(Role::RadioGroup)
            .aria_label("Who pays for Cloud")
            .gap(px(8.));
        for org in &setup.card.orgs {
            let tip = if org.can_pay {
                format!("{} pays Fly for Cloud", org.label)
            } else {
                format!("{} has no card on Fly yet", org.label)
            };
            let on = org.can_pay && !busy;
            let (app, id) = (self.app.clone(), org.id.clone());
            rows = rows.child(
                h_flex()
                    .id(SharedString::from(format!("cloud-org-{}", org.id)))
                    .test_support()
                    .role(Role::RadioButton)
                    .aria_label(org.label.clone())
                    .aria_selected(org.picked)
                    .w_full()
                    .gap(px(11.))
                    .px(px(13.))
                    .py(px(10.))
                    .rounded(px(9.))
                    .border_1()
                    .border_color(if org.picked {
                        style::accent(cx)
                    } else {
                        style::hairline(cx)
                    })
                    .when(!org.can_pay, |s| s.opacity(0.5))
                    .child(crate::composer_card::radio_circle(org.picked, cx))
                    .child(
                        v_flex()
                            .flex_1()
                            .min_w_0()
                            .child(div().truncate().font_medium().child(org.label.clone()))
                            .child(div().text_color(style::secondary_text(cx)).child(org.note)),
                    )
                    .tip(tip)
                    .when(on, |s| {
                        s.cursor_pointer()
                            .hover(|s| s.bg(style::chip_hover_fill(cx)))
                            .on_click(move |_, _, cx| {
                                app.update(cx, |t, cx| t.pick_cloud_org(id.clone(), cx))
                                    .ok();
                            })
                    }),
            );
        }
        rows.into_any_element()
    }
}

/// This Mac beside Cloud: what the difference is.
fn render_compare(cx: &App) -> AnyElement {
    let side = |icon: &'static str, tint: Hsla, name: &'static str, text: &'static str| {
        v_flex()
            .flex_1()
            .min_w_0()
            .gap(px(5.))
            .px(px(13.))
            .py(px(12.))
            .rounded(px(9.))
            .border_1()
            .border_color(style::hairline(cx))
            .child(
                h_flex()
                    .gap(px(8.))
                    .font_medium()
                    .child(
                        crate::icons::symbol(icon)
                            .with_size(px(16.))
                            .text_color(tint),
                    )
                    .child(name),
            )
            .child(div().text_color(style::secondary_text(cx)).child(text))
    };
    let accent = style::accent(cx);
    h_flex()
        .items_stretch()
        .gap(px(10.))
        .child(side(
            "laptopcomputer",
            style::secondary_text(cx),
            "This Mac",
            "Threads stop when it sleeps or you shut the lid.",
        ))
        .child(
            side(
                crate::icons::VIRTUAL_RUNNER,
                accent,
                cloud::NAME,
                "Threads keep going, and you can check on them from your phone.",
            )
            .bg(accent.opacity(0.1))
            .border_color(accent.opacity(0.5)),
        )
        .into_any_element()
}

fn render_rows(rows: &[Row], cx: &App) -> AnyElement {
    let secondary = style::secondary_text(cx);
    let mut list = v_flex().id("cloud-setup-rows");
    for (ix, row) in rows.iter().enumerate() {
        let line = h_flex().items_start().gap(px(10.)).py(px(8.));
        let marked = |mark: AnyElement, text: &str| {
            h_flex()
                .items_start()
                .gap(px(10.))
                .py(px(6.))
                .child(
                    div()
                        .flex_none()
                        .w(px(16.))
                        .h(px(18.))
                        .flex()
                        .items_center()
                        .child(mark),
                )
                .child(div().flex_1().min_w_0().child(text.to_owned()))
        };
        list = list.child(match row {
            Row::Fact(name, text) => line
                .when(ix > 0, |s| s.border_t_1().border_color(style::hairline(cx)))
                .child(
                    div()
                        .flex_none()
                        .w(px(80.))
                        .text_color(secondary)
                        .child(*name),
                )
                .child(div().flex_1().min_w_0().child(text.clone())),
            Row::Done(text) => marked(
                crate::icons::symbol("checkmark")
                    .with_size(px(13.))
                    .text_color(cx.theme().success)
                    .into_any_element(),
                text,
            ),
            Row::Now(text) => marked(
                crate::spinner::Spinner::new()
                    .color(secondary)
                    .with_size(px(13.))
                    .into_any_element(),
                text,
            ),
            Row::Next(text) => marked(div().into_any_element(), text).text_color(secondary),
        });
    }
    list.into_any_element()
}

#[cfg(feature = "automation")]
impl Threadbear {
    /// The window as `dump` says it, null while it's closed.
    pub(crate) fn cloud_setup_dump(&self) -> serde_json::Value {
        let Some(setup) = self.cloud_setup_shown() else {
            return serde_json::Value::Null;
        };
        let mut dump = Self::card_dump(
            &setup.card,
            self.cloud.busy.as_ref(),
            self.cloud.error.as_deref(),
        );
        dump["step"] = STEPS.get(setup.at).copied().unwrap_or("Ready").into();
        dump["links"] = (setup.links.iter())
            .map(|l| l.label.clone())
            .collect::<Vec<_>>()
            .into();
        dump["size"] = match setup.body {
            Body::Provider(Some(size)) => size.name().into(),
            _ => serde_json::Value::Null,
        };
        dump["words"] = match &setup.body {
            Body::Ask(words) => words.join("\n").into(),
            _ => serde_json::Value::Null,
        };
        dump["rows"] = (setup.rows.iter())
            .map(|r| match r {
                Row::Fact(name, text) => format!("{name}: {text}"),
                Row::Done(text) => format!("[x] {text}"),
                Row::Now(text) => format!("[~] {text}"),
                Row::Next(text) => format!("[ ] {text}"),
            })
            .collect::<Vec<_>>()
            .into();
        dump
    }

    /// `{"cmd":"cloud-setup","show":true}` opens the window as the link under
    /// the new-thread box does, `close` closes it, and `press`, `org` and
    /// `answer` are as `cloud-card`'s.
    pub(crate) fn cloud_setup_command(
        &mut self,
        cmd: &serde_json::Value,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<(), String> {
        if cmd["show"] == true {
            cloud::hint_link(self.cloud.answer.state()).ok_or("Cloud has nothing to set up")?;
            self.press_cloud(None, Press::Show, window, cx);
            return Ok(());
        }
        let setup = self.cloud_setup_shown().ok_or("Cloud's setup isn't open")?;
        if cmd["close"] == true {
            self.close_cloud_setup(window, cx);
            return Ok(());
        }
        if let Some(name) = cmd["size"].as_str() {
            let size = (Size::ALL.into_iter().find(|s| s.name() == name))
                .filter(|_| matches!(setup.body, Body::Provider(Some(_))))
                .ok_or_else(|| format!("no size {name:?} to pick"))?;
            self.pick_cloud_size(size, cx);
            return Ok(());
        }
        if let Some(name) = cmd["provider"].as_str() {
            self.cloud.picks.provider = name.to_owned();
            cx.notify();
            return Ok(());
        }
        let busy = self.cloud.busy.is_some();
        let mut card = setup.card;
        card.buttons.extend(setup.links);
        self.press_on_card(&card, None, busy, cmd, window, cx)
    }
}
