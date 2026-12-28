package com.mikerosoft.threadbear.kit

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlin.coroutines.coroutineContext

/** A row of an open thread's list. [item] is what's read there; a card or a message on its way has none. */
interface ThreadRow {
    val key: Any
    val item: ThreadItem? get() = null
}

/** Which of these, the last first, has a message (rowOf). */
private fun List<ThreadRow>.rowWith(seq: Int): FoundRow? {
    val items = mapNotNull { it.item }.asReversed()
    val row = items.rowOf(seq) ?: return null
    return FoundRow(indexOfFirst { it.item === items[row.index] }, row.own)
}

/** A row on screen, and how far its end is over the end of what shows (less than nothing when it's cut there). */
data class SeenRow(val key: Any, val up: Int)

/** The list on the screen, as [ThreadScroll] moves it. Row 0 is the last one. */
interface ThreadList {
    /** The end of the thread is on screen (ThreadScroll.isAtEnd). */
    val atEnd: Boolean
    /** The rows on screen, the lowest first. */
    val seen: List<SeenRow>
    /** Has this row's end this far over the end of what shows, as it's next drawn. */
    fun put(row: Int, up: Int)
    suspend fun goToEnd(animated: Boolean)
    /** Goes to the message a search found, in that [row]. False when it has no line of its own there. */
    suspend fun goToFound(row: () -> FoundRow?): Boolean
    /** Until nothing scrolls it and no finger's on it. */
    suspend fun rest()
}

/**
 * Who scrolls an open thread, and to where, by three rules (the iPhone's are
 * NewestFollower and ReadingPlace):
 *
 * - One thing scrolls it at a time, [move]: the app going somewhere, or the
 *   reader by any means, until they stop and let go. Each ends the one before.
 * - It keeps up with what comes in ([follows]) until the reader scrolls away
 *   from the end, and then not until they're back there, ask for the latest,
 *   send something, or arrive at a found message with the end on screen.
 *   Never because rows folded and the end came to them.
 * - Otherwise the row they stopped at ([View.Place]) stays where it is,
 *   whatever changes around it.
 *
 * The screen says what the reader does and gives the [ThreadList], anew after
 * a rotation. Use it from one thread, as ThreadReader.
 */
class ThreadScroll(private val reader: ThreadReader) {
    private var list: ThreadList? = null
    private var scope: CoroutineScope? = null
    private var rows: List<ThreadRow> = emptyList()
    private var move: Job? = null

    /** How it goes to the end: there at once, as they asked for it, or scrolling down to what came in. */
    private enum class Going { JUMP, SLIDE }

    /** What the view does when something changes. */
    private sealed interface View {
        /** Not known until there's a list, which can have been left further up. */
        data object Unknown : View
        /** Keeps up with what comes in; [going] is how it gets to the end, null once it's there. */
        data class End(val going: Going? = null) : View
        /** The reader scrolls: nothing moves it until they stop. */
        data object Reader : View
        /**
         * The rows on screen where the reader stopped, the lowest first, each
         * with its first message to find it by once it's folded into another.
         * None when that wasn't seen: then they're taken as the next change comes.
         */
        data class Place(val rows: List<Pair<SeenRow, Int?>> = emptyList()) : View
    }

    private var view: View = View.Unknown

    /** What comes in is scrolled to. */
    val follows get() = view is View.End || view == View.Unknown

    /** The screen's list, there for as long as [scope] is. */
    fun attach(list: ThreadList, scope: CoroutineScope) {
        move?.cancel()
        this.list = list
        this.scope = scope
        // A scroll that was going when the screen went has no end of its own.
        if (view == View.Unknown || view == View.Reader) view = if (list.atEnd) View.End() else View.Place()
        reader.scrolling.value = false
        go()
    }

    /** The screen's gone. After a rotation the new one can be here already. */
    fun detach(list: ThreadList) {
        if (this.list !== list) return
        this.list = null
        scope = null
    }

    // What the reader does

    /** A finger on it: nothing moves it until that's gone, and whatever it set going has stopped. */
    fun held() {
        if (reader.scrolling.value) return
        touched()
        start(theirs = true) {
            it.rest()
            // Only going to the end starts it keeping up, not the end coming to them.
            if (if (view == View.Reader) it.atEnd else follows) follow() else note()
            reader.scrolling.value = false
            go()
        }
    }

