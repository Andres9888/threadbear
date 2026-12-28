package com.mikerosoft.threadbear.kit

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

/** What's read of an open thread, and who moves its view. The finding has the website's own cases (web/src/open-at.test.ts). */
class ThreadReaderTest {
    /** A thread whose messages are these, as phone:messages gives it, and a phone reading it. Each page takes 100 ms. */
    private class Phone(test: TestScope, seqs: Iterable<Int>, at: Int? = null) {
        val all = seqs.toMutableList()
        val connected = MutableStateFlow(true)
        var asked = 0
        var ended = 0
        /** What happens to a read instead: a connection that never answers, or an error. */
        var instead: (suspend () -> Unit)? = null
        val reader = ThreadReader(test.backgroundScope, connected, at, ended = { ended++ }) { before ->
            asked++
            delay(100)
            instead?.invoke()
            page(ThreadReader.ROWS, before)
        }
        private fun m(seq: Int) = PhoneMessage(seq, if (seq % 2 == 0) Role.ASSISTANT else Role.USER, "m$seq", at = T0)
        fun page(limit: Int, before: Int = Int.MAX_VALUE) = all.filter { it < before }.let { MessagePage(it.takeLast(limit).map(::m), it.size > limit) }
        /** This many more messages, and the live page. */
        fun live(more: Int = 0, further: Boolean = false) {
            repeat(more) { all += all.last() + 1 }
            reader.takeLive(page(80), further)
        }
        val seqs get() = reader.history.value!!.messages.map { it.seq }
        val find get() = reader.find.value
    }

    private fun TestScope.pass(ms: Long) { advanceTimeBy(ms); runCurrent() }

    @Test fun readsBackUntilTheMessageIsThereWithNoGapAndNothingTwice() = runTest {
        val phone = Phone(this, 1..900, at = 400)
        phone.live()
        assertEquals(FindState.FINDING, phone.find)
        // New ones come in while it reads back.
        repeat(3) { pass(90); phone.live(more = 3) }
        pass(200)
        assertEquals(FindState.FOUND, phone.find)
        assertEquals(3, phone.asked)
        assertEquals((phone.seqs.first()..909).toList(), phone.seqs)
        val near = Phone(this, 1..900, at = 880).also { it.live(); runCurrent() }
        assertEquals(FindState.FOUND, near.find)
        assertEquals(0, near.asked, "one already here is asked nothing")
    }

    @Test fun stopsAfterTenPagesAndGoesOnWhenAsked() = runTest {
        val phone = Phone(this, 1..5000, at = 2100)
        phone.live()
        pass(5_000)
        assertEquals(FindState.FURTHER, phone.find)
        assertEquals(10, phone.asked)
        phone.reader.lookAgain()
        pass(5_000)
        assertEquals(FindState.FOUND, phone.find)
    }

    @Test fun oneThatIsntThereAnyMoreIsGoneWithoutReadingPastWhereItWas() = runTest {
        fun ends(seqs: Iterable<Int>, at: Int) = Phone(this, seqs, at).also { it.live(); pass(5_000) }
        val phone = ends((1..900).filter { it != 700 }, 700)
        assertEquals(FindState.GONE, phone.find)
        assertEquals(1, phone.asked)
        assertEquals(1, phone.ended)
        assertEquals(FindState.GONE, ends(50..900, 10).find, "older than the thread keeps")
        assertEquals(FindState.GONE, ends(1..20, 99).find)
    }

    /** A lost connection answers nothing: that read goes with the wait for it, and the next asks afresh. */
    @Test fun aReadThatNeverAnswersIsGivenUpAndHoldsNothingUp() = runTest {
        // The thread itself never comes.
        val nothing = Phone(this, 1..900, at = 5)
        pass(ThreadReader.LATE_MS)
        assertEquals(FindState.FAILED, nothing.find)

        val phone = Phone(this, 1..900, at = 650)
        phone.instead = { awaitCancellation() }
        phone.live()
        pass(ThreadReader.LATE_MS)
        assertEquals(FindState.FAILED, phone.find)
        assertFalse(phone.reader.loading.value, "nor does Load earlier wait on it")
        phone.instead = null
        phone.reader.lookAgain()
        pass(200)
        assertEquals(FindState.FOUND, phone.find)
        assertEquals(2, phone.asked)

        // Load earlier by itself.
        phone.reader.takeOver()
        phone.instead = { awaitCancellation() }
        var failed = 0
        phone.reader.loadOlder { failed++ }
        pass(ThreadReader.LATE_MS)
        assertEquals(1, failed)
        phone.instead = null
        phone.reader.loadOlder { failed++ }
        pass(200)
        assertEquals(1, failed)
        assertEquals(421, phone.seqs.first())
    }

