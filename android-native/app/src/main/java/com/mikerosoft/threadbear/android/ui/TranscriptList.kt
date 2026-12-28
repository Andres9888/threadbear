package com.mikerosoft.threadbear.android.ui

import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.mikerosoft.threadbear.kit.FoundRow
import com.mikerosoft.threadbear.kit.SeenRow
import com.mikerosoft.threadbear.kit.ThreadList
import com.mikerosoft.threadbear.kit.ThreadScroll
import kotlin.math.abs
import kotlinx.coroutines.flow.first

/** Where the arrival puts the message: this far down what shows of the list. */
private const val DOWN = 0.3f
/** Frames it has to stay put for, as the keyboard goes and tall rows get their size, and the most the arrival takes. */
private const val STILL_FRAMES = 20
private const val MOST_FRAMES = 180

/**
 * An open thread's list as ThreadScroll moves it. It's drawn upside down, so
 * offsets are from its lower end and scrolling on is towards older messages.
 */
class TranscriptList(private val state: LazyListState, private val density: Density, private val found: FoundMark?) : ThreadList {
    /** Where it is in the window, and what's over it at the top and bottom. */
    var top = 0f
    var height = 0f
    var pads = PaddingValues(0.dp)
    /** A finger's on it. It may scroll nothing: catching a fling and holding still, or picking out words. */
    var held by mutableStateOf(false)

    override val atEnd get() = ThreadScroll.isAtEnd(below())

    /** How many dp of the thread are below what shows, or null when that's more than a list knows. The composer's room counts as shown. */
    private fun below(): Float? {
        val shown = state.layoutInfo.visibleItemsInfo
        // Not drawn yet: as it was left.
        val px = if (shown.isEmpty()) state.firstVisibleItemScrollOffset.takeIf { state.firstVisibleItemIndex == 0 } else shown.firstOrNull { it.index == 0 }?.let { -it.offset }
        return px?.let { with(density) { it.toDp().value } }
    }

    override val seen get() = state.layoutInfo.visibleItemsInfo.filter { it.index >= state.firstVisibleItemIndex }.map { SeenRow(it.key, it.offset) }

    override fun put(row: Int, up: Int) = state.requestScrollToItem(row, -up)

    override suspend fun goToEnd(animated: Boolean) {
        if (state.firstVisibleItemIndex == 0 && state.firstVisibleItemScrollOffset == 0) return
        if (animated) state.animateScrollToItem(0) else state.scrollToItem(0)
    }

    override suspend fun rest() {
        // Between a finger's drag and its fling nothing scrolls it for an instant.
        do {
            snapshotFlow { theirs }.first { !it }
            withFrameNanos { }
        } while (theirs)
    }

    private val theirs get() = held || state.isScrollInProgress

    /** Till it's still, or there's no more room to scroll. */
    override suspend fun goToFound(row: () -> FoundRow?): Boolean {
        val found = found ?: return false
        var still = 0
        for (frame in 0 until MOST_FRAMES) {
            withFrameNanos { }
            val drawn = found.top
            if (drawn == null) {
                val to = row() ?: continue
                state.scrollToItem(to.index)
                if (!to.own) return false
                continue
            }
            val shows = with(density) { pads.calculateTopPadding().toPx() to pads.calculateBottomPadding().toPx() }
            val by = top + shows.first + (height - shows.first - shows.second) * DOWN - drawn
            still = if (abs(by) < 1f || abs(state.scrollBy(by)) < 1f) still + 1 else 0
            if (still >= STILL_FRAMES) break
        }
        return found.top != null
    }
}
