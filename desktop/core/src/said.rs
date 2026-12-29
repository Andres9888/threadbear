// What was said in this computer's threads, for the sidebar's search
// (`threads.said`; docs/protocol/threads.md, "Searching what was said"): when
// to ask the runner, which answer still counts, which threads to list, and
// which words to mark. There's no window or connection in it: gpui's
// inside_threads.rs calls `typed` as the words change, waits PAUSE_MS, sends
// `params` if the ask is still `due`, and gives the answer to `answered`,
// which says if it's to be asked again.
use crate::archive_search::searchable;
use crate::inbox::fold;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::ops::Range;

/// The experiment's id in hello's `experiments`.
pub const EXPERIMENT: &str = "archiveSearch";
pub const METHOD: &str = "threads.said";
/// How long typing has to pause before the runner is asked.
pub const PAUSE_MS: u64 = 400;
/// How long a question that failed waits before it's put once more.
pub const AGAIN_MS: u64 = 1500;
/// How many threads a search asks for.
pub const LIMIT: usize = 30;

/// Who said it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Who {
    You,
    Agent,
    Tool,
}

impl Who {
    /// As a row names them, before what was said.
    pub fn name(self) -> &'static str {
        match self {
            Who::You => "You",
            Who::Agent => "Agent",
            Who::Tool => "Tool",
        }
    }
}

/// A thread the words were said in, and the event that says them best
/// (`SaidThread`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Hit {
    pub thread_id: String,
    /// The event to open the thread at (the pane's `open_at`).
    pub seq: i64,
    /// None for a schedule's words, Threadbear's own notes, or anyone a
    /// newer runner names.
    pub who: Option<Who>,
    /// One line around the first matching word.
    pub line: String,
    /// When it was said, in ms.
    pub at: Option<i64>,
}

impl Hit {
    /// A hit as the runner sends it. One that couldn't be opened or has
    /// nothing to show is left out.
    fn decode(v: &Value) -> Option<Self> {
        let line = v["line"].as_str()?.split_whitespace().collect::<Vec<_>>();
        Some(Self {
            thread_id: v["threadId"].as_str().filter(|s| !s.is_empty())?.to_owned(),
            seq: v["seq"].as_i64().filter(|s| *s > 0)?,
            who: match v["who"].as_str() {
                Some("you") => Some(Who::You),
                Some("agent") => Some(Who::Agent),
                Some("tool") => Some(Who::Tool),
                _ => None,
            },
            line: (!line.is_empty()).then(|| line.join(" "))?,
            at: v["at"]
                .as_str()
                .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
                .map(|t| t.timestamp_millis()),
        })
    }
}

/// A question for the runner. Only the newest one's answer counts.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ask {
    ticket: u64,
    pub query: String,
}

impl Ask {
    pub fn params(&self) -> Value {
        json!({ "query": self.query, "limit": LIMIT })
    }
}

/// What an answer means.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Then {
    /// It came too late to count.
    Late,
    /// `shown` has it.
    Shown,
    /// It failed: put the same ask once more after AGAIN_MS, if it's still `due`.
    Again,
}

/// An answer, for the words it was for.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Found {
    query: String,
    hits: Vec<Hit>,
    partial: bool,
    /// Asked twice, and neither was answered.
    failed: bool,
}

/// The search's side of it.
#[derive(Clone, Debug, Default)]
pub struct Said {
    /// The runner has thread search off, or doesn't know the method: it isn't
    /// asked again until the next hello, or the experiment is switched on.
    off: bool,
    tickets: u64,
    asking: Option<Ask>,
    /// What's being asked failed once already.
    failed: bool,
    found: Option<Found>,
}

impl Said {
    /// A new hello: the runner may have thread search now, and what the old
    /// connection failed to answer is worth asking again.
    pub fn hello(&mut self) {
        self.off = false;
        if self.found.as_ref().is_some_and(|f| f.failed) {
            self.found = None;
        }
    }