    @Test fun anythingTheReaderDoesEndsTheArrivalAndItsReading() = runTest {
        val phone = Phone(this, 1..5000, at = 3500)
        phone.live()
        pass(150)
        assertTrue(phone.reader.isArriving)
        assertFalse(phone.reader.follows(atEnd = true), "nor is it pulled to a reply meanwhile")
        phone.reader.takeOver()
        assertNull(phone.find)
        pass(60_000)
        assertEquals(2, phone.asked, "no more pages")
        assertFalse(phone.reader.loading.value)
        assertEquals(1, phone.ended)
        // Nor is it ever said to be there.
        phone.reader.reached(shown = true)
        assertNull(phone.find)
        assertTrue(phone.reader.follows(atEnd = true))
    }

    @Test fun itsThereOnlyOnceTheViewIs() = runTest {
        val phone = Phone(this, 1..900, at = 880)
        phone.live(); runCurrent()
        assertEquals(FindState.FOUND, phone.find)
        assertTrue(phone.reader.isArriving)
        phone.reader.reached(shown = true)
        assertEquals(FindState.THERE, phone.find)
        assertEquals(1, phone.ended)
        // From then it's a thread like any other: at the end, new ones are followed.
        assertTrue(phone.reader.follows(atEnd = true))
        assertFalse(phone.reader.follows(atEnd = false))
        // Brought back after that, it doesn't start again.
        val back = ThreadReader(backgroundScope, phone.connected, at = 880, arrived = true) { phone.page(200, it) }
        assertFalse(back.isArriving)
        assertNull(back.find.value)
    }

    @Test fun oneThatCouldntBeReadGoesAgainWithTheConnectionOnlyIfNothingWasDone() = runTest {
        fun failed() = Phone(this, 1..900, at = 650).also {
            it.instead = { throw TransportError.Network("down") }
            it.live()
            pass(200)
            assertEquals(FindState.FAILED, it.find)
            assertTrue(it.reader.follows(atEnd = true), "meanwhile it's a thread like any other")
            it.connected.value = false
            it.instead = null
        }
        val left = failed()
        runCurrent(); left.connected.value = true
        pass(200)
        assertEquals(FindState.FOUND, left.find)
        val touched = failed()
        touched.reader.takeOver()
        assertEquals(FindState.FAILED, touched.find, "it still says so")
        runCurrent(); touched.connected.value = true
        touched.reader.freshConnection()
        pass(200)
        assertEquals(FindState.FAILED, touched.find)
        touched.reader.lookAgain()
        pass(200)
        assertEquals(FindState.FOUND, touched.find)
    }

    /** Another connection, or the thread asked for anew with notes: it looks afresh, and nothing read before that is kept. */
    @Test fun aFreshConnectionOrThreadStartsItsReadsAgain() = runTest {
        val phone = Phone(this, 1..900, at = 650)
        phone.instead = { awaitCancellation() }
        phone.live()
        pass(500)
        phone.instead = null
        phone.reader.freshConnection()
        pass(200)
        assertEquals(FindState.FOUND, phone.find)
        phone.reader.startOver()
        assertNull(phone.reader.history.value)
        phone.live()
        pass(200)
        assertEquals(FindState.FOUND, phone.find)

        val away = Phone(this, 1..900)
        away.live()
        away.live(more = 500, further = true)
        pass(150)
        away.reader.startOver()
        away.live(more = 90)
        pass(60_000)
        assertEquals((1411..1490).toList(), away.seqs, "not the rows on their way before")
    }

    @Test fun whatCameWhileAwayIsReadBeforeAnyIsShown() = runTest {
        val phone = Phone(this, 1..1000)
        phone.live()
        phone.reader.loadOlder {}
        pass(200)
        val before = phone.seqs
        phone.live(more = 500, further = true)
        // The first of two pages is there, and more have come.
        pass(150)
        phone.live(more = 2, further = true)
        assertEquals(before, phone.seqs, "all at once, not a page at a time")
        assertTrue(phone.reader.behind.value)
        pass(200)
        assertEquals((721..1502).toList(), phone.seqs)
        assertFalse(phone.reader.behind.value)
        assertEquals(4, phone.asked)
        // At the end, it's the newest straight away.
        phone.live(more = 500)
        assertEquals((1923..2002).toList(), phone.seqs)
        assertEquals(4, phone.asked)
        // While it looks for a message, that's the place to keep.
        val finding = Phone(this, 1..900, at = 500)
        finding.live()
        finding.live(more = 300)
        pass(1_000)
        assertEquals(FindState.FOUND, finding.find)
        assertEquals((finding.seqs.first()..1200).toList(), finding.seqs)
    }

