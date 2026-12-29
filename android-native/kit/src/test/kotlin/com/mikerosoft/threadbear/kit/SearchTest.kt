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
        // What phone:search found by name past the den's 100 comes after the
        // phone's own archived matches, once each.
        val old = thread("Picker from last year", 9000).copy(archivedAt = NOW)
        val withOlder = ThreadSearch.of("picker", sections, emptyList(), listOf(archived, asleep), found = listOf(asleep, old))
        assertEquals(listOf("Old picker work", "Picker from last year"), withOlder.archived.map { it.threadId })
        // Mid-move, in the inbox and hibernating at once: shown once.
        assertTrue(ThreadSearch.of("dates", sections, listOf(dates), emptyList()).hibernating.isEmpty())
    }

    @Test fun whatConvexFoundByNameGoesUnderItsOwnHeading() {
        val asleep = thread("Week off", 40).copy(waitState = WaitState.HIBERNATING, snoozedUntil = NOW.plusSeconds(86_400))
        val found = listOf(
            thread("Done", 5).copy(waitState = WaitState.DONE),
            thread("Going", 0, status = ThreadStatus.RUNNING),
            thread("Star", 5).copy(starredAt = NOW),
            asleep,
            thread("Gone", 900).copy(archivedAt = NOW),
        ).map { it.copy(keywords = "dentist") }
        val s = ThreadSearch.of("dentist", InboxSections.build(emptyList(), NOW), emptyList(), emptyList(), found, now = NOW)
        assertEquals(listOf("Done"), s.inbox.map { it.title })
        assertEquals(listOf("Going"), s.running.map { it.title })
        assertEquals(listOf("Star"), s.starred.map { it.title })
        assertEquals(listOf("Week off"), s.hibernating.map { it.title })
        assertEquals(listOf("Gone"), s.archived.map { it.title })
        // Loaded here as well: once, as it is here.
        val loaded = ThreadSearch.of("dentist", InboxSections.build(emptyList(), NOW), listOf(asleep.copy(title = "Newer dentist")), emptyList(), found, now = NOW)
        assertEquals(listOf("Newer dentist"), loaded.hibernating.map { it.title })
    }

    private fun hit(line: String) = SearchHit(7, line, SearchHit.Who.YOU, NOW)

    // The website's own cases from here to the marked titles (web/src/sections.test.ts).

    @Test fun foundByWhatWasSaidGoesInsideNeverASecondTimeOrInPlaceOfAName() {
        val named = thread("Call the dentist", 1)
        val friday = thread("Friday", 2)
        val tooth = thread("Tooth", 3)
        val oldGone = thread("Week off", 900).copy(archivedAt = NOW)
        val some = thread("Some of it", 4)
        // The answer's own copy of a listed thread is from when it was asked.
        val found = listOf(some, oldGone.copy(hit = hit("the dentist")), named.copy(hit = hit("the dentist")), tooth.copy(hit = hit("the dentist")), friday.copy(hit = hit("the dentist")))
        val sections = InboxSections.build(listOf(named, friday, tooth.copy(title = "Tooth, renamed")), NOW)
        val s = ThreadSearch.of("dentist", sections, emptyList(), emptyList(), found, now = NOW)
        assertEquals(listOf("Week off", "Tooth, renamed", "Friday", "Some of it"), s.inside.map { it.title }, "best match first, those without a line last")
        assertEquals(listOf("Call the dentist"), s.inbox.map { it.title })
        assertTrue(s.archived.isEmpty(), "nothing found adds a row to the sections above")
        assertEquals("the dentist", s.hits["Tooth"]?.line, "a row the phone has itself keeps the answer's line")
        // One that has left the lists and waits for a fresh answer isn't there at all.
        assertEquals(listOf("Tooth", "Friday", "Some of it"), ThreadSearch.of("dentist", sections, emptyList(), emptyList(), found, now = NOW, without = setOf("Week off")).inside.map { it.threadId })
    }

    @Test fun thoseWithEveryWordComeFirstAndLeaveOutThoseWithNoLine() {
        val lines = mapOf("a" to "a fix", "c" to "Retry the upload, to fix it", "d" to "retry it", "e" to "fix: upload retrying")
        fun inside(q: String, said: Set<String>): String {
            val found = listOf("a", "b", "c", "d", "e").map { id -> thread(id, 1).copy(title = "-", hit = lines[id]?.takeIf { id in said }?.let(::hit)) }
            return ThreadSearch.of(q, InboxSections.build(emptyList(), NOW), emptyList(), emptyList(), found, now = NOW).inside.joinToString("") { it.threadId }
        }
        assertEquals("cead", inside("Fix upload retry", lines.keys), "each as the search had them")
        // A half-remembered name is still found, last.
        assertEquals("adbce", inside("Fix upload retry", setOf("a", "d")), "no line has every word")
        assertEquals("abcde", inside("Fix upload retry", emptySet()), "an older backend gives no lines")
        assertEquals("acbde", inside("fix", setOf("a", "c")), "one word: every line has it, so that says nothing")
    }

    @Test fun aNameMatchesByAnyPartOrItsWordsApart() {
        val t = thread("x", 1).copy(title = "Fix the Café menu", preview = "Landed the change", projects = listOf(ProjectRef("p", "Lets Build It")))
        for (q in listOf("cafe", "  LANDED ", "build", "", "menu the caf", "menu!")) assertTrue(SearchWords(q).matches(t), q)
        for (q in listOf("acme", "nothing like it", "men the cafe")) assertTrue(!SearchWords(q).matches(t), q)
        assertTrue(SearchWords("dentist").matches(t.copy(keywords = "dentist appointment")))
    }

    @Test fun aTitleIsMarkedWhereTheSearchFoundIt() {
        fun marked(title: String, q: String) = SearchWords(q).titleSpans(title).map { title.substring(it) }
        assertEquals(listOf("Light"), marked("Draw the Lighthouse icon", "light"))
        assertEquals(listOf("house ic"), marked("Draw the lighthouse icon", "house ic"), "any part of it, as the row is found")
        assertEquals(listOf("Café", "cafe\u0301"), marked("🌊 Le Café, le cafe\u0301", "cafe"))
        assertEquals(listOf("Icon", "lighthouse"), marked("Icon for the lighthouse", "lighthouse icon"), "or its words apart")
        assertEquals(listOf("Café", "menu"), marked("Fix the Café menu", "menu cafe"), "with their accents")
        assertEquals(listOf("cafe\u0301", "menu"), marked("Fix the cafe\u0301 menu", "menu caf"))
        assertEquals(emptyList(), marked("Friday", "dentist"))
        assertEquals(emptyList(), marked("Friday", ""))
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
        /** "State thread", drawn before [ask] hears of a change and after: a stale row isn't there for a frame either. */
        fun drawn(): List<String> {
            fun now(): List<String> {
                val found = ask.found.value
                val back = pending.filter { (k, e) -> (k is CommandKey.Wake || k is CommandKey.Unarchive) && e.state.holdsChange }.keys
                    .map { if (it is CommandKey.Wake) it.threadId else (it as CommandKey.Unarchive).threadId }.toSet()
                val s = ThreadSearch.of(
                    found.text, InboxSections.build(inbox, NOW), asleep, emptyList(), found.rows ?: emptyList(), now = NOW,
                    without = found.without(listed(), SearchMove.held(pending), NOW), back = back,
                )
                assertEquals(emptyList(), s.inbox + s.running + s.hibernating + s.archived, "found by what was said")
                // Each by its own state, which says whose row it is: the list's or an old answer's.
                val headings = listOf("inbox", "running", "hibernating", "archived")
                return s.inside.map { t ->
                    val heading = when {
                        t.archivedAt != null -> "archived"
                        t.waitState == WaitState.HIBERNATING -> "hibernating"
                        else -> "inbox"
                    }
                    "$heading ${t.threadId}"
                }.sortedBy { headings.indexOf(it.substringBefore(' ')) }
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

    @Test fun tryAgainAsksAtOnceAndOnlyWhereItCouldnt() = runTest {
        val s = Screen(this)
        s.ask.want("dentist"); s.ask.retry(); pass(300)
        s.ask.retry(); runCurrent()
        assertEquals(1, s.asked.size)
        s.asked.last().completeExceptionally(IllegalStateException("no")); runCurrent()
        s.ask.retry(); runCurrent()
        assertEquals(2, s.asked.size)
        assertEquals(null, s.ask.found.value.trouble)
        answer(s, said)
        assertEquals(listOf("inbox Said"), s.drawn())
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
        assertTrue("why" !in t.calls.last().second, "an older backend refuses the whole question over it")
        PhoneBackend(t, "x").search("old", everywhere = true, why = true)
        assertEquals("true", t.calls.last().second["why"].toString())
    }

    @Test fun theMessageItFoundIsReadAndABadOneLeftOut() {
        fun read(hit: String) = PhoneThread.read(parseJson(
            """{"threadId":"t","runnerId":"r","title":"T","cwd":"/w","accountId":"a","provider":"claude","status":"idle","needsYou":false,"unread":false,"preview":"","lastActivityAt":1000,"hit":$hit}""",
        ) as kotlinx.serialization.json.JsonObject).hit
        assertEquals(SearchHit(7, "the dentist", SearchHit.Who.AGENT, NOW), read("""{"seq":7,"line":"the dentist","who":"agent","at":"$NOW"}"""))
        assertEquals(SearchHit(7, "the dentist", null, null), read("""{"seq":7,"line":"the dentist","who":"someone new"}"""))
        assertEquals(null, read("""{"line":"the dentist"}"""))
    }
}
