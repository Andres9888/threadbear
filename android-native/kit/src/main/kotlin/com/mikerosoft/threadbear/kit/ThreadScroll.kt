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
    /** Until nothing scrolls it. */
    suspend fun rest()
}

/**
 * Who scrolls an open thread, and to where, by three rules (the iPhone's are
 * NewestFollower and ReadingPlace):
 *
 * - One thing scrolls it at a time, [move]: the app going somewhere, or the
 *   reader by any means, until they stop. Each ends the one before.
 * - It keeps up with what comes in ([follows]) until the reader scrolls away
 *   from the end, and then not until they're back there, ask for the latest,
 *   send something, or arrive at a found message with the end on screen.
 *   Never because rows folded and the end came to them.
 * - Otherwise the row they stopped at ([place]) stays where it is, whatever
 *   changes around it.
 *
 * The screen says what the reader does and gives the [ThreadList], anew after
 * a rotation. Use it from one thread, as ThreadReader.
 */
class ThreadScroll(private val reader: ThreadReader) {
    private var list: ThreadList? = null
    private var scope: CoroutineScope? = null
    private var rows: List<ThreadRow> = emptyList()
    private var move: Job? = null

    /** What comes in is scrolled to. Null until there's a list, which can have been left further up. */
    private var following: Boolean? = null
    val follows get() = following != false

    /** The rows on screen where the reader stopped, the lowest first, each with its first message to find it by once it's folded into another. None while they scroll, so nothing's moved then. */
    private var place: List<Pair<SeenRow, Int>> = emptyList()

    /** The screen's list, there for as long as [scope] is. */
    fun attach(list: ThreadList, scope: CoroutineScope) {
        this.list = list
        this.scope = scope
        // A scroll that was going when the screen went has no end of its own.
        if (following == null || reader.scrolling.value) following = list.atEnd
        reader.scrolling.value = false
    }

    // What the reader does

    /** They scroll: a finger, a wheel, keys, a screen reader. */
    fun scrolled() {
        if (reader.scrolling.value) return
        following = false
        place = emptyList()
        reader.takeOver()
        start {
            it.rest()
            if (it.atEnd) follow() else note()
            reader.scrolling.value = false
        }
        reader.scrolling.value = true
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
        follow()
        start { it.goToEnd(animated = false) }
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
        if (rows === this.rows) return
        this.rows = rows
        if (reader.isArriving) return
        if (follows) return start { it.goToEnd(animated = true) }
        for ((seen) in place) {
            val row = rows.indexOfFirst { it.key == seen.key }
            if (row >= 0) return list?.put(row, seen.up) ?: Unit
        }
        // All of them folded: the line that has the message now. Its own end shows, if theirs was cut.
        val (seen, seq) = place.firstOrNull() ?: return
        list?.put(rows.rowWith(seq)?.index ?: return, seen.up.coerceAtLeast(0))
    }

    private suspend fun arrive(list: ThreadList) {
        following = false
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
        following = true
        reader.catchUp()
    }

    private fun note() {
        following = false
        place = list?.seen.orEmpty().mapNotNull { seen -> rows.firstOrNull { it.key == seen.key }?.item?.firstSeq?.let { seen to it } }
    }

    private fun start(job: suspend (ThreadList) -> Unit) {
        move?.cancel()
        reader.scrolling.value = false
        move = scope?.launch { list?.let { job(it) } }
    }

    companion object {
        /** As the website's: this near the end is at it. */
        private const val NEAR_END_DP = 40f

        /** Whether the end of the thread is on screen, by how many dp of it are [below]; null when that's too far to know. */
        fun isAtEnd(below: Float?) = below != null && below <= NEAR_END_DP
    }
}
