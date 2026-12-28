package com.mikerosoft.threadbear.kit

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

/** Who scrolls an open thread, with a list that says what it was told. */
class ThreadScrollTest {
    private data class Row(override val key: String, override val item: ThreadItem? = null) : ThreadRow

    private class Screen(private val test: TestScope, at: Int? = null, seqs: Iterable<Int> = 1..300) : ThreadList {
        val all = seqs.toMutableList()
        val connected = MutableStateFlow(true)
        val reader = ThreadReader(test.backgroundScope, connected, at) { page(ThreadReader.ROWS, it) }
        val scroll = ThreadScroll(reader)
        val did = mutableListOf<String>()
        override var atEnd = true
        override var seen = emptyList<SeenRow>()
        var resting = CompletableDeferred(Unit)
        /** What the way to the found message does. */
        var way: suspend () -> Boolean = { true }
        override fun put(row: Int, up: Int) { did += "put $row $up" }
        override suspend fun goToEnd(animated: Boolean) { did += "end"; atEnd = true }
        override suspend fun goToFound(row: () -> FoundRow?): Boolean { did += "found"; return way() }
        override suspend fun rest() { resting.await() }

        fun page(limit: Int, before: Int = Int.MAX_VALUE) = all.filter { it < before }.let { MessagePage(it.takeLast(limit).map(::m), it.size > limit) }
        fun live(more: Int = 0) { repeat(more) { all += all.last() + 1 }; reader.takeLive(page(80), further = !scroll.follows); test.runCurrent() }
        fun on(scope: CoroutineScope = test.backgroundScope) = apply { scroll.attach(this, scope) }
        /** The rows as drawn: messages by number, and a "Worked for" of the numbers given as one list. */
        fun rows(vararg items: Any) {
            scroll.changed(listOf(Row("card")) + items.reversed().map { if (it is List<*>) worked(it.map { n -> n as Int }) else Row("i:$it", ThreadItem.Message(m(it as Int))) })
            test.runCurrent()
        }
        private fun worked(seqs: List<Int>) = Row("w:${seqs.first()}", ThreadItem.Worked(WorkedTurn(seqs.map { ThreadItem.Message(m(it)) }, 60.0)))
        /** The reader scrolls, and stops with these rows on screen, the lowest first. */
        fun scrolls(end: Boolean, vararg on: Pair<Int, Int>) {
            resting = CompletableDeferred()
            scroll.scrolled(); test.runCurrent()
            atEnd = end; seen = on.map { SeenRow("i:${it.first}", it.second) }
            resting.complete(Unit); test.runCurrent()
        }
        fun took() = did.toList().also { did.clear() }
        private fun m(seq: Int) = PhoneMessage(seq, if (seq % 2 == 0) Role.ASSISTANT else Role.USER, "m$seq", at = T0, turn = "t")
    }

    private fun TestScope.open(at: Int? = null, seqs: Iterable<Int> = 1..300) = Screen(this, at, seqs).on().also { it.live() }

    // Keeping up with what comes in

    @Test fun keepsUpUntilTheReaderScrollsAwayAndAgainOnceTheyreBack() = runTest {
        val phone = open()
        phone.rows(298, 299, 300)
        assertEquals(listOf("end"), phone.took())
        phone.scrolls(end = false, 299 to 40, 298 to 200)
        phone.rows(298, 299, 300, 301)
        assertEquals(listOf("put 3 40"), phone.took(), "the row they stopped at stays there")
        phone.scrolls(end = true)
        assertTrue(phone.scroll.follows)
        phone.rows(298, 299, 300, 301, 302)
        assertEquals(listOf("end"), phone.took())
        phone.scrolls(end = false, 299 to 40)
        phone.scroll.toEnd(); runCurrent()
        phone.rows(298, 299, 300, 301, 302, 303)
        assertEquals(listOf("end", "end"), phone.took(), "sent, or asked for the latest")
    }

    /** The thread says it's idle before its last reply comes: the turn folds, and all that's left is on screen. */
    @Test fun theEndComingToAReaderFurtherUpIsntThemGoingToIt() = runTest {
        val phone = open()
        phone.rows(1, 2, 3, 4, 5)
        phone.scrolls(end = false, 3 to 10, 1 to 600)
        phone.took()
        phone.rows(1, listOf(2, 3, 4, 5))
        phone.atEnd = true
        assertFalse(phone.scroll.follows)
        phone.rows(1, listOf(2, 3, 4, 5), 6)
        assertEquals(listOf("put 2 600", "put 3 600"), phone.took(), "the last reply doesn't take them down to it")
        // A page that came while away is a reader's further up too.
        phone.live(more = 400)
        assertEquals((221..700).toList(), phone.reader.history.value!!.messages.map { it.seq })
    }

    @Test fun aRowThatFoldedAwayGivesTheLineThatHasItsMessageOnScreen() = runTest {
        val phone = open()
        phone.rows(1, 2, 3, 4)
        phone.scrolls(end = false, 3 to -450, 2 to 300)
        phone.took()
        phone.rows(1, listOf(2, 3), 4)
        assertEquals(listOf("put 2 0"), phone.took(), "not 450 below the screen, as its row was")
        phone.scrolls(end = false, 4 to -450)
        phone.rows(1, listOf(2, 3), 4, 5)
        assertEquals(listOf("put 2 -450"), phone.took(), "but a row that's still there is where it was")
    }

