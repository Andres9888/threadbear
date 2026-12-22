// The PR panel's reply box: what's in it and what its buttons do. How it's
// drawn is dock.rs; the rules (gaps, quoting, formatting, where a draft
// lands) are threadbear_core::pr_reply. Mike picked a box pinned to the
// bottom of the panel, one line until it's used, from three mockups (22 Dec
// 2026).
//
// Nothing typed is lost: the words, pictures and who they answer are kept
// per PR in `<runner home>/desktop-pr-replies.json`, a comment that's
// waiting its five seconds included, until GitHub has it. A quit inside
// those seconds brings it back as an unsent comment.
//
// The box's words are kept here too (`text`), as the box tells of each
// change, so nothing needs a window to know them. Words put in by a button
// go the other way (`put`), into the box when there's a window to do it in.

use crate::highlights::SidePane;
use crate::now_ms;
use gpui_kit::component::input::{InputEvent, Position, TextDecoration, TextareaState};
use gpui_kit::prelude::*;
use gpui_kit::*;
use serde_json::json;
use std::cell::Cell;
use std::ops::Range;
use std::rc::Rc;
use std::time::Duration;
use threadbear_core::pr_activity::{activity_key, list_activity_rows};
use threadbear_core::pr_reply::{
    self as rules, ActivitySort, EditingComment, Going, KeptReply, Mark, PendingReactions, ReplyTo,
};
use threadbear_core::pull_requests::{PrTab, PrView};

/// How long a comment waits with Undo before it goes.
const HOLD: Duration = Duration::from_secs(5);
/// How long after the last keystroke the file's written, and the words are
/// checked for spelling.
pub(super) const PAUSE: Duration = Duration::from_millis(500);
/// What a gh too old for pictures is told, and the command that mends it.
const OLD_GH: &str = "Pictures need GitHub's gh 2.99.0 or newer. Update it with:";
pub(super) const UPDATE_GH: &str = "brew upgrade gh";
/// Said when nothing's certain: no answer, or the app quit waiting for one.
const MAY_HAVE_GONE: &str =
    "This may already be on GitHub. Look for it above before you post it again.";
const READING: &str = "Still reading the latest from GitHub. Try again in a moment.";

/// A picture going with the comment.
#[derive(Clone)]
pub(super) struct Picture {
    pub id: u64,
    pub name: String,
    /// The runner's own copy, once it has one.
    pub path: Option<String>,
}

/// A comment pressed and on its way.
#[derive(Clone)]
pub(super) struct Held {
    id: u64,
    pub text: String,
    pub images: Vec<String>,
    pub to: Option<ReplyTo>,
    pub sending: bool,
    /// When GitHub was asked to take it.
    sent_at: i64,
    /// When GitHub took it: drawn until a read of the PR that began after.
    posted_at: Option<i64>,
}

pub(super) struct Drafting {
    pub id: u64,
    /// The box as it was, and what Undo draft puts back.
    pub was: String,
    pub before: String,
}

/// One of your comments being changed, with the comment it interrupted.
pub(super) struct Editing {
    pub comment: EditingComment,
    before: KeptReply,
    pub saving: bool,
}

/// A line over the box about what just happened.
#[derive(Clone)]
pub(super) enum Note {
    Words(String),
    OldGh,
}

/// Words on their way into the box, and what's selected after.
struct Put {
    select: Range<usize>,
    focus: bool,
}

#[derive(Default)]
pub(super) struct ReplyUi {
    pub open: bool,
    pub preview: bool,
    pub text: String,
    pub input: Option<Entity<TextareaState>>,
    typing: Option<Subscription>,
    put: Option<Put>,
    /// What the file had for it is in the box.
    pub loaded: bool,
    pub to: Option<ReplyTo>,
    pub pictures: Vec<Picture>,
    pub drafting: Option<Drafting>,
    /// His words from before the draft in the box (Undo draft), and the
    /// draft as it landed.
    pub before_draft: Option<String>,
    pub drafted: Option<String>,
    /// A draft that came back to words typed since, or one he undid after
    /// changing it: waiting to be used.
    pub spare_draft: Option<String>,
    pub note: Option<Note>,
    /// Comment was pressed with a gap left: pressed again, it goes.
    pub confirm_gap: bool,
    pub held: Option<Held>,
    pub posted: Vec<Held>,
    /// What's back in the box, but may be on GitHub: looked for in each read
    /// (`settle_going`), and Comment says so once first.
    going: Option<Going>,
    warned: bool,
    pub editing: Option<Editing>,
    pub reacting: PendingReactions,
    /// The PR is showing, and how far he'd read before he opened it.
    pub looking: bool,
    pub seen: Option<i64>,
    /// The name picked in the @ list, and Escape's shut it for this word.
    pub picked_name: usize,
    pub names_shut: bool,
    /// The panel's height and the box's tallest, in lines, set from it.
    pub height: Rc<Cell<f32>>,
    pub most_lines: usize,
    /// Where Activity's heading was drawn, to scroll to it.
    pub heading: Rc<Cell<Option<Bounds<Pixels>>>>,
    check: Option<Task<()>>,
    /// Counts pictures, drafts and comments, to tell a late answer's.
    count: u64,
}

