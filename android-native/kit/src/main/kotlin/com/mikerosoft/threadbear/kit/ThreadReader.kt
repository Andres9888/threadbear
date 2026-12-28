package com.mikerosoft.threadbear.kit

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * An open thread's messages and what's being read of them: the live page as
 * it comes, older pages, those between when a whole page came while the phone
 * was away, and the message a search opened it at ([at]), with who moves the
 * view to that one. What only the screen knows (the reader is at the end, or
 * did something) it says here.
 *
 * Every read is given up after [LATE_MS] and gone with it: a call on a
 * connection that's lost waits for ever, and one left behind kept both Try
 * again and Load earlier waiting on it.
 *
 * Not thread-safe: use it from one thread (the app's main scope, a test's).
 */
class ThreadReader(
    private val scope: CoroutineScope,
    private val connected: StateFlow<Boolean>,
    private val at: Int? = null,
    /** It was there, or the reader took over, before the app was closed and brought back. */
    arrived: Boolean = false,
    private val ended: () -> Unit = {},
    /** The [ROWS] messages before this one, on the connection there is now. */
    private val read: suspend (before: Int) -> MessagePage,
) {
    private val h = MessageHistory()
    private val _history = MutableStateFlow<MessageHistory?>(null)
    /** A copy after each change; null until the first page. */
    val history: StateFlow<MessageHistory?> = _history

    private val _loading = MutableStateFlow(false)
    /** An older page has been asked for and hasn't come yet. */
    val loading: StateFlow<Boolean> = _loading

    private val _find = MutableStateFlow<FindState?>(null)
    /** How finding the message stands. Null when there's none, or the reader took over while it looked. */
    val find: StateFlow<FindState?> = _find

    private val _behind = MutableStateFlow(false)
    /** More than a page came while the reader was further up, and what's shown ends before it. */
    val behind: StateFlow<Boolean> = _behind

    /** Said by the screen: the reader is scrolling. */
    val scrolling = MutableStateFlow(false)

    /** The view is still the arrival's. Over for good when it's there, or when the reader does anything. */
    private var going = at != null && !arrived
    /** It's looking for the message, or moving the view to it. */
    val isArriving get() = going && (_find.value == FindState.FINDING || _find.value == FindState.FOUND)

    /** The one read of older messages: for the message being looked for, or for Load earlier. */
    private var reading: Job? = null
    private var reads = 0
    /** The reading of what came while away. */
    private var joining: Job? = null
    /** It's too far to read. */
    private var far = false
    /** How often what came while away has been put in, for the screen to know which change of rows that is. */
    var joins = 0
        private set
    /** The newest live page, which isn't shown while [behind]. */
    private var newest: MessagePage? = null

    init {
        if (going) look()
        scope.launch {
            connected.collect { up ->
                if (!up) return@collect
                if (going && _find.value == FindState.FAILED) look()
                if (_behind.value && !far && joining?.isActive != true) join()
            }
        }
    }

    // The live page

    /** A new live page. [further]: the reader is further up than the end, and stays where they are. */
    fun takeLive(page: MessagePage, further: Boolean) {
        newest = page
        if (!h.leavesGap(page) || !(further || isArriving)) return take(page)
        // One that couldn't be read goes again when the connection's back, not for each new message.
        if (_behind.value) return
        _behind.value = true
        join()
    }

    private fun take(page: MessagePage) {
        joining?.cancel()
        joining = null
        far = false
        h.takeLive(page)
        _history.value = h.copy()
        _behind.value = false
    }

    /**
     * Reads the messages between what's shown and the newest page, then puts
     * them all in at once. Nothing changes until then, and nothing at all when
     * there are more than ten pages of them or they can't be read: the reader
     * keeps their place, and [toEnd] shows the newest.
     */
    private fun join() {
        joining = scope.launch {
            var page = newest ?: return@launch
            var between = MessagePage(emptyList(), page.hasMore, emptyList())
            var pages = 0
            var misses = 0
            while (true) {
                val before = between.messages.firstOrNull()?.seq ?: page.messages.first().seq
                val held = h.live?.messages?.lastOrNull()?.seq ?: return@launch
                // The numbers don't say how many are missing: they count
                // events, and one tool call takes two or more of them.
                if (before > held + 1 && between.hasMore) {
                    if (pages == PAGES) { far = true; return@launch }
                    connected.first { it }
                    val chunk = readBefore(before).getOrNull()
                    if (chunk == null) {
                        if (!connected.value) continue
                        if (misses == MISSES) return@launch
                        delay(MISS_MS shl misses++)
                        continue
                    }
                    misses = 0
                    pages++
                    val rows = chunk.messages.filter { it.seq < before }
                    between = MessagePage(rows + between.messages, chunk.hasMore && rows.isNotEmpty(), MessageHistory.unseen(chunk.images, between.images) + between.images)
                    continue
                }
                // They go in under the reader's finger, which would have to be taken off it.
                scrolling.first { !it }
                if (!h.takeJoined(between, page)) { far = true; return@launch }
                joins++
                val now = newest ?: page
                if (!h.leavesGap(now)) {
                    joining = null
                    return@launch take(now)
                }
                // Another whole page has come since, within the same ten pages.
                _history.value = h.copy()
                page = now
                between = MessagePage(emptyList(), now.hasMore, emptyList())
            }
        }
    }

    /** Shows the newest page, without what came before it, if that's not what's shown. */
    fun catchUp() {
        if (_behind.value) newest?.let(::take)
    }

    /** The reader goes to the end, or sends something. */
    fun toEnd() {
        takeOver()
        catchUp()
    }

    /** Whether a new message moves the view on: only for a reader [atEnd] (isAtEnd), and never from under the arrival. */
    fun follows(atEnd: Boolean) = atEnd && !isArriving

    fun takeLateImages(images: List<MessageImage>) {
        if (h.live == null) return
        h.takeLateImages(images)
        _history.value = h.copy()
    }

    /** Asked for anew with notes (API 79): nothing read without them is kept, nor what's on its way. */
    fun startOver() {
        joining?.cancel()
        joining = null
        far = false
        newest = null
        reading?.cancel()
        h.startOver()
        _history.value = null
        _behind.value = false
        if (isArriving) look()
    }

    /** Another connection: what was asked on the one before gets no answer. */
    fun freshConnection() {
        joining?.cancel()
        joining = null
        reading?.cancel()
        if (going && (_find.value == FindState.FINDING || _find.value == FindState.FAILED)) look()
        if (_behind.value && !far) join()
    }

    // Older messages

    /** Load earlier. [failed] says why it couldn't. */
    fun loadOlder(failed: (Throwable) -> Unit) {
        if (reading?.isActive == true) return
        reading = scope.launch { older().exceptionOrNull()?.let(failed) }
    }

    private suspend fun older(): Result<Unit> {
        val before = h.nextBefore ?: return Result.success(Unit)
        val me = ++reads
        _loading.value = true
        try {
            return readBefore(before).map { if (h.takeOlder(it, before)) _history.value = h.copy() }
        } finally {
            // Not when another has been asked for since.
            if (me == reads) _loading.value = false
        }
    }

    private suspend fun readBefore(before: Int): Result<MessagePage> = try {
        withTimeoutOrNull(LATE_MS) { read(before) }?.let { Result.success(it) } ?: Result.failure(TransportError.Server("Couldn't load older messages."))
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Result.failure(e)
    }

    // The message it was opened at

    private fun look() {
        val seq = at ?: return
        reading?.cancel()
        _find.value = FindState.FINDING
        reading = scope.launch {
            val end = lookFor(seq)
            // Nowhere to go. One that couldn't be read is still wanted, if the
            // reader does nothing before the connection's back.
            if (end == FindState.GONE || end == FindState.FURTHER) end()
            _find.value = end
        }
    }

    private suspend fun lookFor(seq: Int): FindState {
        var pages = 0
        while (true) {
            val now = withTimeoutOrNull(LATE_MS) { history.filterNotNull().first() } ?: return FindState.FAILED
            val first = now.firstSeq
            when {
                now.messages.any { it.seq == seq } -> return FindState.FOUND
                // It can be there, but this phone can hold no more.
                now.stuck && first != null && first > seq -> return FindState.FAILED
                !now.hasMore || first == null || first < seq -> return FindState.GONE
                pages == PAGES -> return FindState.FURTHER
            }
            pages++
            if (older().isFailure) return FindState.FAILED
        }
    }

    /** The reader asks for the message again. */
    fun lookAgain() {
        if (at == null || _find.value == FindState.FINDING) return
        going = true
        look()
    }

    /** The view has been moved to the message. [shown]: it has a line of its own there. */
    fun reached(shown: Boolean) {
        if (!isArriving) return
        end()
        _find.value = if (shown) FindState.THERE else null
    }

    /**
     * The reader has done something (scrolled, tapped, typed, sent, left): the
     * view is theirs, and nothing more is read for the message. A line that
     * says it couldn't be found stays, with its button.
     */
    fun takeOver() {
        if (!going) return
        val looking = isArriving
        end()
        if (!looking) return
        reading?.cancel()
        _find.value = null
    }

    private fun end() {
        if (!going) return
        going = false
        ended()
    }

    companion object {
        /** Messages asked for at a time. */
        const val ROWS = 200
        /** Pages read before it stops: for the message it then asks, and what came while away is left. */
        const val PAGES = 10
        /** As long as the search itself waits for an answer. */
        const val LATE_MS = 10_000L
        /** Tries again at what came while away, each after twice the wait. */
        const val MISSES = 4
        const val MISS_MS = 2_000L

        /** As the website's: this near the end is at it. */
        private const val NEAR_END_DP = 40f

        /** Whether the end of the thread is on screen, by how many dp of it are [below]; null when that's too far to know. */
        fun isAtEnd(below: Float?) = below != null && below <= NEAR_END_DP
    }
}
