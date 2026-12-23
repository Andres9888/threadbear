// Where a thread dragged into the Starred section goes, and the star time
// that puts it there. Every list (this app, the iPhone, Android, the website)
// sorts Starred by `starredAt`, oldest first, so a place is a time between
// its neighbours' and nothing else needs to know about dragging.
// The pointer handling lives in desktop/gpui/src/star_drag.rs.

/// How far above the first star a thread dropped at the top goes, and how far
/// apart they're put when there's no room between two.
const STEP_MS: i64 = 60_000;

/// Which place the pointer at `y` is over: how many of the other rows' middles
/// are above it. `rows` is each one's top and height, top to bottom.
pub fn slot_at(rows: &[(f32, f32)], y: f32) -> usize {
    rows.iter()
        .take_while(|(top, height)| top + height / 2. < y)
        .count()
}

/// The star times to set so `moved` sits at `index` among `others` (the
/// starred threads without it, in order, with their times). Almost always the
/// one thread's; all of them when its neighbours are too close to go between.
pub fn place<'a>(
    others: &[(&'a str, i64)],
    moved: &'a str,
    index: usize,
    now: i64,
) -> Vec<(&'a str, i64)> {
    let index = index.min(others.len());
    let above = index.checked_sub(1).map(|i| others[i].1);
    let below = others.get(index).map(|o| o.1);
    match (above, below) {
        (None, None) => vec![(moved, now)],
        (None, Some(below)) => vec![(moved, below - STEP_MS)],
        // Now, so the next thread starred still goes under it.
        (Some(above), None) => vec![(moved, now.max(above + 1))],
        (Some(above), Some(below)) if below - above >= 2 => {
            vec![(moved, above + (below - above) / 2)]
        }
        _ => {
            let mut ids: Vec<&str> = others.iter().map(|o| o.0).collect();
            ids.insert(index, moved);
            let last = ids.len() as i64 - 1;
            ids.into_iter()
                .enumerate()
                .map(|(i, id)| (id, now - (last - i as i64) * STEP_MS))
                .collect()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_800_000_000_000;

    /// The order every list shows once `place`'s times are set.
    fn order_after(others: &[(&str, i64)], index: usize) -> Vec<String> {
        let mut all: Vec<(String, i64)> = others
            .iter()
            .map(|(id, at)| (id.to_string(), *at))
            .collect();
        all.push(("moved".into(), 0));
        for (id, at) in place(others, "moved", index, NOW) {
            all.iter_mut().find(|(i, _)| i == id).unwrap().1 = at;
        }
        // As the lists sort: the written time, then the id.
        all.sort_by_key(|(id, at)| (crate::inbox::iso_time(*at), id.clone()));
        all.into_iter().map(|(id, _)| id).collect()
    }

    #[test]
    fn a_dropped_thread_lands_in_every_place() {
        let apart = [("a", NOW - 9000), ("b", NOW - 5000), ("c", NOW - 10)];
        // No room between: the same time, and a millisecond apart.
        let close = [("a", NOW - 1), ("b", NOW - 1), ("c", NOW)];
        for others in [apart, close] {
            for index in 0..=3 {
                let mut want = vec!["a", "b", "c"];
                want.insert(index, "moved");
                assert_eq!(order_after(&others, index), want, "{others:?} at {index}");
            }
        }
    }

    #[test]
    fn only_the_moved_thread_changes_while_there_is_room() {
        let others = [("a", NOW - 9000), ("b", NOW - 5000)];
        for index in 0..=2 {
            assert_eq!(place(&others, "moved", index, NOW).len(), 1);
        }
    }

    #[test]
    fn one_dropped_last_stays_above_the_next_thread_starred() {
        let placed = place(&[("a", NOW - 9000)], "moved", 1, NOW);
        assert!(placed[0].1 <= NOW);
    }

    #[test]
    fn the_pointer_picks_the_gap_it_is_nearest() {
        let rows = [(0., 50.), (50., 50.), (100., 50.)];
        assert_eq!(slot_at(&rows, 10.), 0);
        assert_eq!(slot_at(&rows, 30.), 1);
        assert_eq!(slot_at(&rows, 80.), 2);
        assert_eq!(slot_at(&rows, 400.), 3);
        assert_eq!(slot_at(&[], 5.), 0);
    }
}
