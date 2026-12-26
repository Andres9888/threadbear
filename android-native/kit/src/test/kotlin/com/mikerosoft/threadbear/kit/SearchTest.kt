package com.mikerosoft.threadbear.kit

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

/** searchLooksThroughEveryListLikeTheMac and friends (ThreadbearKitTests.swift). */
class SearchTest {
    @Test fun searchLooksThroughEveryListLikeTheMac() {
        val dates = thread("Dates on small screens", 1).copy(preview = "The **picker** fits now")
        val garden = thread("Release 1.2", 2).copy(projects = listOf(ProjectRef("p", "Garden planner")))
        val sections = InboxSections.build(listOf(dates, garden, thread("Busy picker", 0, status = ThreadStatus.RUNNING)), NOW)
        val asleep = thread("Old picker work", 50)
        val archived = thread("Rename the settings screen", 90)

        val picker = ThreadSearch.of("  PICKER ", sections, listOf(asleep), listOf(archived))
        assertEquals(listOf("Dates on small screens"), picker.inbox.map { it.threadId })
        assertEquals(listOf("Busy picker"), picker.running.map { it.threadId })
        assertEquals(listOf("Old picker work"), picker.hibernating.map { it.threadId })
        assertTrue(picker.archived.isEmpty())

        assertEquals(listOf("Release 1.2"), ThreadSearch.of("garden", sections, emptyList(), emptyList()).inbox.map { it.threadId })
        assertEquals(1, ThreadSearch.of("séttings", sections, emptyList(), listOf(archived)).archived.size)
        assertTrue(ThreadSearch.of("nothing like it", sections, listOf(asleep), listOf(archived)).isEmpty)
        // What phone:search found past the den's 100 comes after the phone's
        // own archived matches, once each, as Convex matched it (whole words).
        val old = thread("Picker from last year", 9000).copy(archivedAt = NOW)
        val withOlder = ThreadSearch.of("picker", sections, emptyList(), listOf(archived, asleep), found = listOf(asleep, old))
        assertEquals(listOf("Old picker work", "Picker from last year"), withOlder.archived.map { it.threadId })
        // Mid-move, in the inbox and hibernating at once: shown once.
        assertTrue(ThreadSearch.of("dates", sections, listOf(dates), emptyList()).hibernating.isEmpty())
    }

    @Test fun whatConvexFoundByAMessageGoesUnderItsOwnHeading() {
        val here = thread("Friday", 1)
        val sections = InboxSections.build(listOf(here), NOW)
        val asleep = thread("Week off", 40).copy(waitState = WaitState.HIBERNATING, snoozedUntil = NOW.plusSeconds(86_400))
        val found = listOf(
            here.copy(title = "Friday, as it was"),
            thread("Done", 5).copy(waitState = WaitState.DONE),
            thread("Going", 0, status = ThreadStatus.RUNNING),
            thread("Star", 5).copy(starredAt = NOW),
            asleep,
            thread("Gone", 900).copy(archivedAt = NOW),
        )
        val s = ThreadSearch.of("dentist", sections, emptyList(), emptyList(), found, now = NOW)
        assertEquals(listOf("Friday", "Done"), s.inbox.map { it.title })
        assertEquals(listOf("Going"), s.running.map { it.title })
        assertEquals(listOf("Star"), s.starred.map { it.title })
        assertEquals(listOf("Week off"), s.hibernating.map { it.title })
        assertEquals(listOf("Gone"), s.archived.map { it.title })
        // Loaded here as well: once, as it is here.
        val loaded = ThreadSearch.of("dentist", sections, listOf(asleep.copy(title = "Newer")), emptyList(), found, now = NOW)
        assertEquals(listOf("Newer"), loaded.hibernating.map { it.title })
        assertTrue(ThreadSearch.of("dentist", sections, emptyList(), emptyList(), now = NOW).isEmpty)
    }

