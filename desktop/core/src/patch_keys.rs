// Pressing the patch buttons over the message box from the keyboard
// (Andres's pick, 22 Dec 2026): ⌃1 presses the first, ⌃2 the second, up to
// ⌃9. The buttons from ~/.threadbear/patches come first, so theirs are the
// same in every folder. One whose patch says `confirm` waits for Return: a
// slip of a finger shouldn't start something that closes PRs. Pure, so every
// key is tested here; patches.rs does what it says.
use crate::highlights::{Action, ActionShelf, PanelOrigin, PatchInfo};
use crate::shortcuts::{ShortcutBindings, ShortcutKey};

/// How many buttons have a key.
pub const KEYS: usize = 9;

/// The buttons in the order they're drawn and numbered: home's first, then
/// the rest as they came, each place's and each patch's together.
pub fn ordered(actions: &[Action], patches: &[PatchInfo]) -> Vec<Action> {
    let mut shelves = ActionShelf::shelves(actions, patches);
    // Stable, so nothing else moves.
    shelves.sort_by_key(|shelf| shelf.origin != PanelOrigin::Home);
    shelves
        .into_iter()
        .flat_map(|shelf| shelf.patches)
        .flatten()
        .collect()
}

/// The key for the button at `index`. None past the ninth, off the Mac
/// (where Control and a number are the sidebar's), and for one the user gave
/// to a command.
pub fn key(index: usize, bindings: &ShortcutBindings, macos: bool) -> Option<ShortcutKey> {
    if !macos || index >= KEYS {
        return None;
    }
    let key = ShortcutKey {
        key: (index + 1).to_string(),
        command: false,
        option: false,
        control: true,
        shift: false,
    };
    bindings.command_using(&key, None).is_none().then_some(key)
}

/// The button a press is for: ⌃ and nothing else, with a digit from 1.
pub fn index(press: &ShortcutKey, macos: bool) -> Option<usize> {
    if !macos || !press.control || press.command || press.option || press.shift {
        return None;
    }
    let mut chars = press.key.chars();
    let digit = chars.next()?.to_digit(10)? as usize;
    (chars.next().is_none() && digit >= 1).then(|| digit - 1)
}

/// How many buttons fit in `room` (the rest go under "+N"), and whether
/// there's room for their numbers beside the titles too. Where there isn't,
/// or some are under "+N", they go where the icons are: a number never hides
/// a button, and stays put when a waiting one's longer words push another
/// under. The one waiting for Return (`asking`) is always on show: it comes
/// to the front if it wouldn't be.
pub fn fit(
    actions: &mut [Action],
    asking: Option<usize>,
    room: f32,
    cap: impl Fn(&Action) -> f32,
    width: impl Fn(&[Action], usize) -> f32,
) -> (usize, bool) {
    // Half a point for rounding.
    let room = room + 0.5;
    let most = |actions: &[Action]| {
        (0..=actions.len())
            .rev()
            .find(|n| width(actions, *n) <= room)
            .unwrap_or(0)
    };
    let mut shown = most(actions);
    if let Some(at) = asking.filter(|at| *at >= shown) {
        actions[..=at].rotate_right(1);
        shown = most(actions).max(1);
    }
    let caps: f32 = actions[..shown].iter().map(cap).sum();
    let beside = shown == actions.len() && width(actions, shown) + caps <= room;
    (shown, beside)
}

/// Whether Return still runs what its key asked about: the button's there
/// and does the same. A patch can change while it waits, and a yes to the old
/// one is none to the new. Its badge and icon can change freely.
pub fn still_asked(asked: &Action, now: &[Action]) -> bool {
    now.iter().find(|a| a.id == asked.id).is_some_and(|a| {
        a.title == asked.title
            && a.kind == asked.kind
            && a.command == asked.command
            && a.prompt == asked.prompt
            && a.url == asked.url
            && a.folder == asked.folder
    })
}

/// What a key does while a button waits for Return.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Answer {
    /// Return: run it.
    Run,
    /// The button's own key again, which is what holding it down sends:
    /// still waiting. It never runs it.
    Wait,
    /// Esc: never mind, and the key does nothing else.
    Cancel,
    /// Any other key: never mind, and the key does what it always does.
    CancelAndPass,
}

