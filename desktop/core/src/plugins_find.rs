//! What the Plugins page starts with: you say what you'd like, and it's a
//! plugin you have already or one an agent makes you
//! (docs/protocol/plugins.md, "Finding one, or having it made"). Mike picked
//! it over a tab in the list and a page of cards (24 Dec 2026).
//!
//! No window in here: what's typed and where its answer is up to (`Wish`),
//! and what the page shows of it (`Answer`). gpui/src/plugins_page/get.rs has
//! the pause, the requests and the drawing.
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
                .or_else(|| named(h, "dir").map(Pick::Suggested))?;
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

    /// What the page shows of the last answer. A plugin that's gone from the
    /// list since is left out.
    pub fn answer(&self, list: &Snapshot) -> Option<Answer> {
        let hits = match self.found.as_ref()? {
            Ok(hits) => hits,
            Err(why) => return Some(Answer::Failed(why.clone())),
        };
        let found: Vec<(bool, Found)> = (hits.iter())
            .filter_map(|h| Some((h.sure, Found::of(&h.pick, list)?)))
            .collect();
        if found.is_empty() {
            return Some(Answer::Nothing);
        }
        let heading = match (found.iter().any(|(sure, _)| *sure), found.len()) {
            (true, _) => "There's one for that",
            (false, 1) => "This one comes close",
            (false, _) => "These come close",
        };
        Some(Answer::Found {
            heading,
            rows: found.into_iter().map(|(_, row)| row).collect(),
        })
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Answer {
    Found {
        heading: &'static str,
        rows: Vec<Found>,
    },
    Nothing,
    Failed(String),
}

/// A plugin that would do it, as its row has it.
#[derive(Clone, Debug, PartialEq)]
pub struct Found {
    pub pick: Pick,
    pub tile: Tile,
    pub name: String,
    pub line: String,
    /// How it stands: on, off, suggested, or wanting something of you.
    pub stands: &'static str,
}

impl Found {
    fn of(pick: &Pick, list: &Snapshot) -> Option<Self> {
        let (tile, name, line, stands) = match pick {
            Pick::Installed(id) => {
                let p = list.plugin(id)?;
                let group: Group = p.group();
                (p.page.tile(), &p.name, p.row_line(), group.label())
            }
            Pick::Suggested(dir) => {
                let s = list.suggestion(dir)?;
                (s.page.tile(), &s.name, s.row_line(), "Suggested")
            }
        };
        Some(Self {
            pick: pick.clone(),
            tile,
            name: name.clone(),
            line,
            stands,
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
        assert!(wish.looking() && wish.answer(&list()).is_none());
        wish.answered(second, Ok(vec![]));
        assert_eq!(wish.answer(&list()), Some(Answer::Nothing));
        // The last answer stays up while the next is looked for, and goes with the words.
        asked(&mut wish, "weigh the pages now");
        assert_eq!(wish.answer(&list()), Some(Answer::Nothing));
        assert_eq!(wish.typed(""), Start::Nothing);
        assert!(!wish.looking() && wish.answer(&list()).is_none());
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
            wish.answer(&list()),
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
            wish.answer(&list())
        };
        let Some(Answer::Found { heading, rows }) = show(found.clone()) else {
            panic!("nothing found")
        };
        assert_eq!(heading, "There's one for that");
        let said: Vec<_> = rows.iter().map(|r| (r.name.as_str(), r.stands)).collect();
        assert_eq!(said, [("Page weight", "Suggested"), ("Worktrees", "On")]);
        assert_eq!(rows[0].line, "Weighs each page");
        let close = |hits| match show(hits) {
            Some(Answer::Found { heading, .. }) => heading,
            other => panic!("{other:?}"),
        };
        assert_eq!(close(found[1..2].to_vec()), "This one comes close");
        assert_eq!(show(found[2..].to_vec()), Some(Answer::Nothing));
    }
}