    /** A search as the screen has it: the lists and commands as they are, and what's drawn from them. */
    private class Screen(test: TestScope) {
        val asked = mutableListOf<CompletableDeferred<List<PhoneThread>>>()
        var inbox = listOf<PhoneThread>()
        var asleep = listOf<PhoneThread>()
        var pending = mapOf<CommandKey, PendingCommands.Entry>()
        val ask = ThreadAsk(
            test.backgroundScope, { CompletableDeferred<List<PhoneThread>>().also { asked += it }.await() },
            clock = { test.testScheduler.currentTime }, now = { NOW },
        )
        fun tell() { ask.lists(listed()); ask.moves(pending) }
        private fun listed() = (inbox + asleep).map { it.threadId }.toSet()
        /** "Heading: thread", drawn before [ask] hears of a change and after: a stale row isn't there for a frame either. */
        fun drawn(): List<String> {
            fun now(): List<String> {
                val found = ask.found.value
                val back = pending.filter { (k, e) -> (k is CommandKey.Wake || k is CommandKey.Unarchive) && e.state.holdsChange }.keys
                    .map { if (it is CommandKey.Wake) it.threadId else (it as CommandKey.Unarchive).threadId }.toSet()
                val s = ThreadSearch.of(
                    found.text, InboxSections.build(inbox, NOW), asleep, emptyList(), found.rows ?: emptyList(), now = NOW,
                    without = found.without(listed(), SearchMove.held(pending), NOW), back = back,
                )
                return listOf("inbox" to s.inbox, "running" to s.running, "hibernating" to s.hibernating, "archived" to s.archived)
                    .flatMap { (heading, rows) -> rows.map { "$heading ${it.threadId}" } }
            }
            val first = now()
            tell()
            assertEquals(first, now())
            return first
        }
        fun command(key: CommandKey, state: PendingCommand) { pending = mapOf(key to PendingCommands.Entry(state)) }
    }
    private fun TestScope.pass(ms: Long) { advanceTimeBy(ms); runCurrent() }
    private fun TestScope.answer(s: Screen, vararg rows: PhoneThread) { s.asked.last().complete(rows.toList()); runCurrent() }
    private val done = thread("T", 5).copy(waitState = WaitState.DONE)
    private val gone = done.copy(waitState = WaitState.ARCHIVED, archivedAt = NOW)
    private val said = thread("Said", 9).copy(waitState = WaitState.DONE)

    @Test fun aFoundThreadThatLeavesItsListWaitsForAFreshAnswer() = runTest {
        val s = Screen(this)
        s.inbox = listOf(done); s.tell()
        s.ask.want("dentist"); pass(300)
        answer(s, done, said)
        assertEquals(listOf("inbox T", "inbox Said"), s.drawn())
        s.inbox = emptyList()
        assertEquals(listOf("inbox Said"), s.drawn(), "not back from the old answer")
        assertTrue(s.ask.found.value.asking)
        pass(1_999); assertEquals(1, s.asked.size)
        pass(1); assertEquals(2, s.asked.size)
        answer(s, gone, said)
        assertEquals(listOf("inbox Said", "archived T"), s.drawn())
        pass(60_000); assertEquals(2, s.asked.size)
    }

    @Test fun aListFromAnEarlierSearchHidesNothingForGood() = runTest {
        val s = Screen(this)
        // Hibernating when last searched, and long archived since.
        s.asleep = listOf(done.copy(waitState = WaitState.HIBERNATING)); s.tell()
        s.ask.want("dentist")
        s.asleep = emptyList(); s.tell()
        pass(300)
        answer(s, gone)
        assertEquals(listOf("archived T"), s.drawn())
        // The list is only brought up to date once the answer is here, or while it's on its way.
        s.asleep = listOf(done.copy(waitState = WaitState.HIBERNATING)); s.tell()
        s.ask.want("dentists"); pass(300)
        s.asleep = emptyList(); s.tell()
        answer(s, gone)
        assertEquals(emptyList(), s.drawn())
        pass(2_000); answer(s, gone)
        assertEquals(listOf("archived T"), s.drawn())
        pass(60_000); assertEquals(3, s.asked.size)
    }

