// The Plugins page (the rules and every word on it: core's plugins_page.rs;
// the runner's side: docs/protocol/plugins.md). One of the activity bar's
// views: the plugins your repos suggest and the ones you've added where the
// threads' list is, and the one picked in the main panel.
//
// All of it is there only while the runner says `ui` (its `plugins`
// experiment). Settings > Plugins stays as it was, on its own copy of the
// list (settings_window/plugins.rs).
//
// A plugin's own words are drawn as plain text, whole and wrapped: never as
// markdown or a link, and never cut, as a cut command could hide its end.
// Only a row's name and line in the list can end in an ellipsis, as the page
// beside it has them in full.
use crate::app::Threadbear;
use crate::icons;
use crate::mac_switch::MacSwitch;
use crate::push_button::PushButton;
use crate::shell::SidebarMode;
use crate::sidebar::{icon, TRAILING};
use crate::sidebar::{palette, tipped, MenuAction, MenuRow, Palette, LEADING, OUTER_INSET};
use crate::spinner::Spinner;
use crate::style::{self, px};
use crate::tips::Tip as _;
use crate::{call, call_action};
use gpui_kit::component::dialog::DialogButtonProps;
use gpui_kit::component::{
    h_flex, v_flex, ActiveTheme as _, Sizable as _, StyledExt as _, WindowExt as _,
};
use gpui_kit::prelude::*;
use gpui_kit::*;
use serde_json::{json, Value};
use std::collections::HashMap;
use threadbear_core::plugins_page::{
    self as rules, Act, Detail, Group, Installed, Line, MainButton, Pick, Place, Projects, Section,
    Snapshot, VersionLine,
};

const ADD_TIP: &str = "Add a plugin from a folder on this computer";
/// How many projects the Add a project menu lists.
const PROJECTS_OFFERED: usize = 8;

/// The menu under Add a project, by the plugin's id.
#[derive(Clone, Debug)]
pub(crate) enum PluginAction {
    AddProject { id: String, folder: String },
    ChooseProject { id: String },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Tab {
    Suggested,
    Installed,
}

/// A request on its way for one plugin: what it is (its control spins, and
/// the plugin's others take no clicks), and what it will have changed, shown
/// at once over what the runner last said. It goes when the answer lands, so
/// a refusal puts things back by itself.
struct Pending {
    what: String,
    enabled: Option<bool>,
    place: Option<Place>,
}

/// The runner said no.
struct Refusal {
    /// Nothing for a folder that couldn't be added.
    pick: Option<Pick>,
    message: String,
    /// It's about where the plugin is on, so it goes by that choice.
    about_place: bool,
}

/// What the page holds (`Threadbear::plugins_page`).
#[derive(Default)]
pub(crate) struct PluginsState {
    /// The runner has the page (`plugins.list`'s `ui`). Off until it says so.
    pub(crate) on: bool,
    loaded: bool,
    /// As the runner last said it; `shown` has what's under way on top.
    list: Snapshot,
    /// None until a tab is chosen, by a click or as the page first opens.
    tab: Option<Tab>,
    picked: Option<Pick>,
    pending: HashMap<Pick, Pending>,
    adding: bool,
    refusal: Option<Refusal>,
    /// Where each plugin not yet turned on would be, by its id.
    places: HashMap<String, Place>,
    /// Counts `plugins.list` asks, so an older answer never replaces a newer
    /// one.
    asked: u64,
    list_scroll: ScrollHandle,
    home_scroll: ScrollHandle,
}

impl PluginsState {
    /// The list with what's under way already done.
    fn shown(&self) -> Snapshot {
        let mut list = self.list.clone();
        for p in &mut list.installed {
            let Some(pending) = self.pending.get(&Pick::Installed(p.id.clone())) else {
                continue;
            };
            if let Some(on) = pending.enabled {
                p.enabled = on;
            }
            if let Some(place) = &pending.place {
                p.projects.clone_from(&place.projects);
                p.everywhere = place.everywhere;
            }
        }
        list
    }

    fn tab(&self) -> Tab {
        self.tab.unwrap_or(Tab::Installed)
    }

    /// Whether the plugin's under way with anything, and with `what`.
    fn busy(&self, pick: &Pick, what: &str) -> (bool, bool) {
        self.pending
            .get(pick)
            .map_or((false, false), |p| (true, p.what == what))
    }

    /// Where a plugin being turned on would be.
    fn place(&self, p: &Installed) -> Place {
        self.places
            .get(&p.id)
            .cloned()
            .unwrap_or_else(|| Place::of(p))
    }

    fn refused(&self, pick: &Pick) -> Option<&Refusal> {
        self.refusal
            .as_ref()
            .filter(|r| r.pick.as_ref() == Some(pick))
    }

    /// The main panel for what's picked, while it's still there.
    fn detail(&self) -> Option<(Pick, Detail)> {
        let list = self.shown();
        let pick = self.picked.clone()?;
        let detail = match &pick {
            Pick::Suggested(dir) => rules::suggested_detail(list.suggestion(dir)?),
            Pick::Installed(id) => {
                let p = list.plugin(id)?;
                rules::installed_detail(
                    p,
                    &self.place(p),
                    self.refused(&pick).is_some_and(|r| r.about_place),
                    &crate::files::home_dir(),
                    &threadbear_core::sidebar::local_now(),
                )
            }
        };
        Some((pick, detail))
    }

    /// The folder of what's picked, raw.
    fn folder(&self, pick: &Pick) -> Option<String> {
        match pick {
            Pick::Suggested(dir) => Some(dir.clone()),
            Pick::Installed(id) => self.list.plugin(id).map(|p| p.dir.clone()),
        }
        .filter(|dir| !dir.is_empty())
    }
}

impl Threadbear {
    // ------------------------------------------------------------ the list

    /// After hello, on opening the page, on `plugins.updated` and when the
    /// experiments change: the list, and whether the runner has the page.
    pub(crate) fn load_plugins_page(&mut self, cx: &mut Context<Self>) {
        let client = self.client.clone();
        self.plugins_page.asked += 1;
        let asked = self.plugins_page.asked;
        cx.spawn(async move |this, cx| {
            let answer = call(client, "plugins.list", json!({})).await;
            this.update(cx, |this, cx| {
                if this.plugins_page.asked != asked {
                    return;
                }
                match answer {
                    Ok(v) => this.set_plugins(Snapshot::decode(&v), cx),
                    // A runner from before plugins.
                    Err(e) if e.code == -32601 => this.set_plugins(Snapshot::default(), cx),
                    // Not connected, say: what's shown stays until it is.
                    Err(_) => {}
                }
            })
            .ok();
        })
        .detach();
    }