    /// The box reads `query`, called as often as it's drawn: the question to
    /// put once typing pauses, if there's a new one. `on`: the runner has the
    /// experiment on, not only the switch, or it says "off" and isn't asked
    /// again. Call it as that changes too. Whatever was asked
    /// before is let go.
    pub fn typed(&mut self, query: &str, on: bool) -> Option<Ask> {
        let query = query.trim();
        if !on {
            self.off = false;
        }
        if !on || self.off || !searchable(query) {
            self.asking = None;
            self.found = None;
            return None;
        }
        if self.asking.as_ref().is_some_and(|a| a.query == query) {
            return None;
        }
        // Answered already, or failed: asked again once the words change.
        if self.found.as_ref().is_some_and(|f| f.query == query) {
            self.asking = None;
            return None;
        }
        self.tickets += 1;
        let ask = Ask {
            ticket: self.tickets,
            query: query.to_owned(),
        };
        self.asking = Some(ask.clone());
        self.failed = false;
        Some(ask)
    }

    /// Whether `ask` is still the one to put, or waited for.
    pub fn due(&self, ask: &Ask) -> bool {
        self.asking.as_ref() == Some(ask)
    }

    /// The runner's answer to `ask`, or its error's code. One that fails is
    /// put once more, and then it's `failed`.
    pub fn answered(&mut self, ask: &Ask, answer: Result<&Value, i64>) -> Then {
        if !self.due(ask) {
            return Then::Late;
        }
        let off = match answer {
            Ok(v) => v.get("off").is_some_and(|o| !o.is_null()),
            // A runner from before the method.
            Err(code) => code == -32601,
        };
        // Still wanted here, whatever else asked on the same connection.
        let failed = answer.map_or(true, |v| v["replaced"].as_bool() == Some(true));
        if failed && !off && !self.failed {
            self.failed = true;
            return Then::Again;
        }
        self.asking = None;
        if off {
            self.off = true;
            self.found = None;
            return Then::Shown;
        }
        let v = answer.unwrap_or(&Value::Null);
        self.found = Some(Found {
            query: ask.query.clone(),
            hits: v["threads"]
                .as_array()
                .map(|a| a.iter().filter_map(Hit::decode).collect())
                .unwrap_or_default(),
            partial: v["partial"].as_bool() == Some(true),
            failed,
        });
        Then::Shown
    }

    /// Being asked, or about to be.
    pub fn searching(&self) -> bool {
        self.asking.is_some()
    }

    /// It ran out of time for `query`: there may be more threads.
    pub fn partial(&self, query: &str) -> bool {
        self.for_words(query).is_some_and(|f| f.partial)
    }

    /// It couldn't be searched for `query`, asked twice.
    pub fn failed(&self, query: &str) -> bool {
        self.for_words(query).is_some_and(|f| f.failed)
    }

    /// The threads to list for the box as it reads now, best first, each
    /// once: not one in `own`, which its name found already, nor one the app
    /// doesn't have (`has`). The Agent Archive section leaves these out too:
    /// give `archive_search::shown` their ids with `own`.
    pub fn shown(&self, query: &str, own: &HashSet<&str>, has: impl Fn(&str) -> bool) -> Vec<&Hit> {
        let mut listed = HashSet::new();
        self.for_words(query)
            .map(|f| f.hits.as_slice())
            .unwrap_or_default()
            .iter()
            .filter(|h| {
                let id = h.thread_id.as_str();
                !own.contains(id) && has(id) && listed.insert(id)
            })
            .collect()
    }

    fn for_words(&self, query: &str) -> Option<&Found> {
        self.found.as_ref().filter(|f| f.query == query.trim())
    }
}

/// Where the words of a search are in `text`, as byte ranges, left to right:
/// whole words, and the last one typed the start of one too unless it's under
/// three letters, as the runner matches them (`typedMatch`). Case and accents
/// don't matter.
pub fn marks(text: &str, query: &str) -> Vec<Range<usize>> {
    let wanted: Vec<String> = words(query).into_iter().map(|r| fold(&query[r])).collect();
    let Some(last) = wanted.last() else {
        return Vec::new();
    };
    let starts = !last.is_ascii() || last.len() >= 3;
    words(text)
        .into_iter()
        .filter(|r| {
            let word = fold(&text[r.clone()]);
            wanted.contains(&word) || (starts && word.starts_with(last.as_str()))
        })
        .collect()
}

