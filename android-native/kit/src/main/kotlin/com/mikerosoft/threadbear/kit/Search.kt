package com.mikerosoft.threadbear.kit

import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

/**
 * What a search found, under the same headings as the inbox (ThreadSearch
 * in Inbox.swift), the put-away threads too. `found` is what phone:search
 * found: archived threads past the den's newest 100, and any by a word said in
 * a message (backend API 74). One the phone has is shown as the phone has it.
 * One that matches by name goes under the heading its own state gives,
 * archived ones after those the phone has, but not those `without` names
 * ([FoundThreads.without]); the rest go [inside], so the answer coming in
 * moves nothing above it. `back` are those woken or brought back from here:
 * gone from the put-away lists at once, still found for the one they join.
 */
data class ThreadSearch(
    val starred: List<PhoneThread> = emptyList(),
    val inbox: List<PhoneThread> = emptyList(),
    val running: List<PhoneThread> = emptyList(),
    /** The scheduled threads and the snoozed ones, as the Hibernating heading has them. */
    val hibernating: List<PhoneThread> = emptyList(),
    val archived: List<PhoneThread> = emptyList(),
    /**
     * "Inside threads", the last heading: those found that don't match by
     * name. First those whose line has every word searched for, as the search
     * also finds a message with only one of them and can put it higher; then
     * the other lines. Ones with no [hits] go last: the search doesn't say why
     * it found them (an older backend, or a name with only some of the words).
     * With several words and a line that has them all, those are left out:
     * "tandem export captions" had 28 of them under 12 lines. Within each the
     * answer's order is kept, whatever happens in the threads.
     */
    val inside: List<PhoneThread> = emptyList(),
    /** The answer's, by thread: a row the phone has itself carries none. */
    val hits: Map<String, SearchHit> = emptyMap(),
) {
    val isEmpty get() = listOf(starred, inbox, running, hibernating, archived, inside).all { it.isEmpty() }

    companion object {
        fun of(
            query: String,
            sections: InboxSections,
            hibernating: List<PhoneThread>,
            archived: List<PhoneThread>,
            found: List<PhoneThread> = emptyList(),
            wakes: Map<String, ScheduleWake> = emptyMap(),
            now: Instant = Instant.now(),
            without: Set<String> = emptySet(),
            back: Set<String> = emptySet(),
        ): ThreadSearch {
            val putAway = hibernating.filter { it.threadId !in back }
            val den = archived.filter { it.threadId !in back }
            val search = SearchWords(query)
            val here = sections.starred + sections.inbox + sections.running + sections.scheduled + putAway + den
            val had = here.mapTo(HashSet()) { it.threadId }
            val (gone, live) = found.filter { it.threadId !in had && it.threadId !in without }.partition { it.archivedAt != null || it.waitState == WaitState.ARCHIVED }
            // Without the snoozed ones, which build leaves to the Hibernating list.
            val more = InboxSections.build(live, now, wakes)
            val asleepToo = live.filter { InboxSections.placement(it, now, wakes) == null }
            // A thread can sit in two lists for a moment while the runner moves
            // it (snoozed but not yet out of the inbox view): show it once.
            val seen = HashSet<String>()
            fun keep(threads: List<PhoneThread>) = threads.filter { search.matches(it) && seen.add(it.threadId) }
            val starred = keep(sections.starred + more.starred)
            val inbox = keep(sections.inbox + more.inbox)
            val running = keep(sections.running + more.running)
            val asleep = InboxSections.hibernating(keep(sections.scheduled + more.scheduled), keep(putAway + asleepToo), wakes)
            val put = keep(den + gone)
            val hits = found.mapNotNull { t -> t.hit?.let { t.threadId to it } }.toMap()
            // The phone's own row first.
            val rows = (here + live + gone).filter { it.threadId !in seen }.asReversed().associateBy { it.threadId }
            return ThreadSearch(starred, inbox, running, asleep, put, inside(found.mapNotNull { rows[it.threadId] }.distinct(), hits, search.words), hits)
        }

        private fun inside(found: List<PhoneThread>, hits: Map<String, SearchHit>, words: List<String>): List<PhoneThread> {
            val (said, unsaid) = found.partition { it.threadId in hits }
            val (every, some) = said.partition { SearchWords.has(hits.getValue(it.threadId).line, words) }
            return every + some + if (every.isNotEmpty() && words.size > 1) emptyList() else unsaid
        }
    }
}

/** Why the search has no answer from Convex, in the words the website uses too. Offline, it goes by itself once there's a connection. */
enum class SearchTrouble(val words: String) {
    OFFLINE("Offline, so older messages weren't searched"),
    FAILED("Couldn't search older messages"),
}

