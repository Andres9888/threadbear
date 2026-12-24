// What the Plugins page starts with: "What would you like Threadbear to do?"
// (the rules and the words: core's plugins_find.rs). It finds a plugin you
// have, or starts a thread that makes one. There only where the runner can
// (`plugins.list`'s `find`).
use super::{centred, listed::found_row, look, page_title, PluginAction};
use crate::app::Threadbear;
use crate::now_ms;
use crate::push_button::PushButton;
use crate::sidebar::{icon, tipped, MenuAction, MenuRow, Palette, LEADING};
use crate::spinner::Spinner;
use crate::style::{self, px};
use crate::{call, call_action};
use gpui_kit::component::input::{Input, InputEvent, InputState};
use gpui_kit::component::{h_flex, v_flex, Sizable as _, StyledExt as _};
use gpui_kit::prelude::*;
use gpui_kit::*;
use serde_json::{json, Value};
use std::time::Duration;
use threadbear_core::inbox::{folder_name, ThreadSummary};
use threadbear_core::new_thread::{Draft, NewThreadPicks};
use threadbear_core::plugins_find as rules;
use threadbear_core::plugins_find::{Among, Answer, Found, Start, Wish};
use threadbear_core::plugins_listed;
use threadbear_core::plugins_page::shown_path;

const BOX_TIP: &str = "Say what you'd like. Return looks straight away";
const EXAMPLE_TIP: &str = "Put this in the box";
const FOR_TIP: &str = "Pick which project it's for";
const MAKE_TIP: &str = "Start a thread that makes this plugin for you";
const ROW_TIP: &str = "Say what you'd like, and find a plugin for it or have one made";

/// What it holds (`PluginsState::get`).
#[derive(Default)]
pub(super) struct Get {
    input: Option<(Entity<InputState>, Subscription)>,
    wish: Wish,
    /// The pause before it looks, or the question: a newer one stops it.
    asking: Option<Task<()>>,
    /// Which project one that's made is for. None is every project.
    project: Option<String>,
    /// The thread that makes one is starting.
    making: bool,
    problem: Option<String>,
}

