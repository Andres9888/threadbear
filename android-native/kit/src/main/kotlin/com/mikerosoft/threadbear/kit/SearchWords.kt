package com.mikerosoft.threadbear.kit

import java.text.Normalizer
import java.time.Instant

/** Where the words are in a thread, when it's a message that has them (phone:search's `hit`, API 185): its number, a line of it, who said it and when. */
data class SearchHit(val seq: Int, val line: String, val who: Who?, val at: Instant?) {
    enum class Who(val wire: String, val label: String) { YOU("you", "You: "), AGENT("agent", "Agent: "), TOOL("tool", "Tool: ") }

    companion object {
        /** Null for one this phone can't go to. A newer backend may say someone it doesn't know, who gets no name. */
        fun read(o: kotlinx.serialization.json.JsonObject): SearchHit? {
            val seq = o.num("seq")?.wholeCount() ?: return null
            val line = o.str("line") ?: return null
            return SearchHit(seq, line, Who.entries.firstOrNull { it.wire == o.str("who") }, o.date("at"))
        }
    }
}

/**
 * What's typed in the search box, read once for all the threads: its words as
 * phone:search has them, and the whole of it and its words folded. The
 * website has the same rules (readSearch, matches and titleSpans in
 * web/src/sections.ts, the rest in open-at.ts).
 */
class SearchWords(query: String) {
    /** 16 at most, as the search itself takes (runner/src/search-line.ts). */
    val words: List<String> = split(query)
    private val folded = fold(query.trim())
    private val foldedWords = split(folded)

    /**
     * Part of the title or the last reply, as on the Mac, the librarian's
     * search words, or the project or folder, which on the phone's narrow
     * rows is often all you can remember a thread by. Or all its words apart,
     * as phone:search finds one by name (namedFor in convex/phone.ts), so its
     * answer never adds a row among these. Case and accents don't matter.
     */
    fun matches(thread: PhoneThread): Boolean {
        val own = listOf(thread.title, thread.preview, thread.keywords ?: "").map(::fold)
        if (own.any { folded in it } || folded in fold(thread.placeText)) return true
        // One word and nothing else has been looked for already.
        return foldedWords.firstOrNull() != folded && has(own.joinToString(" "), foldedWords)
    }

    /** Where a title has what was searched for, to mark: as [matches] finds it. */
    fun titleSpans(title: String): List<IntRange> {
        if (folded.isEmpty()) return emptyList()
        // The folded title, and where in the title each of its characters is.
        val text = StringBuilder()
        val spots = ArrayList<IntRange>()
        var at = 0
        while (at < title.length) {
            val next = at + Character.charCount(title.codePointAt(at))
            val f = fold(title.substring(at, next))
            text.append(f)
            repeat(f.length) { spots += at until next }
            // An accent of its own goes with the letter before it.
            if (f.isEmpty() && spots.isNotEmpty()) spots[spots.lastIndex] = spots.last().first until next
            at = next
        }
        val spans = ArrayList<IntRange>()
        var i = text.indexOf(folded)
        while (i >= 0) {
            spans += i until i + folded.length
            i = text.indexOf(folded, i + folded.length)
        }
        return spans.ifEmpty { spans(text.toString(), foldedWords) }.map { spots[it.first].first..spots[it.last].last }
    }

    companion object {
        private const val MOST_WORDS = 16
        private val word = Regex("[\\p{L}\\p{N}]+")
        /** A word as it's drawn: with the accents that are characters of their own, which the search splits it at. */
        private val drawnWord = Regex("[\\p{L}\\p{N}][\\p{L}\\p{N}\\p{M}]*")
        private val part = Regex("([\\p{L}\\p{N}]+)\\p{M}*")
        private val marks = Regex("\\p{M}+")

        /** Lower case with the accents off, so "séttings" finds "Settings". */
        private fun fold(text: String) = marks.replace(Normalizer.normalize(text, Normalizer.Form.NFD), "").lowercase()

        /** As the search splits it, with an accent that's a character of its own joined to its letter where there's one for both. */
        private fun split(text: String) = word.findAll(Normalizer.normalize(text, Normalizer.Form.NFC).lowercase()).map { it.value }.take(MOST_WORDS).toList()

        /** A drawn word in one piece: accents joined to their letters, and those with no letter to join (vowel marks) left out. */
        private fun joined(word: String) = marks.replace(Normalizer.normalize(word, Normalizer.Form.NFC), "").lowercase()

        /** Whether every one of these [words] is in a text, in any order, the last as the beginning of one. */
        fun has(text: String, words: List<String>): Boolean {
            val start = words.lastOrNull() ?: return false
            val has = word.findAll(text.lowercase()).mapTo(HashSet()) { it.value }
            drawnWord.findAll(text).mapTo(has) { joined(it.value) }
            return words.dropLast(1).all { it in has } && has.any { it.startsWith(start) }
        }

        /** Where these [words] are in a stretch of text: whole words, the last a prefix, as the search matches them. */
        fun spans(text: String, words: List<String>): List<IntRange> {
            val start = words.lastOrNull() ?: return emptyList()
            val whole = words.dropLast(1)
            fun wanted(word: String) = word in whole || word.startsWith(start)
            return drawnWord.findAll(text).flatMap { w ->
                if (wanted(joined(w.value))) return@flatMap listOf(w.range)
                part.findAll(w.value).filter { wanted(it.groupValues[1].lowercase()) }.map { it.range.first + w.range.first..it.range.last + w.range.first }.toList()
            }.toList()
        }

        /** The most of a line kept before its first marked word, which would otherwise be past two rows of a phone in large text. */
        private const val LEAD = 26

        /** A search's line from a little before the first of its words, cut at a space. */
        fun near(line: String, words: List<String>): String {
            val at = spans(line, words).firstOrNull()?.first ?: 0
            val cut = if (at > LEAD) line.indexOf(' ', at - LEAD) + 1 else 0
            return if (cut in 1..at) "…${line.substring(cut)}" else line
        }
    }
}
