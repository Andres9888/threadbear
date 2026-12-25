//! What the Plugins page starts with: you say what you'd like, and it's a
//! plugin you have already or one an agent makes you
//! (docs/protocol/plugins.md, "Finding one, or having it made"). Mike picked
//! it over a tab in the list and a page of cards (24 Dec 2026).
//!
//! No window in here: what's typed and where its answer is up to (`Wish`),
//! and what the page shows of it (`Answer`). gpui/src/plugins_page/get.rs has
//! the pause, the requests and the drawing.
use crate::plugins_listed::{Directory, UNCHECKED};
use crate::plugins_page::{Group, Pick, Snapshot, Tile};
use serde_json::Value;

pub const TITLE: &str = "What would you like Threadbear to do?";
pub const HINT: &str = "Say it in your own words";
/// The list's own row for it.
pub const ROW: &str = "Get a plugin";
pub const ROW_LINE: &str = "Find one, or have it made";
pub const EXAMPLES: [&str; 3] = [
    "Show how long each build took, beside the thread",
    "A button that opens the live site",
    "Check the spelling after an agent edits the docs",
];
pub const NOTHING: &str = "None of your plugins do that yet.";
pub const MAKE: &str = "Have an agent make it";
pub const MAKE_LINE: &str =
    "It stays on this computer, and nothing in it runs until you turn it on.";
pub const EVERY_PROJECT: &str = "every project";
/// Fewer characters than this are the start of a word.
pub const MIN_CHARS: usize = 4;
/// The most `plugins.find` and `plugins.brief` take.
pub const MAX_TEXT: usize = 500;
/// How long typing has to stop before it looks by itself.
pub const PAUSE_MS: u64 = 700;

/// A plugin that would do it, as `plugins.find` has it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Hit {
    pub pick: Pick,
    /// It does what was asked, not just part of it.
    pub sure: bool,
}

/// `plugins.find`'s hits, best first. One that names no plugin is left out.
pub fn hits(v: &Value) -> Vec<Hit> {
    let named = |h: &Value, key: &str| h[key].as_str().filter(|s| !s.is_empty()).map(str::to_owned);
    (v["hits"].as_array().into_iter().flatten())
        .filter_map(|h| {
            let pick = named(h, "id")
                .map(Pick::Installed)
                .or_else(|| named(h, "dir").map(Pick::Suggested))
                .or_else(|| named(&h["listing"], "id").map(Pick::Listed))?;
            Some(Hit {
                pick,
                sure: h["sure"] == true,
            })
        })
        .collect()
}

/// What typing or Return has the page start.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Start {
    Nothing,
    /// Wait for typing to stop, then `Wish::paused` with this number.
    Pause(u64),
    /// Ask now, and give the answer to `Wish::answered` with this number.
    Ask(u64),
}

/// What's typed in the box, and what came of it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Wish {
    text: String,
    /// Counts the questions, so an answer to an earlier one is dropped.
    asked: u64,
    looking: bool,
    /// The last answer. It stays up, as it was, while the next one's looked
    /// for: cleared on every letter, the page jumped about.
    found: Option<Result<Vec<Hit>, String>>,
}

impl Wish {
    /// What's asked for: spaces tidied, and no longer than the runner takes.
    pub fn text(&self) -> &str {
        &self.text
    }

    /// There's enough typed to look for, or to make.
    pub fn said(&self) -> bool {
        self.text.chars().count() >= MIN_CHARS
    }

    pub fn looking(&self) -> bool {
        self.looking
    }

    pub fn typed(&mut self, raw: &str) -> Start {
        let words: Vec<&str> = raw.split_whitespace().collect();
        let text: String = words.join(" ").chars().take(MAX_TEXT).collect();
        if text == self.text {
            return Start::Nothing;
        }
        self.text = text;
        self.asked += 1;
        self.looking = self.said();
        if !self.looking {
            self.found = None;
            return Start::Nothing;
        }
        Start::Pause(self.asked)
    }

    /// Typing stopped. False when it went on since, or Return asked already.
    pub fn paused(&self, asked: u64) -> bool {
        self.looking && self.asked == asked
    }

    /// Return: look now, or again if that went wrong.
    pub fn pressed(&mut self) -> Start {
        let again = matches!(self.found, Some(Err(_)));
        if !self.said() || !(self.looking || again) {
            return Start::Nothing;
        }
        self.asked += 1;
        self.looking = true;
        Start::Ask(self.asked)
    }

    pub fn answered(&mut self, asked: u64, answer: Result<Vec<Hit>, String>) {
        if self.asked == asked && self.looking {
            self.looking = false;
            self.found = Some(answer);
        }
    }