impl Threadbear {
    fn wish_input(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Entity<InputState> {
        if let Some((input, _)) = &self.plugins_page.get.input {
            return input.clone();
        }
        let input = cx.new(|cx| InputState::new(window, cx).placeholder(rules::HINT));
        let events = cx.subscribe(&input, |this, input, ev: &InputEvent, cx| {
            let get = &mut this.plugins_page.get;
            let start = match ev {
                InputEvent::Change => get.wish.typed(&input.read(cx).value()),
                InputEvent::PressEnter { .. } => get.wish.pressed(),
                _ => return,
            };
            if matches!(ev, InputEvent::Change) {
                get.problem = None;
            }
            this.look_for_plugin(start, cx);
            cx.notify();
        });
        self.plugins_page.get.input = Some((input.clone(), events));
        input
    }

    /// The pause and then the question, or the question now.
    fn look_for_plugin(&mut self, start: Start, cx: &mut Context<Self>) {
        let (asked, pause) = match start {
            Start::Nothing => return,
            Start::Pause(n) => (n, true),
            Start::Ask(n) => (n, false),
        };
        let client = self.client.clone();
        self.plugins_page.get.asking = Some(cx.spawn(async move |this, cx| {
            if pause {
                cx.background_executor()
                    .timer(Duration::from_millis(rules::PAUSE_MS))
                    .await;
            }
            let text = this.update(cx, |this, _| {
                let wish = &this.plugins_page.get.wish;
                wish.paused(asked).then(|| wish.text().to_owned())
            });
            let Ok(Some(text)) = text else { return };
            let answer = call(client, "plugins.find", json!({ "text": text })).await;
            this.update(cx, |this, cx| {
                let state = &mut this.plugins_page;
                for listed in answer.iter().flat_map(plugins_listed::found) {
                    state.others.directory.know(listed);
                }
                let answer = answer.map(|v| rules::hits(&v)).map_err(|e| e.message);
                state.get.wish.answered(asked, answer);
                cx.notify();
            })
            .ok();
        }));
    }

    /// An example, clicked, or the specs' words.
    pub(super) fn set_wish(&mut self, words: &str, window: &mut Window, cx: &mut Context<Self>) {
        let input = self.wish_input(window, cx);
        input.update(cx, |state, cx| state.set_value(words, window, cx));
        window.focus(&input.read(cx).focus_handle(cx), cx);
        crate::web_panels::keyboard_to_app(window);
        // A value that's set says nothing of having changed.
        let start = self.plugins_page.get.wish.typed(words);
        self.look_for_plugin(start, cx);
        cx.notify();
    }

    pub(super) fn set_make_for(&mut self, folder: Option<String>, cx: &mut Context<Self>) {
        let get = &mut self.plugins_page.get;
        (get.project, get.problem) = (folder, None);
        cx.notify();
    }

    /// Make it: the runner says where and what to tell it, and a thread starts
    /// there as a new one would, on the same login, model and access. It opens.
    fn make_plugin(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let get = &mut self.plugins_page.get;
        if get.making || !get.wish.said() {
            return;
        }
        (get.making, get.problem) = (true, None);
        let mut params = json!({ "text": get.wish.text() });
        if let Some(project) = &get.project {
            params["project"] = json!(project);
        }
        cx.notify();
        let client = self.client.clone();
        cx.spawn_in(window, async move |this, cx| {
            let brief = call_action(client.clone(), "plugins.brief", params).await;
            let made = match brief {
                Ok(brief) => {
                    let Ok(params) = this.update(cx, |this, _| this.make_thread_params(&brief))
                    else {
                        return;
                    };
                    call_action(client, "threads.create", params).await
                }
                Err(e) => Err(e),
            };
            let made = made.map_err(|e| e.message).and_then(|v| {
                serde_json::from_value::<ThreadSummary>(v["thread"].clone())
                    .ok()
                    .filter(|t| !t.id.is_empty())
                    .ok_or_else(|| "The runner didn't say what thread it started.".to_owned())
            });
            this.update_in(cx, |this, window, cx| this.made_plugin(made, window, cx))
                .ok();
        })
        .detach();
    }

    fn make_thread_params(&self, brief: &Value) -> Value {
        let picks = NewThreadPicks {
            cwd: brief["cwd"].as_str().map(str::to_owned),
            ..Default::default()
        };
        let draft = Draft {
            logins: &self.logins,
            picks: &picks,
            mem: &self.new_thread.prefs.remembered,
            home: &crate::files::home_dir(),
            now_ms: now_ms(),
        };
        let text = brief["text"].as_str().unwrap_or_default();
        let mut params = draft.create_params(text, Vec::new(), false);
        // It reads the project and writes in your home folder: nothing to land.
        params["worktree"] = json!(false);
        params
    }

    fn made_plugin(
        &mut self,
        made: Result<ThreadSummary, String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.plugins_page.get.making = false;
        match made {
            Ok(thread) => {
                // The page is as new for the next one.
                let input = self.plugins_page.get.input.as_ref().map(|(i, _)| i.clone());
                if let Some(input) = input {
                    input.update(cx, |state, cx| state.set_value("", window, cx));
                }
                let get = &mut self.plugins_page.get;
                get.wish.typed("");
                get.project = None;
                let id = thread.id.clone();
                if !self.threads.contains_key(&id) {
                    self.store_reply_summary(thread);
                }
                self.open_thread_from_page(id, window, cx);
            }
            Err(why) => self.plugins_page.get.problem = Some(why),
        }
        cx.notify();
    }

    fn make_for_menu(&self) -> Vec<MenuRow> {
        let home = crate::files::home_dir();
        let picked = &self.plugins_page.get.project;
        let row = |title: String, symbol, folder: Option<String>| {
            let on = folder == *picked;
            let action = MenuAction::Plugin(PluginAction::MakeFor { folder });
            MenuRow::item(title, symbol, action).checked(on)
        };
        let mut folders = self.plugin_project_choices(&[]);
        // One chosen by hand, that no thread's in.
        folders.extend(picked.clone().filter(|f| !folders.contains(f)));
        let mut rows = vec![
            row("Every project".to_owned(), "square.grid.2x2", None),
            MenuRow::separator(),
        ];
        rows.extend((folders.into_iter()).map(|f| row(shown_path(&f, &home), "folder", Some(f))));
        rows.push(MenuRow::item(
            "Choose a Folder…",
            "folder.badge.plus",
            MenuAction::Plugin(PluginAction::ChooseMakeFor),
        ));
        rows
    }

    // --------------------------------------------------------- the drawing

    /// The list's first row: this page, with no plugin picked.
    pub(super) fn render_get_row(&self, p: &Palette, cx: &mut Context<Self>) -> AnyElement {
        let lit = self.plugins_page_showing() && self.plugins_page.picked.is_none();
        let (hover, selected) = (p.hover, style::sidebar_selected(cx));
        tipped!(
            h_flex()
                .mt(px(6.))
                .items_center()
                .gap(px(12.))
                .px(px(LEADING))
                .py(px(8.))
                .rounded(px(8.))
                .when(lit, |s| s.bg(selected))
                .when(!lit, move |s| s.hover(move |s| s.bg(hover))),
            "plugins-get",
            ROW_TIP,
            gpui_kit::Role::ListItem
        )
        .on_click(cx.listener(|this, _: &ClickEvent, window, cx| {
            this.shows_home = true;
            this.show_all_listed(false, cx);
            let input = this.wish_input(window, cx);
            window.focus(&input.read(cx).focus_handle(cx), cx);
            crate::web_panels::keyboard_to_app(window);
        }))
        .child(
            div()
                .flex_none()
                .size(px(32.))
                .rounded(px(8.))
                .flex()
                .items_center()
                .justify_center()
                .bg(p.field_fill)
                .child(icon("magnifyingglass", 15., p.fg)),
        )
        .child(
            v_flex()
                .flex_1()
                .min_w_0()
                .gap(px(1.))
                .child(
                    div()
                        .truncate()
                        .text_size(px(style::size::SIDEBAR_TITLE))
                        .line_height(px(18.))
                        .text_color(p.fg)
                        .child(rules::ROW),
                )
                .child(
                    div()
                        .truncate()
                        .text_size(px(style::size::DETAIL))
                        .line_height(px(17.))
                        .text_color(p.secondary)
                        .child(rules::ROW_LINE),
                ),
        )
        .into_any_element()
    }

    pub(super) fn render_get_page(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let input = self.wish_input(window, cx);
        let get = &self.plugins_page.get;
        let answer = self.wish_answer();
        let said = get.wish.said();
        let found = matches!(answer, Some(Answer::Found(_)));
        let warned =
            matches!(&answer, Some(Answer::Found(of)) if of.iter().any(|g| g.note.is_some()));
        let page = v_flex()
            .w_full()
            .pt(px(26.))
            .gap(px(24.))
            .child(
                v_flex()
                    .w_full()
                    .gap(px(18.))
                    .child(centred(page_title(rules::TITLE.to_owned())))
                    .child(self.render_wish_box(&input, window, cx)),
            )
            .children(answer.map(|a| render_answer(a, cx)));
        let page = if said {
            page.child(self.render_make(found, cx))
        } else {
            page.child(render_examples(cx))
        };
        page.children(self.render_newest(warned, cx))
            .into_any_element()
    }

    fn wish_answer(&self) -> Option<Answer> {
        let state = &self.plugins_page;
        (state.get.wish).answer(&state.list, &state.others.directory)
    }

    fn render_wish_box(
        &self,
        input: &Entity<InputState>,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let edge = if input.read(cx).focus_handle(cx).is_focused(window) {
            style::accent(cx)
        } else {
            style::card_border(cx)
        };
        let clear = input.clone();
        tipped!(
            h_flex()
                .w_full()
                .h(px(48.))
                .px(px(16.))
                .gap(px(12.))
                .items_center()
                .rounded(px(14.))
                .bg(style::card_background(cx))
                .border_1()
                .border_color(edge),
            "plugins-wish",
            BOX_TIP,
            gpui_kit::Role::GenericContainer
        )
        .capture_key_down(cx.listener(move |this, ev: &KeyDownEvent, window, cx| {
            if ev.keystroke.key == "escape" && !clear.read(cx).value().is_empty() {
                this.set_wish("", window, cx);
                cx.stop_propagation();
            }
        }))
        .child(icon("sparkles", 17., style::secondary_text(cx)))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .text_size(px(15.))
                .child(Input::new(input).appearance(false).pl(px(0.))),
        )
        .when(self.plugins_page.get.wish.looking(), |s| {
            s.child(
                Spinner::new()
                    .color(style::secondary_text(cx))
                    .with_size(px(14.)),
            )
        })
        .into_any_element()
    }

