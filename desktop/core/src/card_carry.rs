// What happens to an answer typed on a card and never sent, once another card
// takes its place: it goes to the same question on the new one, or it's left
// over for the message box (issue 170). Agents ask again in other words
// ("Still open from an hour ago: ..."), and reword the options, so the
// question is matched by what it asks rather than by every field.
use crate::composer::{normalized, OWN_ANSWER, PICTURE_MARK};
use crate::reducer::note_view::clip;
use crate::reducer::{Ask, AskNote, AsksCard, ImageRef};
use std::collections::BTreeMap;

/// How an agent says it's asking again: one of these, then anything up to a
/// colon or a dash ("Still open from an hour ago: ").
const ASKED_AGAIN: [&str; 6] = [
    "still open",
    "still pending",
    "still outstanding",
    "still unanswered",
    "still waiting on you",
    "still waiting for you",
];

/// The longest lead-in taken off, in characters: past this it's the question.
const LONGEST_LEAD_IN: usize = 60;

/// The longest a question gets on the line over its answer, in characters.
const LONGEST_QUESTION: usize = 80;

/// Punctuation that doesn't change what's asked, at a question's end.
const TRAILING: &str = "?!.…,;:？！。：";

/// Where each answer typed on the last card goes.
#[derive(Debug, PartialEq)]
pub struct Carried {
    /// On the new card, by the ask it answers there.
    pub placed: BTreeMap<i64, AskNote>,
    /// With no question to go to, in the order they were asked.
    pub left: Vec<LeftAnswer>,
}

/// An answer with no question to go to, for the message box.
#[derive(Clone, Debug, PartialEq)]
pub struct LeftAnswer {
    note: AskNote,
    /// What it answered, when that's known.
    question: Option<String>,
}

/// The answers the user typed themselves: words or pictures under an ask
/// they answered with Something else. Never an option they picked, or words
/// under one they then answered another way.
pub fn typed_answers(
    picks: &BTreeMap<i64, i64>,
    notes: &BTreeMap<i64, AskNote>,
) -> BTreeMap<i64, AskNote> {
    notes
        .iter()
        .filter(|(ask, note)| !note.is_empty() && picks.get(ask) == Some(&OWN_ANSWER))
        .map(|(ask, note)| (*ask, note.clone()))
        .collect()
}

/// All of `typed` (by ask of the last card, `asked`), with no card to go on.
pub fn all_left(typed: BTreeMap<i64, AskNote>, asked: &[Ask]) -> Vec<LeftAnswer> {
    typed
        .into_iter()
        .map(|(ask, note)| LeftAnswer {
            note,
            question: ask_at(asked, ask).map(|q| q.preview_words().to_owned()),
        })
        .collect()
}

fn ask_at(asks: &[Ask], index: i64) -> Option<&Ask> {
    asks.get(usize::try_from(index).ok()?)
}

/// `typed` (by ask of the last card, `asked`) onto `card`. `answered` says an
/// ask there has an answer already, which is never written over. When two
/// questions on either card are the same, there's no telling which was meant,
/// so it goes to neither.
pub fn carry_answers(
    typed: BTreeMap<i64, AskNote>,
    asked: &[Ask],
    card: &AsksCard,
    answered: impl Fn(i64) -> bool,
) -> Carried {
    let mut placed = BTreeMap::new();
    let mut left = BTreeMap::new();
    for (ask, note) in typed {
        let place = ask_at(asked, ask)
            .filter(|question| only_one_like(asked, question).is_some())
            .and_then(|question| only_one_like(&card.asks, question))
            .filter(|i| {
                !card.resolved.contains(i)
                    && !card.ticked.contains(i)
                    && !card.picks.contains_key(i)
                    && !answered(*i)
            });
        match place {
            Some(i) => placed.insert(i, note),
            None => left.insert(ask, note),
        };
    }
    Carried {
        placed,
        left: all_left(left, asked),
    }
}

/// Answers left over, each on a line of its own, and their pictures in order.
/// `first`: they start the message, where one like "!pwd" would be a command
/// Return runs. That was never one, so what it answered goes on a line over it.
pub fn own_lines(left: &[LeftAnswer], first: bool) -> (String, Vec<ImageRef>) {
    let lines: Vec<String> = left
        .iter()
        .map(|l| normalized(l.note.text.trim(), l.note.images.len()))
        .collect();
    let mut lines = lines.join("\n");
    if first && is_command(&lines) {
        let question = left.first().and_then(|l| l.question.as_deref());
        lines = format!("{}\n{lines}", line_over(question));
    }
    let images = left.iter().flat_map(|l| l.note.images.clone()).collect();
    (lines, images)
}

