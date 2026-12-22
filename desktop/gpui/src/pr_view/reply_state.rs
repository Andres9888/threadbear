// What's in a PR's reply box: the words, pictures and drafts, a comment on
// its way, and how they go to and from what's kept. What the buttons do is
// reply.rs, and the file they're kept in is kept.rs; both work on this.
//
// The box's words are kept here too (`text`), as the box tells of each
// change, so nothing needs a window to know them. Words put in by a button
// go the other way (`put`), into the box when there's a window to do it in.

use crate::highlights::SidePane;
use gpui_kit::component::input::TextareaState;
use gpui_kit::*;
use std::cell::Cell;
use std::ops::Range;
use std::rc::Rc;
use std::time::Duration;
use threadbear_core::pr_reply::{
    self as rules, EditingComment, Going, KeptReply, PendingReactions, ReplyTo,
};

/// How long after the last keystroke the file's written, and the words are
/// checked for spelling.
pub(super) const PAUSE: Duration = Duration::from_millis(500);
/// What a gh too old for pictures is told, and the command that mends it.
const OLD_GH: &str = "Pictures need GitHub's gh 2.99.0 or newer. Update it with:";
pub(super) const UPDATE_GH: &str = "brew upgrade gh";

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
    pub id: u64,
    pub text: String,
    pub images: Vec<String>,
    pub to: Option<ReplyTo>,
    pub sending: bool,
    /// When GitHub was asked to take it.
    pub sent_at: i64,
    /// When GitHub took it: drawn until a read of the PR that began after.
    pub posted_at: Option<i64>,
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
    pub before: KeptReply,
    pub saving: bool,
}

/// A line over the box about what just happened.
#[derive(Clone)]
pub(super) enum Note {
    Words(String),
    OldGh,
}

/// Words on their way into the box, and what's selected after.
pub(super) struct Put {
    pub select: Range<usize>,
    pub focus: bool,
}

#[derive(Default)]
pub(super) struct ReplyUi {
    pub open: bool,
    pub preview: bool,
    pub text: String,
    pub input: Option<Entity<TextareaState>>,
    pub typing: Option<Subscription>,
    pub put: Option<Put>,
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
    pub going: Option<Going>,
    pub warned: bool,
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
    pub check: Option<Task<()>>,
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

    pub(super) fn images(&self) -> Vec<String> {
        self.pictures
            .iter()
            .filter_map(|p| p.path.clone())
            .collect()
    }

    pub(super) fn set_images(&mut self, images: &[String]) {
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
    pub(super) fn set_drafts_aside(&mut self) {
        self.before_draft = None;
        self.drafted = None;
        self.spare_draft = None;
        self.going = None;
    }

    /// A comment back in the box, from Undo or a no from GitHub, before
    /// anything typed since. Only Undo takes the keyboard (`focus`): he may
    /// be typing to his agent by the time GitHub answers, and those words
    /// aren't for a public comment.
    pub(super) fn put_held_back(&mut self, held: Held, focus: bool) {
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
    pub(super) fn going(&self) -> Going {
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

impl Note {
    pub(super) fn words(&self) -> &str {
        match self {
            Note::Words(words) => words,
            Note::OldGh => OLD_GH,
        }
    }
}

impl SidePane {
    pub(super) fn reply(&mut self, url: &str) -> &mut ReplyUi {
        &mut self.prs.ui.entry(url.to_owned()).or_default().reply
    }
}