    fn set_plugins(&mut self, list: Snapshot, cx: &mut Context<Self>) {
        let state = &mut self.plugins_page;
        state.on = list.ui;
        state.loaded = true;
        state.list = if list.ui { list } else { Snapshot::default() };
        // Gone since (removed elsewhere, or a suggestion that's been added).
        // One with an answer still to come is that answer's to move on from.
        let there = match &state.picked {
            Some(pick) if state.pending.contains_key(pick) => true,
            Some(Pick::Suggested(dir)) => state.list.suggestion(dir).is_some(),
            Some(Pick::Installed(id)) => state.list.plugin(id).is_some(),
            None => true,
        };
        if !there {
            state.picked = None;
        }
        // The experiment switched off with its page up: back to the Inbox.
        if !state.on && self.mode == SidebarMode::Plugins {
            self.set_mode(SidebarMode::Inbox, cx);
        }
        cx.notify();
    }

    /// How many added plugins want your OK to reach more: the dot's reason.
    pub(crate) fn plugins_needing_you(&self) -> usize {
        self.plugins_page.list.needs_you()
    }

    /// The page. It opens on what needs you, if anything does. Nothing while
    /// the runner hasn't got it.
    pub(crate) fn show_plugins_page(&mut self, cx: &mut Context<Self>) {
        if !self.plugins_page.on {
            return;
        }
        let state = &mut self.plugins_page;
        let waiting = state.list.installed.iter().find(|p| p.needs_you());
        if let Some(p) = waiting {
            state.tab = Some(Tab::Installed);
            state.picked = Some(Pick::Installed(p.id.clone()));
        } else if state.tab.is_none() {
            let suggest = state.list.installed.is_empty() && !state.list.suggested.is_empty();
            state.tab = Some(if suggest {
                Tab::Suggested
            } else {
                Tab::Installed
            });
        }
        self.set_mode(SidebarMode::Plugins, cx);
        // set_mode leaves things be when the view's already up with its page.
        self.shows_home = true;
        self.load_plugins_page(cx);
        cx.notify();
    }

    fn pick_plugin(&mut self, pick: Option<Pick>, cx: &mut Context<Self>) {
        let state = &mut self.plugins_page;
        if state.picked != pick {
            state.home_scroll.set_offset(Point::default());
        }
        state.picked = pick;
        cx.notify();
    }

    // ------------------------------------------------------------ requests