/// The line over an answer that would be a command: its question, cut short,
/// unless there's none, or that would be a command itself.
fn line_over(question: Option<&str>) -> String {
    let words = question
        .map(crate::sidebar::preview_plain)
        .unwrap_or_default();
    // Without its own picture marks, which would stand for the answer's.
    let words = words.replace(PICTURE_MARK, " ");
    let words = words.split_whitespace().collect::<Vec<_>>().join(" ");
    let words = clip(&words, LONGEST_QUESTION);
    if words.is_empty() || is_command(&words) {
        "My answer:".to_owned()
    } else {
        words
    }
}

/// The message box holds a command, for the Terminal or the agent's CLI: a
/// line put after it would run with it.
pub fn is_command(words: &str) -> bool {
    words.trim_start().starts_with(['!', '/'])
}

/// Whether what comes after `words` in the message box starts the message:
/// nothing's there, or only pictures, which can go by themselves (one that
/// couldn't be copied does).
pub fn starts_message(words: &str) -> bool {
    words
        .chars()
        .all(|c| c == PICTURE_MARK || c.is_whitespace())
}

/// A message box's draft with answers left over after its words, or before
/// them when they're a command.
pub fn join_to_draft(
    draft: (String, Vec<ImageRef>),
    left: &[LeftAnswer],
) -> (String, Vec<ImageRef>) {
    if left.is_empty() {
        return draft;
    }
    let command = is_command(&draft.0);
    let empty = draft.0.trim().is_empty() && draft.1.is_empty();
    let left = own_lines(left, command || starts_message(&draft.0));
    if empty {
        return left;
    }
    let (first, then) = if command {
        (left, draft)
    } else {
        (draft, left)
    };
    let new_line = if first.0.ends_with('\n') { "" } else { "\n" };
    let mut images = first.1;
    images.extend(then.1);
    (format!("{}{new_line}{}", first.0, then.0), images)
}

/// The one question in `asks` that asks what `question` does, if just one.
fn only_one_like(asks: &[Ask], question: &Ask) -> Option<i64> {
    let mut like = asks
        .iter()
        .enumerate()
        .filter(|(_, ask)| asks_the_same(ask, question));
    let (i, _) = like.next()?;
    if like.next().is_some() {
        return None;
    }
    i64::try_from(i).ok()
}

/// The same question, whatever its options, reason and links say now. A rule
/// card's is the rule itself, which its words don't have, and a task's is that
/// task's alone: "Ship it?" can be asked of two.
fn asks_the_same(a: &Ask, b: &Ask) -> bool {
    let key = question_key(&a.action);
    !key.is_empty() && key == question_key(&b.action) && a.rule == b.rule && a.task_id == b.task_id
}

/// What a question asks, to tell it by: no lead-in saying it's asked again,
/// Markdown marks, capitals, spacing or punctuation at the end.
fn question_key(action: &str) -> String {
    let plain = action.replace(['*', '`'], "").to_lowercase();
    let plain = without_lead_in(plain.trim());
    let plain = plain.split_whitespace().collect::<Vec<_>>().join(" ");
    plain
        .trim_end_matches(|c: char| c.is_whitespace() || TRAILING.contains(c))
        .to_owned()
}