pub fn answer(press: &ShortcutKey, waiting: usize, macos: bool) -> Answer {
    let plain = !press.command && !press.option && !press.control && !press.shift;
    match press.key.as_str() {
        "enter" | "return" if plain => Answer::Run,
        "escape" if plain => Answer::Cancel,
        _ if index(press, macos) == Some(waiting) => Answer::Wait,
        _ => Answer::CancelAndPass,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shortcuts::ShortcutCommand;

    fn action(id: &str, patch: &str) -> Action {
        Action {
            id: id.into(),
            patch: patch.into(),
            ..Action::default()
        }
    }

    fn patch(id: &str, source: &str) -> PatchInfo {
        PatchInfo {
            id: id.into(),
            source: source.into(),
            ..PatchInfo::default()
        }
    }

    fn press(text: &str) -> ShortcutKey {
        ShortcutKey::parse(text).expect("a key")
    }

    #[test]
    fn return_runs_only_the_button_its_key_asked_about() {
        let asked = Action {
            command: Some("make clean".into()),
            ..action("clean", "p")
        };
        let badged = Action {
            badge: Some(3),
            ..asked.clone()
        };
        assert!(still_asked(&asked, &[action("bro", "p"), badged]));
        let changed = Action {
            command: Some("rm -r build".into()),
            ..asked.clone()
        };
        assert!(!still_asked(&asked, &[changed]));
        assert!(!still_asked(&asked, &[action("bro", "p")]));
    }

    fn ids(actions: &[Action]) -> Vec<&str> {
        actions.iter().map(|a| a.id.as_str()).collect()
    }

    #[test]
    fn home_buttons_come_first_and_the_rest_keep_their_order() {
        let patches = [
            patch("web", "builtin"),
            patch("skills", "home"),
            patch("checks", "project"),
        ];
        let actions = [
            action("web.site", "web"),
            action("skills.bro", "skills"),
            action("checks.quick", "checks"),
            action("skills.reframe", "skills"),
        ];
        let first = ordered(&actions, &patches);
        assert_eq!(
            ids(&first),
            ["skills.bro", "skills.reframe", "web.site", "checks.quick"]
        );
        // Drawing groups them again: the numbers still run left to right.
        assert_eq!(ordered(&first, &patches), first);
    }

    #[test]
    fn the_first_nine_have_a_key() {
        let bindings = ShortcutBindings::default();
        assert_eq!(key(0, &bindings, true), Some(press("ctrl+1")));
        assert_eq!(key(8, &bindings, true), Some(press("ctrl+9")));
        assert_eq!(key(9, &bindings, true), None);
        assert_eq!(key(0, &bindings, true).unwrap().display(), "⌃1");
    }

    #[test]
    fn a_key_given_to_a_command_isnt_a_buttons() {
        let mut bindings = ShortcutBindings::default();
        bindings.set(ShortcutCommand::NextDecision, Some(press("ctrl+2")));
        assert_eq!(key(1, &bindings, true), None);
        assert!(key(2, &bindings, true).is_some());
    }

    #[test]
    fn off_the_mac_control_and_a_number_stay_the_sidebars() {
        assert_eq!(key(0, &ShortcutBindings::default(), false), None);
        assert_eq!(index(&press("ctrl+1"), false), None);
    }

    #[test]
    fn the_numbers_never_hide_a_button() {
        let mut actions = [action("a", "p"), action("b", "p"), action("c", "p")];
        let width = |_: &[Action], n: usize| n as f32 * 10.;
        let fits = |actions: &mut [Action], room| fit(actions, None, room, |_| 5., width);
        assert_eq!(fits(&mut actions, 45.), (3, true));
        // Room for the buttons alone: all three still show.
        assert_eq!(fits(&mut actions, 30.), (3, false));
        assert_eq!(fits(&mut actions, 25.), (2, false));
        // Two and their numbers would fit, but one is under "+1".
        assert_eq!(fit(&mut actions, None, 29., |_| 4., width), (2, false));
    }

    #[test]
    fn a_waiting_button_comes_out_from_under_the_more_menu() {
        let width = |_: &[Action], n: usize| n as f32 * 10.;
        let start = [action("a", "p"), action("b", "p"), action("c", "p")];
        let mut narrow = start.clone();
        assert_eq!(fit(&mut narrow, Some(2), 20., |_| 0., width).0, 2);
        assert_eq!(ids(&narrow), ["c", "a", "b"]);
        // Already on show, it stays where it is.
        let mut wide = start.clone();
        fit(&mut wide, Some(2), 30., |_| 0., width);
        assert_eq!(wide, start);
        // Too narrow for even that one: it shows anyway.
        let mut tight = start;
        assert_eq!(fit(&mut tight, Some(1), 5., |_| 0., width).0, 1);
    }

    #[test]
    fn only_control_and_a_digit_press_a_button() {
        assert_eq!(index(&press("ctrl+1"), true), Some(0));
        assert_eq!(index(&press("ctrl+9"), true), Some(8));
        for other in [
            "ctrl+0",
            "1",
            "cmd+1",
            "ctrl+cmd+1",
            "ctrl+shift+1",
            "ctrl+opt+1",
            "ctrl+a",
            "ctrl+f1",
        ] {
            assert_eq!(index(&press(other), true), None, "{other}");
        }
    }

    #[test]
    fn only_plain_return_runs_a_button_thats_waiting() {
        assert_eq!(answer(&press("return"), 1, true), Answer::Run);
        for other in ["ctrl+return", "cmd+return", "shift+return"] {
            assert_eq!(answer(&press(other), 1, true), Answer::CancelAndPass);
        }
    }

    #[test]
    fn its_own_key_again_never_runs_it() {
        assert_eq!(answer(&press("ctrl+2"), 1, true), Answer::Wait);
        // A plain 2 is a decision card's answer, or typing.
        assert_eq!(answer(&press("2"), 1, true), Answer::CancelAndPass);
        assert_eq!(answer(&press("ctrl+1"), 1, true), Answer::CancelAndPass);
    }

    #[test]
    fn esc_only_cancels_and_typing_cancels_and_types() {
        assert_eq!(answer(&press("escape"), 1, true), Answer::Cancel);
        assert_eq!(answer(&press("a"), 1, true), Answer::CancelAndPass);
    }
}
