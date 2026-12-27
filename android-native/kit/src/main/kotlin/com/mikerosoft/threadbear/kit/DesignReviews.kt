package com.mikerosoft.threadbear.kit

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.doubleOrNull

/**
 * A design review as the runner sends it to a phone (DesignReviews.swift),
 * with private image sources instead of file paths.
 */
data class PhoneDesignReview(
    val id: String,
    val title: String,
    val note: String? = null,
    val recommended: String? = null,
    val status: String,
    val revision: Double,
    val draft: DesignReviewDraft,
    val options: List<Option>,
    /**
     * Whether this thread's runner takes the phone's marks (API 106 runners
     * say true). A newer backend in front of an older runner would drop them.
     */
    val canMark: Boolean? = null,
    /** Whether the answer may say None of these or Decide later for one question (API 189, from both the runner and its backend). */
    val perQuestion: Boolean? = null,
) {
    data class Option(
        val id: String,
        val title: String,
        /** With every shot's own note after the option's, unless [ownNote] is there. */
        val note: String? = null,
        val reference: Boolean? = null,
        val shots: List<Shot>,
        /** Which of the review's questions it answers, in a review with some. */
        val question: String? = null,
        /** The title without the question [title] has in front of it. */
        val optionTitle: String? = null,
        /** The agent's pick for its question. */
        val suggested: Boolean? = null,
        /** The option's words alone, as its shots carry their own (API 189). Empty with none. */
        val ownNote: String? = null,
    ) {
        val isReference get() = reference == true
        val name: String get() = optionTitle ?: title
        val words: String? get() = (ownNote ?: note)?.takeIf { it.isNotBlank() }

        companion object {
            fun read(o: JsonObject) = Option(
                id = o.needStr("id"),
                title = o.needStr("title"),
                note = o.str("note"),
                reference = o.bool("reference"),
                // Strict: a mark points at a shot by its place in this list.
                shots = (o.arr("shots") ?: throw BadRow("No shots")).map { Shot.read(it as? JsonObject ?: throw BadRow("Not a shot")) },
                question = o.str("question"),
                optionTitle = o.str("optionTitle"),
                suggested = o.bool("suggested"),
                ownNote = o.str("ownNote"),
            )
        }
    }

    data class Shot(
        val src: String,
        val title: String? = null,
        val kind: String,
        /** False when the runner can't send this still, so the pane says so rather than waiting. */
        val preview: Boolean? = null,
        /** The agent's marks on the still (API 106). */
        val marks: List<AgentMark>? = null,
        /** The video or sound itself (API 106), a src like the still's, for one of 10 MB or less. */
        val media: String? = null,
        /** The agent's words for this shot (API 189). */
        val note: String? = null,
    ) {
        val isVideo get() = kind == "video"
        val isAudio get() = kind == "audio"

        companion object {
            fun read(o: JsonObject) = Shot(
                src = o.needStr("src"),
                title = o.str("title"),
                kind = o.needStr("kind"),
                preview = o.bool("preview"),
                // One the phone can't read (a newer kind's shape, a bad box) is dropped, not the review.
                marks = o.arr("marks")?.lossy { AgentMark.read(it as JsonObject) }?.filter { it.isValid },
                media = o.str("media"),
                note = o.str("note"),
            )
        }
    }

    /** A mark the agent drew on a shot: `box` is x0, y0, x1, y1 as fractions of the still; an arrow runs first corner to second. */
    data class AgentMark(val kind: String, val box: List<Double>, val note: String? = null, val ink: String? = null) {
        val isValid get() = box.size == 4 && box.all { it.isFinite() }

        companion object {
            fun read(o: JsonObject) = AgentMark(
                kind = o.needStr("kind"),
                box = (o.arr("box") ?: throw BadRow("No box")).map { (it as? JsonPrimitive)?.takeIf { p -> !p.isString }?.doubleOrNull ?: throw BadRow("Bad box") },
                note = o.str("note"),
                ink = o.str("ink"),
            )
        }
    }

    /** Every still and media src, for phone:reviewImages. */
    val sources: List<String> get() = options.flatMap { o -> o.shots.flatMap { listOfNotNull(it.src, it.media) } }.toSortedSet().toList()
    val pending get() = status == "pending"

    /** The questions it asks, in its options' order. */
    val questions: List<String> get() = options.mapNotNull { it.question }.distinct()

    /** Two questions or more are answered one by one, as the desktop's answer tray does. One is an ordinary review. */
    val asksSeveral: Boolean get() = questions.size > 1

    /** The options' places in the order they're stepped through: a question's together, however they came, with any that answer none last. */
    val steps: List<Int> get() {
        if (!asksSeveral) return options.indices.toList()
        val order = questions
        return options.indices.sortedBy { i -> options[i].question?.let(order::indexOf) ?: order.size }
    }

    /** The option one step on (1) or back (-1) from `index`, if there is one. */
    fun optionBeside(index: Int, step: Int): Int? = steps.let { s -> s.indexOf(index).takeIf { it >= 0 }?.let { s.getOrNull(it + step) } }

    fun isRecommended(option: Option): Boolean = recommended == option.id || option.suggested == true

    companion object {
        fun read(o: JsonObject) = PhoneDesignReview(
            id = o.needStr("id"),
            title = o.needStr("title"),
            note = o.str("note"),
            recommended = o.str("recommended"),
            status = o.needStr("status"),
            revision = o.needNum("revision"),
            draft = DesignReviewDraft.read(o.obj("draft") ?: throw BadRow("No draft")),
            options = (o.arr("options") ?: throw BadRow("No options")).map { Option.read(it as? JsonObject ?: throw BadRow("Not an option")) },
            canMark = o.bool("canMark"),
            perQuestion = o.bool("perQuestion"),
        )
    }
}