    @Test fun aMoveMadeHereWinsUntilAnAnswerShowsIt() = runTest {
        val s = Screen(this)
        s.ask.want("dentist"); pass(300)
        answer(s, done, said)
        assertEquals(listOf("inbox T", "inbox Said"), s.drawn())
        // Refused: back at once, with nothing asked.
        val key = CommandKey.Archive("T")
        s.command(key, PendingCommand.Sending(0)); assertEquals(listOf("inbox Said"), s.drawn())
        s.command(key, PendingCommand.Failed("c", null)); s.tell()
        assertEquals(listOf("inbox T", "inbox Said"), s.drawn())
        // Its runner asleep: other words are asked for, and it still wins over their answer.
        s.command(key, PendingCommand.TimedOut("c", false)); s.tell()
        s.ask.want("dentists"); pass(300)
        answer(s, done, said)
        assertEquals(listOf("inbox Said"), s.drawn())
        pass(60_000); assertEquals(2, s.asked.size)
        // Done, and let go at once: its row comes up to two seconds later, so the first answer can be from before.
        s.pending = emptyMap()
        assertEquals(listOf("inbox Said"), s.drawn())
        pass(300); answer(s, done, said)
        assertEquals(listOf("inbox Said"), s.drawn())
        pass(2_000); answer(s, gone, said)
        assertEquals(listOf("inbox Said", "archived T"), s.drawn())
        pass(60_000); assertEquals(4, s.asked.size)
    }

    @Test fun answersThatGoOnDisagreeingAreBelievedNotAskedForEver() = runTest {
        val s = Screen(this)
        s.ask.want("dentist"); pass(300)
        answer(s, done)
        s.command(CommandKey.Archive("T"), PendingCommand.Queued("c", 0)); s.tell()
        s.pending = emptyMap(); s.tell()
        // Unarchived elsewhere straight after, say.
        repeat(5) { pass(3_000); if (!s.asked.last().isCompleted) answer(s, done) }
        assertEquals(4, s.asked.size)
        assertEquals(listOf("inbox T"), s.drawn())
        // One that comes and goes all the time: a question every two seconds at most.
        repeat(100) { i -> s.inbox = if (i % 2 == 0) listOf(done) else emptyList(); s.tell(); pass(100); if (!s.asked.last().isCompleted) answer(s, done) }
        assertTrue(s.asked.size in 7..10, "${s.asked.size}")
    }

    @Test fun oneWokenWhileFoundOnlyByAMessageStays() = runTest {
        val s = Screen(this)
        val asleep = done.copy(waitState = WaitState.HIBERNATING)
        s.asleep = listOf(asleep); s.tell()
        s.ask.want("dentist"); pass(300)
        answer(s, asleep)
        assertEquals(listOf("hibernating T"), s.drawn())
        s.command(CommandKey.Wake("T"), PendingCommand.Queued("c", 0))
        assertEquals(emptyList(), s.drawn(), "left Hibernating at once")
        // The inbox list has it now, and this phone hasn't let go of the wake yet.
        s.inbox = listOf(done)
        assertEquals(listOf("inbox T"), s.drawn())
        s.asleep = emptyList(); s.pending = emptyMap()
        assertEquals(listOf("inbox T"), s.drawn())
        pass(60_000); assertEquals(1, s.asked.size)
    }

    @Test fun offlineSaysSoAndAsksOnceBack() = runTest {
        val s = Screen(this)
        s.ask.connected(false)
        s.ask.want("dentist"); pass(1_999)
        assertEquals(null, s.ask.found.value.trouble, "it may only be connecting")
        pass(1)
        assertEquals(SearchTrouble.OFFLINE, s.ask.found.value.trouble)
        pass(60_000)
        assertEquals(SearchTrouble.OFFLINE, s.ask.found.value.trouble)
        assertEquals(0, s.asked.size)
        s.ask.connected(true)
        assertEquals(null, s.ask.found.value.trouble)
        pass(300); assertEquals(1, s.asked.size)
        // Lost with the question out.
        s.ask.connected(false); pass(1_000)
        s.ask.connected(true); pass(2_000)
        assertEquals(null, s.ask.found.value.trouble, "a blip is not offline")
        answer(s, said)
        assertEquals(listOf("inbox Said"), s.drawn())
        // An answer already here is still the answer.
        s.ask.connected(false); assertEquals(null, s.ask.found.value.trouble)
        s.ask.connected(true); pass(60_000); assertEquals(2, s.asked.size)
    }