    /// Have an agent make it: who for, and the button.
    fn render_make(&self, found: bool, cx: &mut Context<Self>) -> AnyElement {
        let get = &self.plugins_page.get;
        let making = get.making;
        let place = match &get.project {
            Some(folder) => format!("For {}", folder_name(folder)),
            None => format!("For {}", rules::EVERY_PROJECT),
        };
        let place = PushButton::new("plugins-make-for", place, FOR_TIP)
            .menu()
            .render(
                cx,
                cx.listener(move |this, ev: &ClickEvent, window, cx| {
                    if !making {
                        let rows = this.make_for_menu();
                        this.open_menu(None, rows, ev.position(), false, window, cx);
                    }
                }),
            );
        let make = super::blue_button("plugins-make", MAKE_TIP.to_owned(), !making, making, cx)
            .when(!making, |s| {
                s.on_click(
                    cx.listener(|this, _: &ClickEvent, window, cx| this.make_plugin(window, cx)),
                )
            })
            .child("Make it");
        let card = look::card(cx)
            .border_dashed()
            .child(
                h_flex()
                    .w_full()
                    .items_center()
                    .gap(px(14.))
                    .child(tile_of("hammer", cx))
                    .child(
                        // On a narrow page the buttons go under the words.
                        h_flex()
                            .flex_1()
                            .min_w_0()
                            .flex_wrap()
                            .items_center()
                            .gap_x(px(14.))
                            .gap_y(px(10.))
                            .child(
                                v_flex()
                                    .flex_1()
                                    .min_w(px(220.))
                                    .child(
                                        div()
                                            .text_size(px(14.))
                                            .line_height(px(20.))
                                            .font_semibold()
                                            .child(rules::MAKE),
                                    )
                                    .child(look::quiet(cx).child(rules::MAKE_LINE)),
                            )
                            .child(h_flex().flex_none().gap(px(8.)).child(place).child(make)),
                    ),
            )
            .children((get.problem.as_deref()).map(|why| look::problem_line(why, cx)));
        v_flex()
            .w_full()
            .when(found, |s| s.child(look::heading("Or have your own")))
            .child(card)
            .into_any_element()
    }