    /// Sends one of the page's clicks. One at a time for a plugin: `pending`
    /// is on show until the answer lands, and `then` runs once it's worked,
    /// told whether the plugin was still the one on show.
    fn plugin_request(
        &mut self,
        pick: Pick,
        method: &'static str,
        params: Value,
        pending: Pending,
        then: impl FnOnce(&mut Self, bool, &mut Context<Self>) + 'static,
        cx: &mut Context<Self>,
    ) {
        let state = &mut self.plugins_page;
        if state.pending.contains_key(&pick) {
            return;
        }
        let about_place = method == "plugins.trust"
            && params["folder"].is_null()
            && params["everywhere"].is_null()
            && self.main_place_missing(&pick);
        let state = &mut self.plugins_page;
        state.pending.insert(pick.clone(), pending);
        state.refusal = None;
        // An answer still on its way was read before this.
        state.asked += 1;
        cx.notify();
        let going = call_action(self.client.clone(), method, params);
        cx.spawn(async move |this, cx| {
            let answer = going.await;
            this.update(cx, |this, cx| {
                this.plugins_page.pending.remove(&pick);
                let on_show = this.plugins_page.picked.as_ref() == Some(&pick);
                match answer {
                    Ok(v) => {
                        let list = Snapshot::decode(&v);
                        if list.ui {
                            this.plugins_page.asked += 1;
                            this.set_plugins(list, cx);
                        } else {
                            this.load_plugins_page(cx);
                        }
                        then(this, on_show, cx);
                    }
                    Err(e) => {
                        this.plugins_page.refusal = Some(Refusal {
                            pick: Some(pick),
                            message: e.message,
                            about_place,
                        });
                        // The folder may have changed since it was shown.
                        this.load_plugins_page(cx);
                    }
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    /// Whether a plugin has nowhere to be on, so a refusal of a request that
    /// named nowhere is about that.
    fn main_place_missing(&self, pick: &Pick) -> bool {
        let Pick::Installed(id) = pick else {
            return false;
        };
        self.plugins_page
            .list
            .plugin(id)
            .is_some_and(|p| p.has_ui && p.projects.is_empty())
    }

    /// Turn on, Trust and Allow and update: the page's blue button.
    fn press_plugin_main(&mut self, pick: Pick, cx: &mut Context<Self>) {
        let pending = |what: &str| Pending {
            what: what.to_owned(),
            enabled: None,
            place: None,
        };
        match pick.clone() {
            Pick::Suggested(dir) => {
                let Some(s) = self.plugins_page.list.suggestion(&dir).cloned() else {
                    return;
                };
                let Some(digest) = s.digest else { return };
                let had: Vec<String> = (self.plugins_page.list.installed.iter())
                    .map(|p| p.id.clone())
                    .collect();
                self.plugin_request(
                    pick,
                    "plugins.addSuggested",
                    json!({ "dir": s.dir, "digest": digest, "repo": s.repo }),
                    pending("main"),
                    move |this, on_show, cx| {
                        if on_show {
                            this.show_added_plugin(&dir, s.repo, &had, cx);
                        }
                    },
                    cx,
                );
            }
            Pick::Installed(id) => {
                let Some(p) = self.plugins_page.list.plugin(&id).cloned() else {
                    return;
                };
                let mut place = self.plugins_page.place(&p);
                // Blocked says why on the button, which takes no clicks then.
                let params = if self
                    .plugins_page
                    .refused(&pick)
                    .is_some_and(|r| r.about_place)
                {
                    // It was refused for want of a project, whatever the
                    // plugin says it needs: send what's been picked since.
                    rules::trust_request(&p, &place).map(|mut params| {
                        if let Some(first) = place.projects.first() {
                            params["folder"] = json!(first);
                        }
                        params
                    })
                } else {
                    rules::trust_request(&p, &place)
                };
                let Ok(params) = params else { return };
                // Trusting it names one project; the rest go after.
                let more = !params["folder"].is_null() && place.projects.len() > 1;
                self.plugin_request(
                    pick,
                    "plugins.trust",
                    params,
                    pending("main"),
                    move |this, _, cx| {
                        this.plugins_page.places.remove(&id);
                        if more {
                            place.everywhere = false;
                            this.set_plugin_place(&id, place, cx);
                        }
                    },
                    cx,
                );
            }
        }
    }

    /// A suggestion turned on is an installed plugin: its page there. One with
    /// Full access is only added, and its page is where it's trusted, with the
    /// repo that suggested it already picked for what it adds.
    fn show_added_plugin(
        &mut self,
        dir: &str,
        repo: String,
        had: &[String],
        cx: &mut Context<Self>,
    ) {
        let state = &mut self.plugins_page;
        let list = &state.list.installed;
        let added = (list.iter().find(|p| p.dir == dir))
            .or_else(|| list.iter().find(|p| !had.contains(&p.id)));
        if let Some(p) = added.filter(|p| p.first_time()) {
            let place = Place {
                everywhere: false,
                projects: vec![repo],
            };
            state.places.insert(p.id.clone(), place);
        }
        let added = added.map(|p| Pick::Installed(p.id.clone()));
        state.tab = Some(Tab::Installed);
        self.pick_plugin(added, cx);
    }

    fn set_plugin_enabled(&mut self, id: String, on: bool, cx: &mut Context<Self>) {
        let params = json!({ "id": id, "enabled": on });
        let pending = Pending {
            what: "enabled".to_owned(),
            enabled: Some(on),
            place: None,
        };
        let pick = Pick::Installed(id);
        self.plugin_request(
            pick,
            "plugins.setEnabled",
            params,
            pending,
            |_, _, _| {},
            cx,
        );
    }

    /// Where an allowed plugin is on.
    fn set_plugin_place(&mut self, id: &str, place: Place, cx: &mut Context<Self>) {
        let Some(p) = self.plugins_page.list.plugin(id) else {
            return;
        };
        let params = place.request(p);
        let pending = Pending {
            what: "place".to_owned(),
            enabled: None,
            place: Some(place),
        };
        let pick = Pick::Installed(id.to_owned());
        self.plugin_request(
            pick,
            "plugins.setProjects",
            params,
            pending,
            |_, _, _| {},
            cx,
        );
    }

    /// Everywhere, a project added or one taken off: kept here for a plugin
    /// you're still turning on, asked of the runner for one that's allowed.
    fn change_plugin_place(
        &mut self,
        id: &str,
        change: impl FnOnce(&mut Place),
        cx: &mut Context<Self>,
    ) {
        let state = &mut self.plugins_page;
        let Some(p) = state.list.plugin(id).cloned() else {
            return;
        };
        let pick = Pick::Installed(id.to_owned());
        if state.pending.contains_key(&pick) {
            return;
        }
        let choosing = state
            .detail()
            .is_some_and(|(of, d)| of == pick && d.choose.is_some());
        if choosing {
            let mut place = state.place(&p);
            change(&mut place);
            state.places.insert(p.id, place);
            cx.notify();
        } else {
            let mut place = Place {
                everywhere: p.everywhere,
                projects: p.projects,
            };
            change(&mut place);
            self.set_plugin_place(id, place, cx);
        }
    }

    fn go_back_plugin(&mut self, id: String, digest: String, cx: &mut Context<Self>) {
        let params = json!({ "id": id, "digest": digest });
        let pending = Pending {
            what: format!("back:{digest}"),
            enabled: None,
            place: None,
        };
        let pick = Pick::Installed(id);
        self.plugin_request(pick, "plugins.goBack", params, pending, |_, _, _| {}, cx);
    }

    /// Remove, after asking: its versions and what you allowed go with it.
    fn remove_plugin(&mut self, id: String, window: &mut Window, cx: &mut Context<Self>) {
        let Some(p) = self.plugins_page.list.plugin(&id) else {
            return;
        };
        let title = format!("Remove \u{201C}{}\u{201D}?", p.name);
        let entity = cx.entity().downgrade();
        window.open_alert_dialog(cx, move |alert, _, _| {
            let (entity, id) = (entity.clone(), id.clone());
            alert
                .title(title.clone())
                .description("What it adds goes from your threads, and Threadbear forgets what you allowed and its earlier versions. Its folder stays where it is, so you can add it again.")
                .button_props(DialogButtonProps::default().ok_text("Remove").show_cancel(true))
                .on_ok(move |_, _, cx| {
                    let id = id.clone();
                    entity
                        .update(cx, move |this, cx| this.confirmed_remove_plugin(id, cx))
                        .ok();
                    true
                })
        });
    }

    fn confirmed_remove_plugin(&mut self, id: String, cx: &mut Context<Self>) {
        let params = json!({ "id": id });
        let pending = Pending {
            what: "remove".to_owned(),
            enabled: None,
            place: None,
        };
        let pick = Pick::Installed(id);
        self.plugin_request(pick, "plugins.remove", params, pending, |_, _, _| {}, cx);
    }

    /// Add a folder: the folder picker, then `plugins.add`, as Settings >
    /// Plugins has it. It runs nothing until it's turned on.
    fn choose_plugin_folder(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.plugins_page.adding {
            return;
        }
        let paths = cx.prompt_for_paths(PathPromptOptions {
            files: false,
            directories: true,
            multiple: false,
            prompt: Some("Add plugin".into()),
        });
        cx.spawn_in(window, async move |this, cx| {
            if let Ok(Ok(Some(mut paths))) = paths.await {
                if let Some(path) = paths.pop() {
                    this.update(cx, |this, cx| {
                        this.add_plugin_folder(path.to_string_lossy().into_owned(), cx)
                    })
                    .ok();
                }
            }
        })
        .detach();
    }

    fn add_plugin_folder(&mut self, dir: String, cx: &mut Context<Self>) {
        let state = &mut self.plugins_page;
        if state.adding {
            return;
        }
        state.adding = true;
        state.refusal = None;
        cx.notify();
        let going = call_action(self.client.clone(), "plugins.add", json!({ "dir": dir }));
        cx.spawn(async move |this, cx| {
            let answer = going.await;
            this.update(cx, |this, cx| {
                this.plugins_page.adding = false;
                match answer {
                    Ok(v) => {
                        let list = Snapshot::decode(&v["list"]);
                        if list.ui {
                            this.plugins_page.asked += 1;
                            this.set_plugins(list, cx);
                        } else {
                            this.load_plugins_page(cx);
                        }
                        let id = v["plugin"]["id"].as_str().map(str::to_owned);
                        this.plugins_page.tab = Some(Tab::Installed);
                        this.pick_plugin(id.map(Pick::Installed), cx);
                    }
                    Err(e) => {
                        this.plugins_page.refusal = Some(Refusal {
                            pick: None,
                            message: e.message,
                            about_place: false,
                        });
                    }
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    // -------------------------------------------------------- the projects

    /// Folders to offer: the open thread's, then the ones used last, then
    /// your projects' own. A thread in a worktree counts as its checkout.
    fn plugin_project_choices(&self, taken: &[String]) -> Vec<String> {
        let mut threads: Vec<_> = (self.threads.values())
            .filter(|t| !t.is_remote())
            .map(|t| &**t)
            .collect();
        let open = self.selected.as_deref();
        threads.sort_by_cached_key(|t| {
            let first = open == Some(t.id.as_str());
            (!first, std::cmp::Reverse(t.activity_ms()))
        });
        let of_threads = threads.into_iter().map(|t| {
            let checkout = t.worktree.as_ref().and_then(|w| w["mainCheckout"].as_str());
            checkout.unwrap_or(&t.cwd).to_owned()
        });
        let of_projects = self.projects.list.iter().flat_map(|p| p.folders.clone());
        rules::offered_projects(
            of_threads.chain(of_projects),
            &crate::files::home_dir(),
            taken,
            PROJECTS_OFFERED,
        )
    }

    fn plugin_project_menu(&self, id: &str, taken: &[String]) -> Vec<MenuRow> {
        let home = crate::files::home_dir();
        let mut rows: Vec<MenuRow> = self
            .plugin_project_choices(taken)
            .into_iter()
            .map(|folder| {
                MenuRow::item(
                    rules::shown_path(&folder, &home),
                    "folder",
                    MenuAction::Plugin(PluginAction::AddProject {
                        id: id.to_owned(),
                        folder,
                    }),
                )
            })
            .collect();
        if !rows.is_empty() {
            rows.push(MenuRow::separator());
        }
        rows.push(MenuRow::item(
            "Choose a Folder…",
            "folder.badge.plus",
            MenuAction::Plugin(PluginAction::ChooseProject { id: id.to_owned() }),
        ));
        rows
    }

    /// A line of the Add a project menu, chosen (sidebar.rs,
    /// `run_menu_action`).
    pub(crate) fn run_plugin_action(
        &mut self,
        action: PluginAction,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match action {
            PluginAction::AddProject { id, folder } => {
                self.change_plugin_place(&id, |place| place.add(&folder), cx)
            }
            PluginAction::ChooseProject { id } => {
                let paths = cx.prompt_for_paths(PathPromptOptions {
                    files: false,
                    directories: true,
                    multiple: false,
                    prompt: Some("Choose".into()),
                });
                cx.spawn_in(window, async move |this, cx| {
                    if let Ok(Ok(Some(mut paths))) = paths.await {
                        if let Some(path) = paths.pop() {
                            let folder = path.to_string_lossy().into_owned();
                            this.update(cx, |this, cx| {
                                this.change_plugin_place(&id, |place| place.add(&folder), cx)
                            })
                            .ok();
                        }
                    }
                })
                .detach();
            }
        }
        cx.notify();
    }

    // ----------------------------------------------------- the page's list

    /// The list where the threads' is: the page's name and Add a folder, the
    /// two tabs, then the tab's rows in their groups.
    pub(crate) fn render_plugins_list(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let p = palette(cx);
        let list = self.plugins_page.shown();
        let tab = self.plugins_page.tab();
        let mut rows = v_flex()
            .px(px(OUTER_INSET + 4.))
            .pt(px(4.))
            .pb(px(32.))
            .gap(px(6.));
        if let Some(refusal) = (self.plugins_page.refusal.as_ref()).filter(|r| r.pick.is_none()) {
            rows = rows.child(problem_line(&refusal.message, cx));
        }
        let note = self.plugins_note(&list, tab);
        match tab {
            Tab::Suggested => {
                for (repo, of) in list.by_repo() {
                    rows = rows.child(group_heading(format!("{repo} suggests"), &p));
                    for s in of {
                        rows = rows.child(self.render_plugin_card(
                            Pick::Suggested(s.dir.clone()),
                            [s.name.clone(), s.row_meta(), s.row_line()],
                            false,
                            &p,
                            cx,
                        ));
                    }
                }
            }
            Tab::Installed => {
                let now = threadbear_core::sidebar::local_now();
                for (group, of) in list.groups() {
                    rows = rows.child(group_heading(group.label().to_owned(), &p));
                    for plugin in of {
                        rows = rows.child(self.render_plugin_card(
                            Pick::Installed(plugin.id.clone()),
                            [
                                plugin.name.clone(),
                                plugin.row_meta(),
                                plugin.row_line(&now),
                            ],
                            group == Group::NeedsYou,
                            &p,
                            cx,
                        ));
                    }
                }
            }
        }
        if let Some(note) = note {
            rows = rows.child(
                div()
                    .px(px(LEADING - 4.))
                    .pt(px(6.))
                    .text_size(px(style::size::SIDEBAR_PREVIEW))
                    .line_height(px(18.))
                    .text_color(p.secondary)
                    .child(note),
            );
        }
        v_flex()
            .size_full()
            .bg(p.side)
            .child(self.render_plugins_header(&p, cx))
            .child(self.render_plugins_tabs(tab, list.suggested.len(), &p, cx))
            .child(
                div().flex_1().min_h_0().child(
                    div()
                        .id("plugins-list")
                        .size_full()
                        .overflow_y_scroll()
                        .track_scroll(&self.plugins_page.list_scroll)
                        .child(rows),
                ),
            )
            .into_any_element()
    }

    /// What a tab with no rows says.
    fn plugins_note(&self, list: &Snapshot, tab: Tab) -> Option<&'static str> {
        match tab {
            _ if !self.plugins_page.loaded => Some("Loading…"),
            Tab::Suggested if list.suggested.is_empty() => Some(rules::NO_SUGGESTIONS),
            Tab::Installed if list.installed.is_empty() => Some(rules::NONE_INSTALLED),
            _ => None,
        }
    }

    fn render_plugins_header(&self, p: &Palette, cx: &mut Context<Self>) -> AnyElement {
        let me = cx.entity().downgrade();
        let add = PushButton::new("plugins-page-add", "Add a folder", ADD_TIP)
            .small()
            .busy(self.plugins_page.adding)
            .render(cx, move |_, window, cx| {
                me.update(cx, |this, cx| this.choose_plugin_folder(window, cx))
                    .ok();
            });
        // As the other views' (home_page.rs, `mode_header`), with a button.
        h_flex()
            .flex_none()
            .h(px(34.))
            .pt(px(4.))
            .pl(px(OUTER_INSET + LEADING))
            .pr(px(OUTER_INSET + TRAILING))
            .items_center()
            .child(
                div()
                    .flex_1()
                    .text_size(px(style::size::SIDEBAR_BUTTON))
                    .line_height(px(17.))
                    .font_semibold()
                    .text_color(p.fg)
                    .child(rules::TITLE),
            )
            .child(add)
            .into_any_element()
    }

    /// Suggested, with how many, and Installed, the one on show underlined.
    fn render_plugins_tabs(
        &self,
        now: Tab,
        suggested: usize,
        p: &Palette,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let tabs = [
            (
                Tab::Suggested,
                "Suggested",
                "Plugins your repos suggest",
                suggested,
            ),
            (Tab::Installed, "Installed", "Plugins you've added", 0),
        ];
        let (fg, secondary, faint, accent) =
            (p.fg, p.secondary, p.faint, style::control_accent(cx));
        h_flex()
            .flex_none()
            .mx(px(OUTER_INSET + LEADING))
            .mb(px(4.))
            .gap(px(18.))
            .border_b_1()
            .border_color(p.hairline)
            .children(tabs.map(|(tab, name, tip, count)| {
                let on = tab == now;
                tipped!(
                    h_flex()
                        .gap(px(5.))
                        .pt(px(4.))
                        .pb(px(6.))
                        .border_b_2()
                        .border_color(if on { accent } else { transparent_black() })
                        .text_size(px(13.))
                        .line_height(px(17.))
                        .text_color(if on { fg } else { secondary })
                        .when(on, |s| s.font_medium())
                        .hover(move |s| s.text_color(fg)),
                    SharedString::from(format!("plugins-tab-{name}")),
                    tip,
                    gpui_kit::Role::Tab
                )
                .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
                    this.plugins_page.tab = Some(tab);
                    cx.notify();
                }))
                .child(name)
                .when(count > 0, |s| {
                    s.child(div().text_color(faint).child(count.to_string()))
                })
            }))
            .into_any_element()
    }

    /// One plugin: its name and version, a quiet line under them, and the
    /// dot on one that needs you. `words` are the three, in that order.
    fn render_plugin_card(
        &self,
        pick: Pick,
        words: [String; 3],
        dot: bool,
        p: &Palette,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let [name, meta, line] = words;
        let lit = self.plugins_page_showing() && self.plugins_page.picked.as_ref() == Some(&pick);
        let accent = style::control_accent(cx);
        let hover = p.hover;
        let key = match &pick {
            Pick::Suggested(dir) => format!("plugin-suggested-{dir}"),
            Pick::Installed(id) => format!("plugin-{id}"),
        };
        tipped!(
            h_flex()
                .items_center()
                .gap(px(8.))
                .px(px(12.))
                .py(px(9.))
                .rounded(px(8.))
                .bg(style::card_background(cx))
                .border_1()
                .border_color(if lit { accent } else { style::card_border(cx) })
                .when(!lit, move |s| s.hover(move |s| s.bg(hover))),
            SharedString::from(key),
            format!("Show {name}"),
            gpui_kit::Role::ListItem
        )
        .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
            this.shows_home = true;
            this.pick_plugin(Some(pick.clone()), cx);
        }))
        .child(
            v_flex()
                .flex_1()
                .min_w_0()
                .gap(px(2.))
                .child(
                    h_flex()
                        .gap(px(6.))
                        .items_baseline()
                        .text_size(px(style::size::SIDEBAR_TITLE))
                        .line_height(px(18.))
                        .child(
                            div()
                                .min_w_0()
                                .truncate()
                                .font_semibold()
                                .text_color(p.fg)
                                .child(name),
                        )
                        .child(
                            div()
                                .flex_none()
                                .max_w(relative(0.7))
                                .truncate()
                                .text_size(px(style::size::DETAIL))
                                .text_color(p.secondary)
                                .child(meta),
                        ),
                )
                .child(
                    div()
                        .truncate()
                        .text_size(px(style::size::DETAIL))
                        .line_height(px(16.))
                        .text_color(p.secondary)
                        .child(line),
                ),
        )
        .when(dot, |s| {
            s.child(
                div()
                    .flex_none()
                    .size(px(9.))
                    .rounded_full()
                    .bg(style::accent(cx)),
            )
        })
        .into_any_element()
    }

    // ------------------------------------------------------ the main panel

    fn plugins_page_showing(&self) -> bool {
        self.home_page() == Some(SidebarMode::Plugins) && self.projects.open.is_none()
    }

    /// The plugin picked, or a few words on what plugins are.
    pub(crate) fn render_plugins_home(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let background = cx.theme().background;
        let body = match self.plugins_page.detail() {
            Some((pick, detail)) => self.render_plugin_detail(&pick, &detail, cx),
            None => v_flex()
                .gap(px(8.))
                .child(page_title(rules::TITLE.to_owned()))
                .child(
                    quiet(cx)
                        .max_w(px(520.))
                        .child(if self.plugins_page.loaded {
                            rules::ABOUT
                        } else {
                            "Loading…"
                        }),
                )
                .into_any_element(),
        };
        div()
            .id("plugins-home")
            .size_full()
            .bg(background)
            .overflow_y_scroll()
            .track_scroll(&self.plugins_page.home_scroll)
            .child(
                div()
                    .w_full()
                    .max_w(px(860.))
                    .px(px(26.))
                    .pt(px(20.))
                    .pb(px(48.))
                    .child(body),
            )
            .into_any_element()
    }

    /// `Detail`, top to bottom as core has it.
    fn render_plugin_detail(
        &mut self,
        pick: &Pick,
        d: &Detail,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let refusal = (self.plugins_page.refused(pick)).map(|r| (r.message.clone(), r.about_place));
        let (by_place, by_buttons) = match refusal {
            Some((message, true)) if d.choose.is_some() => (Some(message), None),
            Some((message, _)) => (None, Some(message)),
            None => (None, None),
        };
        // Open the folder and Remove go with the blue button, or at the foot
        // of a plugin that has more under it.
        let foot = d.on.is_some() || d.main.is_none();
        let mut buttons = h_flex().flex_wrap().gap(px(6.)).pt(px(4.));
        if let Some(main) = &d.main {
            buttons = buttons.child(self.render_plugin_main(pick, main, cx));
        }
        if let Some(stay) = &d.stay {
            buttons = buttons.child(
                PushButton::new(
                    "plugin-stay",
                    stay.clone(),
                    "Leave it as it is. It keeps waiting under Needs you",
                )
                .render(
                    cx,
                    cx.listener(|this, _: &ClickEvent, _, cx| this.pick_plugin(None, cx)),
                ),
            );
        }
        if !foot {
            buttons = buttons.children(self.render_plugin_folder_buttons(pick, d, cx));
        }
        let mut page = v_flex()
            .gap(px(12.))
            .child(self.render_plugin_title(pick, d, cx))
            .children(d.says.clone().map(|s| quiet(cx).child(s)))
            .children(d.problems.iter().map(|s| problem_line(s, cx)))
            .children(d.notes.iter().map(|s| quiet(cx).child(s.clone())))
            .children(d.full.as_ref().map(|why| full_access_box(why, cx)))
            .children(d.sections.iter().map(|s| section(s, cx)))
            .children(
                (d.choose.as_ref()).map(|c| self.render_plugin_projects(pick, c, by_place, cx)),
            )
            .when(d.keeps_up, |s| s.child(keeps_up_box(cx)))
            .when(d.main.is_some(), |s| s.child(buttons))
            .children(by_buttons.map(|m| problem_line(&m, cx)))
            .children(
                (d.projects.as_ref()).map(|p| self.render_plugin_projects(pick, p, None, cx)),
            );
        if !d.versions.is_empty() {
            page = page.child(self.render_plugin_versions(pick, &d.versions, cx));
        }
        page.when(foot, |s| {
            s.child(
                h_flex()
                    .gap(px(6.))
                    .pt(px(4.))
                    .children(self.render_plugin_folder_buttons(pick, d, cx)),
            )
        })
        .into_any_element()
    }

    /// The name and where it's from, with its switch on the right.
    fn render_plugin_title(&self, pick: &Pick, d: &Detail, cx: &mut Context<Self>) -> AnyElement {
        let switch = match (d.on, pick) {
            (Some(on), Pick::Installed(id)) => {
                let (busy, _) = self.plugins_page.busy(pick, "enabled");
                let tip = if on {
                    "On. Turn it off and what it adds goes from your threads"
                } else {
                    "Off. Turn it on where it was"
                };
                let id = id.clone();
                Some(switch(
                    "plugin-switch",
                    on,
                    busy,
                    tip,
                    cx,
                    move |this, on, cx| this.set_plugin_enabled(id.clone(), on, cx),
                ))
            }
            _ => None,
        };
        h_flex()
            .items_start()
            .gap(px(16.))
            .child(
                v_flex()
                    .flex_1()
                    .min_w_0()
                    .gap(px(4.))
                    .child(page_title(d.title.clone()))
                    .child(quiet(cx).child(d.subtitle.clone())),
            )
            .children(switch)
            .into_any_element()
    }

    fn render_plugin_main(
        &self,
        pick: &Pick,
        main: &MainButton,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        debug_assert_eq!(
            main.act == Act::AddSuggested,
            matches!(pick, Pick::Suggested(_))
        );
        let (busy, spinning) = self.plugins_page.busy(pick, "main");
        let pick = pick.clone();
        let can = main.blocked.is_none() && !busy;
        let (fill, ink) = (style::control_accent(cx), style::on_accent_text(cx));
        tipped!(
            h_flex()
                .flex_none()
                .h(px(24.))
                .px(px(12.5))
                .gap(px(5.))
                .rounded(px(5.))
                .items_center()
                .text_size(px(13.))
                .line_height(px(style::natural_line(13.)))
                .whitespace_nowrap()
                .bg(fill)
                .text_color(ink)
                .when(!can, |s| s.opacity(0.5))
                .when(can, |s| s.hover(|s| s.opacity(0.9))),
            "plugin-main",
            main.tip.clone()
        )
        .when(can, |s| {
            s.on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
                this.press_plugin_main(pick.clone(), cx)
            }))
        })
        .when(spinning, |s| {
            s.child(Spinner::new().color(ink).with_size(px(11.)))
        })
        .child(main.label)
        .into_any_element()
    }

    /// Open the folder, and Remove on one that's been added.
    fn render_plugin_folder_buttons(
        &self,
        pick: &Pick,
        d: &Detail,
        cx: &mut Context<Self>,
    ) -> Vec<AnyElement> {
        let mut out = Vec::new();
        if let Some(dir) = self.plugins_page.folder(pick) {
            out.push(
                PushButton::new(
                    "plugin-folder",
                    "Open the folder",
                    "See its files, on this computer",
                )
                .render(cx, move |_, _, cx| {
                    crate::files::reveal(&dir, crate::open_gate::Origin::ThisMac, cx)
                }),
            );
        }
        if let (true, Pick::Installed(id)) = (d.removable, pick) {
            let (busy, spinning) = self.plugins_page.busy(pick, "remove");
            let id = id.clone();
            out.push(
                PushButton::new("plugin-remove", "Remove", "Take it out of Threadbear")
                    .busy(spinning)
                    .render(
                        cx,
                        cx.listener(move |this, _: &ClickEvent, window, cx| {
                            if !busy {
                                this.remove_plugin(id.clone(), window, cx);
                            }
                        }),
                    ),
            );
        }
        out
    }

    /// Where it's on, or will be: everywhere if it can be, else the projects
    /// picked, each with a cross, and Add a project.
    fn render_plugin_projects(
        &self,
        pick: &Pick,
        at: &Projects,
        refused: Option<String>,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let Pick::Installed(id) = pick else {
            return div().into_any_element();
        };
        let (busy, placing) = self.plugins_page.busy(pick, "place");
        let home = crate::files::home_dir();
        let mut rows = v_flex().child(heading(at.title, cx));
        if let Some(everywhere) = at.everywhere {
            let of = id.clone();
            let tip = if everywhere {
                "On in every thread. Turn it off to pick projects"
            } else {
                "On in the projects below. Turn it on for every thread"
            };
            rows = rows.child(
                row(cx)
                    .items_center()
                    .child(div().flex_1().child("Every project"))
                    .child(switch(
                        "plugin-everywhere",
                        everywhere,
                        busy,
                        tip,
                        cx,
                        move |this, on, cx| {
                            this.change_plugin_place(&of, |place| place.everywhere = on, cx)
                        },
                    )),
            );
        }
        if at.everywhere != Some(true) {
            for folder in &at.folders {
                rows = rows.child(self.render_plugin_project(id, folder, busy, &home, cx));
            }
            let (menu_id, taken) = (id.clone(), at.folders.clone());
            let add = PushButton::new(
                "plugin-add-project",
                "Add a project",
                "Pick another project for it to be on in",
            )
            .small()
            .busy(placing)
            .render(
                cx,
                cx.listener(move |this, ev: &ClickEvent, window, cx| {
                    if !busy {
                        let rows = this.plugin_project_menu(&menu_id, &taken);
                        this.open_menu(None, rows, ev.position(), false, window, cx);
                    }
                }),
            );
            rows = rows.child(
                row(cx)
                    .items_center()
                    .child(add)
                    .children(at.note.map(|n| quiet(cx).flex_1().min_w_0().child(n))),
            );
        }
        rows.children(refused.map(|m| div().pt(px(6.)).child(problem_line(&m, cx))))
            .into_any_element()
    }

    fn render_plugin_project(
        &self,
        id: &str,
        folder: &str,
        busy: bool,
        home: &str,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let name = rules::exact(&threadbear_core::inbox::folder_name(folder));
        let secondary = style::secondary_text(cx);
        let hover = style::hover_fill(cx);
        let (of, gone) = (id.to_owned(), folder.to_owned());
        let cross = tipped!(
            div()
                .flex_none()
                .size(px(20.))
                .rounded(px(5.))
                .flex()
                .items_center()
                .justify_center()
                .when(busy, |s| s.opacity(0.4))
                .when(!busy, |s| s.hover(move |s| s.bg(hover))),
            SharedString::from(format!("plugin-project-off-{folder}")),
            format!("Turn it off for {name}")
        )
        .when(!busy, |s| {
            s.on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
                this.change_plugin_place(&of, |place| place.remove(&gone), cx)
            }))
        })
        .child(icon("xmark", 10., secondary));
        row(cx)
            .items_center()
            .child(div().flex_none().max_w(relative(0.5)).child(name))
            .child(
                quiet(cx)
                    .flex_1()
                    .min_w_0()
                    .child(rules::shown_path(folder, home)),
            )
            .child(cross)
            .into_any_element()
    }