    /// What the page shows of the last answer: yours, then other people's. A
    /// plugin that's gone from the list since is left out.
    pub fn answer(&self, list: &Snapshot, others: &Directory) -> Option<Answer> {
        let hits = match self.found.as_ref()? {
            Ok(hits) => hits,
            Err(why) => return Some(Answer::Failed(why.clone())),
        };
        let found = (hits.iter()).filter_map(|h| Some((h.sure, Found::of(&h.pick, list, others)?)));
        let (theirs, yours): (Vec<_>, Vec<_>) = found.partition(|(_, f)| f.by.is_some());
        let heading = |of: &[(bool, Found)], theirs: bool| match (
            of.iter().any(|(sure, _)| *sure),
            theirs,
            of.len(),
        ) {
            (true, true, _) => "Someone's made one",
            (true, false, _) => "There's one for that",
            (false, true, 1) => "Someone's comes close",
            (false, true, _) => "Other people's come close",
            (false, false, 1) => "This one comes close",
            (false, false, _) => "These come close",
        };
        let groups: Vec<Among> = [(yours, false), (theirs, true)]
            .into_iter()
            .filter(|(of, _)| !of.is_empty())
            .map(|(of, theirs)| Among {
                heading: heading(&of, theirs),
                note: theirs.then_some(UNCHECKED),
                rows: of.into_iter().map(|(_, row)| row).collect(),
            })
            .collect();
        Some(if groups.is_empty() {
            Answer::Nothing
        } else {
            Answer::Found(groups)
        })
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Answer {
    Found(Vec<Among>),
    Nothing,
    Failed(String),
}

/// The ones that are yours, or the ones other people share.
#[derive(Clone, Debug, PartialEq)]
pub struct Among {
    pub heading: &'static str,
    pub note: Option<&'static str>,
    pub rows: Vec<Found>,
}

/// A plugin that would do it, as its row has it.
#[derive(Clone, Debug, PartialEq)]
pub struct Found {
    pub pick: Pick,
    pub tile: Tile,
    pub name: String,
    pub line: String,
    /// How it stands: on, off, suggested, or wanting something of you. Nothing
    /// for somebody else's.
    pub stands: &'static str,
    /// Who shares it, for one you haven't got.
    pub by: Option<String>,
}

impl Found {
    fn of(pick: &Pick, list: &Snapshot, others: &Directory) -> Option<Self> {
        // One you've added since is yours.
        let added = match pick {
            Pick::Listed(id) => list.shared(id).map(|p| Pick::Installed(p.id.clone())),
            _ => None,
        };
        let pick = added.unwrap_or_else(|| pick.clone());
        let (tile, name, line, stands, by) = match &pick {
            Pick::Installed(id) => {
                let p = list.plugin(id)?;
                let group: Group = p.group();
                (
                    p.page.tile(),
                    p.name.as_str(),
                    p.row_line(),
                    group.label(),
                    None,
                )
            }
            Pick::Suggested(dir) => {
                let s = list.suggestion(dir)?;
                (
                    s.page.tile(),
                    s.name.as_str(),
                    s.row_line(),
                    "Suggested",
                    None,
                )
            }
            Pick::Listed(id) => {
                let l = others.get(id)?;
                (l.tile(), l.name(), l.line(), "", Some(l.shared.by.clone()))
            }
        };
        Some(Self {
            tile,
            name: name.to_owned(),
            line,
            stands,
            by,
            pick,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn list() -> Snapshot {
        Snapshot::decode(&json!({
            "ui": true, "find": true,
            "plugins": [{ "id": "worktrees", "dir": "/t/worktrees", "name": "worktrees", "title": "Worktrees", "description": "Which have work left",
                "enabled": true, "valid": true, "trustState": "trusted", "access": "limited", "digest": "a", "running": { "digest": "a", "at": 1 } }],
            "suggested": [{ "dir": "/t/weight", "repo": "/t", "repoName": "t", "path": "weight", "name": "weight", "title": "Page weight", "why": "Weighs each page", "access": "limited", "digest": "b" }],
        }))
    }

    fn asked(wish: &mut Wish, words: &str) -> u64 {
        match wish.typed(words) {
            Start::Pause(n) => n,
            other => panic!("{words:?} started {other:?}"),
        }
    }

    #[test]
    fn it_looks_once_typing_stops_and_an_old_answer_is_dropped() {
        let mut wish = Wish::default();
        assert_eq!(wish.typed("wei"), Start::Nothing);
        assert!(!wish.said());
        let first = asked(&mut wish, "weigh the");
        let second = asked(&mut wish, " weigh  the pages ");
        assert_eq!(wish.text(), "weigh the pages");
        assert_eq!(wish.typed("weigh the pages  "), Start::Nothing);
        assert!(!wish.paused(first) && wish.paused(second));
        wish.answered(first, Ok(vec![]));
        assert!(wish.looking() && wish.answer(&list(), &Directory::default()).is_none());
        wish.answered(second, Ok(vec![]));
        assert_eq!(
            wish.answer(&list(), &Directory::default()),
            Some(Answer::Nothing)
        );
        // The last answer stays up while the next is looked for, and goes with the words.
        asked(&mut wish, "weigh the pages now");
        assert_eq!(
            wish.answer(&list(), &Directory::default()),
            Some(Answer::Nothing)
        );
        assert_eq!(wish.typed(""), Start::Nothing);
        assert!(!wish.looking() && wish.answer(&list(), &Directory::default()).is_none());
    }

    #[test]
    fn return_looks_at_once_and_again_after_a_failure_only() {
        let mut wish = Wish::default();
        assert_eq!(wish.pressed(), Start::Nothing);
        let waiting = asked(&mut wish, "weigh the pages");
        let Start::Ask(now) = wish.pressed() else {
            panic!("Return didn't ask")
        };
        assert!(!wish.paused(waiting));
        wish.answered(now, Err("signed out".into()));
        assert_eq!(
            wish.answer(&list(), &Directory::default()),
            Some(Answer::Failed("signed out".into()))
        );
        let Start::Ask(again) = wish.pressed() else {
            panic!("Return didn't ask again")
        };
        wish.answered(again, Ok(vec![]));
        assert_eq!(wish.pressed(), Start::Nothing);
    }

    #[test]
    fn what_it_found_says_how_each_stands() {
        let answer = json!({ "hits": [{ "dir": "/t/weight", "sure": true }, { "id": "worktrees", "sure": false }, { "id": "gone", "sure": true }, { "sure": true }, "x"] });
        let found = hits(&answer);
        assert_eq!(found.len(), 3);
        let show = |hits: Vec<Hit>| {
            let mut wish = Wish::default();
            let n = asked(&mut wish, "weigh the pages");
            wish.answered(n, Ok(hits));
            wish.answer(&list(), &Directory::default())
        };
        let Some(Answer::Found(groups)) = show(found.clone()) else {
            panic!("nothing found")
        };
        let [Among {
            heading,
            rows,
            note,
        }] = &groups[..]
        else {
            panic!("{groups:?}")
        };
        assert_eq!((*heading, *note), ("There's one for that", None));
        let said: Vec<_> = rows.iter().map(|r| (r.name.as_str(), r.stands)).collect();
        assert_eq!(said, [("Page weight", "Suggested"), ("Worktrees", "On")]);
        assert_eq!(rows[0].line, "Weighs each page");
        let close = |hits| match show(hits) {
            Some(Answer::Found(groups)) => groups[0].heading,
            other => panic!("{other:?}"),
        };
        assert_eq!(close(found[1..2].to_vec()), "This one comes close");
        assert_eq!(show(found[2..].to_vec()), Some(Answer::Nothing));
    }
    #[test]
    fn other_peoples_come_after_yours_and_are_never_said_to_be_checked() {
        let listing = json!({ "id": "ann/weigh", "by": "ann", "name": "weigh", "title": "Weigh", "description": "Weighs it", "adds": [], "url": "https://github.com/ann/weigh/tree/abc" });
        let answer = json!({ "hits": [{ "dir": "/t/weight", "sure": false }, { "listing": listing, "sure": true }] });
        let mut others = Directory::default();
        for l in crate::plugins_listed::found(&answer) {
            others.know(l);
        }
        let mut wish = Wish::default();
        let n = asked(&mut wish, "weigh the pages");
        wish.answered(n, Ok(hits(&answer)));
        let groups = |list: &Snapshot| match wish.answer(list, &others) {
            Some(Answer::Found(groups)) => groups,
            other => panic!("{other:?}"),
        };
        let of = groups(&list());
        assert_eq!(
            (of[0].heading, of[1].heading, of[1].note),
            (
                "This one comes close",
                "Someone's made one",
                Some(UNCHECKED)
            )
        );
        let row = &of[1].rows[0];
        assert_eq!(
            (row.name.as_str(), row.by.as_deref()),
            ("Weigh", Some("ann"))
        );

        // Added since, it's one of yours.
        let mut mine = list();
        let added = Snapshot::decode(
            &json!({ "plugins": [{ "id": "weigh", "dir": "/d", "name": "weigh", "enabled": true, "valid": true, "trustState": "trusted", "access": "limited", "digest": "a",
            "running": { "digest": "a" }, "from": { "listing": "ann/weigh", "by": "ann", "url": "https://github.com/ann/weigh/tree/abc" } }] }),
        );
        mine.installed.extend(added.installed);
        let of = groups(&mine);
        assert_eq!(of.len(), 1);
        assert_eq!(of[0].rows[1].pick, Pick::Installed("weigh".into()));
    }
}
