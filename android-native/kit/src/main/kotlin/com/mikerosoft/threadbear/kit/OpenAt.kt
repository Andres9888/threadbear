package com.mikerosoft.threadbear.kit

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

// Opening a thread at a message a search found: reading back to it, and who
// moves the view. The website has the same (web/src/open-at.ts and
// found-message.tsx); the drawing is FoundMessage.kt in the app.

/** The message to open a thread at, and the words searched for, to mark in it. */
data class OpenAt(val seq: Int, val words: List<String>)

/** How finding the message stands, and what's said over the thread meanwhile. */
enum class FindState(val says: String?, val button: String? = null) {
    FINDING("Finding the message"),
    FOUND(null),
    GONE("That message isn't here any more"),
    FURTHER("This is further back", "Load older"),
    FAILED("Couldn't load that message", "Try again"),
}

/**
 * Reads a thread back until a message is there. [held] is what the phone has
 * of it (null until its first page), and [older] reads one more page into
 * that, saying whether it could.
 */
class MessageFinder(private val seq: Int, private val held: Flow<MessageHistory?>, private val older: suspend () -> Boolean) {
    private val _state = MutableStateFlow<FindState?>(null)
    /** Null until it's first asked to look. */
    val state: StateFlow<FindState?> = _state

    /** Looks for it, and again from where it stopped when asked again. */
    suspend fun look() {
        _state.value = FindState.FINDING
        var pages = 0
        while (true) {
            val now = withTimeoutOrNull(LATE_MS) { held.filterNotNull().first() }
            val end = if (now == null) FindState.FAILED else next(now, seq, pages)
            if (end == null) {
                pages++
                if (withTimeoutOrNull(LATE_MS) { older() } == true) continue
            }
            _state.value = end ?: FindState.FAILED
            return
        }
    }

    companion object {
        /** Pages read before it stops and asks. */
        const val PAGES = 10
        /** As long as the search itself waits for an answer. */
        const val LATE_MS = 10_000L

        /** Where it ends with what's held after [pages] have been read for it, or null to read one more. The rows held have no gap in them. */
        fun next(held: MessageHistory, seq: Int, pages: Int): FindState? {
            val first = held.firstSeq
            return when {
                held.messages.any { it.seq == seq } -> FindState.FOUND
                // It can be there, but this phone can hold no more.
                held.stuck && first != null && first > seq -> FindState.FAILED
                !held.hasMore || first == null || first < seq -> FindState.GONE
                pages < PAGES -> null
                else -> FindState.FURTHER
            }
        }
    }
}

/**
 * Who moves the view of a thread opened at a message. The arrival goes to it
 * once, and is over for good when it's there or when the reader does
 * anything at all. The mark on the message is apart from this and moves
 * nothing. [over]: it was over before the app was closed and brought back.
 */
class Arrival(over: Boolean = false, private val ended: () -> Unit = {}) {
    /** The view is still to be moved to the message. */
    var isGoing = !over
        private set
    /** The view stays where the arrival put it, whatever comes in, until the reader does something. */
    var holds = !over
        private set

    /** The message is where it should be. */
    fun reached() {
        if (!isGoing) return
        isGoing = false
        ended()
    }

    /** The reader has done something, or there's nothing to go to: the view is theirs. */
    fun taken() {
        holds = false
        reached()
    }

    /** The reader asked for it again, after it couldn't be found. */
    fun again() {
        isGoing = true
        holds = true
    }

    /** Whether a new message moves the view to the end: only for a reader who is there by their own doing. */
    fun follows(atEnd: Boolean) = atEnd && !holds
}

/** Which of a thread's rows has a message, and whether it has a line there. */
data class FoundRow(val index: Int, val own: Boolean)

/** The row a message is in. One with no line of its own (a note the thread leaves out) gives the last row from before it. */
fun List<ThreadItem>.rowOf(seq: Int): FoundRow? {
    val own = indexOfFirst { it.holdsMessage(seq) }
    if (own >= 0) return FoundRow(own, true)
    val before = indices.mapNotNull { i -> this[i].seqs().filter { it < seq }.maxOrNull()?.let { i to it } }.maxByOrNull { it.second }
    return before?.let { FoundRow(it.first, false) }
}

fun ThreadItem.holdsMessage(seq: Int) = seqs().any { it == seq }

private fun ThreadItem.seqs(): Sequence<Int> = when (this) {
    is ThreadItem.Message -> sequenceOf(message.seq)
    is ThreadItem.Note -> sequenceOf(message.seq)
    is ThreadItem.Reply -> sequenceOf(message.seq)
    is ThreadItem.Tools -> items.asSequence().map { it.seq }
    is ThreadItem.Worked -> worked.items.asSequence().flatMap { it.seqs() }
    // The wait before a turn has the number of its first message, not a message.
    is ThreadItem.Gap -> emptySequence()
}