    @Test fun noAnswerInTenSecondsOrAnErrorSaysSo() = runTest {
        val s = Screen(this)
        s.ask.want("dentist"); pass(300 + 9_999)
        assertEquals(null, s.ask.found.value.trouble)
        pass(1)
        assertEquals(SearchTrouble.FAILED, s.ask.found.value.trouble)
        // A late one still counts.
        answer(s, said)
        assertEquals(null, s.ask.found.value.trouble)
        assertEquals(listOf("inbox Said"), s.drawn())
        s.ask.want("dentists"); pass(300)
        s.asked.last().completeExceptionally(IllegalStateException("no")); runCurrent()
        assertEquals(SearchTrouble.FAILED, s.ask.found.value.trouble)
        assertEquals(null, s.ask.found.value.rows)
    }

    @Test fun aLateAnswerThatSettlesItCancelsTheRetry() = runTest {
        val s = Screen(this)
        val b = thread("B", 6).copy(waitState = WaitState.DONE)
        s.inbox = listOf(done, b); s.tell()
        s.ask.want("dentist"); pass(300)
        answer(s, done, b)
        s.inbox = listOf(b); s.tell(); pass(12_000)
        assertEquals(SearchTrouble.FAILED, s.ask.found.value.trouble)
        s.inbox = emptyList(); s.tell()
        answer(s, said)
        pass(60_000)
        assertEquals(2, s.asked.size)
        // A retry takes the error line away as it starts.
        s.inbox = listOf(said); s.tell(); s.inbox = emptyList(); s.tell(); pass(300)
        s.asked.last().completeExceptionally(IllegalStateException("no")); runCurrent()
        assertEquals(SearchTrouble.FAILED, s.ask.found.value.trouble)
        s.ask.connected(false); s.ask.connected(true)
        assertEquals(null, s.ask.found.value.trouble)
    }

    @Test fun anAnswerToOtherWordsIsDropped() = runTest {
        val s = Screen(this)
        s.ask.want("dent"); pass(300)
        s.ask.want("denti"); s.ask.want("dent")
        answer(s, done)
        assertEquals(null, s.ask.found.value.rows)
        pass(300); answer(s, said)
        assertEquals(listOf("inbox Said"), s.drawn())
    }

    @Test fun theLibrariansWordsFindAThread() {
        val tooth = thread("Wisdom tooth", 1).copy(keywords = "dentist appointment")
        assertTrue(ThreadSearch.matches(tooth, "dentist"))
    }

    @Test fun aStarredMatchStaysUnderStarred() {
        val asks = thread("asks", 0, needsYou = true).copy(starredAt = NOW)
        val sections = InboxSections.build(listOf(asks, thread("plain", 0)), NOW)
        assertEquals(listOf("asks"), ThreadSearch.of("asks", sections, emptyList(), emptyList()).starred.map { it.threadId })
    }

    @Test fun searchAsksConvexForTheWords() = runTest {
        val t = FakeTransport()
        t.queries = { _, _ ->
            """[{"threadId":"old","runnerId":"r","title":"Old","cwd":"/w","accountId":"a","provider":"claude","status":"idle","needsYou":false,"unread":false,"preview":"","lastActivityAt":1000},{"bad":1}]"""
        }
        val found = PhoneBackend(t, "x").search("old")
        assertEquals(listOf("old"), found.map { it.threadId })
        assertEquals("phone:search", t.calls.single().first)
        assertEquals("\"old\"", t.calls.single().second["text"].toString())
        assertTrue("everywhere" !in t.calls.single().second)
        PhoneBackend(t, "x").search("old", everywhere = true)
        assertEquals("true", t.calls.last().second["everywhere"].toString())
    }
}