    /// Versions: how each went in and when, and a way back to it.
    fn render_plugin_versions(
        &self,
        pick: &Pick,
        lines: &[VersionLine],
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let Pick::Installed(id) = pick else {
            return div().into_any_element();
        };
        let secondary = style::secondary_text(cx);
        v_flex()
            .child(heading("Versions", cx))
            .children(lines.iter().enumerate().map(|(i, v)| {
                let button = v.button.clone().map(|(label, tip)| {
                    let (busy, spinning) =
                        self.plugins_page.busy(pick, &format!("back:{}", v.digest));
                    let (id, digest) = (id.clone(), v.digest.clone());
                    PushButton::new(("plugin-version", i), label, tip)
                        .small()
                        .busy(spinning)
                        .render(
                            cx,
                            cx.listener(move |this, _: &ClickEvent, _, cx| {
                                if !busy {
                                    this.go_back_plugin(id.clone(), digest.clone(), cx);
                                }
                            }),
                        )
                });
                row(cx)
                    .items_center()
                    .child(
                        h_flex()
                            .flex_1()
                            .min_w_0()
                            .flex_wrap()
                            .gap(px(5.))
                            .child(v.text.clone())
                            .children(v.note.map(|n| {
                                div().text_color(secondary).child(format!("\u{00B7} {n}"))
                            })),
                    )
                    .child(quiet(cx).flex_none().child(v.when.clone()))
                    .children(button)
            }))
            .into_any_element()
    }