impl ReplyUi {
    pub(super) fn next_id(&mut self) -> u64 {
        self.count += 1;
        self.count
    }

    pub(super) fn gaps(&self) -> usize {
        rules::find_gaps(&self.text).len()
    }

    pub(super) fn is_empty(&self) -> bool {
        self.text.trim().is_empty() && self.pictures.is_empty()
    }

    fn images(&self) -> Vec<String> {
        self.pictures
            .iter()
            .filter_map(|p| p.path.clone())
            .collect()
    }

    fn set_images(&mut self, images: &[String]) {
        self.pictures = Vec::new();
        for path in images {
            let id = self.next_id();
            self.pictures.push(Picture {
                id,
                name: file_name(path),
                path: Some(path.clone()),
            });
        }
    }

    /// Words put in by a button: known at once, in the box when it's next
    /// drawn. The cursor goes after them.
    pub(super) fn put(&mut self, text: String, focus: bool) {
        let end = text.len();
        self.put = Some(Put {
            select: end..end,
            focus,
        });
        self.text = text;
        self.confirm_gap = false;
    }

    /// For the specs: the box typed over.
    #[cfg(feature = "automation")]
    pub(super) fn retype(&mut self, text: String) {
        self.put(text, true);
    }

    /// The comment as it's kept, one that's waiting or on its way included.
    pub(super) fn kept(&self) -> KeptReply {
        let mut kept = match &self.editing {
            Some(e) => KeptReply {
                edit: Some(EditingComment {
                    text: self.text.clone(),
                    ..e.comment.clone()
                }),
                ..e.before.clone()
            },
            None => KeptReply {
                text: self.text.clone(),
                images: self.images(),
                to: self.to.clone(),
                edit: None,
                before_draft: self.before_draft.clone(),
                drafted: self.drafted.clone(),
                spare_draft: self.spare_draft.clone(),
                going: self.going.clone(),
            },
        };
        if let Some(held) = &self.held {
            if held.sending {
                kept.going = Some(held.going());
            }
            kept.text = rules::put_back(&held.text, &kept.text);
            kept.images = held.images.iter().cloned().chain(kept.images).collect();
            kept.to = held.to.clone().or(kept.to);
        }
        kept
    }

    pub(super) fn take_back(&mut self, kept: &KeptReply) {
        self.set_images(&kept.images);
        self.to = kept.to.clone();
        self.before_draft = kept.before_draft.clone();
        self.drafted = kept.drafted.clone();
        self.spare_draft = kept.spare_draft.clone();
        self.going = kept.going.clone();
        self.put(kept.text.clone(), false);
    }

    /// The drafts leave with the comment they were for, as an edit takes the
    /// box: `KeptReply` has them.
    fn set_drafts_aside(&mut self) {
        self.before_draft = None;
        self.drafted = None;
        self.spare_draft = None;
        self.going = None;
    }

