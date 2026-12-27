// Answering an open card with the keyboard (Andres's pick, 21 Dec 2026: "it
// should be arrow key and numbers and a button to open the mock"). With the
// message box empty, a digit picks an answer of the ask in front, ↑ and ↓
// move a highlight through its answers, ← and → go between asks, and Space
// picks the highlighted one. On the Done card the same keys tick follow-ups.
// Pure, so every key is tested here; composer_card.rs does what it says.
use crate::composer::OWN_ANSWER;
use std::collections::BTreeMap;

/// A key the open card takes from an empty message box.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CardKey {
    Digit(u8),
    Up,
    Down,
    Left,
    Right,
    Space,
}

impl CardKey {
    /// GPUI's name for the key, pressed with no modifier. Shift, ⌘, ⌥ and ⌃
    /// leave a key to the box and the menus.
    pub fn parse(key: &str) -> Option<Self> {
        Some(match key {
            "up" => Self::Up,
            "down" => Self::Down,
            "left" => Self::Left,
            "right" => Self::Right,
            "space" | " " => Self::Space,
            _ => {
                let mut chars = key.chars();
                let digit = chars.next()?.to_digit(10)?;
                if chars.next().is_some() {
                    return None;
                }
                Self::Digit(digit as u8)
            }
        })
    }
}

/// The highlighted row: an ask, and its answer, `choices` (one past the
/// last) for Something else.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Highlight {
    pub ask: usize,
    pub row: usize,
}

impl Highlight {
    /// What's left of a highlight as a paged card turns to `page`: one on
    /// another page is off, or the next digit would change that page's
    /// answer (Codex's review, 23 Dec 2026).
    pub fn on_page(highlight: Option<Self>, page: usize) -> Option<Self> {
        highlight.filter(|h| h.ask == page)
    }
}

/// An asks card as the keys see it.
pub struct AsksView<'a> {
    /// Each ask's answers, not counting Something else.
    pub choices: &'a [usize],
    /// Whether each ask can still be answered here.
    pub answerable: &'a [bool],
    /// What's picked, ask to answer.
    pub picks: &'a BTreeMap<i64, i64>,
    /// One ask at a time, with ‹ 1 of 3 ›.
    pub paged: bool,
    pub page: usize,
}

/// What a key does to the card. None from a function: the key isn't the
/// card's, and the box types it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CardEffect {
    /// Pick (or unpick) an answer, `OWN_ANSWER` for Something else. `keep`
    /// is whether the highlight stays where it is.
    Pick {
        ask: usize,
        answer: i64,
        keep: bool,
    },
    Highlight(Highlight),
    Page(usize),
    /// The key is the card's but does nothing here: a digit past the last
    /// answer. A beep, and nothing typed.
    Beep,
}