    // ---------------------------------------------------------- the dump

    /// The page in the dump: the rows as they're drawn, and the main panel
    /// from the same `Detail` it's drawn from.
    #[cfg(feature = "automation")]
    pub(crate) fn plugins_dump(&self) -> Value {
        let state = &self.plugins_page;
        let list = state.shown();
        let now = threadbear_core::sidebar::local_now();
        let row = |pick: Pick, name: &str, meta: String, line: String, dot: bool| json!({ "name": name, "meta": meta, "line": line, "dot": dot, "picked": state.picked == Some(pick) });
        let tab = state.tab();
        let groups: Vec<Value> = match tab {
            Tab::Suggested => (list.by_repo().into_iter())
                .map(|(repo, of)| {
                    let rows: Vec<Value> = (of.into_iter())
                        .map(|s| {
                            let pick = Pick::Suggested(s.dir.clone());
                            row(pick, &s.name, s.row_meta(), s.row_line(), false)
                        })
                        .collect();
                    json!({ "name": format!("{repo} suggests"), "rows": rows })
                })
                .collect(),
            Tab::Installed => (list.groups().into_iter())
                .map(|(group, of)| {
                    let rows: Vec<Value> = (of.into_iter())
                        .map(|p| {
                            let pick = Pick::Installed(p.id.clone());
                            let dot = group == Group::NeedsYou;
                            row(pick, &p.name, p.row_meta(), p.row_line(&now), dot)
                        })
                        .collect();
                    json!({ "name": group.label(), "rows": rows })
                })
                .collect(),
        };
        json!({
            "on": state.on,
            "loaded": state.loaded,
            "tab": if tab == Tab::Suggested { "Suggested" } else { "Installed" },
            "suggested": list.suggested.len(),
            "groups": groups,
            "note": self.plugins_note(&list, tab),
            "detail": state.detail().map(|(_, d)| detail_dump(&d)),
            "refusal": state.refusal.as_ref().map(|r| json!({ "message": r.message, "byProjects": r.about_place })),
            "busy": state.pending.values().map(|p| p.what.as_str()).collect::<Vec<_>>(),
            "adding": state.adding,
        })
    }
}