/**
 * A mark drawn on the phone (API 106): a circle, highlight or pin
 * on part of a shot's still, `box` as fractions of it. `n` is what
 * "[Mark n]" in the reply points at; `storageId` the uploaded cut-out.
 */
data class ReviewUserMark(
    val n: Int,
    val kind: String = "circle",
    val optionId: String,
    val shot: Int,
    val box: List<Double>,
    val storageId: String? = null,
    /** The stroke as drawn, as fractions of the still, to draw it again here. Not sent: the runner takes the box. */
    val path: List<List<Double>>? = null,
) {
    val token get() = "[Mark $n]"

    val arguments: JsonObject get() = buildJsonObject {
        put("n", JsonPrimitive(n))
        put("kind", JsonPrimitive(kind))
        put("optionId", JsonPrimitive(optionId))
        put("shot", JsonPrimitive(shot))
        put("box", JsonArray(box.map(::JsonPrimitive)))
        storageId?.let { put("storageId", JsonPrimitive(it)) }
    }

    companion object {
        /** The runner refuses more. */
        const val MAX_COUNT = 20
    }
}

/** An answer being written: picks, notes, the reply, None of them, and the phone's own marks. */
data class DesignReviewDraft(
    val pickedId: String? = null,
    val pickedIds: List<String>? = null,
    val notes: Map<String, String> = emptyMap(),
    val reply: String? = null,
    val none: Boolean? = null,
    /** Questions answered None of these (API 189). */
    val noneFor: List<String>? = null,
    /** Questions put off with Decide later (API 189). */
    val later: List<String>? = null,
    /** The phone's own marks, added to the Mac's saved ones. Never read from the runner: a Mac's marks point at its own cut-outs. */
    val marks: List<ReviewUserMark>? = null,
    /** The highest number among the Mac's saved marks: the phone's number on from there. */
    val nextMark: Int? = null,
    /** How many marks the Mac has saved: theirs and the phone's share the cap. Older runners don't say, so nextMark stands in. */
    val markCount: Int? = null,
) {
    val picks: Set<String> get() = (pickedIds ?: listOfNotNull(pickedId)).toSet()

    /** The first number the phone may give a mark. */
    val firstMarkNumber: Int get() = maxOf(0, nextMark ?: 0) + 1

    /** How many marks the phone may have, after the Mac's. */
    val markCapacity: Int get() = maxOf(0, ReviewUserMark.MAX_COUNT - maxOf(0, markCount ?: nextMark ?: 0))

    /** The lowest number the phone can still give a mark, or null when there's no room. */
    val nextMarkNumber: Int?
        get() {
            val mine = marks.orEmpty()
            if (mine.size >= markCapacity) return null
            val used = mine.map { it.n }.toSet()
            return generateSequence(firstMarkNumber) { it + 1 }.first { it !in used }
        }

    /** How many of the phone's marks are over the cap, after the Mac added some. */
    val marksOver: Int get() = maxOf(0, marks.orEmpty().size - markCapacity)

    fun pick(id: String, selected: Boolean): DesignReviewDraft {
        val chosen = picks.toMutableSet()
        if (selected) chosen += id else chosen -= id
        val sorted = chosen.sorted()
        return copy(pickedIds = sorted, pickedId = sorted.firstOrNull(), none = if (selected) null else none)
    }

    fun pickNone(selected: Boolean): DesignReviewDraft =
        if (selected) copy(none = true, pickedId = null, pickedIds = null, noneFor = null, later = null) else copy(none = null)

    /**
     * Picks an option as its review has it: one a question, and in place of
     * that question's None of these or Decide later. With no question, any
     * number. A reference can't be picked.
     */
    fun pick(option: PhoneDesignReview.Option, selected: Boolean, review: PhoneDesignReview): DesignReviewDraft {
        if (option.isReference) return this
        val question = option.question
        if (!selected || question == null) return pick(option.id, selected)
        return clearing(question, review).pick(option.id, true)
    }

    /** None of these said of a review with fewer than two questions, which has no row of its own to say so in. */
    fun saysNone(review: PhoneDesignReview): Boolean = !review.asksSeveral && (none == true || !noneFor.isNullOrEmpty())

    fun takingBackNone(): DesignReviewDraft = copy(none = null, noneFor = null)

    /**
     * Without what the review no longer asks or its runner doesn't take, none
     * of which shows, so couldn't be taken back: it would hold Send for good.
     */
    fun fitting(review: PhoneDesignReview): DesignReviewDraft {
        val asked = if (review.perQuestion == true) review.questions else emptyList()
        val pickable = review.options.filter { !it.isReference }.map { it.id }
        val known = review.options.map { it.id }.toSet()
        return copy(
            pickedId = pickedId?.takeIf { it in pickable },
            pickedIds = pickedIds?.filter { it in pickable },
            notes = notes.filterKeys { it in known },
            noneFor = noneFor?.filter { it in asked }?.ifEmpty { null },
            later = later?.filter { it in asked && review.asksSeveral }?.ifEmpty { null },
        )
    }

    enum class Skip { NONE_OF_THESE, LATER }

    /** None of these or Decide later for one question, instead of its picks; or taken back. */
    fun skip(question: String, how: Skip, selected: Boolean, review: PhoneDesignReview): DesignReviewDraft {
        // `none` answers every question at once, so it can't stand beside this one's own answer.
        val cleared = clearing(question, review).copy(none = null)
        if (!selected) return cleared
        return when (how) {
            Skip.NONE_OF_THESE -> cleared.copy(noneFor = cleared.noneFor.orEmpty() + question)
            Skip.LATER -> cleared.copy(later = cleared.later.orEmpty() + question)
        }
    }

    /** With nothing picked or put off for a question. */
    private fun clearing(question: String, review: PhoneDesignReview): DesignReviewDraft {
        val without = review.options.filter { it.question == question && it.id in picks }.fold(this) { d, o -> d.pick(o.id, false) }
        return without.copy(noneFor = (noneFor.orEmpty() - question).ifEmpty { null }, later = (later.orEmpty() - question).ifEmpty { null })
    }

    sealed interface Answer {
        /** What the question's row says; null while it's open. */
        val words: String?

        data object Open : Answer { override val words: String? = null }
        data object NoneOfThese : Answer { override val words = "None of these" }
        data object Later : Answer { override val words = "Decide later" }
        data class Picked(override val words: String) : Answer
    }

    fun answer(question: String, review: PhoneDesignReview): Answer {
        val chosen = picks
        val names = review.options.filter { it.question == question && it.id in chosen }.map { it.name }
        return when {
            names.isNotEmpty() -> Answer.Picked(names.joinToString(" + "))
            none == true || question in noneFor.orEmpty() -> Answer.NoneOfThese
            question in later.orEmpty() -> Answer.Later
            else -> Answer.Open
        }
    }

    /** How many of its questions still have no answer; none for a review with fewer than two. */
    fun openCount(review: PhoneDesignReview): Int =
        if (review.asksSeveral) review.questions.count { answer(it, review) == Answer.Open } else 0

    /** What the Send button says. */
    fun sendLabel(review: PhoneDesignReview, sending: Boolean): String {
        if (sending) return "Sending…"
        val open = openCount(review)
        return if (open > 0) "$open to go" else "Send"
    }

    /**
     * Takes the Mac's marks as a freshly loaded review has them. A phone mark
     * whose number the Mac has since used is numbered on from the Mac's, and
     * the reply's "[Mark n]" follow it.
     */
    fun takeMacMarks(fresh: DesignReviewDraft): DesignReviewDraft {
        val taken = copy(nextMark = fresh.nextMark, markCount = fresh.markCount)
        val first = taken.firstMarkNumber
        val mine = marks?.sortedBy { it.n } ?: return taken
        if (mine.none { it.n < first }) return taken
        var text = reply
        // Through placeholders, so a new number an old one had isn't rewritten twice.
        mine.forEachIndexed { i, m -> text = text?.replace(m.token, "\u0001$i\u0001") }
        val renumbered = mine.mapIndexed { i, m -> m.copy(n = first + i) }
        renumbered.forEachIndexed { i, m -> text = text?.replace("\u0001$i\u0001", m.token) }
        return taken.copy(marks = renumbered, reply = text)
    }

    /** Adds a mark with the next free number, its token on the reply's end; null when there's no room. */
    fun addingMark(kind: String, optionId: String, shot: Int, box: List<Double>, path: List<List<Double>>?): Pair<DesignReviewDraft, ReviewUserMark>? {
        val n = nextMarkNumber ?: return null
        val mark = ReviewUserMark(n, kind, optionId, shot, box, path = path)
        return copy(marks = marks.orEmpty() + mark) to mark
    }

    /** Takes a mark off, and its token out of the reply. */
    fun removingMark(n: Int): DesignReviewDraft {
        val mark = marks?.firstOrNull { it.n == n } ?: return this
        val left = marks.filter { it.n != n }
        return copy(
            marks = left.ifEmpty { null },
            reply = reply?.replace(mark.token + " ", "")?.replace(mark.token, ""),
        )
    }

    fun canSend(review: PhoneDesignReview): Boolean {
        val known = review.options.map { it.id }.toSet()
        val pickable = review.options.filter { !it.isReference }.map { it.id }.toSet()
        val p = picks
        if (!review.pending || !review.revision.isFinite() || review.revision < 0 || Math.rint(review.revision) != review.revision) return false
        if (!pickable.containsAll(p) || !known.containsAll(notes.keys)) return false
        if (none == true && p.isNotEmpty()) return false
        if ((reply?.length ?: 0) > 8000 || notes.values.any { it.length > 4000 }) return false
        if (!marksFit(review)) return false
        val skipped = noneFor.orEmpty() + later.orEmpty()
        val questions = review.questions
        if (skipped.isNotEmpty() && (review.perQuestion != true || !questions.containsAll(skipped))) return false
        // The runner takes at least one answer now.
        if (questions.isNotEmpty() && questions.all { answer(it, review) == Answer.Later }) return false
        if (review.asksSeveral) return openCount(review) == 0
        return p.isNotEmpty() || none == true || !noneFor.isNullOrEmpty() || !marks.isNullOrEmpty() || !reply.isNullOrBlank() || notes.values.any { it.isNotBlank() }
    }

    /** The phone's marks are within the cap, numbered clear of the Mac's and each other, on real shots of answerable options. */
    fun marksFit(review: PhoneDesignReview): Boolean {
        val mine = marks.orEmpty()
        if (mine.isEmpty()) return true
        if (mine.size > markCapacity || mine.map { it.n }.toSet().size != mine.size) return false
        return mine.all { mark ->
            // A reference is there to compare against, not to answer on.
            val option = review.options.firstOrNull { it.id == mark.optionId }
            mark.n >= firstMarkNumber && option != null && !option.isReference &&
                mark.shot in option.shots.indices && mark.box.size == 4 &&
                mark.box.all { it.isFinite() && it in 0.0..1.0 }
        }
    }

    /**
     * phone:respondReview's draft. Notes go as a list: an option id can be any
     * text, and Convex refuses an object key that isn't plain ASCII or starts with "$".
     */
    val arguments: JsonObject get() = buildJsonObject {
        put("notes", JsonArray(notes.keys.sorted().map { buildJsonObject { put("id", JsonPrimitive(it)); put("text", JsonPrimitive(notes[it] ?: "")) } }))
        if (pickedIds != null) put("pickedIds", JsonArray(pickedIds.map(::JsonPrimitive)))
        else if (pickedId != null) put("pickedId", JsonPrimitive(pickedId))
        reply?.let { put("reply", JsonPrimitive(it)) }
        if (none == true) put("none", JsonPrimitive(true))
        // Only when there are some: a backend before API 189 refuses the fields.
        if (!noneFor.isNullOrEmpty()) put("noneFor", JsonArray(noneFor.map(::JsonPrimitive)))
        if (!later.isNullOrEmpty()) put("later", JsonArray(later.map(::JsonPrimitive)))
        // Only when there are some: a backend before API 106 refuses the field.
        if (!marks.isNullOrEmpty()) put("marks", JsonArray(marks.sortedBy { it.n }.map { it.arguments }))
    }

    companion object {
        /** The runner's draft. Its marks are never read. */
        fun read(o: JsonObject) = DesignReviewDraft(
            pickedId = o.str("pickedId"),
            pickedIds = o.strings("pickedIds"),
            notes = o.obj("notes")?.mapNotNull { (k, v) -> (v as? JsonPrimitive)?.takeIf { it.isString }?.let { k to it.content } }?.toMap() ?: emptyMap(),
            reply = o.str("reply"),
            none = o.bool("none"),
            noneFor = o.strings("noneFor"),
            later = o.strings("later"),
            nextMark = o.num("nextMark")?.wholeCount(),
            markCount = o.num("markCount")?.wholeCount(),
        )

        /**
         * What a freshly loaded review shows: an answered one exactly as the
         * runner keeps it; a pending one the phone's own draft if there is one
         * (`kept`), brought up to date with the Mac's marks and what it asks now.
         */
        fun reopening(loaded: PhoneDesignReview, kept: DesignReviewDraft?): DesignReviewDraft {
            if (!loaded.pending) return loaded.draft
            return (kept ?: loaded.draft).fitting(loaded).takeMacMarks(loaded.draft)
        }
    }
}