impl AsksView<'_> {
    fn rows(&self, ask: usize) -> usize {
        self.choices.get(ask).map_or(0, |c| c + 1)
    }

    fn can(&self, ask: usize) -> bool {
        self.answerable.get(ask).copied().unwrap_or(false)
    }

    fn unanswered(&self, ask: usize) -> bool {
        self.can(ask) && !self.picks.contains_key(&(ask as i64))
    }

    /// The ask keys act on: the highlighted one, else the page showing (or
    /// the next one waiting after it, while the page is still sliding on
    /// from a pick), else the first one waiting, else the first answerable.
    pub fn in_front(&self, highlight: Option<Highlight>) -> Option<usize> {
        if let Some(h) = highlight.filter(|h| self.can(h.ask)) {
            return Some(h.ask);
        }
        let count = self.choices.len();
        if self.paged {
            let page = self.page.min(count.checked_sub(1)?);
            if self.unanswered(page) {
                return Some(page);
            }
            return (page + 1..count)
                .find(|&a| self.unanswered(a))
                .or(Some(page).filter(|&p| self.can(p)));
        }
        (0..count)
            .find(|&a| self.unanswered(a))
            .or_else(|| (0..count).find(|&a| self.can(a)))
    }

    fn answerable_after(&self, ask: usize, forward: bool) -> Option<usize> {
        let count = self.choices.len();
        if forward {
            (ask + 1..count).find(|&a| self.can(a))
        } else {
            (0..ask).rev().find(|&a| self.can(a))
        }
    }

    /// The row an ask's highlight starts on: its pick, else its first.
    fn start_row(&self, ask: usize) -> usize {
        match self.picks.get(&(ask as i64)) {
            Some(&OWN_ANSWER) => self.choices.get(ask).copied().unwrap_or(0),
            Some(&n) if n >= 0 && (n as usize) < self.rows(ask) => n as usize,
            _ => 0,
        }
    }

    /// ← and → on a paged card. The page showing needn't have an answer to
    /// give: a handled ask has a page too, and its keys must lead off it.
    fn turn(&self, forward: bool) -> Option<CardEffect> {
        let last = self.choices.len().checked_sub(1)?;
        let page = self.page.min(last);
        let to = if forward {
            (page < last).then_some(page + 1)
        } else {
            page.checked_sub(1)
        };
        Some(to.map_or(CardEffect::Beep, CardEffect::Page))
    }

    pub fn key(&self, highlight: Option<Highlight>, key: CardKey) -> Option<CardEffect> {
        if self.paged && matches!(key, CardKey::Left | CardKey::Right) {
            return self.turn(key == CardKey::Right);
        }
        let ask = self.in_front(highlight)?;
        let highlight = highlight.filter(|h| h.ask == ask && h.row < self.rows(ask));
        let choices = self.choices[ask];
        match key {
            CardKey::Digit(0) => Some(CardEffect::Pick {
                ask,
                answer: OWN_ANSWER,
                keep: false,
            }),
            CardKey::Digit(d) if (d as usize) <= choices => Some(CardEffect::Pick {
                ask,
                answer: d as i64 - 1,
                keep: false,
            }),
            CardKey::Digit(_) => Some(CardEffect::Beep),
            CardKey::Space => {
                let h = highlight?;
                let answer = if h.row == choices {
                    OWN_ANSWER
                } else {
                    h.row as i64
                };
                Some(CardEffect::Pick {
                    ask,
                    answer,
                    keep: true,
                })
            }
            CardKey::Down | CardKey::Up => {
                let down = key == CardKey::Down;
                let last = self.rows(ask) - 1;
                let Some(h) = highlight else {
                    return Some(CardEffect::Highlight(Highlight {
                        ask,
                        row: if down { self.start_row(ask) } else { last },
                    }));
                };
                let row = if down {
                    if h.row < last {
                        h.row + 1
                    } else if !self.paged {
                        // On down the card, into the next ask's answers.
                        return Some(match self.answerable_after(ask, true) {
                            Some(next) => CardEffect::Highlight(Highlight { ask: next, row: 0 }),
                            None => CardEffect::Beep,
                        });
                    } else {
                        return Some(CardEffect::Beep);
                    }
                } else if h.row > 0 {
                    h.row - 1
                } else if !self.paged {
                    return Some(match self.answerable_after(ask, false) {
                        Some(prev) => CardEffect::Highlight(Highlight {
                            ask: prev,
                            row: self.rows(prev) - 1,
                        }),
                        None => CardEffect::Beep,
                    });
                } else {
                    return Some(CardEffect::Beep);
                };
                Some(CardEffect::Highlight(Highlight { ask, row }))
            }
            CardKey::Left | CardKey::Right => {
                let forward = key == CardKey::Right;
                // One ask: ← and → have nowhere to go, and the box keeps them.
                if self.choices.len() < 2 {
                    return None;
                }
                Some(match self.answerable_after(ask, forward) {
                    Some(to) => CardEffect::Highlight(Highlight {
                        ask: to,
                        row: self.start_row(to),
                    }),
                    None => CardEffect::Beep,
                })
            }
        }
    }
}

/// What a key does to a list of things to tick: the Done card's
/// follow-ups, or a review's options.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ListEffect {
    Toggle(usize),
    Highlight(usize),
    Beep,
}