    #[cfg(feature = "automation")]
    pub(super) fn get_dump(&self) -> Value {
        let state = &self.plugins_page;
        let get = &state.get;
        let rows = |of: &Among| {
            (of.rows.iter())
                .map(|r| json!({ "name": r.name, "line": r.line, "stands": r.stands, "by": r.by }))
                .collect::<Vec<_>>()
        };
        let answer = self.wish_answer().map(|a| match a {
            Answer::Found(groups) => json!({ "groups": groups.iter().map(|g| json!({ "heading": g.heading, "note": g.note, "rows": rows(g) })).collect::<Vec<_>>() }),
            Answer::Nothing => json!({ "nothing": true }),
            Answer::Failed(why) => json!({ "failed": why }),
        });
        json!({
            "showing": state.list.find && state.picked.is_none() && !state.others.all,
            "text": get.wish.text(),
            "looking": get.wish.looking(),
            "answer": answer,
            "makes": get.wish.said().then(|| get.project.as_deref().unwrap_or(rules::EVERY_PROJECT)),
            "making": get.making,
            "problem": get.problem,
        })
    }
}

fn tile_of(symbol: &'static str, cx: &App) -> Div {
    div()
        .flex_none()
        .size(px(40.))
        .rounded(px(10.))
        .flex()
        .items_center()
        .justify_center()
        .bg(style::label_text(cx).opacity(0.08))
        .child(icon(symbol, 19., style::label_text(cx)))
}

fn render_examples(cx: &mut Context<Threadbear>) -> AnyElement {
    let hover = style::card_background(cx);
    let rows = rules::EXAMPLES.iter().enumerate().map(|(i, words)| {
        tipped!(
            h_flex()
                .w_full()
                .px(px(10.))
                .py(px(8.))
                .gap(px(10.))
                .items_center()
                .rounded(px(8.))
                .text_size(px(14.))
                .line_height(px(20.))
                .hover(move |s| s.bg(hover)),
            ("plugins-example", i),
            format!("{EXAMPLE_TIP}: {words}")
        )
        .on_click(cx.listener(|this, _: &ClickEvent, window, cx| this.set_wish(words, window, cx)))
        .child(icon(
            "arrow.turn.down.right",
            13.,
            style::secondary_text(cx),
        ))
        .child(div().min_w_0().child(*words))
    });
    v_flex()
        .w_full()
        .child(look::heading("For example").px(px(10.)))
        .children(rows)
        .into_any_element()
}

fn render_answer(answer: Answer, cx: &mut Context<Threadbear>) -> AnyElement {
    match answer {
        Answer::Failed(why) => look::problem_line(&why, cx),
        Answer::Nothing => look::quiet(cx).child(rules::NOTHING).into_any_element(),
        Answer::Found(groups) => v_flex()
            .w_full()
            .gap(px(24.))
            .children(groups.into_iter().map(|g| render_among(g, cx)))
            .into_any_element(),
    }
}

/// Yours, or other people's with a word on what that means.
fn render_among(of: Among, cx: &mut Context<Threadbear>) -> AnyElement {
    let rows: Vec<AnyElement> = (of.rows.into_iter())
        .map(|r: Found| found_row(r.pick, &r.tile, r.name, r.by, r.line, r.stands, cx))
        .collect();
    v_flex()
        .w_full()
        .gap(px(8.))
        .child(
            h_flex()
                .w_full()
                .flex_wrap()
                .gap_x(px(8.))
                .items_baseline()
                .child(look::heading(of.heading).pb(px(0.)))
                .children(of.note.map(|n| look::quiet(cx).child(n))),
        )
        .children(rows)
        .into_any_element()
}