/** A thread moved from this phone, and whether a row shows it there yet. */
enum class SearchMove {
    ARCHIVE, UNARCHIVE, HIBERNATE, WAKE;

    fun made(t: PhoneThread, now: Instant): Boolean = when (this) {
        ARCHIVE -> t.archivedAt != null || t.waitState == WaitState.ARCHIVED
        UNARCHIVE -> !ARCHIVE.made(t, now)
        HIBERNATE -> InboxSections.isSnoozed(t, now) || t.waitState in WaitGuess.PUT_AWAY
        WAKE -> !HIBERNATE.made(t, now)
    }

    /** A move on its way, or done and still held for its row to catch up. */
    data class Held(val move: SearchMove, val done: Boolean)

    companion object {
        private fun of(key: CommandKey): Pair<String, SearchMove>? = when (key) {
            is CommandKey.Archive -> key.threadId to ARCHIVE
            is CommandKey.Unarchive -> key.threadId to UNARCHIVE
            is CommandKey.Hibernate -> key.threadId to HIBERNATE
            is CommandKey.Wake -> key.threadId to WAKE
            else -> null
        }

        /** Each thread's own move, one still on its way before one that's done. */
        fun held(pending: Map<CommandKey, PendingCommands.Entry>): Map<String, Held> {
            val out = HashMap<String, Held>()
            for ((key, entry) in pending) {
                val (id, move) = of(key) ?: continue
                if (!entry.state.holdsChange) continue
                val done = entry.state is PendingCommand.Done
                if (!done || out[id]?.done != false) out[id] = Held(move, done)
            }
            return out
        }

        /** Those refused, or never sent: they moved nothing. */
        fun refused(pending: Map<CommandKey, PendingCommands.Entry>): Set<Pair<String, SearchMove>> =
            pending.mapNotNullTo(HashSet()) { (key, entry) -> of(key)?.takeIf { !entry.state.holdsChange } }
    }
}

/** What [ThreadAsk] has for the words typed. */
data class FoundThreads(
    val text: String = "",
    /** Null until these words have had an answer. An older one to the same words stays while they're asked again. */
    val rows: List<PhoneThread>? = null,
    /** A question is wanted or out. With [trouble], why there's nothing to wait for. */
    val asking: Boolean = false,
    val trouble: SearchTrouble? = null,
    /** What the lists had when last told, and the rows waiting for a fresh answer. */
    val listed: Set<String> = emptySet(),
    val left: Set<String> = emptySet(),
    val held: Map<String, SearchMove.Held> = emptyMap(),
) {
    /**
     * The threads whose found row isn't used for where they go: a list has them
     * or had a moment ago, they wait for a fresh answer, or he has moved them
     * and the answer is from before. [listedNow] and [heldNow] are what's true
     * as this is drawn, which [ThreadAsk] may not have been told yet.
     */
    fun without(listedNow: Set<String>, heldNow: Map<String, SearchMove.Held>, now: Instant): Set<String> {
        val moved = (rows ?: emptyList()).filter { t ->
            val move = (heldNow[t.threadId] ?: held[t.threadId])?.move
            // A starred thread stays where it is when hibernated.
            move != null && !move.made(t, now) && !(move == SearchMove.HIBERNATE && t.starredAt != null)
        }
        return listedNow + listed + left + moved.map { it.threadId }
    }
}

/**
 * The search box's question to Convex (phone:search): asked once typing
 * pauses, never a live query. The website has the same (SearchOnce in
 * web/src/search-once.ts, whose comment draws it).
 *
 * The answer has each thread as it was when asked, so a thread's row in it is
 * used only while no list here has the thread. Once a list lets it go, or a
 * move made here is done, the row waits for a fresh answer, and the same words
 * are asked again. Nothing is remembered past that: a list that was out of
 * date costs one more question, never a missing thread.
 *
 * Not thread-safe: use it from one thread (the app's main scope, a test's).
 */