    /// A comment back in the box, from Undo or a no from GitHub, before
    /// anything typed since. Only Undo takes the keyboard (`focus`): he may
    /// be typing to his agent by the time GitHub answers, and those words
    /// aren't for a public comment.
    fn put_held_back(&mut self, held: Held, focus: bool) {
        let now = match &mut self.editing {
            // It was the edit he'd gone on to: the comment waits under it.
            Some(e) => {
                e.before.text = rules::put_back(&held.text, &e.before.text);
                e.before.images = held
                    .images
                    .into_iter()
                    .chain(e.before.images.clone())
                    .collect();
                e.before.to = held.to.or(e.before.to.take());
                return;
            }
            None => self.text.clone(),
        };
        let images: Vec<String> = held.images.into_iter().chain(self.images()).collect();
        // One still coming in stays.
        let coming: Vec<Picture> = self
            .pictures
            .drain(..)
            .filter(|p| p.path.is_none())
            .collect();
        self.set_images(&images);
        self.pictures.extend(coming);
        self.to = held.to.or(self.to.take());
        self.put(rules::put_back(&held.text, &now), focus);
        self.open = true;
        self.preview = false;
    }
}

impl Held {
    fn going(&self) -> Going {
        Going {
            text: self.text.clone(),
            images: self.images.clone(),
            at: self.sent_at,
        }
    }
}

pub(super) fn file_name(path: &str) -> String {
    std::path::Path::new(path).file_name().map_or_else(
        || "Picture".to_owned(),
        |n| n.to_string_lossy().into_owned(),
    )
}

/// The cursor's place at byte `at`, as the box counts it.
fn position(text: &str, at: usize) -> Position {
    let before = text.get(..at).unwrap_or(text);
    let line = before.matches('\n').count() as u32;
    let column = before.rsplit('\n').next().unwrap_or("").chars().count() as u32;
    Position::new(line, column)
}

impl SidePane {
    pub(super) fn reply(&mut self, url: &str) -> &mut ReplyUi {
        &mut self.prs.ui.entry(url.to_owned()).or_default().reply
    }

    // ------------------------------------------------------------ the box