/** A designReviews command's answer: the pending list, or one review. */
data class DesignReviewResult(val reviews: List<Entry>? = null, val review: PhoneDesignReview? = null, val truncated: Boolean? = null) {
    data class Entry(val id: String, val title: String)

    companion object {
        fun read(o: JsonObject) = DesignReviewResult(
            reviews = o.arr("reviews")?.lossy { val e = it as JsonObject; Entry(e.needStr("id"), e.needStr("title")) },
            review = o.obj("review")?.let { runCatching { PhoneDesignReview.read(it) }.getOrNull() },
            truncated = o.bool("truncated"),
        )

        /**
         * phone:command's `result`: a review comes as JSON text (API 86), as its
         * notes' keys are option ids Convex can't take as object keys; an
         * object is read too. Anything else (a slash command list) is none.
         */
        fun fromResult(result: JsonElement?): DesignReviewResult? = when {
            result is JsonPrimitive && result.isString -> runCatching { (parseJson(result.content) as? JsonObject)?.let(::read) }.getOrNull()
            result is JsonObject -> runCatching { read(result) }.getOrNull()
            else -> null
        }
    }
}

/** The marked part of a still as a pixel rect, padded by 0.04 of it each side, and the size it's sent at (no more than 480 wide). */
object ReviewCutOut {
    data class Crop(val x: Int, val y: Int, val width: Int, val height: Int, val outWidth: Int, val outHeight: Int)