/// `Detail` for the dump: each line as its words read.
#[cfg(feature = "automation")]
fn detail_dump(d: &Detail) -> Value {
    let line = |l: &Line| {
        let words = [
            l.new.then_some("+"),
            Some(l.text.as_str()).filter(|t| !t.is_empty()),
            l.strong.as_deref(),
            l.code.as_deref(),
        ];
        json!({
            "text": words.into_iter().flatten().collect::<Vec<_>>().join(" "),
            "side": l.side,
            "note": l.note,
        })
    };
    let projects =
        |p: &Projects| json!({ "everywhere": p.everywhere, "folders": p.folders, "note": p.note });
    json!({
        "title": d.title,
        "subtitle": d.subtitle,
        "says": d.says,
        "problems": d.problems,
        "notes": d.notes,
        "full": d.full,
        "sections": d.sections.iter().map(|s| json!({
            "title": s.title,
            "lines": s.lines.iter().map(line).collect::<Vec<_>>(),
            "notes": s.notes,
        })).collect::<Vec<_>>(),
        "keepsUp": d.keeps_up,
        "choose": d.choose.as_ref().map(projects),
        "main": d.main.as_ref().map(|m| json!({ "label": m.label, "tip": m.tip, "blocked": m.blocked })),
        "stay": d.stay,
        "on": d.on,
        "projects": d.projects.as_ref().map(projects),
        "versions": d.versions.iter().map(|v| json!({
            "text": v.text, "note": v.note, "when": v.when,
            "button": v.button.as_ref().map(|(label, _)| label),
            "tip": v.button.as_ref().map(|(_, tip)| tip),
        })).collect::<Vec<_>>(),
    })
}