    /// The box, made the first time it's drawn, with what was kept for it.
    pub(super) fn reply_input(
        &mut self,
        url: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Entity<TextareaState> {
        let input = match self.reply(url).input.clone() {
            Some(input) => input,
            None => self.make_reply_input(url, window, cx),
        };
        if !self.reply(url).loaded {
            let kept = self
                .prs
                .kept()
                .map(|k| k.drafts.get(url).cloned().unwrap_or_default());
            if let Some(kept) = kept {
                let ui = self.reply(url);
                ui.loaded = true;
                // Typed while this app waited to take over: his words from
                // before go first.
                let typed = std::mem::take(&mut ui.text);
                ui.take_back(&kept);
                if kept.going.is_some() {
                    ui.note = Some(Note::Words(MAY_HAVE_GONE.into()));
                    ui.open = true;
                }
                if !typed.is_empty() {
                    ui.put(rules::put_back(&kept.text, &typed), true);
                }
                if let Some(edit) = kept.edit.clone() {
                    let text = edit.text.clone();
                    ui.set_images(&[]);
                    ui.set_drafts_aside();
                    ui.to = None;
                    ui.editing = Some(Editing {
                        comment: edit,
                        before: KeptReply { edit: None, ..kept },
                        saving: false,
                    });
                    ui.put(text, false);
                }
            }
        }
        self.settle_going(url, cx);
        if self.reply(url).put.is_some() {
            // After this frame: the box can't be written to as it's drawn.
            let (side, url) = (cx.weak_entity(), url.to_owned());
            window.defer(cx, move |window, cx| {
                side.update(cx, |this, cx| this.put_in_box(&url, window, cx))
                    .ok();
            });
        }
        input
    }

    fn make_reply_input(
        &mut self,
        url: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Entity<TextareaState> {
        let input = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(3, 8)
                .placeholder("Comment on GitHub")
        });
        let key = url.to_owned();
        let typing = cx.subscribe(&input, move |this, input, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                let text = input.read(cx).value().to_string();
                this.reply_typed(&key, text, cx);
            }
        });
        let ui = self.reply(url);
        ui.input = Some(input.clone());
        ui.typing = Some(typing);
        input
    }

    /// Puts words from a button (`put`) in the box, so ⌘Z takes them out.
    pub(super) fn put_in_box(&mut self, url: &str, window: &mut Window, cx: &mut Context<Self>) {
        let ui = self.reply(url);
        let (Some(input), Some(put)) = (ui.input.clone(), ui.put.take()) else {
            return;
        };
        let text = ui.text.clone();
        input.update(cx, |s, cx| {
            if s.value().as_ref() != text {
                s.replace_all(text.clone(), window, cx);
            }
            if put.focus {
                s.set_cursor_position(position(&text, put.select.end), window, cx);
            }
            s.set_selected_range(put.select, cx);
        });
        if put.focus {
            crate::web_panels::keyboard_to_app(window);
        }
        self.reply_changed(url, cx);
    }

    fn reply_typed(&mut self, url: &str, text: String, cx: &mut Context<Self>) {
        let ui = self.reply(url);
        // Words waiting to go in are newer than the box's.
        if ui.put.is_some() || ui.text == text {
            return;
        }
        ui.text = text;
        ui.confirm_gap = false;
        ui.names_shut = false;
        ui.picked_name = 0;
        self.reply_changed(url, cx);
    }

    /// After every change: kept, and checked once typing pauses.
    fn reply_changed(&mut self, url: &str, cx: &mut Context<Self>) {
        self.keep_replies_soon(cx);
        let key = url.to_owned();
        self.reply(url).check = Some(cx.spawn(async move |this, cx| {
            cx.background_executor().timer(PAUSE).await;
            this.update(cx, |this, cx| this.mark_reply(&key, cx)).ok();
        }));
        cx.notify();
    }

    /// Marks the gaps still to fill in, and misspelled words, as the message
    /// box does (composer_spelling.rs) but without its corrections or its
    /// right-click guesses, which are that box's own.
    fn mark_reply(&mut self, url: &str, cx: &mut Context<Self>) {
        use crate::text_services as spell;
        use threadbear_core::spelling;
        let ui = self.reply(url);
        let (Some(input), text) = (ui.input.clone(), ui.text.clone()) else {
            return;
        };
        let gaps = rules::find_gaps(&text);
        let yellow = HighlightStyle {
            background_color: Some(crate::style::status_warning(cx).opacity(0.22)),
            ..Default::default()
        };
        let mut marks: Vec<TextDecoration> = gaps
            .iter()
            .map(|r| TextDecoration::new(r.clone(), yellow))
            .collect();
        let checks = self
            .app
            .upgrade()
            .map(|a| a.read(cx).new_thread.prefs.text_checks)
            .unwrap_or_default();
        let on = spell::AVAILABLE
            && (checks.spelling || checks.grammar)
            && text.len() <= spell::MAX_CHECKED;
        if on {
            let found = spelling::without_own_words(
                &text,
                spell::check(&text, 0..text.len(), &checks, false),
            );
            let skip: Vec<Range<usize>> = gaps
                .into_iter()
                .chain(spelling::link_targets(&text))
                .collect();
            let caret = input.read(cx).cursor();
            for (range, grammar) in spelling::marks(&found, Some(caret), &skip) {
                marks.push(TextDecoration::new(
                    range,
                    crate::composer_spelling::mark_style(grammar),
                ));
            }
        }
        input.update(cx, |s, cx| s.set_text_marks(marks, cx));
    }

    /// Opens the box, ready to type in.
    pub(super) fn open_reply(&mut self, url: &str, cx: &mut Context<Self>) {
        let pr_ui = self.prs.ui.entry(url.to_owned()).or_default();
        pr_ui.tab = PrTab::Overview;
        let ui = &mut pr_ui.reply;
        ui.open = true;
        ui.preview = false;
        let end = ui.text.len();
        ui.put
            .get_or_insert(Put {
                select: end..end,
                focus: true,
            })
            .focus = true;
        cx.notify();
    }

    pub(super) fn fold_reply(&mut self, url: &str, cx: &mut Context<Self>) {
        self.reply(url).open = false;
        cx.notify();
    }

    pub(super) fn preview_reply(&mut self, url: &str, on: bool, cx: &mut Context<Self>) {
        if on {
            let ui = self.reply(url);
            (ui.open, ui.preview) = (true, true);
            cx.notify();
        } else {
            self.open_reply(url, cx);
        }
    }

    /// Adds `words` to the box as a quote, under what's there, answering
    /// whoever said them.
    pub(super) fn quote_in_reply(
        &mut self,
        url: &str,
        key: Option<&str>,
        words: &str,
        cx: &mut Context<Self>,
    ) {
        let to = key.and_then(|k| self.prs.entry(url, k)).map(|a| ReplyTo {
            key: activity_key(a),
            id: a.id.clone(),
            author: a.author.clone(),
        });
        let ui = self.reply(url);
        let Some(text) = rules::add_quote(&ui.text, words) else {
            return;
        };
        if ui.editing.is_none() && to.is_some() {
            ui.to = to;
        }
        ui.put(text, true);
        self.open_reply(url, cx);
        self.keep_replies_soon(cx);
    }

    /// Quote on a comment: all of it.
    pub(super) fn quote_entry(&mut self, url: &str, key: &str, cx: &mut Context<Self>) {
        let words = self
            .prs
            .entry(url, key)
            .map(|a| rules::quotable(&a.body))
            .unwrap_or_default();
        self.quote_in_reply(url, Some(key), &words, cx);
    }

    /// "Replying to X" taken off; the words stay.
    pub(super) fn stop_replying(&mut self, url: &str, cx: &mut Context<Self>) {
        self.reply(url).to = None;
        self.keep_replies_soon(cx);
        cx.notify();
    }

    /// A formatting button or its key, on what's selected.
    pub(super) fn press_mark(
        &mut self,
        url: &str,
        mark: Mark,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let ui = self.reply(url);
        let Some(input) = ui.input.clone().filter(|_| !ui.preview) else {
            return;
        };
        input.update(cx, |s, cx| {
            let edit = rules::apply_mark(&s.value(), s.selected_range(), mark);
            s.set_selected_range(edit.range.clone(), cx);
            s.replace(edit.text, window, cx);
            s.set_selected_range(edit.select, cx);
            s.focus(window, cx);
        });
        crate::web_panels::keyboard_to_app(window);
        let text = input.read(cx).value().to_string();
        self.reply_typed(url, text, cx);
    }

    /// The names to offer for an `@` being typed, and where it is.
    pub(super) fn offer_names(&self, url: &str, cx: &App) -> Option<(Range<usize>, Vec<String>)> {
        let ui = &self.prs.ui.get(url)?.reply;
        if ui.names_shut || ui.preview || !ui.open || ui.put.is_some() {
            return None;
        }
        let input = ui.input.as_ref()?.read(cx);
        if !input.selected_range().is_empty() {
            return None;
        }
        let (range, typed) = rules::mention_at(&ui.text, input.cursor())?;
        let names = rules::suggest_people(&rules::list_people(self.prs.ready(url)?), &typed);
        (!names.is_empty()).then_some((range, names))
    }

    pub(super) fn pick_name(
        &mut self,
        url: &str,
        name: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some((range, _)) = self.offer_names(url, cx) else {
            return;
        };
        let Some(input) = self.reply(url).input.clone() else {
            return;
        };
        input.update(cx, |s, cx| {
            s.set_selected_range(range, cx);
            s.replace(format!("@{name} "), window, cx);
            s.focus(window, cx);
        });
        crate::web_panels::keyboard_to_app(window);
        let text = input.read(cx).value().to_string();
        self.reply_typed(url, text, cx);
    }

    // ------------------------------------------------------------ sending

    /// Comment, or Save on an edit. With a gap left it asks once first.
    pub(super) fn press_comment(&mut self, url: &str, cx: &mut Context<Self>) {
        if self.reply(url).editing.is_some() {
            return self.save_comment_edit(url, cx);
        }
        let ui = self.reply(url);
        if ui.held.is_some() {
            ui.note = Some(Note::Words(
                "Your last comment is still on its way. This one can go after it.".into(),
            ));
            return cx.notify();
        }
        if ui.is_empty() {
            return self.open_reply(url, cx);
        }
        if ui.pictures.iter().any(|p| p.path.is_none()) {
            ui.note = Some(Note::Words("A picture is still coming in.".into()));
            return cx.notify();
        }
        if ui.gaps() > 0 && !ui.confirm_gap {
            (ui.confirm_gap, ui.open) = (true, true);
            return cx.notify();
        }
        let twice = ui
            .going
            .as_ref()
            .is_some_and(|g| g.taken_out_of(&ui.text).is_some());
        if twice && !ui.warned {
            (ui.warned, ui.open) = (true, true);
            ui.note = Some(Note::Words(MAY_HAVE_GONE.into()));
            return self.load_pr(url, cx);
        }
        let id = ui.next_id();
        ui.held = Some(Held {
            id,
            text: ui.text.trim().to_owned(),
            images: ui.images(),
            to: ui.to.take(),
            sending: false,
            sent_at: 0,
            posted_at: None,
        });
        ui.pictures.clear();
        self.empty_reply(url, cx);
        self.reply(url).open = false;
        self.prs.ui.entry(url.to_owned()).or_default().error = None;
        self.keep_replies(cx);
        self.scroll_to_comment(url);
        let key = url.to_owned();
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(HOLD).await;
            this.update(cx, |this, cx| this.send_comment(&key, id, cx))
                .ok();
        })
        .detach();
        cx.notify();
    }

    /// The box emptied: what was in it has gone.
    fn empty_reply(&mut self, url: &str, cx: &mut Context<Self>) {
        let ui = self.reply(url);
        ui.put(String::new(), false);
        ui.before_draft = None;
        ui.drafted = None;
        ui.spare_draft = None;
        ui.drafting = None;
        ui.note = None;
        (ui.going, ui.warned) = (None, false);
        self.keep_replies_soon(cx);
    }

    /// A comment that may have gone, once a read of the PR shows it did: out
    /// of the box, so it isn't posted twice. Not while an edit has the box.
    fn settle_going(&mut self, url: &str, cx: &mut Context<Self>) {
        let ui = self.reply(url);
        if ui.editing.is_some() || ui.held.is_some() {
            return;
        }
        let Some(going) = ui.going.clone() else {
            return;
        };
        if self.prs.from_cache.contains(url)
            || !self
                .prs
                .ready(url)
                .is_some_and(|pr| going.went_through(&pr.activity))
        {
            return;
        }
        let ui = self.reply(url);
        (ui.going, ui.warned) = (None, false);
        if let Some(rest) = going.taken_out_of(&ui.text) {
            ui.pictures
                .retain(|p| p.path.as_ref().is_none_or(|p| !going.images.contains(p)));
            ui.to = None;
            ui.put(rest, false);
            ui.note = Some(Note::Words(
                "That comment did reach GitHub, so it's been taken out of here.".into(),
            ));
            let ui = self.prs.ui.entry(url.to_owned()).or_default();
            if ui.error_at_box {
                ui.error = None;
            }
        }
        self.keep_replies_soon(cx);
    }

    /// The words sent with a review: out of the box, unless he's typed since.
    pub(super) fn review_sent(&mut self, url: &str, sent: &str, cx: &mut Context<Self>) {
        if self.reply(url).text == sent {
            self.reply(url).to = None;
            self.empty_reply(url, cx);
        }
    }

    /// Undo while a comment waits: it goes back in the box.
    pub(super) fn undo_comment(&mut self, url: &str, cx: &mut Context<Self>) {
        let ui = self.reply(url);
        if ui.held.as_ref().is_none_or(|h| h.sending) {
            return;
        }
        if let Some(held) = ui.held.take() {
            ui.put_held_back(held, true);
        }
        self.keep_replies(cx);
        cx.notify();
    }

    /// Its five seconds are up.
    fn send_comment(&mut self, url: &str, id: u64, cx: &mut Context<Self>) {
        // The new app has it, as an unsent comment: sending it from here
        // too could post it twice.
        if crate::handover::handed_over() {
            return;
        }
        let Some(held) = self
            .reply(url)
            .held
            .as_mut()
            .filter(|h| h.id == id && !h.sending)
        else {
            return;
        };
        (held.sending, held.sent_at) = (true, now_ms());
        let mut params = json!({ "url": url, "action": "comment", "body": held.text });
        if !held.images.is_empty() {
            params["images"] = json!(held.images);
        }
        let going = crate::call_action(self.client.clone(), "github.prAct", params);
        // Kept as one that may have gone, from here until there's an answer.
        self.keep_replies(cx);
        let key = url.to_owned();
        cx.spawn(async move |this, cx| {
            let res = going.await;
            this.update(cx, |this, cx| {
                let ui = this.reply(&key);
                let Some(mut held) = ui.held.take() else {
                    return;
                };
                match res {
                    Ok(_) => {
                        held.posted_at = Some(now_ms());
                        ui.posted.push(held);
                        this.prs.status.remove(&key);
                        this.load_pr(&key, cx);
                    }
                    Err(e) => {
                        use threadbear_client::runner::{CLOSED, TIMED_OUT};
                        let unsure = matches!(e.code, CLOSED | TIMED_OUT);
                        // Whatever was said, the PR is read again to see: gh
                        // can be stopped just after GitHub took it.
                        let going = held.going();
                        ui.put_held_back(held, false);
                        match &mut ui.editing {
                            Some(e) => e.before.going = Some(going),
                            None => ui.going = Some(going),
                        }
                        ui.warned = !unsure;
                        if unsure {
                            ui.note = Some(Note::Words(MAY_HAVE_GONE.into()));
                        }
                        this.load_pr(&key, cx);
                        this.reply_error(&key, e.message);
                    }
                }
                this.keep_replies(cx);
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    /// An error of the box's, or a comment's, shown over the box.
    pub(super) fn reply_error(&mut self, url: &str, message: String) {
        let ui = self.prs.ui.entry(url.to_owned()).or_default();
        ui.error = Some(message);
        ui.error_at_box = true;
    }

    /// The PR's been read, by a read that began at `began`: comments
    /// GitHub had by then are in it.
    pub(super) fn drop_posted(&mut self, url: &str, began: i64) {
        self.reply(url)
            .posted
            .retain(|h| h.posted_at.is_some_and(|at| at > began));
    }

    /// To where the new comment shows: the end with the oldest first, or
    /// Activity's top with the newest.
    fn scroll_to_comment(&mut self, url: &str) {
        let sort = self.prs.sort();
        let ui = self.prs.ui.entry(url.to_owned()).or_default();
        match sort {
            ActivitySort::Oldest => ui.scroll.scroll_to_bottom(),
            ActivitySort::Newest => {
                if let Some(heading) = ui.reply.heading.get() {
                    let mut to = ui.scroll.offset();
                    to.y -= heading.top() - ui.scroll.bounds().top();
                    to.y = to.y.min(gpui_kit::px(0.));
                    ui.scroll.set_offset(to);
                }
            }
        }
    }

    // ------------------------------------------------------------ editing

    /// Edit on a comment of yours: its words in the box, with what was there
    /// put aside until it's saved or stopped.
    pub(super) fn start_edit(&mut self, url: &str, key: &str, cx: &mut Context<Self>) {
        let Some((id, body)) = self
            .prs
            .entry(url, key)
            .filter(|a| a.mine)
            .and_then(|a| Some((a.id.clone()?, a.body.clone())))
        else {
            return;
        };
        // One from the last run may have changed on GitHub since: saving
        // would put its old words back.
        let why = if self.prs.from_cache.contains(url) {
            Some(READING)
        } else if self.reply(url).pictures.iter().any(|p| p.path.is_none()) {
            Some("A picture is still coming in. Edit once it's here.")
        } else {
            None
        };
        if let Some(why) = why {
            self.reply(url).note = Some(Note::Words(why.into()));
            return cx.notify();
        }
        self.stop_edit(url, cx);
        if self.reply(url).editing.is_some() {
            return;
        }
        let ui = self.reply(url);
        let before = KeptReply {
            text: ui.text.clone(),
            images: ui.images(),
            to: ui.to.take(),
            edit: None,
            before_draft: ui.before_draft.clone(),
            drafted: ui.drafted.clone(),
            spare_draft: ui.spare_draft.clone(),
            going: ui.going.clone(),
        };
        ui.pictures.clear();
        ui.drafting = None;
        ui.set_drafts_aside();
        ui.note = None;
        ui.editing = Some(Editing {
            comment: EditingComment {
                id,
                key: key.to_owned(),
                text: body.clone(),
            },
            before,
            saving: false,
        });
        ui.put(body, true);
        self.open_reply(url, cx);
        self.keep_replies_soon(cx);
    }

    /// Escape or × on an edit. Not while it's being saved: the answer needs
    /// it, to give the words back if GitHub says no.
    pub(super) fn stop_edit(&mut self, url: &str, cx: &mut Context<Self>) {
        let ui = self.reply(url);
        if ui.editing.as_ref().is_some_and(|e| e.saving) {
            ui.note = Some(Note::Words("Your edit is still being saved.".into()));
            return cx.notify();
        }
        self.end_edit(url, cx);
    }

    /// The edit's done with: what was in the box before comes back.
    fn end_edit(&mut self, url: &str, cx: &mut Context<Self>) {
        let ui = self.reply(url);
        let Some(editing) = ui.editing.take() else {
            return;
        };
        ui.take_back(&editing.before);
        ui.open = !ui.is_empty();
        self.keep_replies_soon(cx);
        cx.notify();
    }

    fn save_comment_edit(&mut self, url: &str, cx: &mut Context<Self>) {
        let ui = self.reply(url);
        let body = ui.text.trim().to_owned();
        let Some(editing) = ui.editing.as_mut().filter(|e| !e.saving) else {
            return;
        };
        if body.is_empty() {
            ui.note = Some(Note::Words("A comment can't be empty.".into()));
            return cx.notify();
        }
        editing.saving = true;
        let id = editing.comment.id.clone();
        self.prs.ui.entry(url.to_owned()).or_default().error = None;
        let params = json!({ "url": url, "action": "edit", "id": id, "body": body });
        let going = crate::call_action(self.client.clone(), "github.prAct", params);
        let key = url.to_owned();
        cx.spawn(async move |this, cx| {
            let res = going.await;
            this.update(cx, |this, cx| {
                match res {
                    Ok(_) => {
                        let ui = this.reply(&key);
                        // Typed on while it was being saved: that's still
                        // to save.
                        let more = ui.text.trim() != body;
                        if let Some(editing) = &mut ui.editing {
                            editing.saving = false;
                        }
                        ui.note = None;
                        this.prs.change_entry(&key, &id, |a| a.body = body);
                        if !more {
                            this.end_edit(&key, cx);
                        }
                        this.load_pr(&key, cx);
                    }
                    Err(e) => {
                        if let Some(editing) = &mut this.reply(&key).editing {
                            editing.saving = false;
                        }
                        this.reply_error(&key, e.message);
                    }
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    // ---------------------------------------------------------- reactions

    /// Your reaction on a comment, on or off: drawn at once, and put back if
    /// GitHub says no.
    pub(super) fn react(
        &mut self,
        url: &str,
        id: &str,
        content: &str,
        on: bool,
        cx: &mut Context<Self>,
    ) {
        let what = (id.to_owned(), content.to_owned());
        self.reply(url).reacting.insert(what.clone(), on);
        let params =
            json!({ "url": url, "action": "react", "id": id, "content": content, "on": on });
        let going = crate::call_action(self.client.clone(), "github.prAct", params);
        let key = url.to_owned();
        cx.spawn(async move |this, cx| {
            let res = going.await;
            this.update(cx, |this, cx| {
                let pending = &mut this.reply(&key).reacting;
                // Pressed again since: the later one's answer settles it.
                if pending.get(&what) == Some(&on) {
                    pending.remove(&what);
                }
                match res {
                    Ok(_) => this.prs.change_entry(&key, &what.0, |a| {
                        a.reactions = rules::with_reaction(&a.reactions, &what.1, on);
                    }),
                    Err(e) => this.reply_error(&key, e.message),
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    /// The words for a review (Approve, Request changes), or none after
    /// saying over the box why it can't go yet.
    pub(super) fn review_words(
        &mut self,
        url: &str,
        needs_words: bool,
        cx: &mut Context<Self>,
    ) -> Option<String> {
        let ui = self.reply(url);
        let why = if ui.editing.is_some() {
            "Save your edit or stop it first, then review."
        } else if !ui.pictures.is_empty() {
            "Pictures only go with a comment, not a review. Post them with Comment, or take them off."
        } else if needs_words && ui.text.trim().is_empty() {
            "Say what to change here, then Request changes."
        } else if ui.gaps() > 0 && !ui.confirm_gap {
            ui.confirm_gap = true;
            "There's still a gap to fill in. Choose it again to send it with the gap."
        } else {
            return Some(ui.text.clone());
        };
        ui.note = Some(Note::Words(why.into()));
        self.open_reply(url, cx);
        None
    }
}

impl Note {
    pub(super) fn words(&self) -> &str {
        match self {
            Note::Words(words) => words,
            Note::OldGh => OLD_GH,
        }
    }
}

/// The rows as drawn, and the row "New since you last looked" goes above.
pub(super) fn drawn_rows(
    pr: &PrView,
    sort: ActivitySort,
    seen: Option<i64>,
) -> (
    Vec<threadbear_core::pr_activity::ActivityRow>,
    Option<usize>,
) {
    let rows = rules::order_rows(list_activity_rows(&pr.activity), sort);
    let line = rules::place_new_line(&rows, &pr.activity, seen, sort);
    (rows, line)
}
