// Chromium's place in the malloc zones, kept from launch
// (native/early_zone.c says why).
extern "C" {
    fn tb_reserve_malloc_zone();
}

/// Call it first in `main`, before anything can start a thread. Costs a few
/// calls to malloc's zone list; until Chromium loads, the system's allocator
/// still does all the work.
pub fn reserve_malloc_zone() {
    // SAFETY: it takes no arguments, and only hands malloc a zone with static
    // storage whose calls go on to the system's zone. A second call finds its
    // zone there and does nothing.
    unsafe { tb_reserve_malloc_zone() }
}
