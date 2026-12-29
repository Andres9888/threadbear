// A path in a reply that isn't on this machine, clicked: the other machines
// are asked for it, and the one that has it shows it in the pane, as that
// machine's own threads' folders show (folders.rs). A file's bytes stay on
// its machine, so a file opens its folder, with the file picked. Which paths
// are asked about and what's said is threadbear_core::elsewhere.
use crate::app::Threadbear;
use crate::call;
use crate::thread::ThreadPane;
use gpui_kit::component::spinner::Spinner;
use gpui_kit::component::Sizable as _;
use gpui_kit::prelude::*;
use gpui_kit::*;
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use threadbear_core::elsewhere::{self as rules, Answer};
use threadbear_core::folders;
use threadbear_core::highlights as hl;
use threadbear_core::inbox::ThreadSummary;

/// The zoom-aware px (style.rs), in place of GPUI's.
use crate::style::px;

/// How long the machines get. The relay waits 30 seconds for one, too long
/// after a click.
const ANSWER_WITHIN: Duration = Duration::from_secs(12);

/// Which look an answer is for: the same path can be clicked, left for
/// another, and clicked again before the first look's answers are in.
static LOOKS: AtomicU64 = AtomicU64::new(0);

/// A path being asked about.
pub(crate) struct Looking {
    id: u64,
    path: String,
    /// The machines still to answer, by id and name.
    waiting: Vec<(String, String)>,
    without: Vec<String>,
    unknown: Vec<String>,
    /// The thread's pane was showing when it was clicked.
    owned_pane: bool,
    _timeout: Task<()>,
}

impl Looking {
    fn name(&self) -> &str {
        hl::last_component(&self.path)
    }

    fn words(&self) -> String {
        let asking: Vec<String> = self.waiting.iter().map(|(_, name)| name.clone()).collect();
        rules::looking_words(self.name(), &asking)
    }
}

/// `thread` as the pane takes it for a file or folder on `runner_id`, which
/// needn't be the machine the thread runs on. None is this one.
pub(crate) fn on_machine(mut thread: ThreadSummary, runner_id: Option<String>) -> ThreadSummary {
    thread.runner_id = runner_id;
    thread
}

/// `thread` as a file or folder panel put back by its id takes it: on the
/// machine the id names, this one when it names none. Never the thread's, as
/// a thread can move and its tabs' files don't.
pub(crate) fn for_panel(thread: ThreadSummary, panel: &str) -> ThreadSummary {
    on_machine(thread, hl::preview_panel_runner(panel).map(str::to_owned))
}

impl Threadbear {
    /// `runner_id`, if it isn't the machine of the thread on show.
    pub(crate) fn runner_elsewhere<'a>(&self, runner_id: Option<&'a str>) -> Option<&'a str> {
        runner_id.filter(|id| {
            self.pane_thread()
                .is_none_or(|t| t.runner_id.as_deref() != Some(id))
        })
    }

    /// "YouTube on bruce", for a tab that isn't on its thread's machine.
    pub(crate) fn say_machine(&self, words: String, runner_id: Option<&str>) -> String {
        match self.runner_elsewhere(runner_id) {
            Some(id) => format!("{words} on {}", self.runner_name_of(id)),
            None => words,
        }
    }
}

impl ThreadPane {
    /// Another link clicked: what was being looked for no longer opens over
    /// it. The same one again leaves its look going.
    pub(crate) fn stop_looking_unless(&mut self, written: &str) {
        let path = rules::path_to_ask(written);
        self.looking.take_if(|l| path.as_ref() != Some(&l.path));
    }