class ThreadAsk(
    private val scope: CoroutineScope,
    /** Throws when it can't. */
    private val ask: suspend (String) -> List<PhoneThread>,
    private val clock: () -> Long = { System.nanoTime() / 1_000_000 },
    private val now: () -> Instant = Instant::now,
) {
    private val _found = MutableStateFlow(FoundThreads())
    val found: StateFlow<FoundThreads> = _found

    private var state = FoundThreads()
    private var online = true
    /** Without a connection for [OFFLINE_MS]. */
    private var offline = false
    private var away: Job? = null
    /** The last one failed, or has had no answer in time. */
    private var broken = false
    private var timer: Job? = null
    private var out: Job? = null
    private var askedAt: Long? = null
    /** Those that left a list while the question was out, so its answer may be from before. */
    private val leftSince = HashSet<String>()
    /** Moves the runner has made that no answer shows yet, with how many answers didn't. */
    private val made = HashMap<String, Pair<SearchMove, Int>>()

    fun want(text: String) {
        if (text == state.text) return
        drop()
        made.clear()
        for ((id, h) in state.held) if (h.done) made[id] = h.move to 0
        state = state.copy(text = text, rows = null, asking = false, left = emptySet())
        if (text.isEmpty()) say() else again(0)
    }

    /** Every thread the lists here have. */
    fun lists(ids: Set<String>) {
        val gone = state.listed - ids
        leftSince += gone
        state = state.copy(listed = ids)
        waitFor(gone)
        say()
    }

    /** The commands on their way from here, as [PendingCommands.entries] has them. */
    fun moves(pending: Map<CommandKey, PendingCommands.Entry>) {
        val held = SearchMove.held(pending)
        val refused = SearchMove.refused(pending)
        val before = state.held
        state = state.copy(held = held)
        val ended = held.filter { (id, h) -> h.done && before[id] != h }.mapValues { it.value.move } +
            before.filter { (id, h) -> !h.done && id !in held && (id to h.move) !in refused }.mapValues { it.value.move }
        for ((id, move) in ended) {
            // One a list has is that list's to let go.
            if (id in state.listed) continue
            val early = state.rows?.any { it.threadId == id && !move.made(it, now()) } == true
            if (early || state.asking) made[id] = move to 0
            if (early) waitFor(setOf(id))
        }
        say()
    }

    /** Try again, where it says it couldn't. */
    fun retry() {
        if (!broken) return
        timer?.cancel(); timer = null
        look()
    }

    /** Whether there's a connection. Nothing is sent without one, and what's still wanted goes once it's back. */
    fun connected(up: Boolean) {
        if (up == online) return
        online = up
        offline = false
        away?.cancel()
        away = if (up) null else scope.launch {
            delay(OFFLINE_MS)
            offline = true
            say()
        }
        if (!state.asking) return
        drop()
        if (up) again(GAP_MS) else say()
    }

    /** Gone: nothing is asked, and an answer on its way is dropped. */
    fun stop() {
        drop()
        away?.cancel()
        state = state.copy(text = "")
    }

    private fun drop() {
        timer?.cancel(); timer = null
        out?.cancel(); out = null
        broken = false
    }

    /** Of these threads, the found ones wait for a fresh answer. */
    private fun waitFor(gone: Set<String>) {
        val more = gone.filter { id -> id !in state.left && id !in state.listed && state.rows?.any { it.threadId == id } == true }
        if (more.isEmpty()) return
        state = state.copy(left = state.left + more)
        again(GAP_MS)
    }

    /** The words are wanted (again), after a pause and [gap] from the last question. */
    private fun again(gap: Long) {
        state = state.copy(asking = true)
        // One about to go will do. One that's out may be from before, which its answer sees to.
        if (online && timer == null && (out == null || broken)) {
            val wait = maxOf(PAUSE_MS, (askedAt ?: (clock() - gap)) + gap - clock())
            timer = scope.launch {
                delay(wait)
                timer = null
                look()
            }
        }
        say()
    }

    private fun look() {
        out?.cancel()
        broken = false
        askedAt = clock()
        leftSince.clear()
        say()
        val text = state.text
        out = scope.launch {
            val late = launch {
                delay(LATE_MS)
                broken = true
                say()
            }
            val rows = try {
                ask(text)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
            late.cancel()
            out = null
            broken = rows == null
            if (rows != null) answered(rows)
            say()
        }
    }

    private fun answered(rows: List<PhoneThread>) {
        // It may have been late, with another about to go.
        timer?.cancel(); timer = null
        state = state.copy(rows = rows, asking = false, left = emptySet())
        // The runner says a move is done up to two seconds before its row is here.
        val early = HashSet<String>()
        for ((id, move) in made.toMap()) {
            val row = rows.firstOrNull { it.threadId == id }
            if (row == null || id in state.listed || move.first.made(row, now()) || move.second >= EARLY_ANSWERS) {
                made -= id
            } else {
                made[id] = move.first to move.second + 1
                early += id
            }
        }
        waitFor(early + leftSince)
    }

    private fun say() {
        val trouble = when {
            !state.asking -> null
            offline -> SearchTrouble.OFFLINE
            broken -> SearchTrouble.FAILED
            else -> null
        }
        state = state.copy(trouble = trouble)
        _found.value = state
    }

    companion object {
        const val PAUSE_MS = 300L
        /** Between two questions with the same words, so threads coming and going all the time ask no more than this. */
        const val GAP_MS = 2_000L
        const val LATE_MS = 10_000L
        /** A connection still being made, or made again on coming back, isn't called offline. */
        const val OFFLINE_MS = 2_000L
        private const val EARLY_ANSWERS = 2
    }
}