/// The Done card's follow-ups: a digit ticks that one, ↑ and ↓ move the
/// highlight, Space ticks the highlighted one. ← and → stay the box's.
pub fn follow_up_key(count: usize, highlight: Option<usize>, key: CardKey) -> Option<ListEffect> {
    if count == 0 {
        return None;
    }
    let highlight = highlight.filter(|&h| h < count);
    match key {
        CardKey::Digit(d) if d >= 1 && (d as usize) <= count => {
            Some(ListEffect::Toggle(d as usize - 1))
        }
        CardKey::Digit(_) => Some(ListEffect::Beep),
        CardKey::Space => highlight.map(ListEffect::Toggle),
        CardKey::Down => Some(match highlight {
            None => ListEffect::Highlight(0),
            Some(h) if h + 1 < count => ListEffect::Highlight(h + 1),
            Some(_) => ListEffect::Beep,
        }),
        CardKey::Up => Some(match highlight {
            None => ListEffect::Highlight(count - 1),
            Some(h) if h > 0 => ListEffect::Highlight(h - 1),
            Some(_) => ListEffect::Beep,
        }),
        CardKey::Left | CardKey::Right => None,
    }
}

/// Whether the review on show is the one whose link gave it the keys. A link
/// may name only the start of an id (`review::find_review`).
pub fn is_review_asked(asked: &str, shown: &str) -> bool {
    !asked.is_empty() && shown.to_lowercase().starts_with(&asked.to_lowercase())
}

/// A key for a review still loading: nothing to pick yet, so the keys it
/// will take beep rather than answer the card under it, and the review keeps
/// the keys. ↑ and ↓ stay the card's, as once it's loaded.
pub fn loading_review_key(key: CardKey) -> Option<ListEffect> {
    match key {
        CardKey::Up | CardKey::Down => None,
        CardKey::Digit(_) | CardKey::Space | CardKey::Left | CardKey::Right => {
            Some(ListEffect::Beep)
        }
    }
}

/// A review beside the thread, one option on show: a digit picks that
/// option (a reference one can't be), ← and → show the one before or
/// after, Space picks the one on show. ↑ and ↓ stay the card's.
pub fn review_key(pickable: &[bool], showing: usize, key: CardKey) -> Option<ListEffect> {
    let count = pickable.len();
    if count == 0 {
        return None;
    }
    let can = |i: usize| pickable.get(i).copied().unwrap_or(false);
    match key {
        CardKey::Digit(d) if d >= 1 && (d as usize) <= count && can(d as usize - 1) => {
            Some(ListEffect::Toggle(d as usize - 1))
        }
        CardKey::Digit(_) => Some(ListEffect::Beep),
        CardKey::Space => Some(if can(showing) {
            ListEffect::Toggle(showing)
        } else {
            ListEffect::Beep
        }),
        CardKey::Right => Some(if showing + 1 < count {
            ListEffect::Highlight(showing + 1)
        } else {
            ListEffect::Beep
        }),
        CardKey::Left => Some(match showing.checked_sub(1) {
            Some(i) => ListEffect::Highlight(i),
            None => ListEffect::Beep,
        }),
        CardKey::Up | CardKey::Down => None,
    }
}

/// What a click on an answer row does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RowClick {
    /// Picks the answer, or takes it back.
    Pick,
    /// Picks it if it isn't picked, then sends as Return does.
    Send,
    SendNext,
    Nothing,
}

pub fn answer_release(
    clicks: usize,
    same_row: bool,
    answer: i64,
    held: std::time::Duration,
) -> RowClick {
    if clicks == 1 && answer != OWN_ANSWER && held >= std::time::Duration::from_millis(600) {
        RowClick::SendNext
    } else {
        row_click(clicks, same_row, answer)
    }
}