/// Each run of letters and digits, with the accents written after them.
fn words(text: &str) -> Vec<Range<usize>> {
    let mut out: Vec<Range<usize>> = Vec::new();
    for (at, c) in text.char_indices() {
        let accent = ('\u{300}'..='\u{36f}').contains(&c);
        let end = at + c.len_utf8();
        match out.last_mut() {
            Some(word) if word.end == at && (accent || c.is_alphanumeric()) => word.end = end,
            _ if c.is_alphanumeric() => out.push(at..end),
            _ => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn answer(ids: &[&str]) -> Value {
        json!({ "threads": ids.iter().map(|id| json!({
            "threadId": id, "seq": 7, "who": "agent", "line": format!("the walnut in {id}"), "at": "2026-12-01T00:00:01Z",
        })).collect::<Vec<_>>() })
    }

    fn ids(said: &Said, query: &str, own: &[&str]) -> Vec<String> {
        let own = own.iter().copied().collect();
        said.shown(query, &own, |id| id != "gone")
            .iter()
            .map(|h| h.thread_id.clone())
            .collect()
    }

    #[test]
    fn asks_from_three_letters_and_once_for_the_same_words() {
        let mut said = Said::default();
        assert_eq!(said.typed("wa", true), None);
        let ask = said.typed(" wal ", true).expect("three letters");
        assert_eq!(ask.params(), json!({ "query": "wal", "limit": 30 }));
        assert!(said.searching() && said.due(&ask));
        assert_eq!(said.typed("wal", true), None, "drawn again");
        assert_eq!(said.answered(&ask, Ok(&answer(&["a"]))), Then::Shown);
        assert_eq!(said.typed("wal", true), None, "answered already");
        assert!(!said.searching());
        assert_eq!(said.typed("wa", true), None);
        assert!(ids(&said, "wal", &[]).is_empty(), "the words went");
    }

    #[test]
    fn typing_on_drops_a_late_answer_to_an_older_query() {
        let mut said = Said::default();
        let first = said.typed("wal", true).expect("asked");
        let second = said.typed("waln", true).expect("asked again");
        assert!(!said.due(&first), "not sent if its pause isn't up");
        assert_eq!(said.answered(&first, Ok(&answer(&["old"]))), Then::Late);
        assert!(ids(&said, "waln", &[]).is_empty());
        assert_eq!(said.answered(&second, Ok(&answer(&["new"]))), Then::Shown);
        assert_eq!(ids(&said, "waln", &[]), ["new"]);
        // Back to the first words: an answer to when they were typed before is still late.
        let again = said.typed("wal", true).expect("asked once more");
        assert_eq!(said.answered(&first, Ok(&answer(&["old"]))), Then::Late);
        assert!(said.due(&again));
        // And the last answer isn't shown for other words meanwhile.
        assert!(ids(&said, "wal", &[]).is_empty());
    }

    #[test]
    fn a_thread_is_listed_once_and_not_if_its_name_matched() {
        let mut said = Said::default();
        let ask = said.typed("walnut", true).expect("asked");
        said.answered(&ask, Ok(&answer(&["a", "b", "gone", "a", "c"])));
        assert_eq!(ids(&said, "walnut", &["b"]), ["a", "c"]);
        assert_eq!(ids(&said, "walnut", &[]), ["a", "b", "c"]);
    }

    #[test]
    fn with_thread_search_off_nothing_is_asked_or_shown() {
        let mut said = Said::default();
        assert_eq!(said.typed("walnut", false), None);
        assert!(!said.searching());
        // The runner says so, or is from before the method: not asked again till a new hello.
        let off = json!({ "threads": [], "off": "experiment" });
        for off in [Ok(&off), Err(-32601)] {
            let ask = said.typed("walnut", true).expect("asked");
            assert_eq!(said.answered(&ask, off), Then::Shown);
            assert_eq!(said.typed("walnuts", true), None);
            assert!(!said.searching() && ids(&said, "walnut", &[]).is_empty());
            said.hello();
        }
    }

    #[test]
    fn a_question_that_fails_is_put_once_more() {
        let mut said = Said::default();
        let replaced = json!({ "threads": [], "replaced": true });
        for (words, got) in [("walnut", Err(-32000)), ("walnuts", Ok(&replaced))] {
            let ask = said.typed(words, true).expect("asked");
            assert_eq!(said.answered(&ask, got), Then::Again);
            assert!(said.due(&ask) && said.searching());
            assert_eq!(said.typed(words, true), None, "drawn again meanwhile");
            assert_eq!(said.answered(&ask, got), Then::Shown, "not a third time");
            assert!(!said.searching() && ids(&said, words, &[]).is_empty());
            assert_eq!(said.typed(words, true), None);
        }
        // The second go can find it, and typing on means it isn't put.
        let ask = said.typed("walnut", true).expect("asked");
        assert_eq!(said.answered(&ask, Err(-32000)), Then::Again);
        assert_eq!(said.answered(&ask, Ok(&answer(&["a"]))), Then::Shown);
        assert_eq!(ids(&said, "walnut", &[]), ["a"]);
        let ask = said.typed("walnuts", true).expect("asked");
        assert_eq!(said.answered(&ask, Err(-32000)), Then::Again);
        let next = said.typed("walnuts go", true).expect("asked");
        assert!(!said.due(&ask));
        assert_eq!(said.answered(&next, Err(-32000)), Then::Again, "its own go");
    }

    #[test]
    fn switched_off_and_on_again_it_is_asked_again() {
        let mut said = Said::default();
        let ask = said.typed("walnut", true).expect("asked");
        said.answered(&ask, Ok(&json!({ "threads": [], "off": "experiment" })));
        assert_eq!(said.typed("walnut", true), None);
        assert_eq!(said.typed("walnut", false), None);
        assert!(said.typed("walnut", true).is_some());
    }

    #[test]
    fn a_new_connection_asks_again_only_what_failed() {
        let mut said = Said::default();
        let ask = said.typed("walnut", true).expect("asked");
        said.answered(&ask, Err(-2));
        said.answered(&ask, Err(-1));
        said.hello();
        let ask = said.typed("walnut", true).expect("asked again");
        said.answered(&ask, Ok(&answer(&["a"])));
        said.hello();
        assert_eq!(said.typed("walnut", true), None);
        assert_eq!(ids(&said, "walnut", &[]), ["a"]);
    }

    #[test]
    fn marks_whole_words_and_the_last_ones_start() {
        let got = |text: &'static str, query: &str| -> Vec<&'static str> {
            marks(text, query).into_iter().map(|r| &text[r]).collect()
        };
        assert_eq!(
            got(
                "The waln\u{fc}t's other walnuts, not a thermos",
                "the Walnut"
            ),
            ["The", "waln\u{fc}t", "walnuts"]
        );
        assert_eq!(got("wa\u{308}lnut boards", "w\u{e4}ln"), ["wa\u{308}lnut"]);
        assert_eq!(got("walnuts and a walnut", "walnut bo"), ["walnut"]);
        assert!(got("anything", " ?! ").is_empty());
    }

    #[test]
    fn a_hit_is_read_leniently() {
        let mut said = Said::default();
        let ask = said.typed("walnut", true).expect("asked");
        said.answered(
            &ask,
            Ok(&json!({ "partial": true, "threads": [
                { "threadId": "a", "seq": 3, "line": "one\n  walnut", "who": "someone new", "at": "soon", "more": 1 },
                { "threadId": "b", "seq": 4, "line": "walnut", "who": "you", "at": "1970-01-01T00:00:01.500Z" },
                { "threadId": "no event", "line": "walnut" },
                { "threadId": "no words", "seq": 5, "line": " " },
                { "seq": 5, "line": "no thread" },
                7,
            ] })),
        );
        assert!(said.partial("walnut") && !said.partial("other"));
        let own = HashSet::new();
        let shown = said.shown("walnut", &own, |_| true);
        assert_eq!(shown.len(), 2);
        assert_eq!(
            (shown[0].line.as_str(), shown[0].who, shown[0].at),
            ("one walnut", None, None)
        );
        assert_eq!(
            (shown[1].who, shown[1].at, shown[1].seq),
            (Some(Who::You), Some(1500), 4)
        );
    }
}