/// `question` (lowercase) past "still open ...:". One that says nothing
/// after it keeps it, and a colon inside a time or a link ends nothing.
fn without_lead_in(question: &str) -> &str {
    let Some(start) = ASKED_AGAIN.iter().find(|s| question.starts_with(**s)) else {
        return question;
    };
    let said = &question[start.len()..];
    if said.starts_with(char::is_alphanumeric) {
        return question;
    }
    let end = [": ", ":\n", " - ", " – ", " — "]
        .iter()
        .filter_map(|mark| said.find(mark).map(|at| (at, at + mark.len())))
        .min();
    match end {
        Some((at, past))
            if start.chars().count() + said[..at].chars().count() <= LONGEST_LEAD_IN
                && !said[..at].contains(['?', '!', '\n'])
                && !said[past..].trim().is_empty() =>
        {
            said[past..].trim_start()
        }
        _ => question,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::reducer::AskRule;

    fn ask(action: &str) -> Ask {
        Ask {
            action: action.to_owned(),
            ..Ask::default()
        }
    }

    fn asks(actions: &[&str]) -> Vec<Ask> {
        actions.iter().map(|a| ask(a)).collect()
    }

    fn note(text: &str) -> AskNote {
        AskNote {
            text: text.to_owned(),
            images: Vec::new(),
        }
    }

    fn typed(entries: &[(i64, &str)]) -> BTreeMap<i64, AskNote> {
        entries.iter().map(|(i, t)| (*i, note(t))).collect()
    }

    fn notes(left: &[LeftAnswer]) -> Vec<AskNote> {
        left.iter().map(|l| l.note.clone()).collect()
    }

    fn same(a: &str, b: &str) -> bool {
        asks_the_same(&ask(a), &ask(b)) && asks_the_same(&ask(b), &ask(a))
    }

    #[test]
    fn a_question_asked_again_is_the_same_one() {
        let first = "Merge the billing fix?";
        for again in [
            "Merge the billing fix?",
            "Still open: Merge the billing fix?",
            "still open from an hour ago:  merge the  billing fix",
            "**Still open since 10:30:** Merge the `billing` fix?",
            "Still open (asked this morning) - Merge the billing fix?",
            "Still open — merge the billing fix.",
            "Still waiting on you: Merge the billing fix?!",
            "Still unanswered:\nMerge the billing fix ?",
        ] {
            assert!(same(first, again), "{again}");
        }
        assert!(same(
            "Still open: Ship it?",
            "Still open from Monday: Ship it?"
        ));
    }

    #[test]
    fn a_question_that_asks_something_else_isnt() {
        for other in [
            "Merge the login fix?",
            "Merge the billing fix to production?",
            // The words before the colon are the question's own.
            "Before Friday: Merge the billing fix?",
            "Still opening the port: Merge the billing fix?",
            // Two questions, not a lead-in.
            "Still open? Yes or no: Merge the billing fix?",
            "Still open, and this has gone on for long enough that it reads as a part of what's asked: Merge the billing fix?",
        ] {
            assert!(!same("Merge the billing fix?", other), "{other}");
        }
        // Nothing left to tell it by, or nothing but the lead-in.
        assert!(!same("?", "!"));
        assert!(same("Still open:", "Still open"));
        assert!(!same("Still open: ", "Merge the billing fix?"));
    }

    #[test]
    fn a_rule_is_the_same_only_with_the_same_lines() {
        let rule = |add: &str| Ask {
            rule: Some(AskRule {
                title: "Add this rule?".to_owned(),
                remove: Vec::new(),
                add: vec![add.to_owned()],
            }),
            ..ask("Add this rule?")
        };
        assert!(asks_the_same(&rule("Use tabs"), &rule("Use tabs")));
        assert!(!asks_the_same(&rule("Use tabs"), &rule("Use spaces")));
        assert!(!asks_the_same(&rule("Use tabs"), &ask("Add this rule?")));
    }

    #[test]
    fn a_tasks_question_is_only_the_same_for_that_task() {
        let task = |id: &str, action: &str| Ask {
            task_id: Some(id.to_owned()),
            ..ask(action)
        };
        assert!(asks_the_same(
            &task("a", "Ship it?"),
            &task("a", "Still open: Ship it?")
        ));
        assert!(!asks_the_same(
            &task("a", "Ship it?"),
            &task("b", "Still open: Ship it?")
        ));
        assert!(!asks_the_same(&task("a", "Ship it?"), &ask("Ship it?")));
        assert!(!asks_the_same(&ask("Ship it?"), &task("a", "Ship it?")));
    }

    #[test]
    fn a_typed_answer_follows_its_question_to_the_new_card() {
        let asked = asks(&["Sort the agreement", "Who gets the beta?"]);
        let mut card = AsksCard::new(
            9,
            asks(&["Still open: Who gets the beta?", "When does it go out?"]),
        );
        card.asks[0].options = vec!["Everyone".to_owned()];
        let carried = carry_answers(
            typed(&[(0, "ask Sam"), (1, "only testers")]),
            &asked,
            &card,
            |_| false,
        );
        assert_eq!(carried.placed, typed(&[(0, "only testers")]));
        assert_eq!(notes(&carried.left), [note("ask Sam")]);
        assert_eq!(
            carried.left[0].question.as_deref(),
            Some("Sort the agreement")
        );
    }

    #[test]
    fn an_answer_that_could_be_for_two_questions_goes_to_neither() {
        let left = |asked: &[&str], now: &[&str]| {
            let carried = carry_answers(
                typed(&[(0, "yes, today")]),
                &asks(asked),
                &AsksCard::new(9, asks(now)),
                |_| false,
            );
            assert!(carried.placed.is_empty(), "{asked:?} to {now:?}");
            notes(&carried.left)
        };
        assert_eq!(
            left(&["Merge it?"], &["Merge it?", "Still open: merge it"]),
            [note("yes, today")]
        );
        assert_eq!(
            left(&["Merge it?", "Merge it"], &["Merge it?"]),
            [note("yes, today")]
        );
        // A done card has no questions at all.
        assert_eq!(left(&["Merge it?"], &[]), [note("yes, today")]);
    }

    #[test]
    fn an_answer_never_goes_over_one_already_there() {
        let asked = asks(&["Merge it?"]);
        let carry = |card: &AsksCard, answered: bool| {
            carry_answers(typed(&[(0, "yes")]), &asked, card, |_| answered)
        };
        let open = AsksCard::new(9, asked.clone());
        assert_eq!(carry(&open, false).placed, typed(&[(0, "yes")]));
        assert_eq!(notes(&carry(&open, true).left), [note("yes")]);
        let mut resolved = open.clone();
        resolved.resolved.insert(0);
        let mut ticked = open.clone();
        ticked.ticked.insert(0);
        let mut picked = open;
        picked.picks.insert(0, 1);
        for card in [resolved, ticked, picked] {
            let carried = carry(&card, false);
            assert!(carried.placed.is_empty());
            assert_eq!(notes(&carried.left), [note("yes")]);
        }
    }

    #[test]
    fn answers_left_over_go_on_their_own_lines_after_the_draft() {
        let picture = |path: &str| ImageRef::new(path, "image/png");
        let with_picture = AskNote {
            text: " this one ".to_owned(),
            images: vec![picture("/tmp/b.png")],
        };
        let answers = BTreeMap::from([(0, note("only testers ")), (1, with_picture)]);
        let left = all_left(answers, &[]);
        let lines = "only testers\nthis one \u{FFFC}";
        let join = |words: &str| join_to_draft((words.to_owned(), Vec::new()), &left).0;
        assert_eq!(join(""), lines);
        assert_eq!(join("Also this"), format!("Also this\n{lines}"));
        assert_eq!(join("Also this\n"), format!("Also this\n{lines}"));
        // Never on the end of something that would run it.
        assert_eq!(join("!npm test"), format!("{lines}\n!npm test"));
        assert_eq!(join(" /compact"), format!("{lines}\n /compact"));
        // The box's pictures first, as its marks are.
        let draft = ("See \u{FFFC}".to_owned(), vec![picture("/tmp/a.png")]);
        let (words, images) = join_to_draft(draft.clone(), &left);
        assert_eq!(words, format!("See \u{FFFC}\n{lines}"));
        assert_eq!(images, [picture("/tmp/a.png"), picture("/tmp/b.png")]);
        assert_eq!(join_to_draft(draft.clone(), &[]), draft);
    }

    // "!pwd" is an answer in a card's box, and a command at the start of the
    // message box, which Return would run in the Terminal.
    #[test]
    fn an_answer_never_makes_the_draft_a_command() {
        let join = |draft: &str, question: Option<&str>, answers: &[(i64, &str)]| {
            let asked: Vec<Ask> = question.map(ask).into_iter().collect();
            let left = all_left(typed(answers), &asked);
            let (words, _) = join_to_draft((draft.to_owned(), Vec::new()), &left);
            assert!(!is_command(&words), "{words}");
            assert_eq!(crate::terminal::bang_command(&words), None);
            words
        };
        let which = Some("**Which** command?");
        assert_eq!(join("", which, &[(0, "!pwd")]), "Which command?\n!pwd");
        assert_eq!(
            join(" \n", which, &[(0, " /compact")]),
            "Which command?\n/compact"
        );
        assert_eq!(join("", None, &[(0, "!pwd")]), "My answer:\n!pwd");
        assert_eq!(
            join("", Some("/deploy now?"), &[(0, "!pwd")]),
            "My answer:\n!pwd"
        );
        // Over a command that's in the box already, which waits under them.
        assert_eq!(
            join("!npm test", which, &[(0, "!pwd")]),
            "Which command?\n!pwd\n!npm test"
        );
        // After a picture too, as it can go and leave them first.
        assert!(starts_message(" \u{FFFC}\n") && !starts_message("a \u{FFFC}"));
        let left = all_left(typed(&[(0, "!pwd")]), &[ask("Which command?")]);
        let pictured = (
            "\u{FFFC}".to_owned(),
            vec![ImageRef::new("/tmp/a.png", "image/png")],
        );
        assert_eq!(
            join_to_draft(pictured, &left).0,
            "\u{FFFC}\nWhich command?\n!pwd"
        );
        // Only then: anywhere else his words stay as he wrote them.
        assert_eq!(join("Also this", which, &[(0, "!pwd")]), "Also this\n!pwd");
        assert_eq!(join("", which, &[(0, "yes"), (1, "!pwd")]), "yes\n!pwd");
        let long = "Which of these should the nightly job run before it ".repeat(4);
        let words = join("", Some(&long), &[(0, "!pwd")]);
        let over = words.lines().next().unwrap();
        assert!(
            over.ends_with('…') && over.chars().count() <= LONGEST_QUESTION + 1,
            "{over}"
        );
    }

    #[test]
    fn only_words_typed_under_something_else_count() {
        let picks = BTreeMap::from([(0, OWN_ANSWER), (1, 0), (2, OWN_ANSWER)]);
        let notes = typed(&[
            (0, "mine"),
            (1, "then picked Yes"),
            (2, "  "),
            (3, "unpicked"),
        ]);
        assert_eq!(typed_answers(&picks, &notes), typed(&[(0, "mine")]));
    }
}