/// The mouse's part (Andres's pick, 24 Dec 2026): a double-click on an answer
/// sends it. `clicks` is the system's count, which goes by time and place
/// only, so `same_row` says whether the first click landed on this answer
/// too: a paged card moves on 300 ms after a pick, and a slow double-click's
/// second half then lands on the next ask, which nobody's read yet.
pub fn row_click(clicks: usize, same_row: bool, answer: i64) -> RowClick {
    match clicks {
        0 | 1 => RowClick::Pick,
        2 if same_row && answer != OWN_ANSWER => RowClick::Send,
        _ => RowClick::Nothing,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn holding_a_regular_answer_advances_only_on_a_single_press() {
        use std::time::Duration;
        let press =
            |count, answer, ms| answer_release(count, true, answer, Duration::from_millis(ms));
        assert_eq!(press(1, 0, 599), RowClick::Pick);
        assert_eq!(press(1, 0, 600), RowClick::SendNext);
        assert_eq!(press(1, OWN_ANSWER, 800), RowClick::Pick);
        assert_eq!(press(2, 0, 800), RowClick::Send);
        assert_eq!(press(3, 0, 800), RowClick::Nothing);
    }

    #[test]
    fn a_double_click_sends_the_answer_it_started_on() {
        assert_eq!(row_click(1, false, 0), RowClick::Pick);
        assert_eq!(row_click(1, true, 0), RowClick::Pick);
        assert_eq!(row_click(2, true, 0), RowClick::Send);
        // The card moved on between the two.
        assert_eq!(row_click(2, false, 0), RowClick::Nothing);
        // Something else has no answer yet: its box stays open.
        assert_eq!(row_click(2, true, OWN_ANSWER), RowClick::Nothing);
        assert_eq!(row_click(3, true, 0), RowClick::Nothing);
    }

    fn picks(pairs: &[(i64, i64)]) -> BTreeMap<i64, i64> {
        pairs.iter().copied().collect()
    }

    fn view<'a>(
        choices: &'a [usize],
        answerable: &'a [bool],
        picks: &'a BTreeMap<i64, i64>,
        paged: bool,
        page: usize,
    ) -> AsksView<'a> {
        AsksView {
            choices,
            answerable,
            picks,
            paged,
            page,
        }
    }

    fn pick(ask: usize, answer: i64) -> Option<CardEffect> {
        Some(CardEffect::Pick {
            ask,
            answer,
            keep: false,
        })
    }

    fn hl(ask: usize, row: usize) -> Highlight {
        Highlight { ask, row }
    }

    #[test]
    fn keys_parse_without_modifiers_only_by_name() {
        assert_eq!(CardKey::parse("3"), Some(CardKey::Digit(3)));
        assert_eq!(CardKey::parse("0"), Some(CardKey::Digit(0)));
        assert_eq!(CardKey::parse("space"), Some(CardKey::Space));
        assert_eq!(CardKey::parse("down"), Some(CardKey::Down));
        assert_eq!(CardKey::parse("a"), None);
        assert_eq!(CardKey::parse("12"), None);
        assert_eq!(CardKey::parse("enter"), None);
    }

    #[test]
    fn digits_pick_on_the_first_ask_waiting_and_move_on() {
        let none = picks(&[]);
        let v = view(&[3, 2], &[true, true], &none, false, 0);
        assert_eq!(v.key(None, CardKey::Digit(2)), pick(0, 1));
        let first = picks(&[(0, 1)]);
        let v = view(&[3, 2], &[true, true], &first, false, 0);
        assert_eq!(v.key(None, CardKey::Digit(1)), pick(1, 0));
    }

    #[test]
    fn zero_is_something_else_and_past_the_last_beeps() {
        let none = picks(&[]);
        let v = view(&[2], &[true], &none, false, 0);
        assert_eq!(v.key(None, CardKey::Digit(0)), pick(0, OWN_ANSWER));
        assert_eq!(v.key(None, CardKey::Digit(3)), Some(CardEffect::Beep));
    }

    #[test]
    fn a_paged_card_takes_the_page_or_the_next_waiting_while_it_slides() {
        let none = picks(&[]);
        let v = view(&[2, 2, 2], &[true; 3], &none, true, 1);
        assert_eq!(v.key(None, CardKey::Digit(1)), pick(1, 0));
        // Page 0 picked a moment ago, still showing: the next digit is ask 1's.
        let first = picks(&[(0, 0)]);
        let v = view(&[2, 2, 2], &[true; 3], &first, true, 0);
        assert_eq!(v.key(None, CardKey::Digit(2)), pick(1, 1));
    }

    #[test]
    fn a_handled_page_still_turns() {
        let none = picks(&[]);
        let v = view(&[2, 2], &[true, false], &none, true, 1);
        assert_eq!(v.key(None, CardKey::Left), Some(CardEffect::Page(0)));
        assert_eq!(v.key(None, CardKey::Right), Some(CardEffect::Beep));
        // Nothing to answer on it, so a digit is the box's.
        assert_eq!(v.key(None, CardKey::Digit(1)), None);
    }

    #[test]
    fn handled_asks_are_skipped() {
        let none = picks(&[]);
        let v = view(&[2, 2], &[false, true], &none, false, 0);
        assert_eq!(v.key(None, CardKey::Digit(1)), pick(1, 0));
        let v = view(&[2], &[false], &none, false, 0);
        assert_eq!(v.key(None, CardKey::Digit(1)), None);
    }

    #[test]
    fn down_starts_on_the_pick_and_walks_rows_then_the_next_ask() {
        let chosen = picks(&[(0, 1)]);
        let v = view(&[2, 1], &[true, true], &chosen, false, 0);
        // Ask 0 is answered, so the ask in front is 1; highlight it from its first row.
        assert_eq!(
            v.key(None, CardKey::Down),
            Some(CardEffect::Highlight(hl(1, 0)))
        );
        let none = picks(&[]);
        let v = view(&[2, 1], &[true, true], &none, false, 0);
        assert_eq!(
            v.key(Some(hl(0, 1)), CardKey::Down),
            Some(CardEffect::Highlight(hl(0, 2)))
        );
        // Off Something else, into the next ask.
        assert_eq!(
            v.key(Some(hl(0, 2)), CardKey::Down),
            Some(CardEffect::Highlight(hl(1, 0)))
        );
        assert_eq!(
            v.key(Some(hl(1, 0)), CardKey::Up),
            Some(CardEffect::Highlight(hl(0, 2)))
        );
        assert_eq!(v.key(Some(hl(1, 1)), CardKey::Down), Some(CardEffect::Beep));
    }

    #[test]
    fn up_with_nothing_highlighted_starts_at_something_else() {
        let none = picks(&[]);
        let v = view(&[3], &[true], &none, false, 0);
        assert_eq!(
            v.key(None, CardKey::Up),
            Some(CardEffect::Highlight(hl(0, 3)))
        );
    }

    #[test]
    fn a_paged_card_keeps_up_and_down_on_its_page() {
        let none = picks(&[]);
        let v = view(&[1, 1], &[true, true], &none, true, 0);
        assert_eq!(v.key(Some(hl(0, 1)), CardKey::Down), Some(CardEffect::Beep));
    }

    #[test]
    fn space_picks_the_highlight_and_keeps_it_or_types_without_one() {
        let none = picks(&[]);
        let v = view(&[2], &[true], &none, false, 0);
        assert_eq!(
            v.key(Some(hl(0, 1)), CardKey::Space),
            Some(CardEffect::Pick {
                ask: 0,
                answer: 1,
                keep: true
            })
        );
        assert_eq!(
            v.key(Some(hl(0, 2)), CardKey::Space),
            Some(CardEffect::Pick {
                ask: 0,
                answer: OWN_ANSWER,
                keep: true
            })
        );
        assert_eq!(v.key(None, CardKey::Space), None);
    }

    #[test]
    fn left_and_right_page_or_move_between_asks() {
        let none = picks(&[]);
        let v = view(&[2, 2, 2], &[true; 3], &none, true, 1);
        assert_eq!(v.key(None, CardKey::Right), Some(CardEffect::Page(2)));
        assert_eq!(v.key(None, CardKey::Left), Some(CardEffect::Page(0)));
        let v = view(&[2, 2, 2], &[true; 3], &none, true, 2);
        assert_eq!(v.key(None, CardKey::Right), Some(CardEffect::Beep));
        let v = view(&[2, 2], &[true, true], &none, false, 0);
        assert_eq!(
            v.key(None, CardKey::Right),
            Some(CardEffect::Highlight(hl(1, 0)))
        );
        let v = view(&[2], &[true], &none, false, 0);
        assert_eq!(v.key(None, CardKey::Right), None);
    }

    #[test]
    fn follow_ups_tick_by_digit_and_highlight() {
        assert_eq!(
            follow_up_key(3, None, CardKey::Digit(2)),
            Some(ListEffect::Toggle(1))
        );
        assert_eq!(
            follow_up_key(3, None, CardKey::Digit(4)),
            Some(ListEffect::Beep)
        );
        assert_eq!(
            follow_up_key(3, None, CardKey::Digit(0)),
            Some(ListEffect::Beep)
        );
        assert_eq!(
            follow_up_key(3, None, CardKey::Down),
            Some(ListEffect::Highlight(0))
        );
        assert_eq!(
            follow_up_key(3, None, CardKey::Up),
            Some(ListEffect::Highlight(2))
        );
        assert_eq!(
            follow_up_key(3, Some(1), CardKey::Space),
            Some(ListEffect::Toggle(1))
        );
        assert_eq!(follow_up_key(3, None, CardKey::Space), None);
        assert_eq!(follow_up_key(3, None, CardKey::Left), None);
        assert_eq!(follow_up_key(0, None, CardKey::Digit(1)), None);
    }

    #[test]
    fn review_keys_pick_and_step_but_not_references() {
        let pickable = [true, false, true];
        assert_eq!(
            review_key(&pickable, 0, CardKey::Digit(3)),
            Some(ListEffect::Toggle(2))
        );
        assert_eq!(
            review_key(&pickable, 0, CardKey::Digit(2)),
            Some(ListEffect::Beep)
        );
        assert_eq!(
            review_key(&pickable, 0, CardKey::Right),
            Some(ListEffect::Highlight(1))
        );
        assert_eq!(
            review_key(&pickable, 0, CardKey::Left),
            Some(ListEffect::Beep)
        );
        assert_eq!(
            review_key(&pickable, 2, CardKey::Space),
            Some(ListEffect::Toggle(2))
        );
        assert_eq!(review_key(&pickable, 0, CardKey::Down), None);
    }

    #[test]
    fn a_page_turn_leaves_the_highlight_only_on_the_page_it_turns_to() {
        let picks = BTreeMap::from([(0, 1)]);
        let view = AsksView {
            choices: &[2, 2],
            answerable: &[true, true],
            picks: &picks,
            paged: true,
            page: 1,
        };
        let digit = CardKey::Digit(1);
        let picked = Some(Highlight { ask: 0, row: 1 });
        // Left on the first page, it sent the digit back there.
        assert_eq!(view.in_front(picked), Some(0));
        let after = Highlight::on_page(picked, 1);
        assert_eq!(after, None);
        assert_eq!(
            view.key(after, digit),
            Some(CardEffect::Pick {
                ask: 1,
                answer: 0,
                keep: false
            })
        );
        // Moved on to the next ask while the page was still sliding there.
        let ahead = Some(Highlight { ask: 1, row: 0 });
        assert_eq!(Highlight::on_page(ahead, 1), ahead);
    }

    #[test]
    fn only_the_review_its_link_opened_has_the_keys() {
        assert!(is_review_asked("review_menu", "review_menu"));
        assert!(is_review_asked("REVIEW_M", "review_menu"), "a link's start");
        assert!(!is_review_asked("review_menu", "review_picker"));
        assert!(!is_review_asked("", "review_picker"));
    }

    #[test]
    fn a_loading_review_keeps_its_keys_from_the_card() {
        for key in [
            CardKey::Digit(1),
            CardKey::Digit(0),
            CardKey::Space,
            CardKey::Left,
            CardKey::Right,
        ] {
            assert_eq!(loading_review_key(key), Some(ListEffect::Beep));
        }
        assert_eq!(loading_review_key(CardKey::Down), None);
    }
}