    @Test fun rowsThatChangeUnderAFingerAreLeftAlone() = runTest {
        val phone = open()
        phone.rows(1, 2, 3)
        phone.took()
        phone.seen = listOf(SeenRow("i:2", 30))
        phone.resting = CompletableDeferred()
        phone.scroll.scrolled(); runCurrent()
        phone.atEnd = false
        phone.live(more = 200)
        phone.rows(1, 2, 3, 4)
        assertEquals(emptyList(), phone.took())
        assertTrue(phone.reader.behind.value)
        // They stop at the end: that's the newest, and nothing takes them back up.
        phone.atEnd = true
        phone.resting.complete(Unit); runCurrent()
        assertFalse(phone.reader.behind.value)
        phone.rows(1, 2, 3, 4, 5)
        assertEquals(listOf("end"), phone.took())
    }

    // One thing scrolls it at a time

    @Test fun aReaderWhoScrollsStopsTheAppsOwnScrolling() = runTest {
        val phone = open(at = 290)
        var left = false
        phone.way = { try { awaitCancellation() } finally { left = true } }
        phone.scroll.looking(phone.reader.find.value); runCurrent()
        assertEquals(listOf("found"), phone.took())
        phone.scrolls(end = false, 280 to 5)
        assertTrue(left)
        assertFalse(phone.reader.isArriving)
        assertEquals(null, phone.reader.find.value)
        // One that begins while it goes to the end is theirs too, for as long as it lasts.
        phone.scroll.toEnd()
        phone.resting = CompletableDeferred()
        phone.scroll.scrolled()
        runCurrent()
        assertTrue(phone.reader.scrolling.value)
        phone.took()
        phone.atEnd = false
        phone.rows(1, 2)
        assertEquals(emptyList(), phone.took())
        // And Go to latest is where it goes from there, whatever they did before.
        phone.scroll.toEnd(); runCurrent()
        phone.atEnd = false
        phone.resting.complete(Unit); runCurrent()
        assertTrue(phone.scroll.follows)
        assertFalse(phone.reader.scrolling.value)
        assertEquals(listOf("end"), phone.took())
    }

    /** The list was taken by something the screen didn't hear of. */
    @Test fun anArrivalThatsInterruptedIsOver() = runTest {
        val phone = open(at = 290)
        phone.way = { throw CancellationException("another scroll") }
        phone.atEnd = false
        phone.scroll.looking(phone.reader.find.value); runCurrent()
        assertFalse(phone.reader.isArriving)
        assertFalse(phone.scroll.follows)
        // Turned round, it isn't: the new screen goes there.
        val turned = open(at = 290)
        turned.way = { awaitCancellation() }
        val first = Job()
        turned.on(CoroutineScope(backgroundScope.coroutineContext + first))
        turned.scroll.looking(turned.reader.find.value); runCurrent()
        first.cancel(); runCurrent()
        assertTrue(turned.reader.isArriving)
        turned.way = { true }
        turned.on()
        turned.scroll.looking(turned.reader.find.value); runCurrent()
        assertEquals(FindState.THERE, turned.reader.find.value)
    }

    // Opened at a message

    @Test fun arrivingKeepsUpOnlyWithTheEndOnScreen() = runTest {
        val near = open(at = 299)
        near.scroll.looking(near.reader.find.value); runCurrent()
        near.took()
        near.rows(299, 300, 301)
        assertEquals(listOf("end"), near.took())
        val far = open(at = 230)
        far.rows(230, 231, 300)
        far.atEnd = false; far.seen = listOf(SeenRow("i:231", 5), SeenRow("i:230", 90))
        far.scroll.looking(far.reader.find.value); runCurrent()
        far.took()
        far.rows(230, 231, 300, 301)
        assertEquals(listOf("put 3 5"), far.took())
    }

    /** What came while away and can't go in yet would replace the rows the message is in. */
    @Test fun arrivingAtTheEndOfWhatsShownKeepsTheMessage() = runTest {
        val phone = Screen(this, at = 299).on()
        phone.live()
        phone.connected.value = false
        phone.live(more = 200)
        assertTrue(phone.reader.behind.value)
        phone.scroll.looking(phone.reader.find.value); runCurrent()
        assertEquals(FindState.THERE, phone.reader.find.value)
        assertTrue(phone.reader.history.value!!.messages.any { it.seq == 299 })
        assertTrue(phone.reader.behind.value)
        phone.scroll.toEnd(); runCurrent()
        assertEquals(500, phone.reader.history.value!!.messages.last().seq)
        assertFalse(phone.reader.behind.value)
    }

    @Test fun anythingElseTheReaderDoesEndsTheArrivalOnly() = runTest {
        val phone = open(at = 290)
        phone.way = { awaitCancellation() }
        phone.atEnd = false; phone.seen = listOf(SeenRow("i:280", 5))
        phone.rows(280, 290, 300)
        phone.scroll.looking(phone.reader.find.value); runCurrent()
        phone.scroll.touched(); runCurrent()
        assertFalse(phone.reader.isArriving)
        phone.took()
        phone.rows(280, 290, 300, 301)
        assertEquals(listOf("put 4 5"), phone.took())
        // Typing at the end of a thread leaves it keeping up.
        val plain = open()
        plain.scroll.touched()
        plain.rows(1, 2)
        assertEquals(listOf("end"), plain.took())
    }

    /** Closed by the phone and brought back, the list's where it was left. */
    @Test fun aThreadBroughtBackFurtherUpDoesntKeepUp() = runTest {
        val phone = Screen(this).apply { atEnd = false }.on()
        assertFalse(phone.scroll.follows)
        phone.rows(1, 2)
        assertEquals(emptyList(), phone.took())
    }

    /** By how far it is, not by how many rows: three short ones can be on screen, and one tall one not. */
    @Test fun theEndIsOnScreenWithinALineOfIt() {
        assertTrue(ThreadScroll.isAtEnd(0f))
        assertTrue(ThreadScroll.isAtEnd(40f))
        assertFalse(ThreadScroll.isAtEnd(41f))
        assertFalse(ThreadScroll.isAtEnd(null))
    }
}