    /** They scroll: a finger, a wheel, keys, a screen reader. */
    fun scrolled() {
        if (reader.scrolling.value && view == View.Reader) return
        view = View.Reader
        reader.takeOver()
        held()
    }

    /** They do anything else: tap, type, leave. It ends the arrival, wherever that has got to. */
    fun touched() {
        val moving = reader.isArriving && reader.find.value == FindState.FOUND
        reader.takeOver()
        if (moving) {
            move?.cancel()
            settle()
        } else if (follows) reader.catchUp()
    }

    /** Go to latest, or something sent. */
    fun toEnd() {
        reader.takeOver()
        view = View.End(Going.JUMP)
        reader.catchUp()
        go()
    }

    // What changes

    /** How finding the message stands (ThreadReader.find). */
    fun looking(find: FindState?) {
        if (find == FindState.FOUND && reader.isArriving) start { arrive(it) }
        // Looked for afresh, or it was there and the thread's been asked for anew.
        else if (find == FindState.FINDING) start { }
        else if (follows) reader.catchUp()
    }

    /** These rows, the last first, are about to be drawn. */
    fun changed(rows: List<ThreadRow>) {
        val was = this.rows
        if (rows === was) return
        if (view == View.Place()) note()
        this.rows = rows
        if (reader.isArriving) return
        when (val view = view) {
            View.Unknown, View.Reader -> {}
            is View.End -> if (was.end() != rows.end()) {
                // One that's still jumping there jumps again, for what has come since.
                this.view = View.End(view.going ?: Going.SLIDE)
                if (!reader.scrolling.value) go()
            }
            is View.Place -> if (!reader.scrolling.value) keep(view.rows)
        }
    }

    /** The last message and what's under it: older pages, late pictures and folds further up aren't news. */
    private fun List<ThreadRow>.end() = take(takeWhile { it.item == null }.size + 1)

    private fun keep(place: List<Pair<SeenRow, Int?>>) {
        for ((seen) in place) {
            val row = rows.indexOfFirst { it.key == seen.key }
            if (row >= 0) return list?.put(row, seen.up) ?: Unit
        }
        // All of them folded: the line that has the message now. Its own end shows, if theirs was cut.
        val (seen, seq) = place.firstOrNull() ?: return
        list?.put(rows.rowWith(seq ?: return)?.index ?: return, seen.up.coerceAtLeast(0))
    }

    private suspend fun arrive(list: ThreadList) {
        view = View.Place()
        val shown = try {
            list.goToFound { reader.at?.let { rows.rowWith(it) } }
        } catch (e: CancellationException) {
            // Another job, or another screen, takes it from here. Else something took the list from it.
            coroutineContext.ensureActive()
            false
        }
        reader.reached(shown)
        settle()
    }

    /** The arrival's over. What waits to go in would take the message with it, so then that's the place to keep, at the end or not. */
    private fun settle() {
        if (list?.atEnd == true && !reader.behind.value) follow() else note()
    }

    private fun follow() {
        if (view !is View.End) view = View.End()
        reader.catchUp()
    }

    /** Keeps the place it's at. A card or a picture only when there's no message on screen, as what comes in goes over it. */
    private fun note() {
        val seen = list?.seen.orEmpty().map { seen -> seen to rows.firstOrNull { it.key == seen.key }?.item?.firstSeq }
        view = View.Place(seen.filter { it.second != null }.ifEmpty { seen })
    }

    /** To the end, if it's on its way there. */
    private fun go() {
        val going = (view as? View.End)?.going ?: return
        start {
            it.goToEnd(animated = going == Going.SLIDE)
            view = View.End()
        }
    }

    private fun start(theirs: Boolean = false, job: suspend (ThreadList) -> Unit) {
        move?.cancel()
        reader.scrolling.value = theirs
        if (!theirs && view == View.Reader) view = View.Place()
        move = scope?.launch { list?.let { job(it) } }
    }

    companion object {
        /** As the website's: this near the end is at it. */
        private const val NEAR_END_DP = 40f

        /** Whether the end of the thread is on screen, by how many dp of it are [below]; null when that's too far to know. */
        fun isAtEnd(below: Float?) = below != null && below <= NEAR_END_DP
    }
}