    fun crop(box: List<Double>, width: Int, height: Int): Crop? {
        if (box.size != 4 || width < 1 || height < 1) return null
        val w = width.toDouble()
        val h = height.toDouble()
        val x0 = maxOf(0.0, minOf(box[0], box[2]) - 0.04)
        val x1 = minOf(1.0, maxOf(box[0], box[2]) + 0.04)
        val y0 = maxOf(0.0, minOf(box[1], box[3]) - 0.04)
        val y1 = minOf(1.0, maxOf(box[1], box[3]) + 0.04)
        // Integral, as CGRect.integral: out to whole pixels.
        val left = Math.floor(x0 * w).toInt().coerceIn(0, width)
        val top = Math.floor(y0 * h).toInt().coerceIn(0, height)
        val right = Math.ceil(x1 * w).toInt().coerceIn(0, width)
        val bottom = Math.ceil(y1 * h).toInt().coerceIn(0, height)
        val cw = right - left
        val ch = bottom - top
        if (cw < 1 || ch < 1) return null
        val scale = minOf(1.0, 480.0 / cw)
        return Crop(left, top, cw, ch, Math.round(cw * scale).toInt().coerceAtLeast(1), Math.round(ch * scale).toInt().coerceAtLeast(1))
    }
}

/** A review video or sound's file type, from its first bytes, as the address says nothing (ReviewMedia.fileExtension). */
object ReviewMediaType {
    fun extension(data: ByteArray): String? {
        val bytes = data.copyOf(minOf(12, data.size))
        if (bytes.size < 4) return null
        fun ascii(from: Int, to: Int) = String(bytes, from, to - from, Charsets.ISO_8859_1)
        if (bytes.size >= 12 && ascii(4, 8) == "ftyp") {
            return when (ascii(8, 12)) {
                "qt  " -> "mov"
                "M4A ", "M4B " -> "m4a"
                else -> "mp4"
            }
        }
        if (bytes.size >= 12 && ascii(0, 4) == "RIFF" && ascii(8, 12) == "WAVE") return "wav"
        if (ascii(0, 3) == "ID3") return "mp3"
        if (ascii(0, 4) == "caff") return "caf"
        if (ascii(0, 4) == "OggS") return "ogg"
        val b0 = bytes[0].toInt() and 0xFF
        val b1 = bytes[1].toInt() and 0xFF
        if (b0 == 0xFF) {
            if (b1 and 0xF6 == 0xF0) return "aac"
            if (b1 and 0xE0 == 0xE0) return "mp3"
        }
        return null
    }
}

/** Putting a mark's "[Mark n]" into the reply. */
object ReviewReply {
    /**
     * At the cursor (`start` to `end`) while the reply's being typed in, with
     * a space either side where it needs one, else on the end. The text and
     * where the cursor goes after it.
     */
    fun insert(text: String, token: String, start: Int?, end: Int?): Pair<String, Int> {
        if (start != null && end != null && start in 0..text.length && end in start..text.length) {
            val before = text.getOrNull(start - 1)
            val after = text.getOrNull(end)
            val piece = (if (before == null || before == ' ' || before == '\n') "" else " ") + token + (if (after == ' ') "" else " ")
            return text.replaceRange(start, end, piece) to start + piece.length
        }
        val gap = if (text.isEmpty() || text.endsWith(" ") || text.endsWith("\n")) "" else " "
        val out = text + gap + token + " "
        return out to out.length
    }
}
