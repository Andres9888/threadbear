//! The order of the left bar's buttons: the one they come in, a saved one
//! made whole again, and where a dragged button lands. The bar has two
//! groups, the views from the top and the rest up from the foot, with a gap
//! between, so the gap is a key in the order too: a button dragged past it
//! changes group. Andres picked dragging the button itself, 24 Dec 2026.
//! The GPUI drag is in `left_bar_drag.rs` there, the rules for which buttons
//! show in `left_bar.rs`, whose keys these are.

/// The space between the two groups.
pub const GAP: &str = "gap";

/// The order they come in, top to foot.
pub const DEFAULT: [&str; 14] = [
    "threads",
    "tasks",
    "scheduled",
    "projects",
    "librarian",
    "recipes",
    "livePages",
    "quilt",
    "plugins",
    GAP,
    "setup",
    "updates",
    "usage",
    "settings",
];

/// A saved order made whole: each known key once, and one it doesn't name
/// (a button new in this build) straight after the one it follows in
/// `DEFAULT`, so it turns up among its usual neighbours.
pub fn normalize(saved: Option<&[String]>) -> Vec<&'static str> {
    let mut order: Vec<&'static str> = Vec::with_capacity(DEFAULT.len());
    for raw in saved.unwrap_or_default() {
        if let Some(key) = DEFAULT.into_iter().find(|k| k == raw) {
            if !order.contains(&key) {
                order.push(key);
            }
        }
    }
    let mut before: Option<&str> = None;
    for key in DEFAULT {
        if !order.contains(&key) {
            let at = before
                .and_then(|b| order.iter().position(|k| *k == b))
                .map_or(0, |i| i + 1);
            order.insert(at, key);
        }
        before = Some(key);
    }
    order
}