// ---------------------------------------------------------------- the parts

/// What a section's words are drawn in.
const TEXT: f32 = 13.;
const TEXT_LINE: f32 = 19.;

fn page_title(words: String) -> Div {
    div()
        .text_size(px(18.))
        .line_height(px(24.))
        .font_semibold()
        .child(words)
}

fn quiet(cx: &App) -> Div {
    div()
        .text_size(px(style::size::LABEL))
        .line_height(px(18.))
        .text_color(style::secondary_text(cx))
}

fn heading(title: &'static str, cx: &App) -> Div {
    quiet(cx).pt(px(4.)).pb(px(6.)).child(title)
}

fn group_heading(title: String, p: &Palette) -> Div {
    div()
        .px(px(LEADING - 4.))
        .pt(px(8.))
        .text_size(px(style::size::DETAIL))
        .line_height(px(16.))
        .text_color(p.secondary)
        .child(title)
}

/// A line of a section, under a hairline.
fn row(cx: &App) -> Div {
    h_flex()
        .w_full()
        .min_h(px(33.))
        .py(px(6.))
        .gap(px(14.))
        .border_t_1()
        .border_color(style::hairline(cx))
        .text_size(px(TEXT))
        .line_height(px(TEXT_LINE))
}

fn section(s: &Section, cx: &App) -> AnyElement {
    v_flex()
        .child(heading(s.title, cx))
        .children(s.lines.iter().map(|l| section_line(l, cx)))
        .children(s.notes.iter().map(|n| quiet(cx).pb(px(4.)).child(*n)))
        .into_any_element()
}

