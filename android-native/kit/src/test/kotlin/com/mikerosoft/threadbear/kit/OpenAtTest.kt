package com.mikerosoft.threadbear.kit

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

/** Opening a thread at a message, with the website's own cases (web/src/open-at.test.ts). */
class OpenAtTest {
    private fun m(seq: Int) = PhoneMessage(seq, if (seq % 2 == 0) Role.ASSISTANT else Role.USER, "m$seq", at = T0)

    /** A thread whose messages are these, as phone:messages gives it, and what a phone holds of it. */
    private class Phone(all: List<PhoneMessage>) {
        val all = all.toMutableList()
        val history = MessageHistory()
        val held = MutableStateFlow<MessageHistory?>(null)
        var asked = 0
        fun page(limit: Int, before: Int = Int.MAX_VALUE) = all.filter { it.seq < before }.let { MessagePage(it.takeLast(limit), it.size > limit) }
        fun live() { history.takeLive(page(80)); held.value = history.copy() }
        fun older(): Boolean {
            asked++
            history.nextBefore?.let { history.takeOlder(page(200, it), it) }
            held.value = history.copy()
            return true
        }
    }

    private suspend fun find(phone: Phone, seq: Int, arriving: Int = 0): FindState? {
        phone.live()
        val finder = MessageFinder(seq, phone.held) {
            phone.older()
            // New ones come in while it reads back.
            repeat(arriving) { phone.all += m(phone.all.last().seq + 1) }
            phone.live()
            true
        }
        finder.look()
        return finder.state.value
    }

    @Test fun readsBackUntilTheMessageIsThereWithNoGapAndNothingTwice() = runTest {
        val phone = Phone((1..900).map(::m))
        assertEquals(FindState.FOUND, find(phone, 400, arriving = 3))
        assertEquals(3, phone.asked)
        val seqs = phone.history.messages.map { it.seq }
        assertEquals((seqs.first()..909).toList(), seqs)
        val near = Phone((1..900).map(::m))
        assertEquals(FindState.FOUND, find(near, 880))
        assertEquals(0, near.asked, "one already here is asked nothing")
    }

    @Test fun stopsAfterTenPagesAndGoesOnWhenAsked() = runTest {
        val phone = Phone((1..5000).map(::m))
        phone.live()
        val finder = MessageFinder(2100, phone.held) { phone.older() }
        finder.look()
        assertEquals(FindState.FURTHER, finder.state.value)
        assertEquals(MessageFinder.PAGES, phone.asked)
        finder.look()
        assertEquals(FindState.FOUND, finder.state.value)
    }

    @Test fun oneThatIsntThereAnyMoreIsGoneWithoutReadingPastWhereItWas() = runTest {
        val phone = Phone((1..900).filter { it != 700 }.map(::m))
        assertEquals(FindState.GONE, find(phone, 700))
        assertEquals(1, phone.asked)
        assertEquals(FindState.GONE, find(Phone((50..900).map(::m)), 10), "older than the thread keeps")
        assertEquals(FindState.GONE, find(Phone((1..20).map(::m)), 99))
        assertEquals(FindState.GONE, find(Phone(emptyList()), 1))
    }

    private fun TestScope.look(finder: MessageFinder): () -> FindState? {
        backgroundScope.launch { finder.look() }
        runCurrent()
        return { runCurrent(); finder.state.value }
    }

    @Test fun neverLooksForEver() = runTest {
        // The thread itself never comes.
        val nothing = look(MessageFinder(5, MutableStateFlow(null)) { true })
        assertEquals(FindState.FINDING, nothing())
        advanceTimeBy(MessageFinder.LATE_MS)
        assertEquals(FindState.FAILED, nothing())
        // An older page never comes, or can't be read.
        val phone = Phone((1..900).map(::m)).also { it.live() }
        val waiting = look(MessageFinder(5, phone.held) { awaitCancellation() })
        assertEquals(FindState.FINDING, waiting())
        advanceTimeBy(MessageFinder.LATE_MS)
        assertEquals(FindState.FAILED, waiting())
        assertEquals(FindState.FAILED, look(MessageFinder(5, phone.held) { false })())
    }

