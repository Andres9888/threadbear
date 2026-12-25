// Answering a Needs you card with the number keys, from an empty message box:
// 1 to 9 pick that answer and 0 is Something else, on the ask in front. The
// idea is Andres Gutierrez's (24 Dec 2026). Pure, so each rule is tested here;
// composer_card.rs does what it says.
use crate::composer::OWN_ANSWER;
use std::collections::BTreeMap;

/// The digit a key types, pressed with no modifier.
pub fn digit(key: &str) -> Option<u8> {
    match key.as_bytes() {
        [d @ b'0'..=b'9'] => Some(d - b'0'),
        _ => None,
    }
}

/// The ask the numbers answer: the page showing on a card with pages, else
/// the first one still waiting, else (all answered, one being changed) the
/// last. None when that one can't be answered here.
pub fn front(
    answerable: &[bool],
    picks: &BTreeMap<i64, i64>,
    page: Option<usize>,
) -> Option<usize> {
    let can = |ask: &usize| answerable.get(*ask).copied().unwrap_or(false);
    if let Some(page) = page {
        return Some(page).filter(can);
    }
    let asks = || (0..answerable.len()).filter(can);
    asks()
        .find(|ask| !picks.contains_key(&(*ask as i64)))
        .or_else(|| asks().next_back())
}

/// The answer a digit picks on an ask with this many. None when it has no
/// such answer.
pub fn answer(digit: u8, choices: usize) -> Option<i64> {
    match digit {
        0 => Some(OWN_ANSWER),
        d if usize::from(d) <= choices => Some(i64::from(d) - 1),
        _ => None,
    }
}

/// The key drawn beside an answer row, if it has one.
pub fn key(row: usize, own: bool) -> Option<String> {
    if own {
        return Some("0".to_owned());
    }
    (row < 9).then(|| (row + 1).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_lone_digit_is_one() {
        assert_eq!(digit("0"), Some(0));
        assert_eq!(digit("9"), Some(9));
        for other in ["a", "12", "", "enter", "f1", "٣"] {
            assert_eq!(digit(other), None, "{other}");
        }
    }

    #[test]
    fn the_first_ask_waiting_is_in_front_and_handled_ones_are_skipped() {
        let picks = |of: &[i64]| of.iter().map(|&ask| (ask, 0)).collect::<BTreeMap<_, _>>();
        assert_eq!(front(&[true, true], &picks(&[]), None), Some(0));
        assert_eq!(front(&[true, true], &picks(&[0]), None), Some(1));
        assert_eq!(front(&[false, true], &picks(&[]), None), Some(1));
        // All answered: the one just answered, to change it.
        assert_eq!(front(&[true, true, false], &picks(&[0, 1]), None), Some(1));
        assert_eq!(front(&[true], &picks(&[0]), None), Some(0));
        assert_eq!(front(&[false], &picks(&[]), None), None);
        assert_eq!(front(&[], &picks(&[]), None), None);
    }

    #[test]
    fn a_card_with_pages_answers_only_the_page_showing() {
        let none = BTreeMap::new();
        assert_eq!(front(&[true, true], &none, Some(1)), Some(1));
        assert_eq!(front(&[true, false], &none, Some(1)), None);
        assert_eq!(front(&[true], &none, Some(4)), None);
    }

    #[test]
    fn a_digit_past_the_last_answer_picks_nothing() {
        assert_eq!(answer(1, 2), Some(0));
        assert_eq!(answer(2, 2), Some(1));
        assert_eq!(answer(3, 2), None);
        assert_eq!(answer(0, 0), Some(OWN_ANSWER));
    }

    #[test]
    fn each_key_shown_picks_the_row_it_is_beside() {
        for row in 0..9 {
            let shown = digit(&key(row, false).unwrap()).unwrap();
            assert_eq!(answer(shown, 12), Some(row as i64));
        }
        assert_eq!(key(9, false), None);
        assert_eq!(key(3, true).as_deref(), Some("0"));
    }
}