    @Test fun moreThanTenPagesAreLeftAndTheEndIsTheNewest() = runTest {
        val phone = Phone(this, 1..100)
        phone.live()
        val before = phone.seqs
        phone.live(more = 2300, further = true)
        pass(60_000)
        assertEquals(before, phone.seqs)
        assertEquals(10, phone.asked)
        phone.live(more = 1, further = true)
        phone.connected.value = false; runCurrent(); phone.connected.value = true
        pass(60_000)
        assertEquals(10, phone.asked, "nor all of them again")
        phone.reader.toEnd()
        assertEquals((2322..2401).toList(), phone.seqs)
        assertFalse(phone.reader.behind.value)
        // Pages that never catch up with what goes on coming stop at ten too.
        val busy = Phone(this, 1..100)
        busy.live()
        busy.live(more = 1900, further = true)
        repeat(100) { pass(100); busy.live(more = 90, further = true) }
        assertEquals(10, busy.asked)
    }

    /** A message's number is an event's, and a tool call takes two or more: 1,000 messages can be 5,000 numbers on. */
    @Test fun aBigDifferenceInNumbersIsntManyMessages() = runTest {
        val real = generateSequence(1) { it + if (it % 3 == 0) 11 else 2 }.take(1100).toList()
        val phone = Phone(this, real.take(100))
        phone.live()
        val before = phone.seqs
        phone.all += real.drop(100)
        phone.live(further = true)
        assertTrue(phone.all.last() - before.last() > 10 * ThreadReader.ROWS)
        pass(60_000)
        assertEquals(before.first(), phone.seqs.first())
        assertEquals(real.filter { it >= before.first() }, phone.seqs)
        assertEquals(5, phone.asked)
    }

    @Test fun nothingGoesInWhileTheReaderIsScrolling() = runTest {
        val phone = Phone(this, 1..100)
        phone.live()
        val before = phone.seqs
        phone.live(more = 300, further = true)
        phone.reader.scrolling.value = true
        pass(60_000)
        assertEquals(before, phone.seqs)
        phone.reader.scrolling.value = false
        runCurrent()
        assertEquals((21..400).toList(), phone.seqs)
    }

    @Test fun whatCantBeReadIsTriedAFewTimesAndNotOffline() = runTest {
        val phone = Phone(this, 1..100)
        phone.live()
        val before = phone.seqs
        phone.instead = { throw TransportError.Server("no") }
        phone.live(more = 300, further = true)
        pass(120_000)
        assertEquals(1 + ThreadReader.MISSES, phone.asked)
        phone.live(more = 1, further = true)
        pass(120_000)
        assertEquals(1 + ThreadReader.MISSES, phone.asked, "nor once for each new message")
        assertEquals(before, phone.seqs)
        // Offline it waits, and goes when the connection's back.
        phone.connected.value = false
        phone.instead = null
        pass(120_000)
        assertEquals(1 + ThreadReader.MISSES, phone.asked)
        phone.connected.value = true
        pass(1_000)
        assertEquals((21..401).toList(), phone.seqs)
        // Lost partway, that counts as no try at all.
        val lost = Phone(this, 1..100)
        lost.live()
        lost.instead = { throw TransportError.Network("down") }
        lost.live(more = 300, further = true)
        lost.connected.value = false
        pass(120_000)
        assertTrue(lost.asked <= 1, "${lost.asked}")
        lost.instead = null
        lost.connected.value = true
        pass(1_000)
        assertEquals((21..400).toList(), lost.seqs)
    }

    @Test fun goingToTheEndStopsTheReading() = runTest {
        val phone = Phone(this, 1..100)
        phone.live()
        phone.live(more = 1500, further = true)
        pass(250)
        phone.reader.toEnd()
        assertEquals((1521..1600).toList(), phone.seqs)
        val asked = phone.asked
        phone.live(more = 90)
        pass(60_000)
        assertEquals(asked, phone.asked)
        assertEquals((1611..1690).toList(), phone.seqs)
    }

    /** By how far it is, not by how many rows: three short ones can be on screen, and one tall one not. */
    @Test fun theEndIsOnScreenWithinALineOfIt() {
        assertTrue(ThreadReader.isAtEnd(0f))
        assertTrue(ThreadReader.isAtEnd(40f))
        assertFalse(ThreadReader.isAtEnd(41f))
        assertFalse(ThreadReader.isAtEnd(null))
    }
}