    /// Asks the other machines for `written`, a path that isn't here, and
    /// opens it from the first that has it. False when there's nothing to
    /// ask, for the caller to say it wasn't found.
    pub(crate) fn look_elsewhere(&mut self, written: &str, cx: &mut Context<Self>) -> bool {
        // Another machine's thread's paths are asked of that machine already.
        if self.summary.is_remote() {
            return false;
        }
        let Some(path) = rules::path_to_ask(written) else {
            return false;
        };
        if self.looking.as_ref().is_some_and(|l| l.path == path) {
            return true;
        }
        let Some(app) = self.composer.read(cx).app.upgrade() else {
            return false;
        };
        // Offline ones too: the runner knows best who's there, and says no
        // for them straight away, so the words can name them.
        let waiting: Vec<(String, String)> = app
            .read(cx)
            .remote
            .all_runners
            .iter()
            .filter(|r| !r.is_self)
            .map(|r| (r.id.clone(), r.name.clone()))
            .collect();
        if waiting.is_empty() {
            return false;
        }
        self.error = None;
        let id = LOOKS.fetch_add(1, Ordering::Relaxed);
        self.looking = Some(Looking {
            id,
            path: path.clone(),
            waiting: waiting.clone(),
            without: vec![],
            unknown: vec![],
            owned_pane: self.owns_pane(cx),
            _timeout: cx.spawn(async move |this, cx| {
                cx.background_executor().timer(ANSWER_WITHIN).await;
                this.update(cx, |this, cx| {
                    if let Some(looking) = this.looking.as_mut().filter(|l| l.id == id) {
                        let late = std::mem::take(&mut looking.waiting);
                        looking.unknown.extend(late.into_iter().map(|(_, n)| n));
                        this.finish_looking(cx);
                    }
                })
                .ok();
            }),
        });
        for (runner_id, _) in waiting {
            let client = self.client.clone();
            let path = path.clone();
            cx.spawn(async move |this, cx| {
                let params = json!({ "path": path, "runnerId": runner_id });
                let said = call(client, "files.list", params).await;
                let answer = rules::answer(&path, said.as_ref().map_err(|e| e.message.as_str()));
                this.update(cx, |this, cx| {
                    this.machine_answered(id, &runner_id, answer, cx)
                })
                .ok();
            })
            .detach();
        }
        cx.notify();
        true
    }

    fn machine_answered(
        &mut self,
        look: u64,
        runner_id: &str,
        answer: Answer,
        cx: &mut Context<Self>,
    ) {
        // Found on another already, given up on, or another path clicked since.
        let Some(looking) = self.looking.as_mut().filter(|l| l.id == look) else {
            return;
        };
        let Some(at) = looking.waiting.iter().position(|(id, _)| id == runner_id) else {
            return;
        };
        let (_, name) = looking.waiting.remove(at);
        match answer {
            Answer::NotThere => looking.without.push(name),
            Answer::Unknown => looking.unknown.push(name),
            Answer::Folder(folder) => return self.show_elsewhere(folder, None, runner_id, cx),
            Answer::File(file) => {
                let folder = folders::parent(&file).unwrap_or_else(|| "/".into());
                // As the folder's listing spells it, whatever Windows sent.
                let picked = folders::join(&folder, hl::last_component(&file));
                return self.show_elsewhere(folder, Some(picked), runner_id, cx);
            }
        }
        self.finish_looking(cx);
        cx.notify();
    }

    /// Every machine has answered (or run out of time) and none has it.
    fn finish_looking(&mut self, cx: &mut Context<Self>) {
        let Some(looking) = self.looking.take_if(|l| l.waiting.is_empty()) else {
            return;
        };
        let words = rules::not_found_words(looking.name(), &looking.without, &looking.unknown);
        self.show_error(words, cx);
    }

    fn show_elsewhere(
        &mut self,
        folder: String,
        picked: Option<String>,
        runner_id: &str,
        cx: &mut Context<Self>,
    ) {
        let owned_pane = self.looking.take().is_some_and(|l| l.owned_pane);
        cx.notify();
        // Another thread's on show by now: its pane isn't this link's.
        if owned_pane && !self.owns_pane(cx) {
            return;
        }
        let thread = on_machine(self.summary.clone(), Some(runner_id.to_owned()));
        let Some(app) = self.composer.read(cx).app.upgrade() else {
            return;
        };
        app.update(cx, |app, cx| {
            app.open_folder_panel(&folder, None, None, &thread, cx);
            if let Some(picked) = picked {
                let panel = hl::folder_panel_on(&folder, thread.runner_id.as_deref());
                app.side
                    .update(cx, |s, _| s.pick_in_folder_panel(&panel, picked));
            }
        });
    }

    pub(crate) fn looking_words(&self) -> Option<String> {
        self.looking.as_ref().map(Looking::words)
    }

    /// What's being looked for, where the error line goes.
    pub(crate) fn looking_line(&self, muted: Hsla) -> Option<AnyElement> {
        let words = self.looking_words()?;
        Some(
            gpui_kit::component::h_flex()
                .flex_none()
                .px_7()
                .py_1()
                .gap(px(8.))
                .items_center()
                .text_sm()
                .text_color(muted)
                .child(Spinner::new().color(muted).with_size(px(12.)))
                .child(div().flex_1().min_w_0().child(words))
                .into_any_element(),
        )
    }
}
