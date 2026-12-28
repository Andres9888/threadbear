package com.mikerosoft.threadbear.kit

// Opening a thread at a message a search found: what's said meanwhile and the
// row it's in. ThreadReader reads back to it and says who moves the view. The
// website has the same (web/src/open-at.ts and found-message.tsx); the
// drawing is FoundMessage.kt in the app.

/** The message to open a thread at, and the words searched for, to mark in it. */
data class OpenAt(val seq: Int, val words: List<String>)

/** How finding the message stands, and what's said over the thread meanwhile. */
enum class FindState(val says: String?, val button: String? = null) {
    FINDING("Finding the message"),
    /** It's loaded, and the view is on its way. */
    FOUND(null),
    THERE(null),
    GONE("That message isn't here any more"),
    FURTHER("This is further back", "Load older"),
    FAILED("Couldn't load that message", "Try again"),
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

/** The first message in this row, to find it by when it's been folded into another. */
val ThreadItem.firstSeq: Int? get() = seqs().firstOrNull()

private fun ThreadItem.seqs(): Sequence<Int> = when (this) {
    is ThreadItem.Message -> sequenceOf(message.seq)
    is ThreadItem.Note -> sequenceOf(message.seq)
    is ThreadItem.Reply -> sequenceOf(message.seq)
    is ThreadItem.Tools -> items.asSequence().map { it.seq }
    is ThreadItem.Worked -> worked.items.asSequence().flatMap { it.seqs() }
    // The wait before a turn has the number of its first message, not a message.
    is ThreadItem.Gap -> emptySequence()
}