/// The words, the title and the code in one run of text, so they wrap as a
/// sentence does and nothing is ever cut. A message goes in a box under it.
fn section_line(l: &Line, cx: &App) -> AnyElement {
    let theme = cx.theme();
    let (base, mono) = (theme.font_family.clone(), theme.mono_font_family.clone());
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
    if l.new {
        add("+", font(base.clone()));
    }
    if !l.text.is_empty() {
        add(&l.text, font(base.clone()));
    }
    if let Some(strong) = &l.strong {
        add(strong, font(base).bold());
    }
    if let Some(code) = l.code.as_ref().filter(|_| !l.block) {
        add(code, font(mono.clone()));
    }
    let boxed = l.code.as_ref().filter(|_| l.block).map(|code| {
        div()
            .mt(px(4.))
            .px(px(10.))
            .py(px(7.))
            .rounded(px(6.))
            .bg(style::code_background(cx))
            .font_family(mono)
            .text_size(px(12.))
            .line_height(px(18.))
            .child(code.clone())
    });
    row(cx)
        .items_start()
        .child(
            v_flex()
                .flex_1()
                .min_w_0()
                .child(StyledText::new(text).with_runs(runs))
                .children(boxed)
                .children(l.note.clone().map(|n| quiet(cx).child(n))),
        )
        .children(l.side.clone().map(|side| {
            quiet(cx)
                .flex_none()
                .max_w(relative(0.45))
                .text_right()
                .child(side)
        }))
        .into_any_element()
}

/// Something wrong, or the runner's own words for why not.
fn problem_line(words: &str, cx: &App) -> AnyElement {
    let color = style::needs_you_text(cx);
    h_flex()
        .items_start()
        .gap(px(6.))
        .text_size(px(style::size::LABEL))
        .line_height(px(18.))
        .text_color(color)
        .child(
            div().flex_none().pt(px(2.)).child(
                icons::symbol("exclamationmark.triangle")
                    .with_size(px(13.))
                    .text_color(color),
            ),
        )
        .child(div().flex_1().min_w_0().child(rules::message(words)))
        .into_any_element()
}

fn full_access_box(why: &[String], cx: &App) -> AnyElement {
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

fn keeps_up_box(cx: &App) -> AnyElement {
    div()
        .px(px(14.))
        .py(px(10.))
        .rounded(px(8.))
        .bg(style::card_background(cx))
        .border_1()
        .border_color(style::card_border(cx))
        .text_size(px(TEXT))
        .line_height(px(TEXT_LINE))
        .child(rules::KEEPS_UP)
        .into_any_element()
}

/// A switch with its tooltip, which moves at once and takes no more clicks
/// until its answer lands.
fn switch(
    id: &'static str,
    on: bool,
    busy: bool,
    tip: &'static str,
    cx: &mut Context<Threadbear>,
    change: impl Fn(&mut Threadbear, bool, &mut Context<Threadbear>) + 'static,
) -> AnyElement {
    let me = cx.entity().downgrade();
    crate::highlights::tipped_as(
        div().id(id).flex_none(),
        tip,
        gpui_kit::Role::GenericContainer,
    )
    .child(
        MacSwitch::new(SharedString::from(format!("{id}-switch")), on)
            .outside_form()
            .disabled(busy)
            .on_change(move |on, _, cx| {
                me.update(cx, |this, cx| change(this, on, cx)).ok();
            }),
    )
    .into_any_element()
}

/// The script's `plugins`: `"add": "<folder>"` and `"project": "<folder>"`
/// are what the two folder pickers would have answered. Everything else is
/// clicked by its label, as anything is (`click`).
#[cfg(feature = "automation")]
pub(crate) fn automation(
    app: &Entity<Threadbear>,
    cmd: &Value,
    cx: &mut App,
) -> Result<Value, String> {
    if !app.read(cx).plugins_page.on {
        return Err("the runner has no Plugins page".into());
    }
    if let Some(dir) = cmd["add"].as_str() {
        app.update(cx, |t, cx| t.add_plugin_folder(dir.to_owned(), cx));
    }
    if let Some(folder) = cmd["project"].as_str() {
        let Some(Pick::Installed(id)) = app.read(cx).plugins_page.picked.clone() else {
            return Err("no added plugin is picked".into());
        };
        app.update(cx, |t, cx| {
            t.change_plugin_place(&id, |place| place.add(folder), cx)
        });
    }
    Ok(json!("ok"))
}