    @Test fun aThreadStartedOverWhileItLooksIsReadBackAgain() = runTest {
        val phone = Phone((1..900).map(::m)).also { it.live() }
        val finder = MessageFinder(400, phone.held) {
            if (phone.asked == 1) {
                // A whole page of new ones came while the phone was away.
                repeat(200) { phone.all += m(phone.all.last().seq + 1) }
                phone.live()
            }
            phone.older()
        }
        finder.look()
        assertEquals(FindState.FOUND, finder.state.value)
    }

    @Test fun theArrivalIsOverForGoodOnceThereOrOnceTheReaderDoesAnything() {
        var ended = 0
        val there = Arrival { ended++ }
        there.reached()
        assertFalse(there.isGoing)
        assertFalse(there.follows(atEnd = true), "a message near the end isn't pulled away by the next reply")
        there.taken()
        assertEquals(1, ended)
        assertTrue(there.follows(atEnd = true), "until the reader is at the end themselves")
        assertFalse(there.follows(atEnd = false))
        // While it's still looking.
        val taken = Arrival().also { it.taken(); it.reached() }
        assertFalse(taken.isGoing)
        taken.again()
        assertTrue(taken.isGoing && taken.holds, "but when asked, it goes again")
        assertFalse(Arrival(over = true).isGoing, "nor does it start again when the app is brought back")
    }

    @Test fun aMessageIsInTheRowThatDrawsIt() {
        val tool = msg(3, Role.TOOL, "Edited a.md", 2.0, turn = "t")
        val said = msg(4, Role.ASSISTANT, "Halfway", 3.0, turn = "t")
        val gap = ThreadItem.Gap(TurnGap(8, T0, T0))
        val items = listOf(
            ThreadItem.Message(msg(1, Role.USER, "Go", 0.0)),
            ThreadItem.Worked(WorkedTurn(listOf(ThreadItem.Tools(listOf(tool)), ThreadItem.Message(said)), 3.0)),
            ThreadItem.Message(msg(6, Role.ASSISTANT, "Done", 4.0, turn = "t")),
            gap,
            ThreadItem.Message(msg(8, Role.ASSISTANT, "More", 9.0)),
        )
        assertEquals(FoundRow(1, true), items.rowOf(3), "a step in the folded work")
        assertEquals(FoundRow(1, true), items.rowOf(4))
        assertEquals(FoundRow(4, true), items.rowOf(8), "not the wait drawn before it, which has its number")
        assertEquals(FoundRow(2, false), items.rowOf(7), "a note the thread leaves out: the last thing before it")
        assertEquals(null, items.rowOf(0))
    }

    @Test fun theWordsMarkedAreTheOnesTheSearchMatches() {
        fun words(text: String, q: String) = SearchWords.spans(text, SearchWords(q).words).map { text.substring(it) }
        assertEquals(listOf("Walnut", "walnuts"), words("The Walnut, walnuts and chestnut", "walnut"))
        assertEquals(listOf("Settings", "set", "settings"), words("Settings set settings", "set settin"))
        assertEquals(listOf("cafe"), words("Café cafe", "cafe"))
        assertEquals(listOf("cafe\u0301"), words("the cafe\u0301 menu", "cafe"), "an accent goes with its letter")
        assertEquals(emptyList(), words("anything", " ,. "))
        assertEquals(listOf("and", "walnuts"), words("and walnuts, zebra", "and ".repeat(15) + "wal zebra"), "sixteen, the sixteenth the prefix")
    }

    @Test fun aLineStartsNearItsFirstMarkedWord() {
        val walnut = listOf("walnut")
        assertEquals("…before noon, with the walnuts", SearchWords.near("…to the timber yard and back before noon, with the walnuts", walnut))
        assertEquals("Will the walnut offcuts do?", SearchWords.near("Will the walnut offcuts do?", walnut))
        val path = "orders/2026/timber-yard-and-everything-else/walnut.md"
        assertEquals(path, SearchWords.near(path, walnut), "never inside a word")
        val none = "No such word in it, though it is a long line"
        assertEquals(none, SearchWords.near(none, walnut))
    }
}