/// What to save for `order`: nothing when it's the one they come in.
pub fn to_save(order: &[&'static str]) -> Option<Vec<String>> {
    (order != DEFAULT).then(|| order.iter().map(|k| (*k).to_owned()).collect())
}

/// `keys` split at the gap: the views, and the foot's.
pub fn groups<'a>(keys: &'a [&'static str]) -> (&'a [&'static str], &'a [&'static str]) {
    match keys.iter().position(|k| *k == GAP) {
        Some(at) => (&keys[..at], &keys[at + 1..]),
        None => (keys, &[]),
    }
}

/// Where the bar's buttons sit: the middle of the first one at the top, of
/// the last one at the foot, and from one middle to the next.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Slots {
    pub first: f32,
    pub last: f32,
    pub pitch: f32,
}

impl Slots {
    fn foot(self, index: usize, count: usize) -> f32 {
        self.last - (count - 1 - index) as f32 * self.pitch
    }

    /// The middle of each button of `keys`, the drawn ones and the gap.
    pub fn middles(self, keys: &[&'static str]) -> Vec<(&'static str, f32)> {
        let (views, foot) = groups(keys);
        let views = views
            .iter()
            .enumerate()
            .map(|(i, k)| (*k, self.first + i as f32 * self.pitch));
        let count = foot.len();
        let foot = foot
            .iter()
            .enumerate()
            .map(|(i, k)| (*k, self.foot(i, count)));
        views.chain(foot).collect()
    }
}

/// `order` with `key` dropped with its middle at `y`, in the nearest place
/// to it. `drawn` are the keys in the bar just now; a hidden button stays
/// beside the neighbour above it. Worked out from the order at pickup and
/// not the last preview, so it never flickers between two places.
pub fn dropped(
    order: &[&'static str],
    key: &'static str,
    drawn: &[&'static str],
    slots: Slots,
    y: f32,
) -> Vec<&'static str> {
    let shown: Vec<&'static str> = order
        .iter()
        .copied()
        .filter(|k| *k == GAP || drawn.contains(k))
        .collect();
    if key == GAP || !shown.contains(&key) {
        return order.to_vec();
    }
    let others: Vec<&'static str> = shown.iter().copied().filter(|k| *k != key).collect();
    let (views, foot) = groups(&others);
    // A place's index in `others`, and its middle. The foot's grows upwards.
    let at_top = (0..=views.len()).map(|i| (i, slots.first + i as f32 * slots.pitch));
    let at_foot = (0..=foot.len()).map(|i| (views.len() + 1 + i, slots.foot(i, foot.len() + 1)));
    let Some((at, _)) = at_top
        .chain(at_foot)
        .min_by(|a, b| (a.1 - y).abs().total_cmp(&(b.1 - y).abs()))
    else {
        return order.to_vec();
    };
    let mut wanted = others.clone();
    wanted.insert(at, key);
    if wanted == shown {
        return order.to_vec();
    }
    let mut rest: Vec<&'static str> = order.iter().copied().filter(|k| *k != key).collect();
    let place = match at.checked_sub(1).map(|i| others[i]) {
        Some(above) => rest
            .iter()
            .position(|k| *k == above)
            .map_or(rest.len(), |i| i + 1),
        None => 0,
    };
    rest.insert(place, key);
    rest
}

#[cfg(test)]
mod tests {
    use super::*;

    const SLOTS: Slots = Slots {
        first: 60.,
        last: 700.,
        pitch: 54.,
    };
    const DRAWN: [&str; 6] = [
        "threads",
        "tasks",
        "projects",
        "librarian",
        "usage",
        "settings",
    ];

    fn shown(order: &[&'static str]) -> String {
        order
            .iter()
            .filter(|k| **k == GAP || DRAWN.contains(k))
            .copied()
            .collect::<Vec<_>>()
            .join(" ")
    }

    fn drop_at(order: &[&'static str], key: &'static str, y: f32) -> Vec<&'static str> {
        dropped(order, key, &DRAWN, SLOTS, y)
    }

    #[test]
    fn a_saved_order_is_made_whole() {
        assert_eq!(normalize(None), DEFAULT);
        assert_eq!(to_save(&DEFAULT), None);
        let saved: Vec<String> = ["usage", "future", "threads", "usage", "gap", "settings"]
            .map(str::to_owned)
            .to_vec();
        let order = normalize(Some(&saved));
        assert_eq!(order.len(), DEFAULT.len());
        assert_eq!(order[..3], ["usage", "threads", "tasks"]);
        assert_eq!(order.last(), Some(&"settings"));
        // What's saved reads back as it was.
        assert_eq!(normalize(to_save(&order).as_deref()), order);
    }

    #[test]
    fn a_new_button_goes_after_its_usual_neighbour() {
        let saved: Vec<String> = DEFAULT
            .into_iter()
            .rev()
            .filter(|k| *k != "tasks")
            .map(str::to_owned)
            .collect();
        let order = normalize(Some(&saved));
        let at = |key| order.iter().position(|k| *k == key).unwrap();
        assert_eq!(at("tasks"), at("threads") + 1);
    }

    #[test]
    fn a_button_moves_up_down_and_past_the_gap() {
        assert_eq!(
            shown(&drop_at(&DEFAULT, "librarian", 114.)),
            "threads librarian tasks projects gap usage settings"
        );
        assert_eq!(
            shown(&drop_at(&DEFAULT, "threads", 230.)),
            "tasks projects librarian threads gap usage settings"
        );
        assert_eq!(
            shown(&drop_at(&DEFAULT, "tasks", 646.)),
            "threads projects librarian gap usage tasks settings"
        );
        assert_eq!(
            shown(&drop_at(&DEFAULT, "tasks", 592.)),
            "threads projects librarian gap tasks usage settings"
        );
        assert_eq!(
            shown(&drop_at(&DEFAULT, "settings", 0.)),
            "settings threads tasks projects librarian gap usage"
        );
        assert_eq!(
            shown(&drop_at(&DEFAULT, "threads", 9999.)),
            "tasks projects librarian gap usage settings threads"
        );
    }

    #[test]
    fn dropping_a_button_where_it_was_changes_nothing() {
        let order = normalize(None);
        for (key, y) in SLOTS.middles(&[
            "threads",
            "tasks",
            "projects",
            "librarian",
            GAP,
            "usage",
            "settings",
        ]) {
            assert_eq!(drop_at(&order, key, y + 20.), order, "{key}");
        }
    }

    #[test]
    fn a_group_can_be_emptied_and_filled_again() {
        let mut order = normalize(None);
        order = drop_at(&order, "usage", 100.);
        order = drop_at(&order, "settings", 100.);
        let (_, foot) = groups(&order);
        assert!(foot.iter().all(|k| !DRAWN.contains(k)));
        order = drop_at(&order, "settings", 690.);
        assert!(shown(&order).ends_with("gap settings"));
    }

    #[test]
    fn hidden_buttons_keep_their_neighbour() {
        // Scheduled is hidden, after Tasks. Projects dropped above Tasks
        // leaves it there.
        let order = drop_at(&DEFAULT, "projects", 114.);
        assert_eq!(order[..4], ["threads", "projects", "tasks", "scheduled"]);
    }

    #[test]
    fn the_middles_are_where_the_buttons_land() {
        for (key, y) in SLOTS.middles(&["threads", "tasks", GAP, "usage", "settings"]) {
            let want = match key {
                "threads" => 60.,
                "tasks" => 114.,
                "usage" => 646.,
                _ => 700.,
            };
            assert_eq!(y, want, "{key}");
        }
    }
}
