package com.mikerosoft.threadbear.kit

import kotlin.test.Test
import kotlin.test.assertEquals

/** The row a message is in and the words marked, with the website's own cases (web/src/open-at.test.ts). */
class OpenAtTest {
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
        assertEquals(3, items[1].firstSeq, "and what a row is found by once it's folded into another")
    }

    @Test fun theWordsMarkedAreTheOnesTheSearchMatches() {
        fun words(text: String, q: String) = SearchWords.spans(text, SearchWords(q).words).map { text.substring(it) }
        assertEquals(listOf("Walnut", "walnuts"), words("The Walnut, walnuts and chestnut", "walnut"))
        assertEquals(listOf("Settings", "set", "settings"), words("Settings set settings", "set settin"))
        assertEquals(listOf("cafe"), words("Café cafe", "cafe"))
        assertEquals(listOf("cafe\u0301"), words("the cafe\u0301 menu", "cafe"), "an accent goes with its letter")
        assertEquals(listOf("re\u0301sume\u0301"), words("my re\u0301sume\u0301 here", "r\u00e9sum\u00e9"), "however either is written")
        assertEquals(listOf("r\u00e9sum\u00e9"), words("my r\u00e9sum\u00e9 here", "re\u0301sume\u0301"))
        assertEquals(listOf("كِتَاب"), words("هذا كِتَاب جديد", "كتاب"), "vowel marks inside a word don't split it")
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
